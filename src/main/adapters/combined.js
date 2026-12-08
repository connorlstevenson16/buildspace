// One adapter in front of several tools. The primary (Claude Code) keeps every ability it has;
// watch-only adapters (Codex) just add their sessions to the list. Each session carries `tool`,
// and calls about a session go to the adapter that listed it.
export function combineAdapters(primary, watchers = [], { log = () => {} } = {}) {
  const byId = new Map(watchers.map((w) => [w.id, w]));
  const ownerOf = (session) => byId.get(session?.tool) ?? primary;
  const route = (method) => (session, ...rest) => ownerOf(session)[method](session, ...rest);

  return {
    ...primary,
    async list() {
      const [main, ...extra] = await Promise.allSettled([primary.list(), ...watchers.map((w) => w.list())]);
      const sessions = [];
      extra.forEach((r, i) => {
        if (r.status === 'fulfilled') sessions.push(...r.value);
        else log(`${watchers[i].id} sessions unreadable: ${r.reason?.message ?? r.reason}`);
      });
      if (main.status === 'fulfilled') return [...main.value, ...sessions];
      // The primary tool isn't installed: fine, as long as the others still show.
      if (/ENOENT|not recognized/i.test(String(main.reason?.message))) return sessions;
      throw main.reason;
    },
    readTranscript: route('readTranscript'),
    listSubagents: route('listSubagents'),
    attachSpec: route('attachSpec'),
    stop: route('stop'),
    remove: route('remove'),
  };
}
