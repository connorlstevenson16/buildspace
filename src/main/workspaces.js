// BuildSpace-created worktrees have their own ownership checks. Never use the
// Claude leftover-folder cleanup path for them, even after a partial failure.
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs, lstatSync, statSync, readFileSync, createReadStream } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { addToGitignore, git, gitOk, gitStream, looksSecret, removeFolder, reviewTree, commitReviewed, untrackedFiles } from './git.js';
import { ignoreLines, setAside } from './bulk.js';
import { readFile } from './files.js';
import { otherAgentIn } from './finish.js';
import { workspaceFor } from './state.js';

import { caseInsensitiveFs } from './platform.js';

// Only allow a case variation if both names really identify the same entry.
// This also handles case-sensitive directories on otherwise insensitive hosts.
function sameLocation(a, b) {
  const left = path.resolve(a);
  const right = path.resolve(b);
  if (left === right) return true;
  if (!caseInsensitiveFs() || left.toLowerCase() !== right.toLowerCase()) return false;
  try {
    const x = statSync(left, { bigint: true });
    const y = statSync(right, { bigint: true });
    return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev;
  } catch { return false; }
}

export const run = (dir, args, options) => gitOk(dir, args, 'Workspace Git operation', options);
const ref = async dir => (await run(dir, ['symbolic-ref', '--short', 'HEAD'])).trim();
export const head = async dir => (await run(dir, ['rev-parse', '--verify', 'HEAD'])).trim();
const location = (project, id) => path.join(path.dirname(project.path), 'buildspace-' + id);
const branchFor = id => 'buildspace/' + id;
// Making or merging a copy of a large project takes a while. Stopping Git halfway only leaves a mess.
const LONG = 600_000;
export const ownLocation = (project, w) => /^[a-f0-9]{16}$/.test(w.id) && sameLocation(w.root, location(project, w.id)) && w.branch === branchFor(w.id);
const diffArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];

// `start` and `team` come only from BuildSpace's own team code.
export async function createWorkspace(db, project, input, { start: from = null, team = null, ai = false } = {}) {
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name || name.length > 60 || /[\x00-\x1f\x7f]/.test(name)) throw new Error('Enter a workspace name of 1 to 60 characters.');
  if (project.workspaces.some(w => w.name.toLowerCase() === name.toLowerCase())) throw new Error('That workspace name is already in use.');
  const top = (await run(project.path, ['rev-parse', '--show-toplevel'])).trim();
  if (!sameLocation(project.path, top) || path.dirname(project.path) === project.path) {
    throw new Error('Open the project at its Git root, with room for a sibling directory.');
  }
  const base = await ref(project.path);
  const start = from ?? (await run(project.path, ['rev-parse', '--verify', 'refs/heads/' + base])).trim();
  const id = randomUUID().replaceAll('-', '').slice(0, 16);
  const w = { id, root: location(project, id), name, branch: branchFor(id), base, ...(ai && { ai }) };
  // Reserve the unique name before Git writes anything. An interrupted add
  // leaves a note of how far it got (see mend.js), so it is never taken for work.
  db.saveWorkspace(project.path, w, { at: 'creating', tip: start });
  team?.(id);
  try {
    await run(project.path, ['worktree', 'add', '-b', w.branch, w.root, start], { hooks: !team && !ai, timeout: LONG });
  } catch (err) {
    if (!workspacePresent(project, w)) {
      await git(project.path, ['update-ref', '-d', 'refs/heads/' + w.branch, start]);
      db.forgetWorkspace(project.path, id);
    }
    throw err;
  }
  db.noteWorkspace(project.path, id, null);
  return w;
}

// Cheap local guard for the Files panel. Never follow a replaced root or .git link.
export function workspacePresent(project, w) {
  if (!w || !ownLocation(project, w)) return false;
  try {
    const marker = path.join(w.root, '.git');
    if (!lstatSync(w.root).isDirectory() || !lstatSync(marker).isFile() || lstatSync(marker).size > 8192) return false;
    const gitdir = readFileSync(marker, 'utf8').trim();
    if (!gitdir.startsWith('gitdir: ')) return false;
    const metadata = path.resolve(w.root, gitdir.slice(8));
    if (path.basename(metadata) !== 'buildspace-' + w.id || path.basename(path.dirname(metadata)) !== 'worktrees') return false;
    const backlink = path.join(metadata, 'gitdir');
    const stat = lstatSync(backlink);
    return stat.isFile() && stat.size < 8192 && sameLocation(marker, path.resolve(metadata, readFileSync(backlink, 'utf8').trim()));
  } catch { return false; }
}

export async function verifyWorkspace(project, w) {
  if (!workspacePresent(project, w)) throw new Error('Workspace missing or replaced. No files were removed.');
  const ask = async (dir, ...args) => (await run(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir', ...args])).trim().split(/\r?\n/);
  // An ordinary repository keeps its Git folder right inside. Only ask Git when it doesn't.
  const inside = path.join(project.path, '.git');
  const ordinary = await fs.lstat(inside).then(s => s.isDirectory(), () => false);
  const [list, [ours], [theirs, top, branch]] = await Promise.all([run(project.path, ['worktree', 'list', '--porcelain', '-z']),
    ordinary ? [inside] : ask(project.path), ask(w.root, '--show-toplevel', '--symbolic-full-name', 'HEAD')]);
  const registered = list.split('\0\0').some(row => {
    const fields = row.split('\0');
    return fields[0].startsWith('worktree ') && sameLocation(fields[0].slice(9), w.root)
      && fields.includes('branch refs/heads/' + w.branch);
  });
  if (!registered || branch !== 'refs/heads/' + w.branch || !sameLocation(await fs.realpath(ours), await fs.realpath(theirs)) || !sameLocation(top, w.root)) {
    throw new Error('The workspace registration or branch changed. Check it in Git first.');
  }
}

export async function status(dir) {
  const out = await run(dir, ['status', '--porcelain=v1', '-z', '--no-renames', '-uall']);
  return out.split('\0').filter(Boolean).map(line => {
    const code = line.slice(0, 2);
    const kind = code === '??' ? 'new' : code.includes('D') ? 'deleted' : code.includes('A') ? 'added' : 'changed';
    return { path: line.slice(3), code, kind };
  });
}

export async function workspaceChanges(project, w) {
  if (!workspacePresent(project, w)) throw new Error('Workspace missing or replaced.');
  const files = new Map();
  const names = await run(w.root, [...diffArgs, '--name-status', '-z', 'refs/heads/' + w.base + '...HEAD']);
  const parts = names.split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const kind = ({ A: 'added', D: 'deleted' })[parts[i]] ?? 'changed';
    files.set(parts[i + 1], { path: parts[i + 1], kind });
  }
  const uncommitted = await status(w.root);
  for (const f of uncommitted) files.set(f.path, f);
  return { files: [...files.values()], uncommitted };
}

// Folders full of new files that Git isn't told to ignore. Merging would add all of them.
export async function bulkIn(project, w) {
  await verifyWorkspace(project, w);
  const files = await untrackedFiles(w.root), { aside } = setAside(files);
  return { total: files.length, folders: aside, ignore: ignoreLines(aside) };
}
export async function ignoreBulk(project, w) {
  const { ignore } = await bulkIn(project, w);
  if (!ignore.length) throw new Error('There is nothing to ignore anymore. Review it again.');
  const file = await fs.lstat(path.join(w.root, '.gitignore')).catch(() => null);
  if (file && !file.isFile()) throw new Error('This copy’s .gitignore isn’t an ordinary file, so BuildSpace won’t change it.');
  return addToGitignore(w.root, ignore);
}

export async function reviewWorkspace(project, w) {
  if (w.step) throw new Error('This copy isn’t whole. Review it from the sidebar first.');
  await verifyWorkspace(project, w);
  const { files, uncommitted } = await workspaceChanges(project, w);
  const base = await ref(project.path);
  const baseHash = await head(project.path);
  const tip = await head(w.root);
  const ignored = (await run(w.root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])).split('\0').filter(Boolean);
  const fork = (await run(w.root, ['merge-base', 'refs/heads/' + w.base, 'HEAD'])).trim();
  const hash = createHash('sha256').update(JSON.stringify([base, baseHash, tip, files, ignored]));
  const sensitive = files.some(f => looksSecret(f.path));
  // Every byte counts for the version, but only the start is shown: an agent may have committed a huge file.
  let preview = '';
  const start = new StringDecoder('utf8');
  await gitStream(w.root, [...diffArgs, '--full-index', fork, '--'], 'Reading the changes', piece => {
    hash.update(piece);
    if (!sensitive && preview.length < 64000) preview += start.write(piece);
  });
  preview = preview.slice(0, 64000);
  await gitStream(w.root, [...diffArgs, '--full-index', '--cached', 'HEAD', '--'], 'Reading the changes', piece => { hash.update(piece); });
  for (const f of uncommitted.filter(f => f.kind === 'new')) {
    const file = path.join(w.root, f.path);
    const stat = await fs.lstat(file);
    hash.update(JSON.stringify([f.path, stat.size, stat.mtimeMs, stat.mode]));
    if (!stat.isFile()) continue;
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    if (sensitive || preview.length >= 64000) continue;
    const data = await readFile(w.root, f.path);
    preview += '\nNew file ' + f.path + '\n' + (data.kind === 'text' ? data.text : '(No text preview)');
  }
  const nested = uncommitted.some(f => f.path.endsWith('/'));
  const partial = uncommitted.some(f => f.code !== '??' && !f.code.includes(' '));
  const blocked = w.team && await heldAt(w) ? 'The team is still testing this workspace. Try again when its tests are done.'
    : base !== w.base ? 'Switch the project back to ' + w.base + ' before merging.'
    : sensitive ? 'A filename looks sensitive. Resolve it in Git before merging.'
    : nested ? 'Move nested repositories outside this workspace before merging.'
    : partial ? 'Resolve partially staged or conflicting edits in the workspace first.'
    : (await status(project.path)).length ? 'Commit or stash changes in the project folder before merging.' : null;
  const tree = !blocked && uncommitted.length ? await reviewTree(w.root, tip) : null;
  hash.update(JSON.stringify(tree));
  return { tree, files, uncommitted, ignored, base: w.base, tip, baseHash, blocked, preview: preview.slice(0, 64000),
    version: hash.digest('hex') };
}

const lockOf = async dir => path.join((await run(dir, ['rev-parse', '--absolute-git-dir'])).trim(), 'index.lock');
// Git leaves this file behind when it is cut off, and then refuses to do anything.
// Only call this for a folder nothing is open in.
export async function dropOldLock(dir) {
  const lock = await lockOf(dir), info = await fs.stat(lock).catch(() => null);
  if (!info) return;
  if (Date.now() - info.mtimeMs < 120_000) throw new Error('Git is still busy in ' + dir + ', or was just cut off there. Try again in two minutes.');
  await fs.rm(lock, { force: true });
}
async function ensureIdle(dir, copy) {
  if (copy) await dropOldLock(dir);
  const gitdir = (await run(dir, ['rev-parse', '--absolute-git-dir'])).trim();
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'index.lock']) {
    try { await fs.stat(path.join(gitdir, marker)); }
    catch (err) { if (err.code === 'ENOENT') continue; throw err; }
    if (marker === 'index.lock') throw new Error('Git is busy in your project folder, or was cut off there. Try again in a minute. If no Git command is running, delete this file: ' + path.join(gitdir, marker));
    const what = marker.startsWith('rebase') ? 'rebase' : marker === 'MERGE_HEAD' ? 'merge' : marker === 'REVERT_HEAD' ? 'revert' : 'cherry-pick';
    throw new Error(copy ? 'A ' + what + ' in this copy isn’t finished. Open its agent and ask it to finish and commit it.' : 'A ' + what + ' in your project folder isn’t finished. Finish or cancel it there first.');
  }
}

export function workspaceBusy(project, w, tabs, sessions, unsaved) {
  if (unsaved) return 'Save or discard your editor changes before finishing a workspace.';
  if (tabs.some(t => workspaceFor(t.cwd, project)?.id === w.id)) return 'Close terminals in this workspace first.';
  if (otherAgentIn(sessions, {}, w.root)) return 'A session is still active in this workspace. Finish it first.';
  return null;
}

// Puts one commit of a copy into the project's branch. A clash is taken back completely.
async function mergeTip(db, project, w, tip, onto, hooks) {
  db.noteWorkspace(project.path, w.id, { at: 'merging', tip, onto });
  const merged = await git(project.path, ['merge', '--no-overwrite-ignore', '--no-ff', '--no-edit', '-m', 'Merge ' + w.name + ' (BuildSpace)', tip], { hooks, timeout: LONG })
    .catch(err => ({ code: -1, stderr: err.message }));
  if (merged.code === 0) return;
  let conflicts;
  try {
    conflicts = (await run(project.path, ['diff', '--name-only', '--diff-filter=U'])).trim();
  } finally {
    if ((await git(project.path, ['rev-parse', '--verify', '-q', 'MERGE_HEAD'])).code === 0) {
      await run(project.path, ['merge', '--abort']);
    }
  }
  if (!(await status(project.path)).length) db.noteWorkspace(project.path, w.id, null);
  throw new Error(conflicts ? 'Merge aborted. Resolve conflicts in the workspace first.\n' + conflicts : merged.stderr || merged.stdout);
}

// The user told their orchestrator to merge an agent's work. Exactly this saved commit goes in, and
// nothing is removed: the copy, its branch and its terminal stay until the user cleans up with Review.
export async function mergeSaved(db, project, w, commit) {
  if (!w.ai || w.team) throw new Error('Only an agent’s own copy can be merged this way.');
  if (w.step) throw new Error('This copy isn’t whole. The user has to click Review on its row.');
  await verifyWorkspace(project, w);
  await ensureIdle(project.path);
  if (await ref(project.path) !== w.base) throw new Error('The project folder is on another branch. Switch it back to ' + w.base + ' before merging.');
  if ((await status(project.path)).length) throw new Error('The project folder has changes that aren’t committed. Commit or stash them before merging.');
  if (!await contains(w.root, commit, 'HEAD')) throw new Error('That work isn’t in this copy anymore.');
  const onto = await head(project.path);
  if (await contains(project.path, commit, onto)) return { base: w.base, commit: onto, already: true };
  const secret = (await changesBetween(w, await forkOf(w), commit)).find(f => f.kind !== 'deleted' && looksSecret(f.path));
  if (secret) throw new Error(secret.path + ' looks like it holds secrets. The user has to look at it first.');
  await mergeTip(db, project, w, commit, onto, false);
  db.noteWorkspace(project.path, w.id, null);
  return { base: w.base, commit: await head(project.path) };
}

export async function finishWorkspace(db, project, w, { action, version, typed }, checkBusy) {
  const discard = action === 'discard';
  // Your repository's hooks run for your own work, never for an agent's.
  const hooks = !w.team && !w.ai;
  if (!discard && action !== 'merge') throw new Error('Unknown workspace action.');
  if (discard && typed !== w.name) throw new Error('Type the workspace name to discard it.');
  await checkBusy();
  const report = await reviewWorkspace(project, w);
  if (version !== report.version) throw new Error('The workspace or project changed. Review it again.');
  if (!discard && report.blocked) throw new Error(report.blocked);
  await ensureIdle(w.root, true);
  await ensureIdle(project.path);
  let tip = report.tip;
  if (!discard) {
    if (report.uncommitted.length) {
      // Stage only the reviewed paths. A new file appearing after review,
      // including a secret or ignored build artifact, must not join this commit.
      const paths = report.uncommitted.filter(f => f.code[1] !== ' ').map(f => f.path);
      for (let i = 0; i < paths.length; i += 32) {
        await run(w.root, ['--literal-pathspecs', 'add', '--', ...paths.slice(i, i + 32)]);
      }
      const staged = await status(w.root);
      const reviewed = new Set(report.uncommitted.map(f => f.path));
      if (staged.some(f => !reviewed.has(f.path) || f.code[1] !== ' ' || looksSecret(f.path))) {
        throw new Error('Files changed while staging. Check the workspace and review again.');
      }
      tip = await commitReviewed(w.root, tip, report.tree, 'Work from ' + w.name + ' (BuildSpace)', { hooks });
    }
    if (await ref(project.path) !== w.base || await head(project.path) !== report.baseHash || (await status(project.path)).length) {
      throw new Error('The target branch changed. Review again.');
    }
    await ensureIdle(project.path);
    await mergeTip(db, project, w, tip, report.baseHash, hooks);
  }

  try {
    if (!discard) db.noteWorkspace(project.path, w.id, null);
    await verifyWorkspace(project, w);
    if (await head(w.root) !== tip) throw new Error('The workspace branch changed.');
    // The review lists the ignored files that go together with an agent's copy.
    if (!discard && !w.team && !w.ai && (await run(w.root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory'])).trim()) {
      throw new Error('Ignored files remain. The workspace was kept.');
    }
    if (!discard) {
      await checkBusy();
      await run(project.path, ['merge-base', '--is-ancestor', tip, 'HEAD']);
    }
    db.noteWorkspace(project.path, w.id, { at: 'removing', tip });
    const left = await removeTree(project, w, discard || !!w.team || !!w.ai);
    await run(project.path, ['update-ref', '-d', 'refs/heads/' + w.branch, tip]);
    if (w.team) await forgetBookmarks(project, w, discard ? null : 'HEAD');
    db.forgetWorkspace(project.path, w.id);
    return left.length ? { left } : {};
  } catch (err) {
    // Nothing was taken out of it yet, so it is an ordinary copy again.
    if (workspacePresent(project, w) && !(await status(w.root).catch(() => [{ kind: 'deleted' }])).some(f => f.kind === 'deleted')) db.noteWorkspace(project.path, w.id, null);
    if (discard) throw err;
    return { cleanupError: err.message };
  }
}

// Git gives up on the first file another program still holds, and it can lose its link to the
// folder before the folder is gone. With `force`, everything in it is merged or meant to go, so
// the rest is removed here. A copy someone locked in Git on purpose is left alone.
// → the folders that stay on disk because this account may not open them (see removeFolder).
export async function removeTree(project, w, force) {
  const remove = () => run(project.path, ['worktree', 'remove', ...(force ? ['--force'] : []), w.root], { timeout: LONG });
  const record = async () => (await run(project.path, ['worktree', 'list', '--porcelain', '-z'])).split('\0\0')
    .find(row => row && sameLocation(row.split('\0')[0].slice(9), w.root))?.split('\0');
  try { await remove(); return []; }
  catch (err) {
    const known = await record();
    if (known && (!force || known.some(line => line.startsWith('locked')))) throw err;
    // An empty folder that a closing terminal still holds is nothing to stop for.
    if (!force || !ownLocation(project, w)) { await fs.rmdir(w.root).catch(() => {}); return []; }
    const left = await removeFolder(w.root).catch(async busy => {
      if (!(await fs.readdir(w.root).catch(() => [])).length) return [];
      throw new Error('Its folder is still in use by another program, so it isn’t fully removed yet. Close that, then click Review again. (' + (busy.code ?? busy.message) + ')');
    });
    if (known) {
      if (left.length) await git(project.path, ['worktree', 'repair', w.root]); // Git only forgets a folder that is gone or still linked
      await remove().catch(() => {});
    }
    if (await record()) throw err;
    return left;
  }
}

// ---- Team workspaces. Agents never commit: BuildSpace does, after each check.

export const workspaceTip = async w => head(w.root);
const treeOf = async (dir, commit) => (await run(dir, ['rev-parse', '--verify', commit + '^{tree}'])).trim();
export const contains = async (dir, ancestor, commit) =>
  (await git(dir, ['merge-base', '--is-ancestor', ancestor, commit])).code === 0;
// Where Git keeps this workspace's own state, without starting Git again.
const ownGitDir = async dir => path.resolve(dir, (await fs.readFile(path.join(dir, '.git'), 'utf8')).trim().slice('gitdir: '.length));
async function mergeHead(dir) {
  const own = await ownGitDir(dir);
  const text = await fs.readFile(path.join(own, 'MERGE_HEAD'), 'utf8').catch(err => { if (err.code === 'ENOENT') return ''; throw err; });
  return text.trim().split(/\s+/)[0] || null;
}
// Private bookmarks, so saved work survives even when its workspace moves on.
const bookmark = (w, name) => 'refs/buildspace/' + w.id + '/' + name;
export const keepWork = (w, name, commit) => run(w.root, ['update-ref', bookmark(w, name), commit]);
// The last commit known to be good, written down before anything unproven is
// put on top, so closing the app halfway can't leave that in place.
export const holdAt = (w, commit) => keepWork(w, 'good', commit);
export const letGo = w => run(w.root, ['update-ref', '-d', bookmark(w, 'good')]);
export const heldAt = async w => (await git(w.root, ['rev-parse', '-q', '--verify', bookmark(w, 'good')])).stdout.trim() || null;

// Everything in Git's shared folder that can make Git run or fetch something,
// plus where this workspace points. Agents have no reason to touch it.
const configs = new Map(); // config file -> its last text and what Git reads from it
export async function sharedGitState(w) {
  const own = await ownGitDir(w.root), common = path.dirname(path.dirname(own));
  const loose = await fs.readFile(path.join(common, 'refs', 'heads', ...w.branch.split('/')), 'utf8').catch(() => '');
  const tip = /^[0-9a-f]{40,64}\s*$/.test(loose) ? loose.trim() : await head(w.root);
  const hash = createHash('sha256');
  async function add(file) {
    let info;
    try { info = await fs.lstat(file); } catch { hash.update(file + '\0missing\0'); return; }
    if (info.isDirectory()) {
      for (const name of (await fs.readdir(file)).sort()) await add(path.join(file, name));
    } else {
      hash.update(file + '\0' + info.isSymbolicLink() + '\0');
      hash.update(await fs.readFile(file).catch(() => 'unreadable'));
    }
  }
  // Which remote a branch follows changes in ordinary use, and runs nothing.
  const file = path.join(common, 'config'), text = await fs.readFile(file, 'utf8').catch(() => null);
  if (text === null || configs.get(file)?.text !== text) {
    const config = await git(w.root, ['config', '--file', file, '--list', '-z']);
    configs.set(file, { text, read: config.code + config.stdout.split('\0').filter(line => !/^branch\./i.test(line)).join('\0') });
  }
  hash.update(configs.get(file).read);
  for (const name of ['config.worktree', 'hooks', 'info/attributes', 'info/exclude', 'info/grafts', 'objects/info/alternates']) await add(path.join(common, name));
  for (const name of ['HEAD', 'config.worktree', 'commondir', 'gitdir', 'MERGE_HEAD']) await add(path.join(own, name));
  await add(path.join(w.root, '.git'));
  hash.update(tip);
  return hash.digest('hex');
}

// Settings that control AI tools, editors or hooks, including ones Git ignores.
// `control` says which names at the top of the workspace count.
export async function toolFiles(w, control) {
  return hashed(w, (await fs.readdir(w.root)).filter(name => name !== '.git' && control(name)));
}

// Submodule folders that were never checked out. Git shows nothing written there.
export async function emptySubmodules(w) {
  if (!await fs.stat(path.join(w.root, '.gitmodules')).catch(() => null)) return new Map();
  const links = (await run(w.root, ['ls-files', '-s', '-z'])).split('\0').filter(l => l.startsWith('160000 ')).map(l => l.slice(l.indexOf('\t') + 1));
  const bare = await Promise.all(links.map(l => fs.lstat(path.join(w.root, l, '.git')).then(() => false, () => true)));
  return hashed(w, links.filter((_, i) => bare[i]));
}

// Files Git ignores, one by one. They are never part of saved work.
export const ignoredFiles = async w => new Set((await run(w.root, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'])).split('\0').filter(Boolean));

async function hashed(w, names) {
  const found = new Map();
  async function add(rel) {
    if (found.size > 5000) return;
    const file = path.join(w.root, rel);
    const info = await fs.lstat(file).catch(() => null);
    if (!info) return;
    if (info.isDirectory()) for (const name of await fs.readdir(file)) await add(path.join(rel, name));
    else found.set(rel, info.isSymbolicLink() ? 'link' : createHash('sha256').update(await fs.readFile(file).catch(() => '')).digest('hex'));
  }
  for (const name of names) await add(name);
  return found;
}

// `incoming` marks files that only hold accepted work being brought in.
export async function localEdits(w) {
  const [edits, merging] = await Promise.all([status(w.root), mergeHead(w.root)]);
  if (!merging) return edits;
  const own = new Set((await run(w.root, [...diffArgs, '--name-only', '-z', merging])).split('\0'));
  return edits.map(f => ({ ...f, incoming: f.code !== '??' && !own.has(f.path) }));
}

// Save everything in the workspace as one commit. Returns the resulting commit.
export async function commitWork(project, w, message) {
  const [, tip, merging, edits] = await Promise.all([verifyWorkspace(project, w), head(w.root), mergeHead(w.root), status(w.root)]);
  if (!merging && !edits.length) return tip;
  const secret = edits.find(f => f.kind !== 'deleted' && looksSecret(f.path));
  if (secret) throw new Error(secret.path + ' looks like it holds secrets, so nothing was saved. Move it out of “' + w.name + '” first.');
  const tree = await reviewTree(w.root, tip);
  await run(w.root, ['add', '-A']);
  if (!merging && tree === await treeOf(w.root, tip)) return tip;
  return commitReviewed(w.root, tip, tree, message, { parents: merging ? [tip, merging] : [tip] });
}

// Point the workspace at `commit`. Whatever it held is saved first and stays
// bookmarked under `name`. Returns the commit holding that earlier work.
export async function startFrom(project, w, commit, name) {
  const tip = await commitWork(project, w, 'Unfinished work kept by BuildSpace');
  if (!await contains(w.root, tip, commit)) await keepWork(w, name, tip);
  await run(w.root, ['reset', '--hard', commit]);
  return tip;
}

// Bring accepted work into a finished workspace so its agent can settle the
// clash. Conflict markers stay in the files for that agent only. Returns the
// clashing files, or null when an earlier attempt is still open.
export async function bringIn(project, w, commit) {
  if (await mergeHead(w.root)) return null;
  await commitWork(project, w, 'Unfinished work kept by BuildSpace');
  if (await contains(w.root, commit, 'HEAD')) return [];
  const merged = await git(w.root, ['merge', '--no-ff', '--no-commit', commit]);
  if (!await mergeHead(w.root)) throw new Error('Accepted work could not be brought in. ' + (merged.stderr || merged.stdout).trim().slice(0, 300));
  return (await run(w.root, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean);
}

export async function unsettled(w, files) {
  const open = [];
  for (const file of files) {
    const text = await fs.readFile(path.join(w.root, file), 'utf8').catch(() => '');
    if (/^(<{7}|>{7}) /m.test(text)) open.push(file);
  }
  return open;
}

export async function changesBetween(w, from, to) {
  const parts = (await run(w.root, [...diffArgs, '--name-status', '-z', from, to])).split('\0');
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) files.push({ path: parts[i + 1], kind: ({ A: 'added', D: 'deleted' })[parts[i]] ?? 'changed' });
  return files;
}
export const patchBetween = (w, from, to) => run(w.root, [...diffArgs, from, to]);
export const fileAt = async (w, commit, file) => {
  const shown = await git(w.root, ['show', commit + ':' + file]);
  return shown.code === 0 ? shown.stdout : null;
};
export const forkOf = async w => (await run(w.root, ['merge-base', 'refs/heads/' + w.base, 'HEAD'])).trim();

// Merge one finished commit into the team's combined workspace. A clash is
// aborted, leaving that workspace exactly as it was.
export async function combine(project, w, commit, title) {
  const [, edits] = await Promise.all([verifyWorkspace(project, w).then(() => ensureIdle(w.root)), status(w.root)]);
  if (edits.length) throw new Error('“' + w.name + '” has edits of its own: ' + edits.slice(0, 5).map(f => f.path).join(', ') + '. Commit or undo them first.');
  const before = await head(w.root);
  if (await contains(w.root, commit, before)) return { before, head: before };
  const merged = await git(w.root, ['merge', '--no-ff', '--no-edit', '--no-gpg-sign', '-m', 'Add ' + title, commit]);
  if (merged.code === 0) return { before, head: await head(w.root) };
  const conflicts = (await run(w.root, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean);
  if (await mergeHead(w.root)) await run(w.root, ['merge', '--abort']);
  if (await head(w.root) !== before || (await status(w.root)).length) throw new Error('“' + w.name + '” needs a look before more work is added.');
  if (!conflicts.length) throw new Error('Git could not combine this work: ' + (merged.stderr || merged.stdout).trim().split('\n').slice(-2).join(' '));
  return { before, conflicts };
}

// Return a team workspace to a saved commit. `expected` is where BuildSpace
// itself left it. Anything else found there is bookmarked first, each under its
// own name: edits and commits for good, new files written by tests until the
// workspace goes. Untracked files that look secret stay on disk, uncommitted.
export async function resetTo(w, commit, expected = commit) {
  const [where, left] = await Promise.all([run(w.root, ['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD']), status(w.root)]);
  const [tip, branch] = where.trim().split(/\r?\n/);
  if (branch !== 'refs/heads/' + w.branch) throw new Error('“' + w.name + '” is on another branch. Check it in Git first.');
  const secrets = left.filter(f => f.code === '??' && looksSecret(f.path)).map(f => f.path);
  const found = left.filter(f => !secrets.includes(f.path));
  const moved = tip !== commit && tip !== expected && !await contains(w.root, tip, commit);
  const edits = found.filter(f => f.code !== '??').map(f => f.path);
  let keep = moved ? tip : null, name = tip;
  if (found.length) {
    await run(w.root, ['add', '-A', '--', '.', ...secrets.map(f => ':(exclude,literal,top)' + f)]);
    name = (await run(w.root, ['write-tree'])).trim();
    keep = (await run(w.root, ['commit-tree', name, '-p', 'HEAD', '-m', 'Left behind in ' + w.name])).trim();
  }
  if (keep) await keepWork(w, (moved || edits.length ? 'aside-' : 'leftovers-') + name.slice(0, 12), keep);
  await run(w.root, ['reset', '--hard', commit]);
  return { edits, moved, secrets };
}

async function forgetBookmarks(project, w, keptIn = null) {
  const names = (await run(project.path, ['for-each-ref', '--format=%(refname)', bookmark(w, '')])).split('\n').map(s => s.trim()).filter(Boolean);
  for (const name of names) {
    if (!keptIn || /\/(leftovers-[^/]*|good)$/.test(name) || await contains(project.path, name, keptIn)) await run(project.path, ['update-ref', '-d', name]);
  }
}

// Remove an agent's workspace only when Git itself shows its work is kept
// elsewhere. Ignored files, such as installed packages, go with it.
export async function removeUnused(db, project, w, keptIn) {
  await verifyWorkspace(project, w);
  const tip = await head(w.root);
  if (w.team !== 'agent' || (await status(w.root)).length || !await contains(project.path, tip, keptIn)) return false;
  await removeTree(project, w, true);
  db.forgetWorkspace(project.path, w.id);
  await run(project.path, ['update-ref', '-d', 'refs/heads/' + w.branch, tip]);
  await forgetBookmarks(project, w, keptIn);
  return true;
}
