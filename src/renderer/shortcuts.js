// Keyboard shortcuts. matchShortcut() is pure (takes a KeyboardEvent-like object) so it's testable.
// These work everywhere, including inside a terminal; Esc is handled separately so it always
// reaches Claude Code when you're typing in a terminal.
//
// On a Mac the app's keys use Cmd instead of Ctrl, because there Ctrl+N, Ctrl+E, Ctrl+C… belong to
// the shell. Ctrl+Tab stays Ctrl+Tab on both (as in Mac browsers and Terminal).

// (No `window` when the tests load this file in Node.)
export const IS_MAC = globalThis.window?.buddy?.platform === 'darwin';

// "Save (Ctrl+S)" → "Save (Cmd+S)" on a Mac. Ctrl+Tab and Ctrl+Shift+Tab are left alone.
export function keyText(text, mac = IS_MAC) {
  return mac ? String(text).replace(/Ctrl\+(?!(Shift\+)?Tab)/g, 'Cmd+') : String(text);
}

const LIST = [
  { keys: 'Ctrl+N', what: 'New terminal in the open project' },
  { keys: 'Ctrl+1 … 9', what: 'Open project 1–9 (sidebar order)' },
  { keys: 'Ctrl+0', what: 'All projects' },
  { keys: 'Ctrl+`', what: 'Show / hide terminals' },
  { keys: 'Ctrl+Shift+E', what: 'Show / hide the open project’s files' },
  { keys: 'Ctrl+S', what: 'Save the file you’re editing now (it also saves by itself)' },
  { keys: 'Ctrl+Tab', what: 'Next terminal tab (Ctrl+Shift+Tab: previous)' },
  { keys: 'Esc', what: 'Close popover or panel, then go back (inside a terminal, Esc goes to the running program)' },
  { keys: 'Scroll / drag', what: 'Zoom / move the graph (double-click empty space to reset)' },
];
export const shortcutList = (mac = IS_MAC) => LIST.map((sc) => ({ keys: keyText(sc.keys, mac), what: sc.what }));
export const SHORTCUTS = shortcutList();

// → 'new-terminal' | 'home' | 'toggle-terminals' | 'toggle-files' | 'next-tab' | 'prev-tab' | { project: n } | null
export function matchShortcut(e, mac = IS_MAC) {
  if (!e || e.altKey) return null;
  // Tab switching is Ctrl+Tab everywhere.
  if (e.code === 'Tab' || e.key === 'Tab') return e.ctrlKey && !e.metaKey ? (e.shiftKey ? 'prev-tab' : 'next-tab') : null;
  // Everything else: Ctrl on Windows, Cmd on a Mac, and never both.
  if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return null;
  // Ctrl+Shift+E (VS Code's own Explorer key): plain Ctrl+E belongs to Claude Code and the shell.
  if (e.shiftKey) return e.code === 'KeyE' || e.key === 'E' || e.key === 'e' ? 'toggle-files' : null;
  if (e.code === 'Backquote' || e.key === '`') return 'toggle-terminals';
  if (e.code === 'KeyN' || e.key === 'n' || e.key === 'N') return 'new-terminal';
  const digit = /^Digit([0-9])$/.exec(e.code ?? '')?.[1] ?? (/^[0-9]$/.test(e.key) ? e.key : null);
  if (digit === '0') return 'home';
  if (digit) return { project: Number(digit) };
  return null;
}
