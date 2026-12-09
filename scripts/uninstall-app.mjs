// npm run uninstall-app: remove the installed copy and its two shortcuts.
// Your projects and settings (in %APPDATA%\BuildSpace) are NOT touched.
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { PRODUCT_NAME, installPaths, DATA_FOLDER_NAME } from '../src/main/app-identity.js';
import { installedAppRunning, electronPath } from './app-running.mjs';

if (process.platform === 'darwin') {
  (await import('./mac-app.mjs')).uninstallMac();
  process.exit(0);
}

const root = path.resolve(import.meta.dirname, '..');
const electronExe = electronPath();
const p = installPaths({ localAppData: process.env.LOCALAPPDATA, appData: process.env.APPDATA, desktop: '' });

if (installedAppRunning()) {
  console.error(`${PRODUCT_NAME} is open. Close it first, then run "npm run uninstall-app" again.`);
  process.exit(1);
}

// Shortcuts first (they're only removed if they point at our app).
execFileSync(electronExe, [path.join(root, 'scripts', 'shortcuts-electron.mjs'), 'remove'], { stdio: 'inherit' });

if (existsSync(p.exe)) {
  rmSync(p.programDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  console.log(`removed ${p.programDir}`);
} else if (existsSync(p.programDir)) {
  console.log(`left alone (doesn't look like our install): ${p.programDir}`);
} else {
  console.log(`${PRODUCT_NAME} was not installed.`);
}
console.log(`Your data in %APPDATA%\\${DATA_FOLDER_NAME} was kept. "npm run dev" still works.`);
