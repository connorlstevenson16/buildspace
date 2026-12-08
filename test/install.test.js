import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { dataFolder, installPaths, migrateLegacyData, APP_ID, DATA_FOLDER_NAME, LEGACY, DB_FILE } from '../src/main/app-identity.js';
import { isRunningIn, LEGACY_EXE_NAME, skipOtherPrebuilds } from '../scripts/app-running.mjs';

test('data lives in %APPDATA%\\BuildSpace', () => {
  assert.equal(DATA_FOLDER_NAME, 'BuildSpace');
  assert.equal(dataFolder('C:\\Users\\me\\AppData\\Roaming'), path.join('C:\\Users\\me\\AppData\\Roaming', 'BuildSpace'));
  assert.equal(dataFolder('C:\\x', 'D:\\scratch\\test-data'), path.resolve('D:\\scratch\\test-data')); // dev switch
});

test('install locations are per-user', () => {
  const p = installPaths({ localAppData: 'C:\\L', appData: 'C:\\R', desktop: 'C:\\D' });
  assert.equal(p.programDir, path.join('C:\\L', 'Programs', 'BuildSpace'));
  assert.equal(p.exe, path.join('C:\\L', 'Programs', 'BuildSpace', 'BuildSpace.exe'));
  assert.equal(p.startMenuLink, path.join('C:\\R', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'BuildSpace.lnk'));
  assert.equal(p.desktopLink, path.join('C:\\D', 'BuildSpace.lnk'));
  assert.match(APP_ID, /^com\.personal\./);
  // the old name's install, so install-app can clean it up
  const old = installPaths({ localAppData: 'C:\\L', appData: 'C:\\R', desktop: 'C:\\D' }, LEGACY.productName);
  assert.equal(old.exe, path.join('C:\\L', 'Programs', 'Project Buddy', 'Project Buddy.exe'));
});

test('detects the installed app in tasklist output', () => {
  assert.equal(isRunningIn('"BuildSpace.exe","1234","Console","1","120,000 K"\r\n'), true);
  assert.equal(isRunningIn('"Project Buddy.exe","1234","Console","1","120,000 K"\r\n', LEGACY_EXE_NAME), true);
  assert.equal(isRunningIn('INFO: No tasks are running which match the specified criteria.\r\n'), false);
  assert.equal(isRunningIn('"electron.exe","99","Console","1","10 K"'), false);
  assert.equal(isRunningIn(''), false);
});

function tempAppData() {
  return mkdtempSync(path.join(os.tmpdir(), 'buildspace-migrate-'));
}
function oldData(appData, dbText = 'old db') {
  const from = path.join(appData, LEGACY.dataFolderName);
  mkdirSync(path.join(from, 'Local Storage'), { recursive: true });
  writeFileSync(path.join(from, DB_FILE), dbText);
  writeFileSync(path.join(from, 'Local Storage', 'x'), 'ls');
  return from;
}

test('old Project Buddy data is moved to the new folder', () => {
  const appData = tempAppData();
  try {
    const from = oldData(appData);
    assert.equal(migrateLegacyData(appData), 'moved');
    assert.equal(readFileSync(path.join(dataFolder(appData), DB_FILE), 'utf8'), 'old db');
    assert.equal(existsSync(path.join(dataFolder(appData), 'Local Storage', 'x')), true);
    assert.equal(existsSync(from), false);
    assert.equal(migrateLegacyData(appData), 'none'); // only once
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
});

test('data is copied in if Electron already made an empty new folder', () => {
  const appData = tempAppData();
  try {
    oldData(appData);
    mkdirSync(path.join(dataFolder(appData), 'Crashpad'), { recursive: true });
    assert.equal(migrateLegacyData(appData), 'copied');
    assert.equal(readFileSync(path.join(dataFolder(appData), DB_FILE), 'utf8'), 'old db');
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
});

test('never overwrites data already in the new folder, and is a no-op with no old data', () => {
  const appData = tempAppData();
  try {
    assert.equal(migrateLegacyData(appData), 'none');
    oldData(appData, 'old db');
    mkdirSync(dataFolder(appData), { recursive: true });
    writeFileSync(path.join(dataFolder(appData), DB_FILE), 'new db');
    assert.equal(migrateLegacyData(appData), 'none');
    assert.equal(readFileSync(path.join(dataFolder(appData), DB_FILE), 'utf8'), 'new db');
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
});

test('install copies only this PC’s node-pty build (x64 or ARM)', () => {
  const pre = path.join('node_modules', 'node-pty', 'prebuilds');
  const f = (...p) => path.join(pre, ...p);
  for (const [arch, keep, drop] of [['x64', 'win32-x64', 'win32-arm64'], ['arm64', 'win32-arm64', 'win32-x64']]) {
    assert.equal(skipOtherPrebuilds(pre, 'win32', arch), false, 'the prebuilds folder itself');
    assert.equal(skipOtherPrebuilds(f(keep), 'win32', arch), false);
    assert.equal(skipOtherPrebuilds(f(keep, 'pty.node'), 'win32', arch), false);
    assert.equal(skipOtherPrebuilds(f(drop), 'win32', arch), true);
    assert.equal(skipOtherPrebuilds(f(drop, 'pty.node'), 'win32', arch), true);
    assert.equal(skipOtherPrebuilds(f('darwin-arm64', 'pty.node'), 'win32', arch), true);
  }
  assert.equal(skipOtherPrebuilds(path.join('node_modules', 'node-pty', 'lib', 'index.js'), 'win32', 'x64'), false);
  assert.equal(skipOtherPrebuilds(path.join('node_modules', 'other', 'prebuilds', 'linux-x64'), 'win32', 'x64'), false);
});
