// Creates or removes the Start-menu and desktop shortcuts, using Electron's shell.writeShortcutLink
// (which can set the AppUserModelID Windows needs to label alerts). Run by install/uninstall-app:
//   electron scripts/shortcuts-electron.mjs create|remove
import { app, shell } from 'electron';
import { existsSync, unlinkSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { APP_ID, PRODUCT_NAME, TOAST_CLSID, LEGACY, installPaths } from '../src/main/app-identity.js';

const mode = process.argv.at(-1);

function targetOf(link) {
  try {
    return shell.readShortcutLink(link).target.toLowerCase();
  } catch {
    return ''; // unreadable: treated as not ours
  }
}

app.whenReady().then(() => {
  const where = { localAppData: process.env.LOCALAPPDATA, appData: app.getPath('appData'), desktop: app.getPath('desktop') }; // desktop follows OneDrive
  const p = installPaths(where);
  const old = installPaths(where, LEGACY.productName);
  const links = [p.startMenuLink, p.desktopLink];
  const ours = new Set([p.exe, old.exe].map((e) => e.toLowerCase())); // shortcuts pointing at these are ours
  // The exe is Electron's, unchanged (see install-app.mjs), so the icon comes from our .ico file.
  const icon = path.join(p.programDir, 'resources', 'app', 'assets', 'icon.ico');

  // Every shortcut in the Start menu folder and on the desktop that points at this app (any name).
  const allOurLinks = () =>
    [p.startMenuDir, path.dirname(p.desktopLink)]
      .flatMap((dir) => {
        try {
          return readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.lnk')).map((f) => path.join(dir, f));
        } catch {
          return [];
        }
      })
      .filter((link) => ours.has(targetOf(link)));

  if (mode === 'create') {
    // Stray shortcuts to this app under another name (the old "Project Buddy", or an "Electron" one
    // left by early dev runs) make Windows search show the wrong name, so they go.
    const keep = new Set(links.map((l) => l.toLowerCase()));
    for (const link of allOurLinks()) {
      if (keep.has(link.toLowerCase())) continue;
      unlinkSync(link);
      console.log(`removed old shortcut ${link}`);
    }
    for (const link of links) {
      const ok = shell.writeShortcutLink(link, existsSync(link) ? 'replace' : 'create', {
        target: p.exe,
        cwd: p.programDir,
        icon,
        iconIndex: 0,
        appUserModelId: APP_ID,
        toastActivatorClsid: TOAST_CLSID, // same as main.js, so alerts use this shortcut
        description: `${PRODUCT_NAME}: watch and steer your Claude Code agents`,
      });
      console.log(`${ok ? 'created' : 'FAILED '} ${link}`);
    }
  } else if (mode === 'remove') {
    // Only shortcuts that point at our app are deleted.
    for (const link of allOurLinks()) {
      unlinkSync(link);
      console.log(`removed ${link}`);
    }
  }
  app.quit();
});
