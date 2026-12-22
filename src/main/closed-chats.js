// Chats the user closed. They leave the list at once and stay in Session history. Nothing is
// deleted: not the conversation, not its folder. A closed chat comes back by itself as soon as it
// runs or says something again, so work can never go on out of sight.
const SETTING = 'chats.closed', MOST = 400;

export function createClosedChats(db, { now = Date.now } = {}) {
  let closed = null; // key → when; read once, on first use
  const all = () => closed ??= new Map(Object.entries(db.getSetting?.(SETTING, null) ?? {}).filter(([, at]) => Number.isFinite(at)));
  const save = () => {
    if (closed.size > MOST) closed = new Map([...closed].sort((a, b) => b[1] - a[1]).slice(0, MOST));
    db.putSetting(SETTING, Object.fromEntries(closed));
  };
  return {
    close(key) {
      all().set(key, now());
      save();
    },
    reopen(key) {
      if (all().delete(key)) save();
    },
    has(key, { running = false, activeAt = 0 } = {}) {
      const at = all().get(key);
      if (at === undefined) return false;
      if (!running && !(activeAt > at)) return true;
      this.reopen(key);
      return false;
    },
  };
}

// End a background chat and wait until its program is really gone. → did it end?
export async function endChat(session, adapter, { tries = 24, every = 500 } = {}) {
  if (session.pid == null) return true;
  await adapter.stop(session);
  for (let i = 0; i < tries; i++) {
    const now = (await adapter.list()).find((s) => s.key === session.key);
    if (!now || now.pid == null) return true;
    await new Promise((r) => setTimeout(r, every));
  }
  return false;
}
