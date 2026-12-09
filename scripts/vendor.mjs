// Copies the terminal widget's and the code viewer's files next to the page so they can load under
// its strict Content-Security-Policy (only files from the app itself). Runs before `npm start` / `npm run dev`.
import { mkdirSync, copyFileSync, cpSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { makePtyHelperRunnable } from './app-files.mjs';

const root = path.resolve(import.meta.dirname, '..');
makePtyHelperRunnable(path.join(root, 'node_modules')); // Mac only; see app-files.mjs
const out = path.join(root, 'src', 'renderer', 'vendor');
mkdirSync(out, { recursive: true });
for (const [from, to] of [
  ['node_modules/@xterm/xterm/lib/xterm.mjs', 'xterm.mjs'],
  ['node_modules/@xterm/xterm/css/xterm.css', 'xterm.css'],
  ['node_modules/@xterm/addon-fit/lib/addon-fit.mjs', 'addon-fit.mjs'],
]) {
  copyFileSync(path.join(root, from), path.join(out, to));
}

// Monaco (VS Code's editor), for the Files view. Its ready-made "min" build loads without a bundler.
// Copied only when the installed version changes: it's ~18 MB. The language workers are left out:
// the page runs without workers (the CSP blocks how Monaco starts them), so they'd never load.
const monacoPkg = path.join(root, 'node_modules', 'monaco-editor', 'package.json');
const monacoOut = path.join(out, 'monaco');
const stamp = path.join(monacoOut, 'VERSION');
const version = JSON.parse(readFileSync(monacoPkg, 'utf8')).version;
if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== version) {
  rmSync(monacoOut, { recursive: true, force: true });
  cpSync(path.join(root, 'node_modules', 'monaco-editor', 'min', 'vs'), path.join(monacoOut, 'vs'), {
    recursive: true,
    filter: (src) => !/[\\/]assets[\\/](ts|css|html|json)\.worker-[^\\/]*\.js$/.test(src),
  });
  writeFileSync(stamp, version);
}
