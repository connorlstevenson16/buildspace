import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { openDb } from '../src/main/db.js';
import { gitOk } from '../src/main/git.js';
import { createWorkspace, reviewWorkspace, finishWorkspace, workspacePresent } from '../src/main/workspaces.js';
import { mendWorkspace, repairWorkspace } from '../src/main/mend.js';

// A project with one agent's copy that has committed work, as it is just before something goes wrong.
async function setup(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'buildspace-mend-'));
  const root = path.join(tmp, 'demo project'), db = openDb(path.join(tmp, 'test.db'));
  t.after(async () => { db.close(); await fs.rm(tmp, { recursive: true, force: true, maxRetries: 4 }); });
  await fs.mkdir(root);
  const run = (...args) => gitOk(root, args, 'setup');
  await run('init', '-b', 'main');
  await run('config', 'user.name', 'Test');
  await run('config', 'user.email', 'test@example.invalid');
  for (const f of ['a', 'b', 'c']) await fs.writeFile(path.join(root, f + '.txt'), 'one\n');
  await fs.writeFile(path.join(root, '.gitignore'), 'ignored.txt\n');
  await run('add', '.');
  await run('commit', '-m', 'base');
  db.addProject('demo', root);
  const w = await createWorkspace(db, db.listProjects()[0], 'data', { ai: true });
  await fs.writeFile(path.join(w.root, 'a.txt'), 'two\n');
  await fs.writeFile(path.join(w.root, 'new.txt'), 'hello\n');
  await gitOk(w.root, ['add', '.'], 'setup');
  await gitOk(w.root, ['commit', '-m', 'work'], 'setup');
  const tip = (await gitOk(w.root, ['rev-parse', 'HEAD'], 'setup')).trim(), onto = (await run('rev-parse', 'HEAD')).trim();
  const project = () => db.listProjects()[0], now = () => project().workspaces[0];
  const read = file => fs.readFile(file, 'utf8').then(text => text.replaceAll('\r\n', '\n'), () => null); // Git may write either
  const has = f => read(path.join(root, f));
  return { db, w, root, run, tip, onto, now, has, read, note: step => db.noteWorkspace(root, w.id, step),
    mend: busy => mendWorkspace(db, project(), now(), busy), repair: options => repairWorkspace(db, project(), now(), options),
    review: () => reviewWorkspace(project(), now()), project,
    finish: async (action = 'merge') => finishWorkspace(db, project(), now(), { action, typed: 'data', version: (await reviewWorkspace(project(), now())).version }, async () => {}) };
}

describe('interrupted copies', { concurrency: 4 }, () => {
test('a copy cut off while it was made is never merged as deleted files, and is cleared away', async t => {
  const { w, tip, now, mend, note, review, run, has } = await setup(t);
  note({ at: 'creating', tip });
  await fs.rm(path.join(w.root, 'b.txt'));
  await assert.rejects(review(), /isn’t whole/);
  assert.deepEqual(await mend(), { kind: 'gone', was: 'creating' });
  assert.equal(now(), undefined);
  assert.equal((await run('branch', '--list', 'buildspace/*')).trim(), '');
  assert.equal(await has('b.txt'), 'one\n');
});

test('an unfinished removal finishes, even when the copy lost its link to Git first', async t => {
  const { w, tip, now, mend, note, run, has } = await setup(t);
  await run('merge', '--no-ff', '-m', 'merge', w.branch);
  note({ at: 'removing', tip });
  await fs.rm(path.join(w.root, '.git'));
  await fs.rm(path.join(w.root, 'c.txt'));
  await fs.writeFile(path.join(w.root, 'ignored.txt'), 'built\n');
  assert.equal((await mend()).kind, 'gone');
  assert.equal(now(), undefined);
  await assert.rejects(fs.stat(w.root));
  assert.deepEqual([await has('a.txt'), await has('c.txt')], ['two\n', 'one\n']);
});

test('nothing is removed while it holds unsaved files or is in use, and it can be put back together', async t => {
  const { w, tip, now, mend, note, repair, review } = await setup(t);
  note({ at: 'removing', tip });
  await assert.rejects(mend(async () => 'Close terminals in this workspace first.'), /Close terminals/);
  await fs.rm(path.join(w.root, '.git'));
  await fs.rm(path.join(w.root, 'c.txt'));
  await fs.writeFile(path.join(w.root, 'b.txt'), 'edited later\n');
  await fs.writeFile(path.join(w.root, 'notes.txt'), 'mine\n');
  const wrong = await mend();
  assert.deepEqual([wrong.kind, wrong.files.sort()], ['removing', ['b.txt', 'notes.txt']]);
  await assert.rejects(repair({ action: 'remove', typed: 'wrong' }), /Type/);
  await repair({ action: 'restore' });
  assert.equal(now().step, undefined);
  assert.deepEqual((await review()).files.map(f => f.kind + ' ' + f.path).sort(), ['added new.txt', 'changed a.txt', 'changed b.txt', 'new notes.txt']);
});

test('discarding what is left of a copy needs its name', async t => {
  const { w, tip, now, note, repair } = await setup(t);
  note({ at: 'removing', tip });
  await fs.writeFile(path.join(w.root, 'notes.txt'), 'mine\n');
  await repair({ action: 'remove', typed: 'data' });
  assert.equal(now(), undefined);
  await assert.rejects(fs.stat(w.root));
});

test('a half-finished merge is undone only when every file is from before or from the merge', async t => {
  const { w, tip, onto, now, mend, note, repair, finish, run, root, has } = await setup(t);
  note({ at: 'merging', tip, onto });
  await run('merge', '--no-ff', '--no-commit', w.branch);
  for (const f of ['MERGE_HEAD', 'MERGE_MSG', 'MERGE_MODE']) await fs.rm(path.join(root, '.git', f), { force: true });
  await fs.writeFile(path.join(root, 'a.txt'), 'my own edit\n');
  assert.deepEqual((await mend()).edited, ['a.txt']);
  await assert.rejects(repair({ action: 'undo-merge' }), /a\.txt/);
  assert.equal(await has('a.txt'), 'my own edit\n');
  await fs.writeFile(path.join(root, 'a.txt'), 'two\n');
  await repair({ action: 'undo-merge' });
  assert.deepEqual([await has('a.txt'), await has('new.txt'), (await run('status', '--porcelain')).trim(), now().step], ['one\n', null, '', undefined]);
  await finish();
  assert.deepEqual([await has('a.txt'), await has('new.txt'), now()], ['two\n', 'hello\n', undefined]);
});

test('a clash that was cut off before it was cancelled can be undone', async t => {
  const { tip, mend, note, repair, run, root, has } = await setup(t);
  await fs.writeFile(path.join(root, 'a.txt'), 'three\n');
  await run('commit', '-am', 'other');
  note({ at: 'merging', tip, onto: (await run('rev-parse', 'HEAD')).trim() });
  await assert.rejects(run('merge', '--no-ff', '--no-edit', tip));
  assert.deepEqual((await mend()).edited, []);
  await repair({ action: 'undo-merge' });
  assert.deepEqual([await has('a.txt'), await has('new.txt'), (await run('status', '--porcelain')).trim()], ['three\n', null, '']);
});

test('your own edits after a merge that never began are not taken for a half merge', async t => {
  const { tip, onto, now, mend, note, root, has } = await setup(t);
  note({ at: 'merging', tip, onto });
  await fs.writeFile(path.join(root, 'b.txt'), 'mine\n');
  assert.equal(await mend(), null);
  assert.deepEqual([await has('b.txt'), now().step], ['mine\n', undefined]);
});

test('a missing folder can come back from its branch, or leave the list without losing commits', async t => {
  const { w, tip, now, project, mend, repair, run, read } = await setup(t);
  await fs.rm(w.root, { recursive: true });
  assert.deepEqual(await mend(), { kind: 'missing', branch: true, saved: true });
  await repair({ action: 'restore' });
  assert(workspacePresent(project(), now()));
  assert.equal(await read(path.join(w.root, 'new.txt')), 'hello\n');
  await fs.rm(w.root, { recursive: true });
  await repair({ action: 'forget' });
  assert.equal(now(), undefined);
  assert.equal((await run('rev-parse', w.branch)).trim(), tip);
});

test('a folder that is no longer a copy of the project is never touched', async t => {
  const { w, now, mend, repair } = await setup(t);
  await fs.rm(w.root, { recursive: true });
  await fs.mkdir(w.root);
  await fs.writeFile(path.join(w.root, 'other.txt'), 'someone else\n');
  assert.equal((await mend()).kind, 'unlinked');
  for (const action of ['restore', 'remove', 'undo-merge']) await assert.rejects(repair({ action, typed: 'data' }));
  await repair({ action: 'forget' });
  assert.equal(now(), undefined);
  assert.equal(await fs.readFile(path.join(w.root, 'other.txt'), 'utf8'), 'someone else\n');
});

test('Git’s leftover lock in a closed copy no longer blocks merging, a fresh one still does', async t => {
  const { w, finish, has } = await setup(t);
  const lock = path.join((await gitOk(w.root, ['rev-parse', '--absolute-git-dir'], 'setup')).trim(), 'index.lock');
  await fs.writeFile(lock, '');
  await assert.rejects(finish(), /two minutes/);
  await fs.utimes(lock, new Date(Date.now() - 300_000), new Date(Date.now() - 300_000));
  await finish();
  assert.equal(await has('new.txt'), 'hello\n');
});

test('a copy locked in Git on purpose is kept', async t => {
  const { w, finish, run, now } = await setup(t);
  await run('worktree', 'lock', w.root);
  await assert.rejects(finish('discard'), /lock/);
  assert.equal(now().step, undefined);
  assert.equal(await fs.readFile(path.join(w.root, 'new.txt'), 'utf8'), 'hello\n');
});
});
