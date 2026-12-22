// Antigravity CLI adapter: watch only. Reads local session transcripts under
// ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl and
// optional read-only metadata from conversation_summaries.db (titles, workspace URIs,
// parent-child relationships). Never makes network calls, never reads credentials,
// and never starts, stops or edits Antigravity sessions. Reopening a session runs
// `agy --resume <id>` in a visible terminal tab.
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { shellCommandSpec } from '../../platform.js';
import { readEvents } from './hook-events.js';
import { newTranscript, feedLine, toSession, toTranscript, safeId } from './parse-transcript.js';

const RECENT_MS = 8 * 60 * 60 * 1000;
const FULL_SCAN_MS = 30 * 1000;
const MAX_READ = 8 * 1024 * 1024;
const UUID_DIR = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function uriToPath(uri) {
  if (typeof uri !== 'string' || !uri.trim()) return null;
  const s = uri.trim();
  if (/^file:\/\//i.test(s)) {
    try {
      return fileURLToPath(s);
    } catch {
      return null;
    }
  }
  return path.isAbsolute(s) ? s : null;
}

function parseWorkspaceUris(raw) {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const p = uriToPath(item);
      if (p) return p;
    }
    return null;
  }
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  if (s.startsWith('[')) {
    try {
      return parseWorkspaceUris(JSON.parse(s));
    } catch {
      return null;
    }
  }
  return uriToPath(s);
}

// Read-only, schema-tolerant metadata lookup from conversation_summaries.db.
// Returns { meta: Map<id, { title, cwd, updatedAt }>, children: Set<id> }.
export function readSummariesDb(dbPath) {
  const meta = new Map();
  const children = new Set();
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    if (tables.has('conversation_summaries')) {
      const cols = new Set(db.prepare('PRAGMA table_info(conversation_summaries)').all().map((c) => c.name));
      const idCol = cols.has('conversation_id') ? 'conversation_id' : cols.has('id') ? 'id' : null;
      if (idCol) {
        const pick = [idCol];
        if (cols.has('title')) pick.push('title');
        if (cols.has('workspace_uris')) pick.push('workspace_uris');
        else if (cols.has('workspace_uri')) pick.push('workspace_uri');
        if (cols.has('last_modified_time')) pick.push('last_modified_time');
        else if (cols.has('updated_at')) pick.push('updated_at');
        else if (cols.has('created_at')) pick.push('created_at');
        const rows = db.prepare(`SELECT ${pick.join(', ')} FROM conversation_summaries`).all();
        for (const row of rows) {
          const id = safeId(row[idCol]);
          if (!id) continue;
          const rawTitle = typeof row.title === 'string' ? row.title.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
          const cwd = parseWorkspaceUris(row.workspace_uris ?? row.workspace_uri);
          const timeRaw = row.last_modified_time ?? row.updated_at ?? row.created_at;
          const t = typeof timeRaw === 'number' ? timeRaw : typeof timeRaw === 'string' ? Date.parse(timeRaw) : NaN;
          meta.set(id, {
            title: rawTitle || null,
            cwd: cwd || null,
            updatedAt: Number.isFinite(t) ? t : null,
          });
        }
      }
    }
    if (tables.has('conversation_parents')) {
      const cols = new Set(db.prepare('PRAGMA table_info(conversation_parents)').all().map((c) => c.name));
      const childCol = cols.has('conversation_id') ? 'conversation_id' : null;
      if (childCol) {
        for (const row of db.prepare(`SELECT ${childCol} FROM conversation_parents`).all()) {
          const id = safeId(row[childCol]);
          if (id) children.add(id);
        }
      }
    }
  } catch {
    return { meta: new Map(), children: new Set() };
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
  return { meta, children };
}

export function createAntigravityAdapter({
  home = process.env.ANTIGRAVITY_HOME || path.join(os.homedir(), '.gemini', 'antigravity-cli'),
  now = Date.now,
  agyRunning = () => null,
  env = () => process.env,
  platform = process.platform,
  log = () => {},
} = {}) {
  const brainDir = path.join(home, 'brain');
  const dbPath = path.join(home, 'conversation_summaries.db');
  const files = new Map(); // id -> { file, offset, carry, decoder, events, transcript, mtimeMs }
  let lastScan = 0;
  let dbStamp = '';
  let dbData = { meta: new Map(), children: new Set() };

  let pending = Promise.resolve();
  function list({ strict = false } = {}) {
    const result = pending.then(() => scan(strict));
    pending = result.catch(() => {});
    return result;
  }

  async function refreshDb() {
    try {
      const st = await fsp.stat(dbPath);
      let walSize = 0;
      let walMtime = 0;
      try {
        const wal = await fsp.stat(dbPath + '-wal');
        walSize = wal.size;
        walMtime = wal.mtimeMs;
      } catch { /* no WAL file */ }
      const stamp = `${st.size}:${st.mtimeMs}:${walSize}:${walMtime}`;
      if (stamp === dbStamp) return;
      dbData = readSummariesDb(dbPath);
      dbStamp = stamp;
    } catch {
      dbStamp = '';
      dbData = { meta: new Map(), children: new Set() };
    }
  }

  async function findTranscripts() {
    const t = now();
    if (files.size > 0 && t - lastScan < FULL_SCAN_MS) return;
    lastScan = t;
    let entries;
    try {
      entries = await fsp.readdir(brainDir, { withFileTypes: true });
    } catch {
      files.clear();
      return;
    }
    const seen = new Set();
    for (const e of entries) {
      if (!e.isDirectory() || !UUID_DIR.test(e.name)) continue;
      const id = e.name;
      const file = path.join(brainDir, id, '.system_generated', 'logs', 'transcript.jsonl');
      seen.add(id);
      if (!files.has(id)) {
        files.set(id, {
          file,
          offset: 0,
          carry: '',
          decoder: new StringDecoder('utf8'),
          events: {},
          transcript: newTranscript(id),
          mtimeMs: 0,
          catchingUp: false,
        });
      }
    }
    for (const id of files.keys()) if (!seen.has(id)) files.delete(id);
  }

  async function readNew(id, f) {
    let st;
    try {
      st = await fsp.stat(f.file);
    } catch {
      return null;
    }
    if (st.size < f.offset) {
      f.offset = 0;
      f.carry = '';
      f.decoder = new StringDecoder('utf8');
      f.transcript = newTranscript(id);
    }
    f.mtimeMs = st.mtimeMs;
    if (f.offset === 0 && now() - st.mtimeMs > RECENT_MS) return f;
    if (st.size > f.offset) {
      let handle;
      try {
        handle = await fsp.open(f.file, 'r');
        const length = Math.min(st.size - f.offset, MAX_READ);
        const buf = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buf, 0, length, f.offset);
        f.offset += bytesRead;
        f.catchingUp = f.offset < st.size;
        const lines = (f.carry + f.decoder.write(buf.subarray(0, bytesRead))).split('\n');
        f.carry = lines.pop() ?? '';
        for (const line of lines) feedLine(f.transcript, line);
      } catch (err) {
        log(`antigravity transcript read failed: ${err?.message ?? err}`);
      } finally {
        await handle?.close().catch(() => {});
      }
    }
    return f;
  }

  async function scan(strict) {
    await refreshDb();
    await findTranscripts();
    const t = now();
    const sessions = [];
    for (const [id, f] of files) {
      if (dbData.children.has(id)) continue;
      const info = dbData.meta.get(id);
      if (!info?.cwd) continue; // cannot match to a BuildSpace project without a workspace path
      const read = await readNew(id, f);
      if (!read || t - read.mtimeMs > RECENT_MS) continue;
      if (read.catchingUp) {
        if (strict) {
          const s = toSession(read.transcript, { cwd: info.cwd, name: info.title, now: t });
          if (s) sessions.push({ ...s, state: 'working', turnOpen: true });
        }
        continue;
      }
      read.transcript.hooks = await readEvents(home, id, read.events);
      const idleForMs = Math.max(0, t - read.mtimeMs);
      const running = read.transcript.turnOpen && idleForMs > 60_000 ? agyRunning() : null;
      const s = toSession(read.transcript, {
        cwd: info.cwd,
        name: info.title,
        idleForMs,
        agyRunning: running,
        now: t,
      });
      if (s) sessions.push(s);
    }
    return sessions;
  }

  const historical = new Map();
  async function history() {
    await refreshDb();
    const t = now();
    const rows = [];
    historical.clear();
    const entries = [...dbData.meta.entries()]
      .filter(([id, info]) => !dbData.children.has(id) && info.cwd && (!info.updatedAt || t - info.updatedAt > RECENT_MS))
      .sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
      .slice(0, 250);
    for (const [id, info] of entries) {
      const key = `antigravity-${id}`;
      historical.set(key, { id, cwd: info.cwd });
      rows.push({
        key,
        tool: 'antigravity',
        shortId: null,
        resumeId: id,
        name: info.title,
        kind: 'interactive',
        cwd: info.cwd,
        startedAt: info.updatedAt,
        activeAt: info.updatedAt,
        pid: null,
        state: null,
        activity: null,
        waitingFor: null,
      });
    }
    return rows;
  }

  async function historicalSession(key) {
    const entry = historical.get(key);
    if (!entry) return null;
    await refreshDb();
    const info = dbData.meta.get(entry.id);
    if (!info?.cwd || info.cwd !== entry.cwd || dbData.children.has(entry.id)) return null;
    return {
      key,
      tool: 'antigravity',
      shortId: null,
      resumeId: entry.id,
      name: info.title,
      kind: 'interactive',
      cwd: info.cwd,
      startedAt: info.updatedAt,
      activeAt: info.updatedAt,
      pid: null,
      state: null,
      activity: null,
      waitingFor: null,
    };
  }

  const transcriptFor = (session) => {
    const id = session?.resumeId ?? (typeof session?.key === 'string' && session.key.startsWith('antigravity-') ? session.key.slice('antigravity-'.length) : null);
    return id ? files.get(id)?.transcript ?? null : null;
  };
  const watchOnly = () => {
    throw new Error('Antigravity sessions are only watched. Use Antigravity in its own terminal for this.');
  };

  return {
    id: 'antigravity',
    list,
    history,
    historicalSession,
    async readTranscript(session) {
      const r = transcriptFor(session);
      return r ? toTranscript(r) : null;
    },
    async listSubagents(session) {
      const r = transcriptFor(session);
      return (r?.helpers ?? []).map(({ id, description, finished }) => ({
        id,
        description,
        finished: finished || !session.turnOpen,
      }));
    },
    attachSpec: async (session) => {
      const id = session?.resumeId;
      if (!safeId(id) || session.key !== `antigravity-${id}`) return null;
      return { ...shellCommandSpec(['agy', '--resume', id], { platform, env: env() }), cwd: session.cwd };
    },
    start: async () => watchOnly(),
    trustSpec: async () => watchOnly(),
    stop: async () => watchOnly(),
    remove: async () => watchOnly(),
  };
}
