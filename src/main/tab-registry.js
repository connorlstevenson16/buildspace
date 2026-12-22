// Bookkeeping for open terminal tabs (pure, so it can be tested without real terminals).
// Only a background agent's attach view is safe to evict. Plain shells
// and resumed sessions can lose work if their terminal is killed.
// For terminals the user opens. A team's own don't count: resources.js decides whether there is room.
export const TAB_LIMIT = 24;

export function createTabRegistry({ limit = TAB_LIMIT } = {}) {
  const tabs = new Map(); // id -> { id, label, shortId, key, cwd, kind, openedAt }
  let next = 1;

  return {
    // Run start before changing the registry. A failed spawn must neither
    // evict a working terminal nor leave a phantom tab behind.
    add({ label, shortId = null, key = null, cwd = null, kind = 'attach', replaceShellId = null, team = false }, start = () => {}) {
      // A confirmed background transfer replaces its own shell, even at capacity.
      const replacing = kind === 'attach' && shortId && tabs.get(replaceShellId)?.kind === 'shell';
      let evicted = null;
      if (!replacing && !team && [...tabs.values()].filter((t) => !t.team).length >= limit) {
        evicted = [...tabs.values()].filter((t) => t.kind === 'attach' && t.shortId).sort((a, b) => a.openedAt - b.openedAt)[0] ?? null;
        if (!evicted) return { tab: null, evicted: null, full: true };
      }
      start();
      if (evicted) tabs.delete(evicted.id);
      if (replacing) tabs.delete(replaceShellId);
      const tab = { id: next++, label, shortId, key, cwd, kind, openedAt: next, ...(team && { team }) };
      tabs.set(tab.id, tab);
      return { tab, evicted, replaced: replacing ? replaceShellId : null };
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
    resumeCount: () => [...tabs.values()].filter((t) => t.kind === 'resume').length,
    shellCount: () => [...tabs.values()].filter((t) => t.kind === 'shell').length,
  };
}
