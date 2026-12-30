// Which Antigravity session runs in which plain terminal tab, and whether `agy` is running.
// Watch-only: reads the process list only. Never starts, stops or signals Antigravity.
import { matchSessions } from './terminal-sessions.js';
import { programName } from './platform.js';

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
export function matchAntigravityTabs({ shells, procs, sessions, bindings, platform = process.platform }) {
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

  return matchSessions({ inTab, sessions, platform, bindings, resumeKey(cmd) {
    const id = agyResumedId(cmd);
    return id && 'antigravity-' + id;
  } });
}
