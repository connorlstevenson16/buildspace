// Is the installed BuildSpace (or the old Project Buddy) running? (Parsing is separate so it can be tested.)
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PRODUCT_NAME, LEGACY } from '../src/main/app-identity.js';

export const EXE_NAME = `${PRODUCT_NAME}.exe`;

// Electron's program (electron.exe). The electron package downloads it on first use.
export function electronPath() {
  const exe = createRequire(import.meta.url)('electron');
  if (typeof exe !== 'string' || !existsSync(exe)) throw new Error('Electron is missing. Run "npm install" first.');
  return exe;
}

// node-pty ships a prebuilt binary per platform (win32-x64, win32-arm64, darwin-…). The install
// copies only this PC's one: true = leave this file out.
export function skipOtherPrebuilds(file, platform = process.platform, arch = process.arch) {
  const parts = file.split(/[\\/]/);
  const i = parts.findIndex((p, n) => p === 'prebuilds' && parts[n - 1] === 'node-pty');
  return i >= 0 && parts[i + 1] !== undefined && parts[i + 1] !== `${platform}-${arch}`;
}
export const LEGACY_EXE_NAME = `${LEGACY.productName}.exe`;

// `tasklist /FO CSV /NH` lines look like: "BuildSpace.exe","1234","Console","1","120,000 K"
export function isRunningIn(tasklistCsv, exeName = EXE_NAME) {
  return String(tasklistCsv ?? '')
    .split(/\r?\n/)
    .some((line) => line.trim().toLowerCase().startsWith(`"${exeName.toLowerCase()}"`));
}

export function installedAppRunning() {
  return [EXE_NAME, LEGACY_EXE_NAME].some((exe) => {
    const out = execFileSync('tasklist', ['/FO', 'CSV', '/NH', '/FI', `IMAGENAME eq ${exe}`], { encoding: 'utf8', windowsHide: true });
    return isRunningIn(out, exe);
  });
}
