import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchShortcut, keyText, shortcutList } from '../src/renderer/shortcuts.js';

const k = (code, key, mods = {}) => ({ code, key, ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, ...mods });

test('maps the documented shortcuts', () => {
  assert.equal(matchShortcut(k('KeyN', 'n')), 'new-terminal');
  assert.deepEqual(matchShortcut(k('Digit3', '3')), { project: 3 });
  assert.equal(matchShortcut(k('Digit0', '0')), 'home');
  assert.equal(matchShortcut(k('Backquote', '`')), 'toggle-terminals');
  assert.equal(matchShortcut(k('Tab', 'Tab')), 'next-tab');
  assert.equal(matchShortcut(k('Tab', 'Tab', { shiftKey: true })), 'prev-tab');
});

test('leaves everything else alone (so Claude Code gets its keys)', () => {
  assert.equal(matchShortcut(k('KeyC', 'c')), null); // Ctrl+C = interrupt / copy
  assert.equal(matchShortcut(k('KeyN', 'n', { ctrlKey: false })), null);
  assert.equal(matchShortcut(k('KeyN', 'N', { shiftKey: true })), null);
  assert.equal(matchShortcut(k('KeyN', 'n', { altKey: true })), null);
  assert.equal(matchShortcut(k('Escape', 'Escape')), null);
  assert.equal(matchShortcut(null), null);
});

test('Ctrl+Shift+E toggles the Files view; plain Ctrl+E stays with the terminal', () => {
  assert.equal(matchShortcut({ ctrlKey: true, shiftKey: true, code: 'KeyE', key: 'E' }), 'toggle-files');
  assert.equal(matchShortcut({ ctrlKey: true, code: 'KeyE', key: 'e' }), null);
  assert.equal(matchShortcut({ ctrlKey: true, shiftKey: true, code: 'KeyF', key: 'F' }), null);
});

// ---- Mac: Cmd instead of Ctrl (typed by hand; not yet tried on a real Mac keyboard) ----
const cmd = (code, key, mods = {}) => ({ code, key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: true, ...mods });

test('on a Mac the same shortcuts use Cmd', () => {
  assert.equal(matchShortcut(cmd('KeyN', 'n'), true), 'new-terminal');
  assert.deepEqual(matchShortcut(cmd('Digit3', '3'), true), { project: 3 });
  assert.equal(matchShortcut(cmd('Digit0', '0'), true), 'home');
  assert.equal(matchShortcut(cmd('Backquote', '`'), true), 'toggle-terminals');
  assert.equal(matchShortcut(cmd('KeyE', 'E', { shiftKey: true }), true), 'toggle-files');
});

test('on a Mac, Ctrl keys stay with the shell, and Cmd+C/V/Q/W stay with the menu', () => {
  for (const [code, key] of [['KeyN', 'n'], ['KeyE', 'e'], ['KeyC', 'c'], ['Digit1', '1'], ['Backquote', '`']]) {
    assert.equal(matchShortcut(k(code, key), true), null, `Ctrl+${key}`);
  }
  for (const [code, key] of [['KeyC', 'c'], ['KeyV', 'v'], ['KeyQ', 'q'], ['KeyW', 'w'], ['KeyH', 'h']]) {
    assert.equal(matchShortcut(cmd(code, key), true), null, `Cmd+${key}`);
  }
  assert.equal(matchShortcut(cmd('KeyN', 'n', { ctrlKey: true }), true), null, 'Ctrl+Cmd+N is not ours');
});

test('Ctrl+Tab switches tabs on both; Cmd+Tab is the Mac app switcher', () => {
  assert.equal(matchShortcut(k('Tab', 'Tab'), true), 'next-tab');
  assert.equal(matchShortcut(k('Tab', 'Tab', { shiftKey: true }), true), 'prev-tab');
  assert.equal(matchShortcut(cmd('Tab', 'Tab'), true), null);
  assert.equal(matchShortcut(cmd('Tab', 'Tab'), false), null);
});

test('on Windows, Cmd (the Windows key) does nothing', () => {
  assert.equal(matchShortcut(cmd('KeyN', 'n'), false), null);
  assert.equal(matchShortcut(k('KeyN', 'n', { metaKey: true }), false), null);
});

test('key names in labels', () => {
  assert.equal(keyText('Save (Ctrl+S)', true), 'Save (Cmd+S)');
  assert.equal(keyText('Save (Ctrl+S)', false), 'Save (Ctrl+S)');
  assert.equal(keyText('Next terminal tab (Ctrl+Shift+Tab: previous)', true), 'Next terminal tab (Ctrl+Shift+Tab: previous)');
  const mac = shortcutList(true).map((s) => s.keys);
  assert.deepEqual(mac.slice(0, 7), ['Cmd+N', 'Cmd+1 … 9', 'Cmd+0', 'Cmd+`', 'Cmd+Shift+E', 'Cmd+S', 'Ctrl+Tab']);
  assert.equal(shortcutList(false)[0].keys, 'Ctrl+N');
});
