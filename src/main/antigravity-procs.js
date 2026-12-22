// Which Antigravity session runs in which plain terminal tab, and whether `agy` is running.
// Watch-only: reads the process list only. Never starts, stops or signals Antigravity.
import path from 'node:path';
import { programName, caseInsensitiveFs } from './platform.js';

const SLACK_MS = 3000;
const MAX_DEPTH = 8;

const NON_SESSION_SUBCOMMANDS = new Set([
  'acp', 'agent', 'agents', 'changelog', 'conversations', 'help', 'install',
  'login', 'logout', 'mcp', 'mic-serve', 'models', 'plugin', 'plugins',
  'remote-control', 'update', 'usage',
]);

// 'tui' = interactive `agy` CLI session, 'server' = shared local CLI server, or null.
export function agyKind(cmd) {
  if (programName(cmd).toLowerCase() !== 'agy') return null;
  const tokens = String(cmd).trim().split(/\s+/).slice(1);
  if (tokens[0] === 'server') return 'server';
  if (tokens.some((t) => t === '--hub' || t === '--print' || t === '-p' || t === '--prompt')) return null;
  if (tokens[0] && !tokens[0].startsWith('-') && NON_SESSION_SUBCOMMANDS.has(tokens[0].toLowerCase())) return null;
  return 'tui';
}

// The conversation UUID in `agy --resume <id>` / `--conversation <id>` / `-r <id>`.
export function agyResumedId(cmd) {
  const m = /\s(?:--resume|--conversation|-r)(?:=|\s+)"?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"?(\s|$)/i.exec(String(cmd));
  return m ? m[1].toLowerCase() : null;
}

export const agyRunning = (procs) => procs.some((p) => ['tui', 'server'].includes(agyKind(p.cmd)));

// shells:   [{ id, pid, cwd }] open plain-terminal tabs
// procs:    parseProcessList output
// sessions: Antigravity sessions ({ key: 'antigravity-<id>', cwd, startedAt, activeAt })
// → Map<tabId, session>
export function matchAntigravityTabs({ shells, procs, sessions, platform = process.platform }) {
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

  const inTab = new Map();
  for (const proc of procs) {
    if (agyKind(proc.cmd) !== 'tui') continue;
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

  // 1. `agy --resume <id>` / `--conversation <id>`: exact match.
  for (const { tab, proc } of inTab.values()) {
    const id = agyResumedId(proc.cmd);
    const s = id && sessions.find((x) => x.key === `antigravity-${id}` && !claimed.has(x.key));
    if (s) claim(tab.id, s);
  }
  // 2. A session that started after that tab's agy started (newest first).
  const rest = [...inTab.values()].filter(({ tab }) => !result.has(tab.id)).sort((a, b) => (b.proc.startMs ?? 0) - (a.proc.startMs ?? 0));
  for (const { tab, proc } of rest) {
    if (proc.startMs == null) continue;
    const after = (slack) => free(tab).filter((x) => x.startedAt != null && x.startedAt >= proc.startMs - slack);
    const s = latest(after(0)) ?? latest(after(SLACK_MS));
    if (s) claim(tab.id, s);
  }
  // 3. Unique older session resumed interactively from a single tab in that folder.
  const left = rest.filter(({ tab }) => !result.has(tab.id));
  for (const { tab, proc } of left) {
    if (proc.startMs == null) continue;
    const sameFolder = left.filter((x) => fold(x.tab.cwd) === fold(tab.cwd));
    const active = free(tab).filter((x) => x.activeAt != null && x.activeAt >= proc.startMs);
    if (sameFolder.length === 1 && active.length === 1) claim(tab.id, active[0]);
  }
  return result;
}
