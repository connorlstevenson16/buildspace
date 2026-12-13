// Owns the pseudo-terminals (ptys) behind the in-app terminal tabs.
// Closing an agent's tab only ends its `claude attach` process; the agent itself keeps running.
// Closing a plain terminal ends that shell (and whatever runs in it).
import pty from 'node-pty';
import { createTabRegistry } from './tab-registry.js';

// A quick reply is typed as one line: line breaks and control characters (Esc, Ctrl+C…) become spaces.
export const oneLine = (text) => String(text).replace(/\p{Cc}+/gu, ' ');

const PTY_OPTS = { name: 'xterm-256color', cols: 120, rows: 32, useConpty: true };

export function createTerminalHost({ send, log = () => {} }) {
  const registry = createTabRegistry();
  const procs = new Map(); // tab id -> pty

  function kill(proc) {
    try {
      proc.kill();
    } catch {
      /* already exited */
    }
  }

  // Opens a new tab running `spec`. Returns its id. If there are too many, the oldest agent view
  // is closed (the agent keeps running). Plain terminals are never closed for room: if every tab
  // is one, this throws (code TOO_MANY).
  function open(spec, { label, shortId = null, key = null, kind = 'attach', onExit } = {}) {
    const { tab, evicted, full } = registry.add({ label, shortId, key, cwd: spec.cwd ?? null, kind });
    if (full) throw Object.assign(new Error('All terminal tabs are in use. Close one first.'), { code: 'TOO_MANY' });
    if (evicted) {
      log(`terminal ${evicted.id} closed (tab limit)`);
      close(evicted.id, { alreadyRemoved: true });
      send('term:evicted', { id: evicted.id });
    }
    const proc = pty.spawn(spec.file, spec.args, { ...PTY_OPTS, cwd: spec.cwd, env: spec.env });
    procs.set(tab.id, proc);
    proc.onData((data) => procs.get(tab.id) === proc && send('term:data', { id: tab.id, data }));
    proc.onExit(({ exitCode }) => {
      if (procs.get(tab.id) !== proc) return; // closed on purpose
      procs.delete(tab.id);
      registry.remove(tab.id);
      send('term:exit', { id: tab.id, exitCode });
      onExit?.(exitCode);
    });
    log(`terminal ${tab.id} opened: ${label}`);
    return tab.id;
  }

  function write(id, data) {
    const proc = procs.get(id);
    if (proc && typeof data === 'string' && data.length < 100_000) proc.write(data);
  }

  function resize(id, cols, rows) {
    const proc = procs.get(id);
    if (!proc) return;
    const c = Math.max(20, Math.min(500, cols | 0)), r = Math.max(5, Math.min(200, rows | 0));
    try {
      proc.resize(c, r);
    } catch {
      /* process already gone */
    }
  }

  function close(id, { alreadyRemoved = false } = {}) {
    const proc = procs.get(id);
    procs.delete(id);
    if (!alreadyRemoved) registry.remove(id);
    if (proc) {
      kill(proc);
      log(`terminal ${id} closed`);
    }
  }

  // Ends a tab's process but lets it exit normally, so the page gets an ordinary exit event
  // (used when a trust prompt has been accepted: the page then starts the agent you asked for).
  function end(id) {
    const proc = procs.get(id);
    if (proc) {
      kill(proc);
      log(`terminal ${id} ended by the app`);
    }
  }

  function closeAll() {
    for (const id of [...procs.keys()]) close(id);
  }

  // Close the tab attached to a given agent, if any (before stop/finish/pop out).
  function closeForSession(shortId) {
    const t = registry.findBySession(shortId);
    if (t) {
      close(t.id);
      send('term:exit', { id: t.id, exitCode: 0, closedByApp: true });
    }
  }

  function typeInto(id, text) {
    const proc = procs.get(id);
    if (!proc) return false;
    proc.write(oneLine(text));
    setTimeout(() => procs.get(id) === proc && proc.write('\r'), 300);
    return true;
  }

  // Types a message into a session through a short-lived hidden attach, then detaches.
  // Used by the quick-reply box when no tab is open for that agent. Never for permission prompts.
  function sendOnce(spec, text, { settleMs = 3500 } = {}) {
    return new Promise((resolve, reject) => {
      let proc;
      try {
        proc = pty.spawn(spec.file, spec.args, { ...PTY_OPTS, cwd: spec.cwd, env: spec.env });
      } catch (err) {
        return reject(err);
      }
      let exited = false;
      proc.onExit(() => (exited = true));
      setTimeout(() => {
        if (exited) return reject(new Error('Could not open the session to send your reply.'));
        proc.write(oneLine(text));
        setTimeout(() => {
          proc.write('\r');
          setTimeout(() => {
            kill(proc);
            resolve();
          }, 1200);
        }, 400);
      }, settleMs);
    });
  }

  return {
    open,
    write,
    resize,
    close,
    closeAll,
    end,
    pidOf: (id) => procs.get(id)?.pid ?? null,
    closeForSession,
    typeInto,
    sendOnce,
    findBySession: (shortId) => registry.findBySession(shortId),
    findByKey: (key) => registry.findByKey(key),
    shellCount: () => registry.shellCount(),
    list: () => registry.list(),
  };
}
