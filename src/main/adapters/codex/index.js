import { StringDecoder } from 'node:string_decoder';
import { readEvents } from './hook-events.js';
// Codex CLI adapter: watch only. It reads the session files Codex writes under ~/.codex/sessions
// (verified in SPIKE.md "Codex CLI") so a `codex` you run in a terminal shows up with a status. It never
// starts, stops or changes a Codex session, and never opens Codex's login file (auth.json). The one
// thing it hands out is `codex resume <id>`, which BuildSpace runs in a terminal tab you can see when
// you click a Codex session whose terminal you closed: you then use Codex there yourself.
// No Codex on this PC simply means no sessions.
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { shellCommandSpec } from '../../platform.js';
import { newRollout, feedLine, toSession, toTranscript, parseSessionIndex } from './parse-rollout.js';

const RECENT_MS = 8 * 60 * 60 * 1000; // sessions untouched for longer than this aren't listed
const FULL_SCAN_MS = 60 * 1000; // older date folders are only re-walked this often
const MAX_READ = 8 * 1024 * 1024; // most new bytes read from one file per poll

// codexRunning(): true/false/null, is a Codex program still running (see codex-procs.js).
// env(): the environment for a reconnect terminal.
export function createCodexAdapter({
  home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
  now = Date.now,
  codexRunning = () => null,
  env = () => process.env,
  platform = process.platform,
  log = () => {},
} = {}) {
  const sessionsDir = path.join(home, 'sessions');
  const files = new Map(); // path -> { offset, carry, rollout, activeMs, firstSize }
  let known = new Set(); // rollout files worth checking each poll
  let lastFullScan = 0;
  let names = new Map();
  let namesStamp = '';

  // Polling and worktree safety checks can overlap. Consume each byte once.
  let pending = Promise.resolve();
  function list({ strict = false } = {}) {
    const result = pending.then(() => scan(strict));
    pending = result.catch(() => {});
    return result;
  }

  async function scan(strict) {
    await findFiles();
    await readNames();
    const t = now();
    const sessions = [];
    for (const file of known) {
      const f = await readNew(file);
      // Never announce a historical wait or finish while catching up on a large file.
      if (!f || t - f.activeMs > RECENT_MS || f.rollout.subThread) continue;
      if (f.catchingUp) {
        // Worktree checks must not mistake incomplete status for an empty folder.
        if (strict) {
          const s = toSession(f.rollout);
          if (!s) throw new Error('Still reading a Codex session.');
          sessions.push({ ...s, state: 'working', turnOpen: true });
        }
        continue;
      }
      f.rollout.hooks = await readEvents(home, f.rollout.id, f.rollout.turnId, f.events);
      const idleForMs = t - f.activeMs;
      // Only ask about running programs when it matters: a turn still open but quiet for a while.
      const running = f.rollout.turnOpen && idleForMs > 60_000 ? codexRunning() : null;
      const s = toSession(f.rollout, { name: names.get(f.rollout.id), idleForMs, codexRunning: running, now: t });
      if (s) sessions.push(s);
    }
    return sessions;
  }

  // Today's and yesterday's folders every poll (new sessions land there); everything else now and
  // then, for an older session you resumed.
  async function findFiles() {
    const t = now();
    const found = new Set();
    if (t - lastFullScan > FULL_SCAN_MS) {
      lastFullScan = t;
      for (const f of await walk(sessionsDir, 4)) found.add(f);
      for (const f of files.keys()) if (!found.has(f)) files.delete(f);
      known = found;
      return;
    }
    for (const d of [new Date(t), new Date(t - 86400000)]) {
      const dir = path.join(sessionsDir, String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()));
      for (const f of await walk(dir, 0)) known.add(f);
    }
  }

  async function walk(dir, depth) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return []; // no Codex here, or no sessions that day
    }
    const out = [];
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth > 0) out.push(...(await walk(full, depth - 1)));
      } else if (e.isFile() && /^rollout-.*\.jsonl$/i.test(e.name)) out.push(full);
    }
    return out;
  }

  // Parse whatever was appended since last time.
  async function readNew(file) {
    let st;
    try {
      st = await fsp.stat(file);
    } catch {
      files.delete(file);
      return null;
    }
    let f = files.get(file);
    if (!f || st.size < f.offset) f = { offset: 0, carry: '', decoder: new StringDecoder('utf8'), events: {}, rollout: newRollout(), activeMs: st.mtimeMs, firstSize: st.size };
    files.set(file, f);
    f.activeMs = lastWrite(f, st);
    // An old, finished file that has never been read doesn't need reading at all, unless it grows.
    if (f.offset === 0 && now() - st.mtimeMs > RECENT_MS && st.size === f.firstSize) return f;
    if (st.size > f.offset) {
      let handle;
      try {
        handle = await fsp.open(file, 'r');
        const length = Math.min(st.size - f.offset, MAX_READ);
        const buf = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buf, 0, length, f.offset);
        f.offset += bytesRead;
        f.catchingUp = f.offset < st.size;
        const lines = (f.carry + f.decoder.write(buf.subarray(0, bytesRead))).split('\n');
        f.carry = lines.pop() ?? ''; // a half-written last line waits for its ending
        for (const line of lines) feedLine(f.rollout, line);
        f.activeMs = lastWrite(f, st);
      } catch (err) {
        log(`codex session read failed: ${err?.message ?? err}`);
      } finally {
        await handle?.close().catch(() => {});
      }
    }
    return f;
  }

  // Codex keeps its file open, and Windows then leaves the file's time at the first write for as long as
  // that lasts (SPIKE.md). So the newest record's own time counts too.
  function lastWrite(f, st) {
    const said = Date.parse(f.rollout.lastActivityAt ?? '');
    return Number.isFinite(said) ? Math.max(st.mtimeMs, Math.min(said, now())) : st.mtimeMs;
  }

  async function readNames() {
    const file = path.join(home, 'session_index.jsonl');
    try {
      const st = await fsp.stat(file);
      const stamp = `${st.size}:${st.mtimeMs}`;
      if (stamp === namesStamp) return;
      if (st.size > MAX_READ) return;
      names = parseSessionIndex(await fsp.readFile(file, 'utf8'));
      namesStamp = stamp;
    } catch {
      // no index: sessions are named after their first message instead
    }
  }

  // Older sessions stay out of the polling and notification path. Only read a
  // bounded prefix on demand, and re-read identity before a user asks to resume.
  const historical = new Map();
  async function header(file) {
    let handle;
    try {
      if (!(await fsp.lstat(file)).isFile()) return null;
      handle = await fsp.open(file, 'r');
      const st = await handle.stat();
      const buf = Buffer.alloc(Math.min(256 * 1024, st.size));
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      const r = newRollout();
      for (const line of buf.toString('utf8', 0, bytesRead).split('\n')) {
        feedLine(r, line);
        if (r.id) break;
      }
      return toSession(r, { name: names.get(r.id), now: st.mtimeMs });
    } catch { return null; }
    finally { await handle?.close().catch(() => {}); }
  }

  async function history() {
    const older = [...files].filter(([, f]) => now() - f.activeMs > RECENT_MS)
      .sort((a, b) => b[1].activeMs - a[1].activeMs).slice(0, 250);
    const rows = [];
    historical.clear();
    for (const [file] of older) {
      const s = await header(file);
      if (!s || historical.has(s.key)) continue;
      historical.set(s.key, { file, cwd: s.cwd });
      rows.push(s);
    }
    return rows;
  }

  async function historicalSession(key) {
    const entry = historical.get(key);
    if (!entry || !known.has(entry.file)) return null;
    const s = await header(entry.file);
    return s?.key === key && s.cwd === entry.cwd ? s : null;
  }

  const rolloutFor = (session) => [...files.values()].find((f) => f.rollout.id && `codex-${f.rollout.id}` === session?.key)?.rollout ?? null;
  const watchOnly = () => {
    throw new Error('Codex sessions are only watched. Use Codex in its own terminal for this.');
  };

  return {
    id: 'codex',
    list, history, historicalSession,
    async readTranscript(session) {
      const r = rolloutFor(session);
      return r ? toTranscript(r) : null;
    },
    async listSubagents(session) {
      const r = rolloutFor(session);
      return (r?.hooks?.helpers ?? []).map(({ id, description, finished }) => ({
        id, description, finished: finished || !session.turnOpen,
      }));
    },
    // Reopen it in a terminal tab: `codex resume <id>`, typed into a fresh shell as you would.
    attachSpec: async (session) => {
      const id = session?.resumeId;
      if (!id || session.key !== `codex-${id}`) return null;
      return { ...shellCommandSpec(['codex', 'resume', id], { platform, env: env() }), cwd: session.cwd };
    },
    start: async () => watchOnly(),
    trustSpec: async () => watchOnly(),
    stop: async () => watchOnly(),
    remove: async () => watchOnly(),
  };
}

const pad = (n) => String(n).padStart(2, '0');
