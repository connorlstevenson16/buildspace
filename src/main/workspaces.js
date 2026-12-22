// BuildSpace-created worktrees have their own ownership checks. Never use the
// Claude leftover-folder cleanup path for them, even after a partial failure.
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs, lstatSync, statSync, readFileSync, createReadStream } from 'node:fs';
import path from 'node:path';
import { git, gitOk, looksSecret, reviewTree, commitReviewed } from './git.js';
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

const run = (dir, args, options) => gitOk(dir, args, 'Workspace Git operation', options);
const ref = async dir => (await run(dir, ['symbolic-ref', '--short', 'HEAD'])).trim();
const head = async dir => (await run(dir, ['rev-parse', '--verify', 'HEAD'])).trim();
const location = (project, id) => path.join(path.dirname(project.path), 'buildspace-' + id);
const branchFor = id => 'buildspace/' + id;
const diffArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];

// `start` and `team` come only from BuildSpace's own team code.
export async function createWorkspace(db, project, input, { start: from = null, team = null } = {}) {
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
  const w = { id, root: location(project, id), name, branch: branchFor(id), base };
  // Reserve the unique name before Git writes anything. An interrupted add
  // leaves a record, never a license to remove an unrelated directory.
  db.saveWorkspace(project.path, w);
  team?.(id);
  try {
    await run(project.path, ['worktree', 'add', '-b', w.branch, w.root, start], { hooks: !team });
  } catch (err) {
    if (!workspacePresent(project, w)) db.forgetWorkspace(project.path, id);
    throw err;
  }
  return w;
}

// Cheap local guard for the Files panel. Never follow a replaced root or .git link.
export function workspacePresent(project, w) {
  if (!w || !/^[a-f0-9]{16}$/.test(w.id) || !sameLocation(w.root, location(project, w.id)) || w.branch !== branchFor(w.id)) return false;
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
  const [list, [ours], [theirs, top, branch]] = await Promise.all([run(project.path, ['worktree', 'list', '--porcelain', '-z']),
    ask(project.path), ask(w.root, '--show-toplevel', '--symbolic-full-name', 'HEAD')]);
  const registered = list.split('\0\0').some(row => {
    const fields = row.split('\0');
    return fields[0].startsWith('worktree ') && sameLocation(fields[0].slice(9), w.root)
      && fields.includes('branch refs/heads/' + w.branch);
  });
  if (!registered || branch !== 'refs/heads/' + w.branch || !sameLocation(await fs.realpath(ours), await fs.realpath(theirs)) || !sameLocation(top, w.root)) {
    throw new Error('The workspace registration or branch changed. Check it in Git first.');
  }
}

async function status(dir) {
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

export async function reviewWorkspace(project, w) {
  await verifyWorkspace(project, w);
  const { files, uncommitted } = await workspaceChanges(project, w);
  const base = await ref(project.path);
  const baseHash = await head(project.path);
  const tip = await head(w.root);
  const ignored = (await run(w.root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])).split('\0').filter(Boolean);
  const fork = (await run(w.root, ['merge-base', 'refs/heads/' + w.base, 'HEAD'])).trim();
  const hash = createHash('sha256').update(JSON.stringify([base, baseHash, tip, files, ignored]));
  const sensitive = files.some(f => looksSecret(f.path));
  const patch = await run(w.root, [...diffArgs, '--full-index', fork, '--']);
  hash.update(patch).update(await run(w.root, [...diffArgs, '--full-index', '--cached', 'HEAD', '--']));
  let preview = sensitive ? '' : patch.slice(0, 64000);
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
  const blocked = base !== w.base ? 'Switch the project back to ' + w.base + ' before merging.'
    : sensitive ? 'A filename looks sensitive. Resolve it in Git before merging.'
    : nested ? 'Move nested repositories outside this workspace before merging.'
    : partial ? 'Resolve partially staged or conflicting edits in the workspace first.'
    : (await status(project.path)).length ? 'Commit or stash changes in the project folder before merging.' : null;
  const tree = !blocked && uncommitted.length ? await reviewTree(w.root, tip) : null;
  hash.update(JSON.stringify(tree));
  return { tree, files, uncommitted, ignored, base: w.base, tip, baseHash, blocked, preview: preview.slice(0, 64000),
    version: hash.digest('hex') };
}

async function ensureIdle(dir) {
  const gitdir = (await run(dir, ['rev-parse', '--absolute-git-dir'])).trim();
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'index.lock']) {
    try { await fs.stat(path.join(gitdir, marker)); }
    catch (err) { if (err.code === 'ENOENT') continue; throw err; }
    throw new Error('Finish the existing Git operation first.');
  }
}

export function workspaceBusy(project, w, tabs, sessions, unsaved) {
  if (unsaved) return 'Save or discard your editor changes before finishing a workspace.';
  if (tabs.some(t => workspaceFor(t.cwd, project)?.id === w.id)) return 'Close terminals in this workspace first.';
  if (otherAgentIn(sessions, {}, w.root)) return 'A session is still active in this workspace. Finish it first.';
  return null;
}

export async function finishWorkspace(db, project, w, { action, version, typed }, checkBusy) {
  const discard = action === 'discard';
  // Your repository's hooks run for your own work, never for an agent's.
  const hooks = !w.team;
  if (!discard && action !== 'merge') throw new Error('Unknown workspace action.');
  if (discard && typed !== w.name) throw new Error('Type the workspace name to discard it.');
  await checkBusy();
  const report = await reviewWorkspace(project, w);
  if (version !== report.version) throw new Error('The workspace or project changed. Review it again.');
  if (!discard && report.blocked) throw new Error(report.blocked);
  await ensureIdle(w.root);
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
    const merged = await git(project.path, ['merge', '--no-overwrite-ignore', '--no-ff', '--no-edit', '-m', 'Merge ' + w.name + ' (BuildSpace)', tip], { hooks })
      .catch(err => ({ code: -1, stderr: err.message }));
    if (merged.code !== 0) {
      let conflicts;
      try {
        conflicts = (await run(project.path, ['diff', '--name-only', '--diff-filter=U'])).trim();
      } finally {
        if ((await git(project.path, ['rev-parse', '--verify', '-q', 'MERGE_HEAD'])).code === 0) {
          await run(project.path, ['merge', '--abort']);
        }
      }
      throw new Error(conflicts ? 'Merge aborted. Resolve conflicts in the workspace first.\n' + conflicts : merged.stderr || merged.stdout);
    }
  }

  try {
    await verifyWorkspace(project, w);
    if (await head(w.root) !== tip) throw new Error('The workspace branch changed.');
    // The confirm card says a team workspace goes together with its ignored files.
    if (!discard && !w.team && (await run(w.root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory'])).trim()) {
      throw new Error('Ignored files remain. The workspace was kept.');
    }
    if (!discard) {
      await checkBusy();
      await run(project.path, ['merge-base', '--is-ancestor', tip, 'HEAD']);
    }
    await run(project.path, ['worktree', 'remove', ...(discard || w.team ? ['--force'] : []), w.root]);
    db.forgetWorkspace(project.path, w.id);
    await run(project.path, ['update-ref', '-d', 'refs/heads/' + w.branch, tip]);
    if (w.team) await forgetBookmarks(project, w, discard ? null : 'HEAD');
    return {};
  } catch (err) {
    if (discard) throw err;
    return { cleanupError: err.message };
  }
}

// ---- Team workspaces. Agents never commit: BuildSpace does, after each check.

export const workspaceTip = async w => head(w.root);
const treeOf = async (dir, commit) => (await run(dir, ['rev-parse', '--verify', commit + '^{tree}'])).trim();
export const sameTree = async (dir, a, b) => await treeOf(dir, a) === await treeOf(dir, b);
export const contains = async (dir, ancestor, commit) =>
  (await git(dir, ['merge-base', '--is-ancestor', ancestor, commit])).code === 0;
const mergeHead = async dir => (await git(dir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).stdout.trim() || null;
// Private bookmarks, so saved work survives even when its workspace moves on.
const bookmark = (w, name) => 'refs/buildspace/' + w.id + '/' + name;
export const keepWork = (w, name, commit) => run(w.root, ['update-ref', bookmark(w, name), commit]);

// Everything in Git's shared folder that can make Git run or fetch something,
// plus where this workspace points. Agents have no reason to touch it.
export async function sharedGitState(w) {
  const [common, own, tip] = (await run(w.root, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir', 'HEAD'])).trim().split(/\r?\n/);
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
  const config = await git(w.root, ['config', '--file', path.join(common, 'config'), '--list', '-z']);
  hash.update(config.code + config.stdout.split('\0').filter(line => !/^branch\./i.test(line)).join('\0'));
  for (const name of ['config.worktree', 'hooks', 'info/attributes', 'info/exclude', 'info/grafts', 'objects/info/alternates']) await add(path.join(common, name));
  for (const name of ['HEAD', 'config.worktree', 'commondir', 'gitdir', 'MERGE_HEAD']) await add(path.join(own, name));
  await add(path.join(w.root, '.git'));
  hash.update(tip);
  return hash.digest('hex');
}

// Settings that control AI tools, editors or hooks, including ones Git ignores.
export async function toolFiles(w, names) {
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

export const localEdits = w => status(w.root);

// Save everything in the workspace as one commit. Returns the resulting commit.
export async function commitWork(project, w, message) {
  await verifyWorkspace(project, w);
  const [tip, merging, edits] = await Promise.all([head(w.root), mergeHead(w.root), status(w.root)]);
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
  if (edits.length) throw new Error('“' + w.name + '” has edits of its own. Commit or undo them first.');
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

// Return a team workspace to a saved commit. Anything lying around, such as
// files written by tests, is bookmarked first, so nothing is ever lost.
export async function resetTo(w, commit) {
  const left = await status(w.root);
  if (left.some(f => looksSecret(f.path))) throw new Error('A file that looks like it holds secrets was left in “' + w.name + '”.');
  if (left.length) {
    await run(w.root, ['add', '-A']);
    const tree = (await run(w.root, ['write-tree'])).trim();
    await keepWork(w, 'leftovers', (await run(w.root, ['commit-tree', tree, '-p', 'HEAD', '-m', 'Left behind in ' + w.name])).trim());
  }
  await run(w.root, ['reset', '--hard', commit]);
}

async function forgetBookmarks(project, w, keptIn = null) {
  const names = (await run(project.path, ['for-each-ref', '--format=%(refname)', bookmark(w, '')])).split('\n').map(s => s.trim()).filter(Boolean);
  for (const name of names) {
    if (!keptIn || name.endsWith('/leftovers') || await contains(project.path, name, keptIn)) await run(project.path, ['update-ref', '-d', name]);
  }
}

// Remove an agent's workspace only when Git itself shows its work is kept
// elsewhere. Ignored files, such as installed packages, go with it.
export async function removeUnused(db, project, w, keptIn) {
  await verifyWorkspace(project, w);
  const tip = await head(w.root);
  if (w.team !== 'agent' || (await status(w.root)).length || !await contains(project.path, tip, keptIn)) return false;
  await run(project.path, ['worktree', 'remove', '--force', w.root]);
  db.forgetWorkspace(project.path, w.id);
  await run(project.path, ['update-ref', '-d', 'refs/heads/' + w.branch, tip]);
  await forgetBookmarks(project, w, keptIn);
  return true;
}
