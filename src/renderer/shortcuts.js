// Keyboard shortcuts. matchShortcut() is pure (takes a KeyboardEvent-like object) so it's testable.
// These work everywhere, including inside a terminal; Esc is handled separately so it always
// reaches Claude Code when you're typing in a terminal.

export const SHORTCUTS = [
  { keys: 'Ctrl+N', what: 'New terminal in the open project' },
  { keys: 'Ctrl+1 … 9', what: 'Open project 1–9 (sidebar order)' },
  { keys: 'Ctrl+0', what: 'All projects' },
  { keys: 'Ctrl+`', what: 'Show / hide terminals' },
  { keys: 'Ctrl+Shift+E', what: 'Show / hide the open project’s files' },
  { keys: 'Ctrl+S', what: 'Save the file you’re editing' },
  { keys: 'Ctrl+Tab', what: 'Next terminal tab (Ctrl+Shift+Tab: previous)' },
  { keys: 'Esc', what: 'Close popover or panel, then go back (inside a terminal, Esc goes to Claude Code)' },
  { keys: 'Scroll / drag', what: 'Zoom / move the graph (double-click empty space to reset)' },
];

// → 'new-terminal' | 'home' | 'toggle-terminals' | 'toggle-files' | 'next-tab' | 'prev-tab' | { project: n } | null
export function matchShortcut(e) {
  if (!e || !e.ctrlKey || e.altKey || e.metaKey) return null;
  if (e.code === 'Tab' || e.key === 'Tab') return e.shiftKey ? 'prev-tab' : 'next-tab';
  // Ctrl+Shift+E (VS Code's own Explorer key): plain Ctrl+E belongs to Claude Code and the shell.
  if (e.shiftKey) return e.code === 'KeyE' || e.key === 'E' || e.key === 'e' ? 'toggle-files' : null;
  if (e.code === 'Backquote' || e.key === '`') return 'toggle-terminals';
  if (e.code === 'KeyN' || e.key === 'n' || e.key === 'N') return 'new-terminal';
  const digit = /^Digit([0-9])$/.exec(e.code ?? '')?.[1] ?? (/^[0-9]$/.test(e.key) ? e.key : null);
  if (digit === '0') return 'home';
  if (digit) return { project: Number(digit) };
  return null;
}
