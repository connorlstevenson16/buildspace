// Read-only file browsing for the Files view.
// The page never hands us a folder: it names a project (or one of its agents) and a path inside it.
// main.js turns that into a root folder; this module only ever reads inside that root.
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const MAX_FILE_BYTES = 2 * 1024 * 1024; // bigger files show "too large to preview"
export const MAX_ENTRIES = 3000; // per folder
const HIDDEN = new Set(['.git', 'node_modules']);
const caseInsensitive = process.platform === 'win32';
const key = (p) => (caseInsensitive ? p.toLowerCase() : p);

// A relative path from the page → the real absolute path, or null if it isn't inside root.
// Follows links/junctions first, so one pointing outside the project can't be used to escape.
export async function resolveInside(root, rel = '') {
  if (typeof rel !== 'string' || rel.includes('\0')) return null;
  if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith('\\\\')) return null;
  let realRoot, real;
  try {
    realRoot = await fs.realpath(root);
    real = await fs.realpath(path.resolve(realRoot, rel));
  } catch {
    return null;
  }
  const r = key(realRoot), t = key(real);
  return t === r || t.startsWith(r.endsWith(path.sep) ? r : r + path.sep) ? real : null;
}

const toRel = (realRoot, abs) => path.relative(realRoot, abs).split(path.sep).join('/');

// Hidden from the tree: .git, node_modules, and agents' worktrees (each has its own entry in the
// "Viewing" picker, and they'd otherwise show up as a huge copy of the project inside itself).
function hidden(relDir, name) {
  if (HIDDEN.has(name)) return true;
  return key(relDir) === '.claude' && key(name) === 'worktrees';
}

export async function listDir(root, rel = '') {
  const dir = await resolveInside(root, rel);
  if (!dir) return { ok: false, error: 'That folder isn’t part of this project.' };
  const realRoot = await fs.realpath(root);
  const relDir = toRel(realRoot, dir);
  let dirents;
  try {
    dirents = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    return { ok: false, error: `Couldn’t open the folder: ${err.code ?? err.message}` };
  }
  const entries = [];
  for (const d of dirents) {
    if (hidden(relDir, d.name)) continue;
    let isDir = d.isDirectory();
    if (d.isSymbolicLink()) {
      // Only show links that stay inside the project.
      const target = await resolveInside(realRoot, toRel(realRoot, path.join(dir, d.name)));
      if (!target) continue;
      isDir = (await fs.stat(target).catch(() => null))?.isDirectory() ?? false;
    } else if (!isDir && !d.isFile()) {
      continue;
    }
    entries.push({ name: d.name, path: relDir ? `${relDir}/${d.name}` : d.name, dir: isDir });
  }
  entries.sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1) : a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })));
  const truncated = entries.length > MAX_ENTRIES;
  return { ok: true, path: relDir, entries: truncated ? entries.slice(0, MAX_ENTRIES) : entries, truncated };
}

// A file's text, or why it can't be shown.
export async function readFile(root, rel) {
  const file = await resolveInside(root, rel);
  if (!file) return { ok: false, error: 'That file isn’t part of this project (or it was deleted).' };
  let st;
  try {
    st = await fs.stat(file);
  } catch {
    return { ok: false, error: 'That file no longer exists.' };
  }
  if (!st.isFile()) return { ok: false, error: 'That’s not a file.' };
  const base = { ok: true, size: st.size, mtimeMs: st.mtimeMs };
  if (st.size > MAX_FILE_BYTES) return { ...base, kind: 'too-big' };
  const buf = await fs.readFile(file);
  if (isBinary(buf)) return { ...base, kind: 'binary' };
  return { ...base, kind: 'text', text: buf.toString('utf8').replace(/^﻿/, '') };
}

// Cheap check used to notice when an open file changes on disk.
export async function statFile(root, rel) {
  const file = await resolveInside(root, rel);
  if (!file) return null;
  const st = await fs.stat(file).catch(() => null);
  return st?.isFile() ? { size: st.size, mtimeMs: st.mtimeMs } : null;
}

// A NUL byte in the first 8 KB means it's not text (images, zips, executables…).
export function isBinary(buf) {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}
