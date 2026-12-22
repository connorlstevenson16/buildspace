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

export async function createWorkspace(db, project, input) {
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name || name.length > 60 || /[\x00-\x1f\x7f]/.test(name)) throw new Error('Enter a workspace name of 1 to 60 characters.');
  if (project.workspaces.some(w => w.name.toLowerCase() === name.toLowerCase())) throw new Error('That workspace name is already in use.');
  const top = (await run(project.path, ['rev-parse', '--show-toplevel'])).trim();
  if (!sameLocation(project.path, top) || path.dirname(project.path) === project.path) {
    throw new Error('Open the project at its Git root, with room for a sibling directory.');
  }
  const base = await ref(project.path);
  const start = (await run(project.path, ['rev-parse', '--verify', 'refs/heads/' + base])).trim();
  const id = randomUUID().replaceAll('-', '').slice(0, 16);
  const w = { id, root: location(project, id), name, branch: branchFor(id), base };
  // Reserve the unique name before Git writes anything. An interrupted add
  // leaves a record, never a license to remove an unrelated directory.
  db.saveWorkspace(project.path, w);
  try {
    await run(project.path, ['worktree', 'add', '-b', w.branch, w.root, start], { hooks: true });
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
  const list = await run(project.path, ['worktree', 'list', '--porcelain', '-z']);
  const registered = list.split('\0\0').some(row => {
    const fields = row.split('\0');
    return fields[0].startsWith('worktree ') && sameLocation(fields[0].slice(9), w.root)
      && fields.includes('branch refs/heads/' + w.branch);
  });
  const common = async dir => fs.realpath(path.resolve(dir, (await run(dir, ['rev-parse', '--git-common-dir'])).trim()));
  if (!registered || await ref(w.root) !== w.branch || !sameLocation(await common(project.path), await common(w.root))
      || !sameLocation((await run(w.root, ['rev-parse', '--show-toplevel'])).trim(), w.root)) {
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
  const hooks = !w.agent;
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
    if (!discard && (await run(w.root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory'])).trim()) {
      throw new Error('Ignored files remain. The workspace was kept.');
    }
    if (!discard) {
      await checkBusy();
      await run(project.path, ['merge-base', '--is-ancestor', tip, 'HEAD']);
    }
    await run(project.path, ['worktree', 'remove', ...(discard ? ['--force'] : []), w.root]);
    db.forgetWorkspace(project.path, w.id);
    await run(project.path, ['update-ref', '-d', 'refs/heads/' + w.branch, tip]);
    return {};
  } catch (err) {
    if (discard) throw err;
    return { cleanupError: err.message };
  }
}
