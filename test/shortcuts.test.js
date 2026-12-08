import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchShortcut } from '../src/renderer/shortcuts.js';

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
