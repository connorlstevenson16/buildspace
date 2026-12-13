// Bookkeeping for open terminal tabs (pure, so it can be tested without real terminals).
// Two kinds:
//  - 'attach': a `claude attach` view of a background agent. Closing it only detaches.
//  - 'shell':  a plain terminal (PowerShell). Closing it ends the shell and whatever runs in it.
// An attach tab names its agent by `shortId` (Claude Code) or `key` (a Codex session reopened with
// `codex resume`; closing that one only closes the view too, the work carries on).

export const TAB_LIMIT = 8;

export function createTabRegistry({ limit = TAB_LIMIT } = {}) {
  const tabs = new Map(); // id -> { id, label, shortId, key, cwd, kind, openedAt }
  let next = 1;

  return {
    // Adds a tab. If that would exceed the limit, the oldest *attach* tab is evicted and returned
    // so the caller can close its view (the agent keeps running). Plain terminals are never
    // evicted, because that would kill them: if only those are open, nothing is added (tab: null).
    add({ label, shortId = null, key = null, cwd = null, kind = 'attach' }) {
      let evicted = null;
      if (tabs.size >= limit) {
        evicted = [...tabs.values()].filter((t) => t.kind !== 'shell').sort((a, b) => a.openedAt - b.openedAt)[0] ?? null;
        if (!evicted) return { tab: null, evicted: null, full: true };
        tabs.delete(evicted.id);
      }
      const tab = { id: next++, label, shortId, key, cwd, kind, openedAt: next };
      tabs.set(tab.id, tab);
      return { tab, evicted };
    },
    remove(id) {
      const t = tabs.get(id) ?? null;
      tabs.delete(id);
      return t;
    },
    get: (id) => tabs.get(id) ?? null,
    findBySession: (shortId) => (shortId ? [...tabs.values()].find((t) => t.shortId === shortId) ?? null : null),
    findByKey: (key) => (key ? [...tabs.values()].find((t) => t.key === key) ?? null : null),
    list: () => [...tabs.values()],
    size: () => tabs.size,
    shellCount: () => [...tabs.values()].filter((t) => t.kind === 'shell').length,
  };
}
