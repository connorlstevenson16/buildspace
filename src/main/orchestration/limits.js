import path from 'node:path';
import { realpathSync } from 'node:fs';

// Folders and files that can make Git, an editor or an AI tool run something,
// or widen what it may do. An approved plan never covers these.
export const CONTROL = ['.git', '.claude', '.codex', '.agents', '.gemini', '.antigravity', '.mcp.json', '.husky', '.githooks', '.vscode'];
export const controlFile = rel => rel.split(/[\\/]/).some(part => CONTROL.includes(part.toLowerCase()));

// Changes to how tests run, or tests that were deleted. Work that touches its
// own exam is never accepted automatically, however good the result looks.
const TESTS = /(^|\/)(tests?|__tests__|specs?)\/|[._-](test|spec)s?\.[^/]+$|(^|\/)test_[^/]+$/i;
const SETUP = /(^|\/)(makefile|pytest\.ini|tox\.ini|conftest\.py|(jest|vitest|playwright|karma|cypress|ava)[^/]*\.(json|[cm]?[jt]s)|\.mocharc[^/]*)$/i;
export function testChanges(files, scriptsChanged) {
  return files.filter(f => (f.kind === 'deleted' && TESTS.test(f.path)) || (f.kind !== 'added' && SETUP.test(f.path)) ||
    scriptsChanged.includes(f.path)).map(f => f.path);
}

// Resolves links on whatever part of the path already exists.
export function insideRoot(root, file) {
  let current = path.resolve(root, file), rest = '';
  while (true) {
    try {
      const rel = path.relative(realpathSync.native(root), path.join(realpathSync.native(current), rest));
      return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
    } catch (err) {
      const parent = path.dirname(current);
      if (err.code !== 'ENOENT' || parent === current) return false;
      rest = path.join(path.basename(current), rest);
      current = parent;
    }
  }
}

// An edit the approved plan covers: every path is known and inside the agent's
// own workspace. Names Windows treats specially are left for the user.
export function ownEdit({ action, paths, canAccept }, root) {
  return canAccept === true && ['edit', 'delete', 'move'].includes(action) && Array.isArray(paths) && paths.length > 0 &&
    paths.every(file => {
      const rel = path.relative(path.resolve(root), path.resolve(root, file));
      return !/[:\0]|~\d|[. ]([\\/]|$)/.test(rel) && !controlFile(rel) && insideRoot(root, file);
    });
}
