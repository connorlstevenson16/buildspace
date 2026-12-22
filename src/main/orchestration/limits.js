import path from 'node:path';
import { realpathSync } from 'node:fs';

// Folders and files that can make Git, an editor or an AI tool run something,
// or widen what it may do. An approved plan never covers these.
const CONTROL = ['.git', '.claude', '.codex', '.agents', '.gemini', '.antigravity', '.mcp.json', '.husky', '.githooks', '.vscode',
  '.idea', '.cursor', '.windsurf', '.continue', '.zed', '.devcontainer', '.envrc'];
export const controlFile = rel => rel.toLowerCase().split(/[\\/]/).some(part => CONTROL.includes(part) || part.endsWith('.code-workspace'));

// Work that touches its own exam, what gets installed, or what AI tools are
// told is never accepted automatically, however good the result looks.
const TESTS = /(^|\/)(tests?|__tests__|specs?)\/|[._-](test|spec)s?\.[^/]+$|(^|\/)test_[^/]+$/i;
const SETUP = new RegExp('(^|/)(' + [
  'makefile|justfile|taskfile\\.ya?ml|pytest\\.ini|tox\\.ini|noxfile\\.py|conftest\\.py|setup\\.(py|cfg)|pyproject\\.toml',
  '(jest|vitest|vite|playwright|karma|cypress|ava|babel)\\.[^/]*\\.?(json|[cm]?[jt]s)|\\.mocharc[^/]*|\\.nycrc[^/]*',
  '\\.npmrc|\\.yarnrc[^/]*|\\.pnpmfile\\.cjs|pnpm-workspace\\.yaml|package-lock\\.json|npm-shrinkwrap\\.json|yarn\\.lock|pnpm-lock\\.yaml|bun\\.lockb?',
  'requirements[^/]*\\.txt|poetry\\.lock|uv\\.lock|pipfile(\\.lock)?|cargo\\.(toml|lock)|go\\.(mod|sum)|gemfile(\\.lock)?|composer\\.(json|lock)|build\\.gradle(\\.kts)?|pom\\.xml',
  '\\.gitmodules|\\.lfsconfig|\\.gitlab-ci\\.yml|(agents|claude|gemini|copilot-instructions)\\.md|\\.(cursor|windsurf)rules',
].join('|') + ')$|^\\.github/workflows/', 'i');
export function needsUser(files, { named = () => false, packages = [] } = {}) {
  return files.filter(f => f.kind !== 'ignored' && ((f.kind === 'deleted' && TESTS.test(f.path)) || SETUP.test(f.path) ||
    named(f.path) || packages.includes(f.path))).map(f => f.path);
}

// Allowed, but always pointed out: existing tests that were rewritten.
export const changedTests = files => files.filter(f => f.kind === 'changed' && TESTS.test(f.path)).map(f => f.path);

// Does this file take part in the saved test commands by name, directly or
// through the package scripts they run?
export function namedByTests(commands, scripts = {}) {
  const texts = [...commands], seen = new Set();
  for (const text of texts) {
    for (const [, name] of text.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?([\w:.-]+)/g)) {
      const script = name === 't' ? 'test' : name;
      for (const key of [script, 'pre' + script, 'post' + script]) {
        if (typeof scripts?.[key] === 'string' && !seen.has(key)) { seen.add(key); texts.push(scripts[key]); }
      }
    }
  }
  const names = new Set(texts.flatMap(t => t.split(/[\s"'`;&|()<>=,]+/)).map(t => t.replaceAll('\\', '/').replace(/^(\.\/)+/, '').toLowerCase())
    .filter(t => /[^/*]\.[a-z0-9]{1,5}$/.test(t) && !t.startsWith('-') && !t.includes('*')));
  const ends = new Set([...names].map(n => n.split('/').at(-1)));
  return file => names.has(file.toLowerCase()) || ends.has(file.toLowerCase().split('/').at(-1));
}

// The parts of a package.json that decide what is installed and run.
const HARMLESS = ['name', 'version', 'description', 'keywords', 'author', 'contributors', 'license', 'homepage', 'repository', 'bugs', 'funding', 'private',
  'main', 'module', 'browser', 'types', 'typings', 'exports', 'files', 'bin', 'sideEffects'];
export function packageRules(text) {
  try { return JSON.stringify(Object.entries(JSON.parse(text)).filter(([key]) => !HARMLESS.includes(key))); } catch { return null; }
}

// Ignored files worth telling anyone about: not the caches tools leave behind.
const CACHE = /(^|\/)(node_modules|__pycache__|\.[a-z_]*cache|\.next|\.turbo|\.gradle|\.?venv|coverage|target)\//i;
export const worthTelling = file => !CACHE.test(file);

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
