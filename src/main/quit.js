// Quitting: first everything BuildSpace runs is stopped, then Electron ends. If Electron ends while a
// terminal is still closing, node-pty's helper threads can hang or crash it, and the leftover process
// blocks the next start and every install (seen 2026-12-22: no window, only its two helpers left).
// `stop` stops the work and the terminals and resolves once they are gone → true, or false when one
// wouldn't end in time. Then `force` ends the process, because a normal end could wait forever.
export function quitCleanly(app, { stop, force, log = () => {} }) {
  let stopping = false, done = false;
  app.on('window-all-closed', () => app.quit());
  // Quitting directly (Cmd+Q with nothing open, or a script) never reports "all windows closed", but both come by here.
  app.on('will-quit', (e) => {
    if (done) return;
    e.preventDefault();
    if (stopping) return;
    stopping = true;
    Promise.resolve().then(stop).catch((err) => { log('stopping failed: ' + (err?.message ?? err)); return false; }).then((clean) => {
      done = true;
      // Not inside the event above: Electron ignores a quit asked for while it is being refused.
      setImmediate(() => (clean ? app.quit() : force()));
    });
  });
}
