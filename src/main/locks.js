// One Git workspace operation per project at a time, shared by the user's own
// buttons and by teams. `busy` is for refusing, `run` waits for its turn.
export function createLocks() {
  const tails = new Map(), active = new Set();
  return {
    busy: id => active.has(id),
    async run(id, fn) {
      const previous = tails.get(id) ?? Promise.resolve();
      let release;
      const mine = new Promise(resolve => { release = resolve; });
      const tail = previous.then(() => mine);
      tails.set(id, tail);
      await previous;
      active.add(id);
      try { return await fn(); }
      finally {
        active.delete(id);
        release();
        if (tails.get(id) === tail) tails.delete(id);
      }
    },
  };
}
