import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { openDb } from '../src/main/db.js';
import { git, gitOk } from '../src/main/git.js';
import { matchProject } from '../src/main/state.js';
import { createMonitor } from '../src/main/monitor.js';
import { createWorkspace, workspaceBusy, verifyWorkspace, workspacePresent, reviewWorkspace, finishWorkspace, mergeSaved, commitWork } from '../src/main/workspaces.js';

async function setup(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'buildspace-wt-'));
  const root = path.join(tmp, 'demo project');
  const db = openDb(path.join(tmp, 'test.db'));
  t.after(async () => {
    db.close();
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 4 });
  });
  await fs.mkdir(root);
  const run = (...args) => gitOk(root, args, 'setup');
  await run('init', '-b', 'main');
  await run('config', 'user.name', 'Test');
  await run('config', 'user.email', 'test@example.invalid');
  await fs.writeFile(path.join(root, 'app.txt'), 'original\n');
  await fs.writeFile(path.join(root, '.gitignore'), 'ignored.txt\n');
  await run('add', '.');
  await run('commit', '-m', 'base');
  db.addProject('demo', root);
  const w = await createWorkspace(db, db.listProjects()[0], 'Theme');
  const p = db.listProjects()[0];
  const review = () => reviewWorkspace(p, w);
  const finish = (rep, action = 'merge', typed = '') =>
    finishWorkspace(db, p, w, { action, typed, version: rep.version }, async () => {});
  return { db, p, w, review, finish, run };
}

// Every test has its own throwaway repo, so they run side by side.
describe('workspaces', { concurrency: 4 }, () => {
test('isolated work is owned across project removal and mapped for both providers', async t => {
  const { db, p, w } = await setup(t);
  db.removeProject(p.id);
  db.addProject('demo', p.path);
  assert.deepEqual(db.listProjects()[0].workspaces, [w]);
  assert.equal(matchProject(path.join(w.root, 'src'), [p]), p);
  assert.equal(matchProject(w.root + '-other', [p]), null);
  const sessions = ['claude-code', 'codex'].map(tool => ({ key: tool, tool, cwd: w.root, state: 'working', kind: 'interactive' }));
  const mon = createMonitor({ adapter: { list: async () => sessions, readTranscript: async () => null, listSubagents: async () => [] }, db, onSnapshot() {} });
  await mon.poll();
  assert.deepEqual(mon.current().projects[0].sessions.map(s => s.workspaceId), [w.id, w.id]);
  assert(workspaceBusy(p, w, [{ cwd: w.root }], [], 0));
  assert(workspaceBusy(p, w, [], sessions, 0));
  assert(workspaceBusy(p, w, [], [], 1));
  assert.equal(workspaceBusy(p, w, [], [], 0), null);
  assert(!workspacePresent(p, { ...w, root: p.path }));
  await assert.rejects(createWorkspace(db, p, 'theme'), /already/);
  await gitOk(w.root, ['switch', '-c', 'another'], 'switch');
  await assert.rejects(verifyWorkspace(p, w), /branch/);
});

test('review includes local and committed edits, merge removes only the owned copy', async t => {
  const { db, p, w, run, review, finish } = await setup(t);
  await fs.writeFile(path.join(w.root, 'app.txt'), 'changed\n');
  await gitOk(w.root, ['commit', '-am', 'update'], 'commit');
  await fs.writeFile(path.join(w.root, 'new file.txt'), 'extra\n');
  const report = await review();
  assert.equal(report.files.length, 2);
  assert.match(report.preview, /changed/);
  assert.match(report.preview, /extra/);
  assert.equal(await run('status', '--porcelain'), '');
  assert.deepEqual(await finish(report), {});
  assert.equal((await fs.readFile(path.join(p.path, 'new file.txt'), 'utf8')).trim(), 'extra');
  assert.equal(db.listProjects()[0].workspaces.length, 0);
  assert.equal((await git(p.path, ['rev-parse', '--verify', w.branch])).code !== 0, true);
});

test('stale reviews, sensitive files and incorrect discard names cannot finish', async t => {
  const { p, w, review, finish } = await setup(t);
  await fs.writeFile(path.join(w.root, 'app.txt'), 'a\n');
  const old = await review();
  await fs.writeFile(path.join(w.root, 'app.txt'), 'b\n');
  await assert.rejects(finish(old), /changed/);
  await fs.writeFile(path.join(w.root, '.env'), 'example');
  const rep = await review();
  assert.equal(rep.preview, '');
  await assert.rejects(finish(rep), /sensitive/);
  await assert.rejects(finish(rep, 'discard', 'wrong'), /name/);
  assert(workspacePresent(p, w));
  await finish(rep, 'discard', w.name);
  assert(!workspacePresent(p, w));
});

test('conflict abort restores project and preserves workspace commit', async t => {
  const { p, w, run, review, finish } = await setup(t);
  await fs.writeFile(path.join(p.path, 'app.txt'), 'main\n');
  await fs.writeFile(path.join(w.root, 'app.txt'), 'other\n');
  await run('commit', '-am', 'mine');
  const before = await run('rev-parse', 'HEAD');
  await assert.rejects(finish(await review()), /Merge aborted/);
  assert.equal(await run('status', '--porcelain'), '');
  assert.equal(await run('rev-parse', 'HEAD'), before);
  assert.equal(await fs.readFile(path.join(w.root, 'app.txt'), 'utf8'), 'other\n');
  assert.notEqual((await git(p.path, ['rev-parse', '--verify', 'MERGE_HEAD'])).code, 0);
});

test('an unrelated dirty project, active session or changed base prevents merge', async t => {
  const { db, p, w, run, review, finish } = await setup(t);
  await fs.writeFile(path.join(w.root, 'app.txt'), 'workspace\n');
  await fs.writeFile(path.join(p.path, 'pending.txt'), 'keep me');
  const dirty = await review();
  assert.match(dirty.blocked, /stash/);
  await assert.rejects(finish(dirty), /stash/);
  assert.equal(await fs.readFile(path.join(p.path, 'pending.txt'), 'utf8'), 'keep me');
  await run('add', 'pending.txt');
  await run('commit', '-m', 'mine');
  const report = await review();
  await assert.rejects(finishWorkspace(db, p, w, { action: 'discard', typed: w.name, version: report.version },
    async () => { throw new Error('active session'); }), /active session/);
  await run('switch', '-c', 'another-target');
  assert.match((await review()).blocked, /Switch the project back/);
  assert.equal(await fs.readFile(path.join(w.root, 'app.txt'), 'utf8'), 'workspace\n');
});

test('a merge through the orchestrator takes one saved commit and removes nothing', async t => {
  const { db, p, run } = await setup(t), main = () => run('rev-parse', 'HEAD').then(s => s.trim());
  const w = await createWorkspace(db, p, 'Agent', { ai: true });
  const put = (dir, name, text) => fs.writeFile(path.join(dir, name), text), land = commit => mergeSaved(db, p, w, commit);
  const step = () => db.listProjects()[0].workspaces.find(o => o.id === w.id).step ?? null;
  await put(w.root, 'app.txt', 'agent\n'); await put(w.root, 'ignored.txt', 'local only');
  const saved = await commitWork(p, w, 'Work');
  await put(w.root, 'later.txt', 'not saved yet\n');
  await put(p.path, 'pending.txt', 'mine'); const before = await main();
  await assert.rejects(land(saved), /aren’t committed/);
  await fs.rm(path.join(p.path, 'pending.txt'));
  await run('switch', '-qc', 'other'); await assert.rejects(land(saved), /another branch/); await run('switch', '-q', 'main');
  await assert.rejects(mergeSaved(db, p, p.workspaces[0], saved), /Only an agent’s own copy/);
  assert.equal(await main(), before);
  const done = await land(saved);
  assert.deepEqual([done.base, done.commit, step()], ['main', await main(), null]);
  assert.equal((await fs.readFile(path.join(p.path, 'app.txt'), 'utf8')).trim(), 'agent');
  assert.equal(await fs.stat(path.join(p.path, 'later.txt')).catch(() => null), null);
  assert.deepEqual(await Promise.all(['ignored.txt', 'later.txt'].map(f => fs.readFile(path.join(w.root, f), 'utf8'))), ['local only', 'not saved yet\n']);
  assert.ok(workspacePresent(p, w));
  assert.equal((await land(saved)).already, true);
  // It can go on in the same copy. A clash is taken back completely.
  await put(w.root, 'app.txt', 'agent again\n'); const next = await commitWork(p, w, 'More');
  await put(p.path, 'app.txt', 'mine\n'); await run('commit', '-qam', 'mine'); const mine = await main();
  await assert.rejects(land(next), /Merge aborted/);
  assert.deepEqual([await main(), await run('status', '--porcelain'), step()], [mine, '', null]);
  await put(w.root, 'app.txt', 'x\n'); await put(w.root, '.env', 'x'); await gitOk(w.root, ['add', '-Af'], 'add'); await gitOk(w.root, ['commit', '-qm', 'secret'], 'commit');
  await assert.rejects(land((await gitOk(w.root, ['rev-parse', 'HEAD'], 'head')).trim()), /secrets/);
  assert.equal(await main(), mine);
});

test('merge preserves ignored files and other isolated workspaces', async t => {
  const { db, p, w, review, finish } = await setup(t);
  const second = await createWorkspace(db, p, 'Other');
  await fs.writeFile(path.join(w.root, 'ignored.txt'), 'local only');
  await fs.writeFile(path.join(w.root, 'app.txt'), 'updated\n');
  const result = await finish(await review());
  assert.match(result.cleanupError, /Ignored files/);
  assert.equal(await fs.readFile(path.join(w.root, 'ignored.txt'), 'utf8'), 'local only');
  assert.equal((await fs.readFile(path.join(p.path, 'app.txt'), 'utf8')).trim(), 'updated');
  assert.equal((await fs.readFile(path.join(second.root, 'app.txt'), 'utf8')).trim(), 'original');
  assert.equal(db.listProjects()[0].workspaces.length, 2);
});

test('a replacement directory cannot be discarded even with a previously valid review', async t => {
  const { p, w, review, finish } = await setup(t);
  const rep = await review();
  await fs.rename(w.root, w.root + '-moved');
  await fs.mkdir(w.root);
  await fs.writeFile(path.join(w.root, 'keep.txt'), 'unrelated');
  assert(!workspacePresent(p, w));
  await assert.rejects(finish(rep, 'discard', w.name), /missing or replaced/);
  assert.equal(await fs.readFile(path.join(w.root, 'keep.txt'), 'utf8'), 'unrelated');
});

test('failing Git hooks preserve the project and the workspace for retry', async t => {
  const { p, w, review, finish, run } = await setup(t);
  const original = await run('rev-parse', 'HEAD');
  const target = path.join(w.root, 'app.txt');
  await fs.writeFile(target, 'keep me\n');
  const hooks = path.join(p.path, '.git', 'hooks');
  await run('config', 'core.hooksPath', hooks);
  for (const name of ['pre-commit', 'pre-merge-commit']) {
    const hook = path.join(hooks, name);
    await fs.writeFile(hook, '#!/bin/sh\necho rejected >&2\nexit 1\n', { mode: 0o755 });
    await assert.rejects(finish(await review()), /rejected/);
    assert.equal(await run('rev-parse', 'HEAD'), original);
    assert.equal(await run('status', '--porcelain'), '');
    assert.equal(await fs.readFile(target, 'utf8'), 'keep me\n');
    await fs.unlink(hook);
  }
  assert.deepEqual(await finish(await review()), {});
});

test('case variations must resolve to the same owned workspace', async t => {
  const { p, w } = await setup(t);
  const root = w.root.toUpperCase();
  const alias = { ...w, root };
  if (await fs.stat(root).catch(() => null)) await verifyWorkspace(p, alias);
  else assert.equal(workspacePresent(p, alias), false);
  assert.equal(workspacePresent(p, { ...w, root: root + '-different' }), false);
});

test('staging different bytes at a reviewed path cannot commit', async t => {
  const { commitReviewed } = await import('../src/main/git.js');
  const { w, review } = await setup(t);
  for (const name of ['app.txt', 'new.bin']) {
    const file = path.join(w.root, name);
    await fs.writeFile(file, Buffer.from([0, 1, 2]));
    const { tip, tree } = await review();
    assert.ok(tree);
    await fs.writeFile(file, Buffer.from([0, 1, 3]));
    await gitOk(w.root, ['add', '--', name], 'stage');
    await assert.rejects(commitReviewed(w.root, tip, tree, 'unexpected'), /changed while staging/);
    assert.equal((await gitOk(w.root, ['rev-parse', 'HEAD'], 'tip')).trim(), tip);
  }
});

test('a hook changing reviewed bytes during commit prevents merge and cleanup', async t => {
  const { w, p, review, finish, run } = await setup(t);
  const hooks = path.join(p.path, '.git', 'hooks');
  await run('config', 'core.hooksPath', hooks);
  await fs.writeFile(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho replacement > app.txt\ngit add app.txt\n', { mode: 0o755 });
  await fs.writeFile(path.join(w.root, 'app.txt'), 'approved\n');
  const before = await run('rev-parse', 'HEAD');
  await assert.rejects(finish(await review()), /changed during Git hooks/);
  assert.equal(await run('rev-parse', 'HEAD'), before);
  assert(workspacePresent(p, w));
});

// A repository can keep its hooks in a tracked folder, which an agent can edit.
async function trackedHooks(t) {
  const x = await setup(t);
  const log = path.join(path.dirname(x.p.path), 'ran.txt').replaceAll('\\', '/');
  await x.run('config', 'core.hooksPath', '.githooks');
  await fs.mkdir(path.join(x.w.root, '.githooks'));
  for (const name of ['pre-commit', 'commit-msg', 'post-commit', 'pre-merge-commit', 'post-merge', 'post-index-change', 'reference-transaction', 'post-checkout'])
    await fs.writeFile(path.join(x.w.root, '.githooks', name), '#!/bin/sh\necho ' + name + ' >> "' + log + '"\n', { mode: 0o755 });
  await fs.writeFile(path.join(x.w.root, 'app.txt'), 'agent edit\n');
  return { ...x, ran: () => fs.readFile(log, 'utf8').catch(() => '') };
}

test('hooks an agent edited never run while BuildSpace reviews, commits, merges or removes its work', async t => {
  const { db, p, w, ran, run } = await trackedHooks(t);
  const mine = { ...w, team: 'agent' };
  const { version } = await reviewWorkspace(p, mine);
  assert.deepEqual(await finishWorkspace(db, p, mine, { action: 'merge', version }, async () => {}), {});
  assert.equal(await fs.readFile(path.join(p.path, 'app.txt'), 'utf8').then(s => s.trim()), 'agent edit');
  assert.equal((await run('log', '-1', '--format=%s')).trim(), 'Merge Theme (BuildSpace)');
  assert.equal(await ran(), '');
});

test('reading a workspace never runs hooks, and your own commit still does', async t => {
  const { review, finish, ran } = await trackedHooks(t);
  const report = await review();
  assert.equal(await ran(), '');
  await finish(report);
  assert.match(await ran(), /pre-commit/);
});
});
