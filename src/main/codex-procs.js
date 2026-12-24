// Which Codex session runs in which plain terminal tab, and whether Codex is running at all.
// Codex's session files hold no process id (SPIKE.md "Codex CLI"), so unlike Claude Code
// (shell-claude.js) a session can't be matched by its pid. Instead: find the `codex` program running
// under a tab's shell (it sits a few levels down: shell → cmd → node → codex.exe on Windows), then
//  - started as `codex resume <id>` (as BuildSpace's reconnect does): that session, exactly;
//  - otherwise: the session in the tab's folder that began after that `codex` started.
// When it can't tell, it doesn't guess: the tab and the session stay two rows, as before.
// Watch-only: this only reads the process list. It never starts, stops or signals Codex.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { processListCommand, parseProcessList, programName, caseInsensitiveFs } from './platform.js';

const SLACK_MS = 3000; // clock and rounding difference between a process start and its session file
const MAX_DEPTH = 8; // how far above a codex program its tab's shell may be

// What kind of codex program a command line is: 'tui' (the one you use in a terminal, including
// `codex resume` and `codex exec`), 'daemon' (the CLI's shared background server that runs the work,
// SPIKE.md), 'server' (any other app-server, such as the Codex desktop app's own), or null.
export function codexKind(cmd) {
  if (programName(cmd).toLowerCase() !== 'codex') return null;
  const args = String(cmd).split(/\s+/);
  if (args.some((a) => a.startsWith('--codex-run-as-'))) return null; // its own short-lived helper, for example to edit files
  if (args.includes('--managed-daemon')) return 'daemon';
  if (args.some((a) => /^(app-server|exec-server|mcp-server)$/.test(a))) return 'server';
  return 'tui';
}

// The session id in `codex resume <id>`, if that's how it was started.
export function resumedId(cmd) {
  const m = /\sresume\s+"?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"?(\s|$)/i.exec(String(cmd));
  return m ? m[1].toLowerCase() : null;
}

// Is some Codex still able to finish a turn: a `codex` in a terminal, or the CLI's background server?
export const codexRunning = (procs) => procs.some((p) => ['tui', 'daemon'].includes(codexKind(p.cmd)));

// shells:   [{ id, pid, cwd }] open plain-terminal tabs
// procs:    parseProcessList output
// sessions: Codex sessions from the adapter ({ key: 'codex-<id>', cwd, startedAt, activeAt })
// → Map<tabId, session>
export function matchCodexTabs({ shells, procs, sessions, platform = process.platform }) {
  const fold = (p) => {
    const r = path.resolve(String(p ?? '')).replace(/[\\/]+$/, '');
    return caseInsensitiveFs(platform) ? r.toLowerCase() : r;
  };
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const shellByPid = new Map(shells.filter((t) => t.pid != null).map((t) => [t.pid, t]));
  const shellOf = (proc) => {
    let pid = proc.ppid;
    for (let i = 0; i < MAX_DEPTH && pid; i++) {
      if (shellByPid.has(pid)) return shellByPid.get(pid);
      pid = byPid.get(pid)?.ppid;
    }
    return null;
  };

  // A codex started by another one (its helpers, or a command it runs) isn't the one you're using.
  const nested = (proc) => {
    let up = byPid.get(proc.ppid);
    for (let i = 0; i < MAX_DEPTH && up && !shellByPid.has(up.pid); i++) {
      if (codexKind(up.cmd) === 'tui') return true;
      up = byPid.get(up.ppid);
    }
    return false;
  };

  // The newest codex you're using in each tab.
  const inTab = new Map(); // tab id -> { tab, proc }
  for (const proc of procs) {
    if (codexKind(proc.cmd) !== 'tui' || nested(proc)) continue;
    const tab = shellOf(proc);
    if (!tab) continue;
    const had = inTab.get(tab.id);
    if (!had || (proc.startMs ?? 0) > (had.proc.startMs ?? 0)) inTab.set(tab.id, { tab, proc });
  }

  const result = new Map();
  const claimed = new Set();
  const claim = (tabId, s) => {
    result.set(tabId, s);
    claimed.add(s.key);
  };
  const free = (tab) => sessions.filter((s) => !claimed.has(s.key) && s.cwd && fold(s.cwd) === fold(tab.cwd));
  const latest = (list) => list.sort((a, b) => (b.activeAt ?? b.startedAt ?? 0) - (a.activeAt ?? a.startedAt ?? 0))[0];

  // 1. `codex resume <id>`: exact.
  for (const { tab, proc } of inTab.values()) {
    const id = resumedId(proc.cmd);
    const s = id && sessions.find((x) => x.key === `codex-${id}` && !claimed.has(x.key));
    if (s) claim(tab.id, s);
  }
  // 2. A session that began after that tab's codex did. Newest codex first, so two tabs in the same
  //    folder each get their own (the later session can only belong to the later codex).
  const rest = [...inTab.values()].filter(({ tab }) => !result.has(tab.id)).sort((a, b) => (b.proc.startMs ?? 0) - (a.proc.startMs ?? 0));
  for (const { tab, proc } of rest) {
    if (proc.startMs == null) continue;
    const after = (slack) => free(tab).filter((x) => x.startedAt != null && x.startedAt >= proc.startMs - slack);
    const s = latest(after(0)) ?? latest(after(SLACK_MS)); // the allowance only when nothing began clearly after
    if (s) claim(tab.id, s);
  }
  // 3. An older session picked up again (`codex resume` from its list): only when there is exactly one
  //    such tab in that folder and exactly one session there that has been active since it started.
  const left = rest.filter(({ tab }) => !result.has(tab.id));
  for (const { tab, proc } of left) {
    if (proc.startMs == null) continue;
    const sameFolder = left.filter((x) => fold(x.tab.cwd) === fold(tab.cwd));
    const active = free(tab).filter((x) => x.activeAt != null && x.activeAt >= proc.startMs);
    if (sameFolder.length === 1 && active.length === 1) claim(tab.id, active[0]);
  }
  return result;
}

// Keeps a recent process list, read at most every `minGapMs`. Reading it on Windows starts
// PowerShell, so callers only ask when there's something to match.
export function createCodexProcs({ platform = process.platform, run = runList, now = Date.now, minGapMs = 6000, log = () => {} } = {}) {
  let last = null; // { at, procs }
  let busy = null;

  function refresh() {
    busy ??= run(platform)
      .then((text) => {
        last = { at: now(), procs: parseProcessList(text, { platform, now: now() }) };
      })
      .catch((err) => log(`process list failed: ${err?.message ?? err}`))
      .finally(() => {
        busy = null;
      });
    return busy;
  }

  return {
    // A list no older than maxAgeMs (waits for a read if needed), or the last one if reading failed.
    async get(maxAgeMs = minGapMs) {
      if (!last || now() - last.at > maxAgeMs) await refresh();
      return last?.procs ?? null;
    },
    // Recent cached process list (triggers a background refresh if stale), or null if none yet.
    cached(maxAgeMs = 30000) {
      if (!last || now() - last.at > maxAgeMs) refresh();
      return last && now() - last.at <= maxAgeMs * 2 ? last.procs : null;
    },
    // Is Codex running? From the last list (true/false), or null if there isn't a recent one yet.
    // Starts a new read in the background when the last one is older than maxAgeMs.
    running(maxAgeMs = 30000) {
      if (!last || now() - last.at > maxAgeMs) refresh();
      return last && now() - last.at <= maxAgeMs * 2 ? codexRunning(last.procs) : null;
    },
  };
}

function runList(platform) {
  const { file, args } = processListCommand(platform);
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 20000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err && typeof err.code !== 'number') return reject(err);
      resolve(stdout);
    });
  });
}
