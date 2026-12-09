// The app's own files, as they go inside an installed copy (Windows: resources\app; Mac:
// BuildSpace.app/Contents/Resources/app). Shared by both installers.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import path from 'node:path';
import { skipOtherPrebuilds } from './app-running.mjs';

// Copies source, icon, package.json and only the libraries needed at runtime into appDir.
// → how many libraries were copied.
export function stageAppFiles(root, appDir, { platform = process.platform, arch = process.arch } = {}) {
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
    : execFileSync(platform === 'win32' ? 'npm.cmd' : 'npm', npmLs, { cwd: root, encoding: 'utf8', shell: platform === 'win32' });
  const runtimeDeps = lsOut
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && path.resolve(l) !== root);
  for (const dep of runtimeDeps) {
    cpSync(dep, path.join(appDir, path.relative(root, dep)), {
      recursive: true,
      // node-pty ships builds for every platform; keep only this computer's (e.g. win32-x64, darwin-arm64).
      filter: (src) => !skipOtherPrebuilds(src, platform, arch),
    });
  }
  makePtyHelperRunnable(path.join(appDir, 'node_modules'), { platform, arch });
  return runtimeDeps.length;
}

// Mac only: node-pty starts every terminal through a small helper program, and npm doesn't always
// keep that file's "may be run" mark (terminals then fail with "posix_spawnp failed").
export function ptyHelperPath(nodeModules, platform = process.platform, arch = process.arch) {
  return path.join(nodeModules, 'node-pty', 'prebuilds', `${platform}-${arch}`, 'spawn-helper');
}
export function makePtyHelperRunnable(nodeModules, { platform = process.platform, arch = process.arch } = {}) {
  if (platform === 'win32') return false;
  const helper = ptyHelperPath(nodeModules, platform, arch);
  if (!existsSync(helper)) return false;
  chmodSync(helper, 0o755);
  return true;
}
