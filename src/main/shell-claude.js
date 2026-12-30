// Which plain terminal tab each interactive `claude` runs in, so the app can offer
// "Move to background" for it. A `claude` typed into a tab's PowerShell is a direct child of
// that shell (verified on Windows, SPIKE.md #11; a Mac shell starts it the same way), so we match its parent process id to the tab's shell pid.
// Parent ids never change, so each claude pid is looked up once and cached.
import { execFile } from 'node:child_process';
import { parentLookupCommand } from './platform.js';

// lookupParents(pids) → Promise<Map<pid, parentPid>>
export function createShellClaudeWatch({ lookupParents = processParents, log = () => {} } = {}) {
  const parentOf = new Map(); // claude pid -> parent pid
  let busy = false;

  // sessions: adapter.list() output. shells: [{ id, pid }] for open plain-terminal tabs.
  // → Map<tabId, session> for tabs that have a Claude Code session running in them.
  async function update(sessions, shells) {
    const interactive = sessions.filter((s) => (s.tool ?? 'claude-code') === 'claude-code' && s.kind === 'interactive' && s.pid != null);
    const unknown = interactive.map((s) => s.pid).filter((pid) => !parentOf.has(pid));
    if (unknown.length && !busy) {
      busy = true;
      try {
        const found = await lookupParents(unknown);
        // A partial process listing can miss a just-started Claude. Retry on the next poll.
        for (const pid of unknown) if (found.has(pid)) parentOf.set(pid, found.get(pid));
      } catch (err) {
        log(`parent lookup failed: ${err?.message ?? err}`);
      } finally {
        busy = false;
      }
    }
    // Forget pids that are gone, so a reused pid is looked up again.
    const live = new Set(interactive.map((s) => s.pid));
    for (const pid of parentOf.keys()) if (!live.has(pid)) parentOf.delete(pid);

    const byShellPid = new Map(shells.filter((t) => t.pid != null).map((t) => [t.pid, t.id]));
    const result = new Map();
    for (const s of interactive) {
      const tabId = byShellPid.get(parentOf.get(s.pid));
      if (tabId != null && !result.has(tabId)) result.set(tabId, s);
    }
    return result;
  }

  return { update };
}

// One call (PowerShell on Windows, ps on a Mac) for all the pids we haven't seen yet.
export function processParents(pids, platform = process.platform) {
  const ids = pids.filter((p) => Number.isInteger(p) && p > 0);
  if (!ids.length) return Promise.resolve(new Map());
  const { file, args } = parentLookupCommand(ids, platform);
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 15000 }, (err, stdout) => {
      // ps exits 1 when one of the pids has already gone; whatever it printed still counts.
      if (err && typeof err.code !== 'number') return reject(err);
      resolve(parseParents(stdout));
    });
  });
}

export function parseParents(text) {
  const map = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (m) map.set(Number(m[1]), Number(m[2]));
  }
  return map;
}
