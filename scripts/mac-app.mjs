// npm run install-app / uninstall-app on a Mac. Installs BuildSpace.app for you only, into
// ~/Applications (no admin rights). Your data (~/Library/Application Support/BuildSpace) is never touched.
//
// Why no packaging tool, and no paid Apple developer account: macOS only stops apps that were
// downloaded with a browser and aren't signed by a known developer. This builds the app on your own
// Mac from Electron's official copy, so there is nothing downloaded to stop. Changing a signed app
// (renaming it, adding our files) breaks Electron's signature, and Apple-chip Macs refuse to start a
// program with a broken one, so the finished app is signed again "ad hoc" (codesign's "-" identity:
// free, built into macOS, valid on this Mac only).
//
// NOT YET RUN ON A REAL MAC: written on Windows. See STATUS.md.
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, mkdirSync, readFileSync, renameSync, copyFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_ID, PRODUCT_NAME, DATA_FOLDER_NAME, macInstallPaths } from '../src/main/app-identity.js';
import { electronPath } from './app-running.mjs';
import { stageAppFiles } from './app-files.mjs';

const root = path.resolve(import.meta.dirname, '..');
export const ICON_FILE = 'icon.icns';

// .../Electron.app/Contents/MacOS/Electron → .../Electron.app
export function electronBundle(electronExe) {
  const bundle = path.posix.dirname(path.posix.dirname(path.posix.dirname(electronExe)));
  if (!bundle.endsWith('.app')) throw new Error(`Electron isn't where it was expected: ${electronExe}`);
  return bundle;
}

// What changes in the app's Info.plist. The program inside must not be called "Electron": that name
// is how the app tells an installed copy from a developer's one (developer switches are off in the
// installed app). Electron's helper programs keep their own names; Electron looks for those first.
export function plistEdits(name = PRODUCT_NAME, appId = APP_ID) {
  return [
    ['CFBundleName', name],
    ['CFBundleDisplayName', name],
    ['CFBundleExecutable', name],
    ['CFBundleIdentifier', appId],
    ['CFBundleIconFile', ICON_FILE],
  ];
}

// Only ever replace or remove an app that is our own earlier install.
export function isOurBundle(plistText, appId = APP_ID) {
  return String(plistText ?? '').includes(`<string>${appId}</string>`);
}
function ours(plistFile) {
  try {
    return isOurBundle(readFileSync(plistFile, 'utf8'));
  } catch {
    return false;
  }
}

// pgrep exits 0 when a program with exactly this name is running, 1 when not.
export function appRunning(name = PRODUCT_NAME, run = execFileSync) {
  try {
    run('pgrep', ['-x', name], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const step = (msg) => console.log(`\n▸ ${msg}`);
const sh = (file, args) => execFileSync(file, args, { stdio: 'inherit' });

export function installMac() {
  const bundle = electronBundle(electronPath());
  const p = macInstallPaths(os.homedir());

  if (appRunning()) {
    console.error(`\n${PRODUCT_NAME} is open. Quit it first (Cmd+Q), then run "npm run install-app" again.`);
    process.exit(1);
  }
  if (existsSync(p.appBundle) && !ours(p.plist)) {
    console.error(`\n${p.appBundle} exists but isn't a ${PRODUCT_NAME} install. Not touching it.`);
    process.exit(1);
  }
  const icon = path.join(root, 'assets', ICON_FILE);
  if (!existsSync(icon)) {
    console.error(`\n${icon} is missing. Run "npm run make-icon" first.`);
    process.exit(1);
  }

  step('Preparing the app files');
  const stage = path.join(root, 'dist', 'stage', `${PRODUCT_NAME}.app`);
  const contents = path.join(stage, 'Contents');
  rmSync(path.join(root, 'dist'), { recursive: true, force: true });
  mkdirSync(path.dirname(stage), { recursive: true });
  // ditto is macOS's own copier for app bundles: it keeps the links inside them intact.
  sh('ditto', [bundle, stage]);
  rmSync(path.join(contents, 'Resources', 'default_app.asar'), { force: true });
  renameSync(path.join(contents, 'MacOS', 'Electron'), path.join(contents, 'MacOS', PRODUCT_NAME));
  copyFileSync(icon, path.join(contents, 'Resources', ICON_FILE));
  for (const [key, value] of plistEdits()) {
    sh('plutil', ['-replace', key, '-string', value, path.join(contents, 'Info.plist')]);
  }
  const libraries = stageAppFiles(root, path.join(contents, 'Resources', 'app'));
  console.log(`  ${libraries} runtime libraries copied`);

  step('Signing it for this Mac');
  sh('codesign', ['--force', '--deep', '--sign', '-', stage]);
  sh('codesign', ['--verify', '--deep', '--strict', stage]);

  step(`Installing to ${p.appBundle}`);
  rmSync(p.appBundle, { recursive: true, force: true });
  mkdirSync(path.dirname(p.appBundle), { recursive: true });
  sh('ditto', [stage, p.appBundle]);
  rmSync(path.join(root, 'dist'), { recursive: true, force: true });

  console.log(`\n✓ Done. Open "${PRODUCT_NAME}" from Spotlight (Cmd+Space) or Launchpad.`);
  console.log('  To keep it in the Dock: open it, right-click its Dock icon, Options, Keep in Dock.');
  console.log('  To update after changes: quit the app, then run "npm run install-app" again.');
}

export function uninstallMac() {
  const p = macInstallPaths(os.homedir());
  if (appRunning()) {
    console.error(`${PRODUCT_NAME} is open. Quit it first (Cmd+Q), then run "npm run uninstall-app" again.`);
    process.exit(1);
  }
  if (!existsSync(p.appBundle)) console.log(`${PRODUCT_NAME} was not installed.`);
  else if (!ours(p.plist)) console.log(`left alone (doesn't look like our install): ${p.appBundle}`);
  else {
    rmSync(p.appBundle, { recursive: true, force: true });
    console.log(`removed ${p.appBundle}`);
  }
  console.log(`Your data in ~/Library/Application Support/${DATA_FOLDER_NAME} was kept. "npm start" still works.`);
}
