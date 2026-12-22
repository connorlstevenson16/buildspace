// When to save a file you are typing in: a moment after you stop, and now and then while you keep
// going. Kept apart from the editor so it can be tested.
export function createAutosave(save, { pause = 1000, most = 8000, now = Date.now } = {}) {
  const waiting = new Map(); // file -> { timer, since }
  function cancel(file) {
    clearTimeout(waiting.get(file)?.timer);
    waiting.delete(file);
  }
  return {
    // Call on every edit.
    touch(file) {
      const since = waiting.get(file)?.since ?? now();
      cancel(file);
      const timer = setTimeout(() => {
        waiting.delete(file);
        save(file);
      }, Math.max(0, Math.min(pause, since + most - now())));
      waiting.set(file, { timer, since });
    },
    cancel,
  };
}
