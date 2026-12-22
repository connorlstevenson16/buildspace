// In-app terminals: one xterm.js pane per tab, all wired to ptys in the main process.
// Hidden panes stay alive, so switching tabs keeps each terminal's scrollback.
import { Terminal } from './vendor/xterm.mjs';
import { FitAddon } from './vendor/addon-fit.mjs';
import { IS_MAC } from './shortcuts.js';

const THEME = {
  background: '#0c0e13',
  foreground: '#e6e8ee',
  cursor: '#ff4d6d',
  cursorAccent: '#0c0e13',
  selectionBackground: '#ff4d6d40',
  black: '#1b1e27', red: '#f87171', green: '#4ade80', yellow: '#fbbf24',
  blue: '#7c9cff', magenta: '#c4a7ff', cyan: '#5fd4c4', white: '#e6e8ee',
  brightBlack: '#5b6275', brightRed: '#fca5a5', brightGreen: '#86efac', brightYellow: '#fde68a',
  brightBlue: '#a5b8ff', brightMagenta: '#ddd0ff', brightCyan: '#99f6e4', brightWhite: '#ffffff',
};

// isAppShortcut(e) → true for keys the app handles (so xterm doesn't swallow them).
export function createTerminalView(container, api, { isAppShortcut = () => false } = {}) {
  const panes = new Map(); // id -> { el, term, fit, onExit }
  let activeId = null;

  api.onTermData(({ id, data }) => panes.get(id)?.term.write(data));
  api.onTermExit(({ id, exitCode, closedByApp }) => {
    const p = panes.get(id);
    if (!p) return;
    if (!closedByApp) p.term.write(`\r\n\x1b[90m— session view closed (exit ${exitCode}) —\x1b[0m\r\n`);
    p.ended = true;
    p.onExit?.(exitCode, { closedByApp });
  });

  const ro = new ResizeObserver(() => refit());
  ro.observe(container);

  // background: ready to switch to, without taking the screen from the terminal you're in.
  function open(id, { onExit, background = false } = {}) {
    if (panes.has(id)) return background ? undefined : show(id);
    const el = document.createElement('div');
    el.className = 'term-pane';
    container.append(el);
    const term = new Terminal({
      theme: THEME,
      cols: 120, rows: 32, // what the terminal itself starts with (terminal.js)
      fontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, Menlo, monospace',
      fontSize: 13.5,
      lineHeight: 1.15,
      cursorBlink: true,
      scrollback: 5000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    term.onData((d) => !panes.get(id)?.ended && api.termInput(id, d));
    term.onResize(({ cols, rows }) => !panes.get(id)?.ended && api.termResize(id, cols, rows));
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      if (isAppShortcut(e)) return false; // let the app handle it
      // On a Mac, Cmd+C / Cmd+V come from the Edit menu, and Ctrl+C / Ctrl+V always go to the session.
      if (IS_MAC) return true;
      // Ctrl+C copies when text is selected; otherwise it goes to the session as usual.
      if (e.ctrlKey && e.key === 'c' && term.hasSelection()) {
        navigator.clipboard.writeText(term.getSelection());
        return false;
      }
      if (e.ctrlKey && e.key === 'v') {
        navigator.clipboard.readText().then((t) => t && !panes.get(id)?.ended && api.termInput(id, t));
        return false;
      }
      return true;
    });
    const now = panes.get(activeId)?.term;
    panes.set(id, { el, term, fit, onExit, ended: false });
    if (!background) return show(id);
    if (now) term.resize(now.cols, now.rows); // same size as the one on screen, so nothing redraws later
  }

  function show(id) {
    activeId = id;
    for (const [pid, p] of panes) p.el.classList.toggle('active', pid === id);
    requestAnimationFrame(() => {
      refit();
      panes.get(id)?.term.focus();
    });
  }

  function refit() {
    const p = panes.get(activeId);
    if (!p || !container.offsetParent) return;
    try {
      p.fit.fit();
    } catch {
      /* not visible yet */
    }
  }

  function close(id) {
    const p = panes.get(id);
    if (!p) return;
    p.term.dispose();
    p.el.remove();
    panes.delete(id);
    if (activeId === id) activeId = null;
  }

  return {
    open,
    show,
    close,
    refit,
    focus: () => panes.get(activeId)?.term.focus(),
    has: (id) => panes.has(id),
    activeId: () => activeId,
  };
}
