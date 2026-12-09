// Who the app is, to Windows, and where its data lives. Shared by main.js and the install scripts.
import path from 'node:path';
import fs from 'node:fs';

// Windows "AppUserModelID": ties the window, the Start-menu shortcut and desktop alerts together,
// so alerts show "BuildSpace" and its icon instead of "Electron".
export const APP_ID = 'com.personal.buildspace';
export const PRODUCT_NAME = 'BuildSpace';

// Fixed "toast activator" ID for desktop alerts, also stamped on our shortcuts. Without a fixed one,
// Electron makes a random ID each run and, finding no shortcut with it, creates its own Start-menu
// shortcut named "Electron" (which then shows up in Windows search instead of BuildSpace).
export const TOAST_CLSID = '{C36AE934-9FC1-4A7E-893E-D57EF3DEDED2}';

// %APPDATA%\BuildSpace. Pinned explicitly so the dev copy (npm start) and the installed copy share it.
export const DATA_FOLDER_NAME = 'BuildSpace';

// The app was called "Project Buddy" until 2026-11-29. Used only to move data and clean up the old install.
export const LEGACY = { productName: 'Project Buddy', dataFolderName: 'project-buddy' };

export function dataFolder(appDataDir, override) {
  return override ? path.resolve(override) : path.join(appDataDir, DATA_FOLDER_NAME);
}

// One-time move of the old Project Buddy data folder to the new name, so saved projects carry over.
// Keyed on the database file, not the folder: Electron may create an empty BuildSpace folder (crash
// reports, caches) before this runs. Moves the folder when the new one doesn't exist yet; otherwise
// copies the old files in without overwriting anything (the old folder is then left in place).
// Returns what happened, for the log.
export const DB_FILE = 'buddy.db';
export function migrateLegacyData(appDataDir, io = fs) {
  const from = path.join(appDataDir, LEGACY.dataFolderName);
  const to = dataFolder(appDataDir);
  if (!io.existsSync(path.join(from, DB_FILE)) || io.existsSync(path.join(to, DB_FILE))) return 'none';
  if (!io.existsSync(to)) {
    try {
      io.renameSync(from, to);
      return 'moved';
    } catch {
      /* something has a file open: fall back to copying */
    }
  }
  io.cpSync(from, to, { recursive: true, force: false, errorOnExist: false });
  return 'copied';
}

// Where the installed copy and its shortcuts go (per-user, no admin rights needed).
export function installPaths({ localAppData, appData, desktop }, name = PRODUCT_NAME) {
  return {
    programDir: path.join(localAppData, 'Programs', name),
    exe: path.join(localAppData, 'Programs', name, `${name}.exe`),
    startMenuDir: path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    startMenuLink: path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${name}.lnk`),
    desktopLink: path.join(desktop, `${name}.lnk`),
  };
}

// The same on a Mac: one app bundle in your own Applications folder (Spotlight and Launchpad show
// it; no admin rights needed, unlike /Applications). Always "/" paths, so this is testable anywhere.
export function macInstallPaths(home, name = PRODUCT_NAME) {
  const appBundle = path.posix.join(home, 'Applications', `${name}.app`);
  return {
    appBundle,
    plist: path.posix.join(appBundle, 'Contents', 'Info.plist'),
    exe: path.posix.join(appBundle, 'Contents', 'MacOS', name),
    resources: path.posix.join(appBundle, 'Contents', 'Resources'),
  };
}
