// File browsing and editing for the Files view.
// The page never hands us a folder: it names a project (or one of its agents) and a path inside it.
// main.js turns that into a root folder; this module only ever reads and writes inside that root.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { caseInsensitiveFs } from './platform.js';

export const MAX_FILE_BYTES = 2 * 1024 * 1024; // bigger files show "too large to preview"
export const MAX_ENTRIES = 3000; // per folder
const HIDDEN = new Set(['.git', 'node_modules']);
const caseInsensitive = caseInsensitiveFs();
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
  if (HIDDEN.has(key(name))) return true;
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
  // editable: false for text in another encoding (it shows with odd characters, and saving it as
  // UTF-8 would damage it).
  return { ...base, kind: 'text', text: buf.toString('utf8').replace(/^﻿/, ''), editable: isUtf8(buf) };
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

export function isUtf8(buf) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const inGitFolder = (realRoot, file) => toRel(realRoot, file).split('/').some((part) => key(part) === '.git');

// Save new text over an existing text file (the Files view's editor). It never creates files.
// expected = the size and time the page last saw: if the file on disk no longer matches (an agent
// or another editor changed it), nothing is written and { conflict: true } comes back, unless
// force is set after the owner chose to overwrite.
// Refused: anything outside the root, anything inside a .git folder (hooks and config there can
// run programs), files that aren't UTF-8 text, and text over the size limit.
export async function writeFile(root, rel, text, expected = null, { force = false } = {}) {
  if (typeof text !== 'string') return { ok: false, error: 'Nothing to save.' };
  const file = await resolveInside(root, rel);
  if (!file) return { ok: false, error: 'That file isn’t part of this project (or it was deleted).' };
  const realRoot = await fs.realpath(root);
  if (inGitFolder(realRoot, file)) return { ok: false, error: 'Files inside .git can’t be edited here.' };
  let st, old;
  try {
    st = await fs.stat(file);
    if (!st.isFile()) return { ok: false, error: 'That’s not a file.' };
    if (st.size > MAX_FILE_BYTES) return { ok: false, error: 'This file is too large to edit here.' };
    old = await fs.readFile(file);
  } catch {
    return { ok: false, error: 'That file no longer exists.' };
  }
  if (isBinary(old) || !isUtf8(old)) return { ok: false, error: 'This file isn’t plain UTF-8 text, so it can’t be edited here.' };
  if (!force && (!expected || st.size !== expected.size || st.mtimeMs !== expected.mtimeMs)) {
    return { ok: false, conflict: true, error: 'This file changed on disk since you opened it.' };
  }
  const body = Buffer.from(text, 'utf8');
  // Keep the invisible byte-order mark if the file had one (the page never sees it).
  const data = old.subarray(0, 3).equals(BOM) ? Buffer.concat([BOM, body]) : body;
  if (data.length > MAX_FILE_BYTES) return { ok: false, error: 'That’s over the 2 MB limit for editing here.' };
  try {
    await fs.writeFile(file, data);
    const now = await fs.stat(file);
    return { ok: true, size: now.size, mtimeMs: now.mtimeMs };
  } catch (err) {
    const why = err.code === 'EPERM' || err.code === 'EACCES' ? 'the file is read-only or open in another program' : (err.code ?? err.message);
    return { ok: false, error: `Couldn’t save: ${why}.` };
  }
}
