// Session operations route to the provider that listed the session. Legacy
// launch/trust methods still belong to the default CLI.
import { createManagedSessions } from './managed.js';

export function combineAdapters(primary, others = [], { log = () => {} } = {}) {
  let managed;
  const providers = [primary, ...others];
  const byId = new Map(providers.map((provider) => [provider.id, provider]));
  const route = (method) => async (session, ...rest) => {
    const owner = byId.get(session?.tool ?? primary.id);
    if (!owner) throw new Error('Unknown session provider.');
    return owner[method](session, ...rest);
  };

  async function pollProviders({ strict = false } = {}) {
    const results = await Promise.allSettled(providers.map(async (provider) => {
      const rows = await provider.list({ strict });
      return rows.map((s) => ({ ...s, tool: provider.id }));
    }));
    const sessions = [];
    const errors = [];
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') {
        sessions.push(...result.value);
        return;
      }
      const reason = result.reason;
      const message = String(reason?.message ?? reason);
      if (reason?.code === 'ENOENT' || /ENOENT|not recognized/i.test(message)) return;
      const id = providers[i].id;
      log(id + ' sessions unreadable: ' + message);
      const label = id === 'claude-code' ? 'Claude Code' : id === 'codex' ? 'Codex' : id === 'antigravity' ? 'Antigravity' : id;
      errors.push('Could not read ' + label + ' sessions.');
    });
    // A file watcher may see the same provider session. The live channel
    // is authoritative only for conversations we started in this process.
    for (const owned of managed?.observations() ?? []) {
      const i = sessions.findIndex(s => s.tool === owned.tool && s.key === owned.key);
      if (i === -1) sessions.push(owned);
      else sessions[i] = owned;
    }
    return { sessions, errors };
  }

  return {
    ...primary,
    bindManaged(db, options) { return managed ??= createManagedSessions(db, options); },
    get managed() { return managed; },
    pollProviders,
    async list() {
      // Worktree safety checks must never treat a failed poll as an empty folder.
      const { sessions, errors } = await pollProviders({ strict: true });
      if (errors.length) throw new Error(errors.join(' '));
      return sessions;
    },
    readTranscript: session => session.kind === 'structured' ? managed?.transcript(session.key) : route('readTranscript')(session),
    listSubagents: route('listSubagents'),
    attachSpec: route('attachSpec'),
    stop: route('stop'),
    remove: route('remove'),
  };
}
