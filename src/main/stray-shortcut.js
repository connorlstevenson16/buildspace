// Electron creates its own Start-menu shortcut, named after its exe ("Electron"), the first time an
// app shows a desktop alert. We can't rename the exe's built-in name (rewriting electron.exe gets it
// blocked by Smart App Control, see CLAUDE.md), so Windows search would list the app as "Electron".
// This removes that shortcut. Verified 2026-11-29 (Electron 45.5): it appears within seconds of an
// alert, even when our own shortcut has the same AppUserModelID and toast activator CLSID.
import fs from 'node:fs';
import path from 'node:path';

// A shortcut is a stray only if it opens this exact program, carries this app's ID, and isn't ours.
export function isStray(file, details, { exe, appId, keepName }) {
  if (!details) return false;
  if (path.basename(file).toLowerCase() === `${keepName}.lnk`.toLowerCase()) return false;
  return (
    String(details.target ?? '').toLowerCase() === String(exe).toLowerCase() &&
    details.appUserModelId === appId
  );
}

// readLink(file) → shortcut details ({ target, appUserModelId, … }) or throws.
export function removeStrayShortcuts({ dir, exe, appId, keepName, readLink, io = fs, log = () => {} }) {
  let names = [];
  try {
    names = io.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.lnk'));
  } catch {
    return [];
  }
  const removed = [];
  for (const name of names) {
    const file = path.join(dir, name);
    let details = null;
    try {
      details = readLink(file);
    } catch {
      continue; // unreadable: not ours to touch
    }
    if (!isStray(file, details, { exe, appId, keepName })) continue;
    try {
      io.unlinkSync(file);
      removed.push(file);
      log(`removed stray shortcut ${file}`);
    } catch (err) {
      log(`couldn't remove stray shortcut ${file}: ${err?.message ?? err}`);
    }
  }
  return removed;
}
