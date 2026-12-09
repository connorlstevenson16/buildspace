// npm run install-app: install BuildSpace for you only (no admin rights). Re-run any time to
// update the installed copy after code changes. Your data (%APPDATA%\BuildSpace) is never touched.
// It also removes an old "Project Buddy" install (the app's former name); the app moves its data.
//
// Why no packaging tool: Windows Smart App Control blocks unsigned programs it hasn't seen before.
// Electron's own electron.exe is allowed because it is widely used, but packaging tools rewrite it
// (to embed an icon/name), which makes it unknown and blocked. So we copy Electron's runtime
// UNCHANGED, rename the exe (renaming doesn't change the file), put the app in resources\app (which
// Electron loads automatically), and attach the icon via the shortcuts instead.
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, cpSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { PRODUCT_NAME, LEGACY, installPaths } from '../src/main/app-identity.js';
import { installedAppRunning, EXE_NAME, electronPath } from './app-running.mjs';
import { stageAppFiles } from './app-files.mjs';

// On a Mac the app is a .app bundle in ~/Applications: a different set of steps (scripts/mac-app.mjs).
if (process.platform === 'darwin') {
  (await import('./mac-app.mjs')).installMac();
  process.exit(0);
}

const root = path.resolve(import.meta.dirname, '..');
// Asking the electron package for its path downloads the program first if needed: since Electron 45,
// `npm install` no longer does that itself, so on a fresh copy dist\ doesn't exist yet.
const electronExe = electronPath();
const electronDist = path.dirname(electronExe);
const p = installPaths({ localAppData: process.env.LOCALAPPDATA, appData: process.env.APPDATA, desktop: '' });
const old = installPaths({ localAppData: process.env.LOCALAPPDATA, appData: process.env.APPDATA, desktop: '' }, LEGACY.productName);

const step = (msg) => console.log(`\n▸ ${msg}`);

if (installedAppRunning()) {
  console.error(`\n${PRODUCT_NAME} (or the old Project Buddy) is open. Close it first, then run "npm run install-app" again.`);
  process.exit(1);
}

step('Drawing the icon');
if (!existsSync(path.join(root, 'assets', 'icon.ico'))) {
  execFileSync(electronExe, [path.join(root, 'scripts', 'make-icon.cjs')], { stdio: 'inherit' });
} else {
  console.log('  (already drawn: assets/icon.ico)');
}

step('Preparing the app files');
const stage = path.join(root, 'dist', 'stage');
rmSync(path.join(root, 'dist'), { recursive: true, force: true });
// Electron runtime, byte-for-byte.
cpSync(electronDist, stage, { recursive: true });
rmSync(path.join(stage, 'resources', 'default_app.asar'), { force: true });
renameSync(path.join(stage, 'electron.exe'), path.join(stage, EXE_NAME));

// The app itself: source, icon, package.json, and only the libraries it needs at runtime.
const libraries = stageAppFiles(root, path.join(stage, 'resources', 'app'));
console.log(`  ${libraries} runtime libraries copied`);

step(`Installing to ${p.programDir}`);
if (existsSync(p.programDir)) {
  // Only ever replace a folder that is our own previous install.
  if (!existsSync(p.exe)) {
    console.error(`  ${p.programDir} exists but isn't a ${PRODUCT_NAME} install. Not touching it.`);
    process.exit(1);
  }
  rmSync(p.programDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
mkdirSync(path.dirname(p.programDir), { recursive: true });
cpSync(stage, p.programDir, { recursive: true });
rmSync(path.join(root, 'dist'), { recursive: true, force: true });
console.log(`  ${EXE_NAME} installed`);

// The app used to be called Project Buddy: remove that install (only if it really is ours).
if (existsSync(old.exe)) {
  step(`Removing the old ${LEGACY.productName} install`);
  rmSync(old.programDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  console.log(`  removed ${old.programDir}`);
}

step('Creating Start menu and desktop shortcuts');
// Also removes stray shortcuts to this app under other names (the old "Project Buddy", a leftover "Electron").
execFileSync(electronExe, [path.join(root, 'scripts', 'shortcuts-electron.mjs'), 'create'], { stdio: 'inherit' });

console.log(`\n✓ Done. Open "${PRODUCT_NAME}" from the Start menu or your desktop.`);
console.log('  To update after changes: close the app, then run "npm run install-app" again.');
