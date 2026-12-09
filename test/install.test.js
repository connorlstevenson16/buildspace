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

// ---- Mac install (pure parts only; the install itself has not been run on a Mac yet) ----
test('Mac: the app goes in your own Applications folder', async () => {
  const { macInstallPaths } = await import('../src/main/app-identity.js');
  const p = macInstallPaths('/Users/you');
  assert.equal(p.appBundle, '/Users/you/Applications/BuildSpace.app');
  assert.equal(p.plist, '/Users/you/Applications/BuildSpace.app/Contents/Info.plist');
  assert.equal(p.exe, '/Users/you/Applications/BuildSpace.app/Contents/MacOS/BuildSpace');
});

test('Mac: bundle from Electron’s path, plist changes, and only our own bundle is ever replaced', async () => {
  const { electronBundle, plistEdits, isOurBundle, appRunning } = await import('../scripts/mac-app.mjs');
  assert.equal(electronBundle('/src/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), '/src/node_modules/electron/dist/Electron.app');
  assert.throws(() => electronBundle('/usr/local/bin/electron'));
  const edits = Object.fromEntries(plistEdits());
  assert.equal(edits.CFBundleIdentifier, APP_ID);
  assert.equal(edits.CFBundleExecutable, 'BuildSpace', 'not "Electron": that name marks a developer copy');
  assert.equal(edits.CFBundleName, 'BuildSpace');
  assert.equal(edits.CFBundleIconFile, 'icon.icns');
  assert.equal(isOurBundle(`<key>CFBundleIdentifier</key>\n\t<string>${APP_ID}</string>`), true);
  assert.equal(isOurBundle('<key>CFBundleIdentifier</key>\n\t<string>com.github.Electron</string>'), false);
  assert.equal(isOurBundle(undefined), false);
  assert.equal(appRunning('BuildSpace', () => ''), true);
  assert.equal(appRunning('BuildSpace', () => { throw new Error('exit 1'); }), false);
});

test('Mac: keeps only this Mac’s terminal build and marks its helper runnable', async () => {
  const { ptyHelperPath, makePtyHelperRunnable } = await import('../scripts/app-files.mjs');
  const f = (...p) => path.join('node_modules', 'node-pty', 'prebuilds', ...p);
  assert.equal(skipOtherPrebuilds(f('darwin-arm64', 'spawn-helper'), 'darwin', 'arm64'), false);
  assert.equal(skipOtherPrebuilds(f('darwin-x64', 'pty.node'), 'darwin', 'arm64'), true);
  assert.equal(skipOtherPrebuilds(f('win32-x64', 'pty.node'), 'darwin', 'arm64'), true);
  assert.equal(ptyHelperPath('nm', 'darwin', 'arm64'), path.join('nm', 'node-pty', 'prebuilds', 'darwin-arm64', 'spawn-helper'));
  assert.equal(makePtyHelperRunnable('nm', { platform: 'win32' }), false, 'nothing to do on Windows');
  assert.equal(makePtyHelperRunnable(path.join(os.tmpdir(), 'no-such-folder'), { platform: 'darwin', arch: 'arm64' }), false);
});
