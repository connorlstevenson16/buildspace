// Copies that BuildSpace was making, merging or removing when it was cut off: a crash, a power
// cut, or a folder Windows wouldn't let go of. A half-made copy looks like one whose files were
// deleted, so it must never be reviewed or merged as work. Each risky step leaves a note first
// (`w.step`), and this finishes or undoes it, but only when nothing in the way is unsaved.
// Anything else is left alone and described, for the user to decide.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { run, head, status, dropOldLock, ownLocation, removeTree, workspacePresent } from './workspaces.js';

const exists = p => fs.lstat(p).then(() => true, () => false);
const branchTip = async (project, w) => (await git(project.path, ['rev-parse', '-q', '--verify', 'refs/heads/' + w.branch])).stdout.trim() || null;
const inside = async (dir, ancestor, commit) => (await git(dir, ['merge-base', '--is-ancestor', ancestor, commit])).code === 0;
const parts = out => out.split('\0').filter(Boolean);

// What is in the copy's folder that `tip` doesn't have. Missing files are fine: they are in Git.
// Works without the folder's own link to Git, which is often the first thing to go.
export async function strays(project, w, tip) {
  if (!await exists(w.root)) return [];
  if (!(await fs.lstat(w.root)).isDirectory()) throw new Error('Something else is in the place of this copy: ' + w.root);
  const common = (await run(project.path, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'buildspace-mend-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(tmp, 'index'), GIT_OPTIONAL_LOCKS: '0' };
    const at = args => ['--git-dir=' + common, '--work-tree=' + w.root, ...args];
    await run(w.root, at(['read-tree', tip]), { env });
    await git(w.root, at(['update-index', '-q', '--refresh']), { env, timeout: 600_000 }); // its exit code only says something differs
    const changed = parts(await run(w.root, at(['diff-files', '--no-ext-diff', '--name-status', '-z']), { env }));
    // An agent's ignored files go with its copy, as its review says. Your own copies keep them.
    const extra = parts(await run(w.root, at(['ls-files', '--others', ...(w.ai || w.team ? ['--exclude-standard'] : []), '-z']), { env }));
    return [...changed.filter((_, i) => i % 2 && changed[i - 1] !== 'D'), ...extra];
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// A merge into the project folder that stopped halfway. `edited` holds files whose content is
// neither from before the merge nor from the merge itself, so undoing it would lose something.
async function halfMerge(project, step) {
  const [now, merging, dirty] = await Promise.all([head(project.path),
    git(project.path, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).then(r => r.stdout.trim()), status(project.path)]);
  if (now !== step.onto || (merging && merging !== step.tip) || (!merging && !dirty.length)) return null;
  const made = await git(project.path, ['merge-tree', '--write-tree', '--no-messages', '-z', 'HEAD', step.tip]);
  if (made.code > 1) throw new Error('Git could not read the unfinished merge: ' + made.stderr.trim().slice(0, 200));
  const rows = parts(await run(project.path, ['diff-tree', '-r', '-z', '--no-renames', '--raw', step.onto, made.stdout.split('\0')[0]]));
  const known = new Map(); // path -> what it holds before and after the merge
  for (let i = 0; i + 1 < rows.length; i += 2) {
    const [, , before, after] = rows[i].split(' ');
    known.set(rows[i + 1], { before, after });
  }
  if (!merging && !dirty.some(f => known.has(f.path))) return null; // it never got that far: these edits are yours
  const edited = dirty.filter(f => !known.has(f.path)).map(f => f.path), there = [];
  for (const f of dirty) if (known.has(f.path) && await exists(path.join(project.path, f.path))) there.push(f.path);
  for (let i = 0; i < there.length; i += 50) {
    const some = there.slice(i, i + 50);
    const ids = (await run(project.path, ['hash-object', '--', ...some])).trim().split('\n');
    some.forEach((f, n) => { const k = known.get(f); if (ids[n] !== k.before && ids[n] !== k.after) edited.push(f); });
  }
  const added = there.filter(f => /^0+$/.test(known.get(f).before));
  return { files: dirty.map(f => f.path), edited, added };
}

async function clearAway(db, project, w, tip) {
  const left = await removeTree(project, w, true);
  if (await branchTip(project, w)) await run(project.path, ['update-ref', '-d', 'refs/heads/' + w.branch, tip]);
  db.forgetWorkspace(project.path, w.id);
  return left.length ? { left } : {};
}

// → null when the copy is whole, { kind: 'gone' } when an unfinished removal is now finished
// (`left` lists folders that stay on disk because this account may not open them),
// or what is wrong with it. `busy` says why it can't be removed right now, if something is open in it.
export async function mendWorkspace(db, project, w, busy = async () => null) {
  if (!ownLocation(project, w)) throw new Error('The saved place of this copy doesn’t belong to this project. Nothing was changed.');
  const { step } = w;
  if (step?.at === 'merging') {
    const half = await halfMerge(project, step);
    if (half) return { kind: 'merging', files: half.files, edited: half.edited };
    if (await head(project.path) === step.onto) await dropOldLock(project.path).catch(() => {});
    db.noteWorkspace(project.path, w.id, null); // it finished, or never began
  } else if (step) {
    const files = await strays(project, w, step.tip), tip = await branchTip(project, w);
    if (files.length || (tip && tip !== step.tip)) return { kind: step.at, files, moved: !!tip && tip !== step.tip };
    const why = await busy();
    if (why) throw new Error(why);
    return { kind: 'gone', was: step.at, ...await clearAway(db, project, w, step.tip) };
  }
  if (workspacePresent(project, w)) return null;
  const tip = await branchTip(project, w);
  return { kind: await exists(w.root) ? 'unlinked' : 'missing', branch: !!tip, saved: !!tip && !await inside(project.path, tip, 'refs/heads/' + w.base) };
}

// What the user chose for a copy that `mendWorkspace` described.
export async function repairWorkspace(db, project, w, { action, typed }, busy = async () => null) {
  const wrong = await mendWorkspace(db, project, w, busy);
  if (!wrong || wrong.kind === 'gone') return wrong?.left ? { left: wrong.left } : {}; // it sorted itself out
  const { step } = w;
  if (action === 'undo-merge' && wrong.kind === 'merging') {
    if (wrong.edited.length) throw new Error('These files were changed after the merge stopped, so undoing it could lose something: ' + wrong.edited.slice(0, 5).join(', '));
    await dropOldLock(project.path);
    const { added } = await halfMerge(project, step);
    for (const f of added) await fs.rm(path.join(project.path, f), { force: true }); // all of it is in the agent's own commit
    await run(project.path, ['reset', '--hard', step.onto], { timeout: 600_000 });
    db.noteWorkspace(project.path, w.id, null);
  } else if (action === 'restore' && ['creating', 'removing', 'missing'].includes(wrong.kind)) {
    const why = await busy();
    if (why) throw new Error(why);
    if (await exists(w.root)) {
      await git(project.path, ['worktree', 'repair', w.root]);
      if (!workspacePresent(project, w)) throw new Error('This copy could not be put back together. Its files are still in ' + w.root);
      await dropOldLock(w.root);
      await run(w.root, ['reset', '-q']);
      await run(w.root, ['checkout-index', '-a', '-q'], { timeout: 600_000 }).catch(() => {}); // only writes files that are missing
    } else {
      await git(project.path, ['worktree', 'remove', '--force', w.root]); // Git's own record of the folder, if it still has one
      await run(project.path, ['worktree', 'add', w.root, w.branch], { timeout: 600_000 });
    }
    db.noteWorkspace(project.path, w.id, null);
  } else if (action === 'remove' && ['creating', 'removing'].includes(wrong.kind)) {
    if (typed !== w.name) throw new Error('Type the copy’s name to discard it.');
    if (wrong.moved) throw new Error('Its branch has newer commits. Put the copy back together first.');
    const why = await busy();
    if (why) throw new Error(why);
    return clearAway(db, project, w, step.tip);
  } else if (action === 'forget' && ['missing', 'unlinked'].includes(wrong.kind)) {
    // Only the row goes. A branch with work that isn't merged stays in Git, and so does any folder.
    if (wrong.branch && !wrong.saved && wrong.kind === 'missing') {
      await git(project.path, ['worktree', 'remove', '--force', w.root]);
      await git(project.path, ['update-ref', '-d', 'refs/heads/' + w.branch, await branchTip(project, w)]);
    }
    db.forgetWorkspace(project.path, w.id);
  } else throw new Error('This copy changed. Review it again.');
  return {};
}
