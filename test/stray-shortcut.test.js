import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isStray, removeStrayShortcuts } from '../src/main/stray-shortcut.js';

const exe = 'C:\\Users\\me\\AppData\\Local\\Programs\\BuildSpace\\BuildSpace.exe';
const opts = { exe, appId: 'com.personal.buildspace', keepName: 'BuildSpace' };

test('only Electron-made shortcuts to this exact app with our ID are strays', () => {
  const ours = { target: exe.toUpperCase(), appUserModelId: 'com.personal.buildspace' };
  assert.equal(isStray('C:\\SM\\Electron.lnk', ours, opts), true);
  assert.equal(isStray('C:\\SM\\BuildSpace.lnk', ours, opts), false); // the real one
  assert.equal(isStray('C:\\SM\\buildspace.LNK', ours, opts), false);
  // another Electron app (e.g. a different exe, or a different ID) is never touched
  assert.equal(isStray('C:\\SM\\Electron.lnk', { target: 'C:\\Other\\Grok Bot.exe', appUserModelId: 'com.personal.buildspace' }, opts), false);
  assert.equal(isStray('C:\\SM\\Electron.lnk', { target: exe, appUserModelId: 'electron.app.Grok Bot' }, opts), false);
  assert.equal(isStray('C:\\SM\\Electron.lnk', { target: exe }, opts), false);
  assert.equal(isStray('C:\\SM\\Electron.lnk', null, opts), false);
});

test('removes only the strays from the Start menu folder', () => {
  const links = {
    'Electron.lnk': { target: exe, appUserModelId: 'com.personal.buildspace' },
    'BuildSpace.lnk': { target: exe, appUserModelId: 'com.personal.buildspace' },
    'Grok Bot.lnk': { target: 'C:\\G\\Grok Bot.exe', appUserModelId: 'electron.app.Grok Bot' },
    'Broken.lnk': 'throw',
    'notes.txt': null,
  };
  const deleted = [];
  const io = {
    readdirSync: () => Object.keys(links),
    unlinkSync: (f) => deleted.push(f),
  };
  const readLink = (file) => {
    const d = links[file.split('\\').pop()];
    if (d === 'throw') throw new Error('unreadable');
    return d;
  };
  const removed = removeStrayShortcuts({ dir: 'C:\\SM', ...opts, readLink, io });
  assert.deepEqual(removed, ['C:\\SM\\Electron.lnk']);
  assert.deepEqual(deleted, ['C:\\SM\\Electron.lnk']);
});

test('a missing Start menu folder is fine', () => {
  const io = { readdirSync: () => { throw new Error('ENOENT'); }, unlinkSync: () => assert.fail('nothing to delete') };
  assert.deepEqual(removeStrayShortcuts({ dir: 'C:\\nope', ...opts, readLink: () => ({}), io }), []);
});
