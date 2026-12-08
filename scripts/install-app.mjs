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
import { existsSync, rmSync, cpSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { PRODUCT_NAME, LEGACY, installPaths } from '../src/main/app-identity.js';
import { installedAppRunning, EXE_NAME, skipOtherPrebuilds, electronPath } from './app-running.mjs';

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
const appDir = path.join(stage, 'resources', 'app');
mkdirSync(appDir, { recursive: true });
cpSync(path.join(root, 'src'), path.join(appDir, 'src'), { recursive: true });
cpSync(path.join(root, 'assets'), path.join(appDir, 'assets'), { recursive: true });
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
delete pkg.devDependencies;
pkg.scripts = {};
writeFileSync(path.join(appDir, 'package.json'), JSON.stringify(pkg, null, 2));

// `npm run` provides the path to npm's own script, so npm can be run without a shell.
const npmLs = ['ls', '--omit=dev', '--all', '--parseable'];
const lsOut = process.env.npm_execpath
  ? execFileSync(process.execPath, [process.env.npm_execpath, ...npmLs], { cwd: root, encoding: 'utf8' })
  : execFileSync('npm.cmd', npmLs, { cwd: root, encoding: 'utf8', shell: true });
const runtimeDeps = lsOut
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter((l) => l && path.resolve(l) !== root);
for (const dep of runtimeDeps) {
  const rel = path.relative(root, dep);
  cpSync(dep, path.join(appDir, rel), {
    recursive: true,
    // node-pty ships builds for every platform; keep only this PC's (win32-x64, or win32-arm64 on ARM laptops).
    filter: (src) => !skipOtherPrebuilds(src),
  });
}
console.log(`  ${runtimeDeps.length} runtime libraries copied`);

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
