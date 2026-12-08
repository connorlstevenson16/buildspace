// Notices when you accept Claude Code's "Do you trust this folder?" prompt in a trust tab.
// Verified (2026-11-29, see SPIKE.md): while the prompt is showing, the `claude` process is not in
// `claude agents`; about a second after you choose "Yes", it appears with the same pid as the
// terminal we opened. So a listed session whose pid is a trust tab's pid means trust is done.

export function createTrustWatch() {
  const tabs = new Map(); // tab id -> pid of its `claude` process (kept until the tab is gone)
  const reported = new Set(); // tab ids already reported as accepted

  return {
    add(tabId, pid) {
      if (Number.isFinite(pid)) tabs.set(tabId, pid);
    },
    remove(tabId) {
      tabs.delete(tabId);
      reported.delete(tabId);
    },
    // True for sessions that are really a trust tab (hidden from the app: it's not an agent).
    isTrustSession(session) {
      return session?.pid != null && [...tabs.values()].includes(session.pid);
    },
    // Tab ids whose trust prompt has been accepted, given the latest session list. Each is
    // reported once; its process stays hidden until remove() (when the tab has exited).
    accepted(sessions) {
      const pids = new Set((sessions ?? []).map((s) => s?.pid).filter((p) => p != null));
      const done = [];
      for (const [tabId, pid] of tabs) {
        if (pids.has(pid) && !reported.has(tabId)) {
          done.push(tabId);
          reported.add(tabId);
        }
      }
      return done;
    },
  };
}
