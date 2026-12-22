import { timeLeft } from '../../shared/budget.js';

// Runs while at least one agent is working and none of that work is just
// waiting for the user. Saved on every start and stop, so a restart keeps it.
export function createClock({ load, save, now = Date.now }) {
  const runs = new Map();
  const state = run => {
    if (!runs.has(run)) runs.set(run, { turns: new Set(), waiting: new Set(), expire: null, timer: null, on: false });
    return runs.get(run);
  };
  function arm(run, r) {
    clearTimeout(r.timer);
    r.timer = null;
    const c = r.on && r.expire && load(run);
    if (!c) return;
    r.timer = setTimeout(() => r.expire?.(), timeLeft(c, now()) + 1);
    r.timer.unref?.();
  }
  function update(run) {
    const r = state(run);
    const on = [...r.turns].some(agent => !r.waiting.has(agent));
    if (on !== r.on) {
      r.on = on;
      const c = load(run);
      if (c) save(run, on ? { spent: c.spent, since: now() } :
        { spent: c.spent + Math.max(0, now() - (c.since ?? now())), since: null });
    }
    arm(run, r);
    if (!r.turns.size && !r.expire) runs.delete(run);
  }
  return {
    begin(run, agent) { state(run).turns.add(agent); update(run); },
    end(run, agent) {
      const r = state(run);
      r.turns.delete(agent);
      r.waiting.delete(agent);
      update(run);
    },
    waiting(run, agent, waits) {
      const r = runs.get(run);
      if (!r?.turns.has(agent) || r.waiting.has(agent) === waits) return;
      if (waits) r.waiting.add(agent); else r.waiting.delete(agent);
      update(run);
    },
    // Called again after the user extends a budget.
    refresh(run) { if (runs.has(run)) arm(run, state(run)); },
    onExpire(run, fn) {
      state(run).expire = fn;
      update(run);
      return () => { state(run).expire = null; update(run); };
    },
  };
}
