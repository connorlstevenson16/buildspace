import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changesIn, createCopyWatch, limiter, survey } from '../src/main/clash.js';
import { createWorkspace, finishWorkspace, reviewWorkspace } from '../src/main/workspaces.js';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function setup(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bs-clash-')), cwd = path.join(root, 'demo');
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  mkdirSync(cwd);
  git(cwd, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com'], ['core.autocrlf', 'false']]) git(cwd, 'config', k, v);
  const lines = Array.from({ length: 20 }, (_, i) => 'line ' + (i + 1));
  const text = (n, to) => lines.map((l, i) => (i + 1 === n ? to : l)).join('\n') + '\n';
  writeFileSync(path.join(cwd, 'lineup.js'), text(0));
  git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', 'start');
  const project = { path: cwd, workspaces: [] };
  const db = { saveWorkspace: (_p, w) => project.workspaces.push(w), forgetWorkspace() {}, noteWorkspace() {} };
  const copy = name => createWorkspace(db, project, name, { ai: true });
  const put = (dir, file, body) => writeFileSync(path.join(dir, file), body);
  return { cwd, project, copy, put, text };
}

describe('comparing copies', { concurrency: 3 }, () => {
  test('two copies changing the same line clash, before anyone commits, and nothing is touched', async t => {
    const { cwd, project, copy, put, text } = setup(t);
    const [a, b, c] = [await copy('a'), await copy('b'), await copy('c')];
    put(a.root, 'lineup.js', text(5, 'from a')); put(b.root, 'lineup.js', text(5, 'from b'));
    put(b.root, 'new.txt', 'hello\n'); put(c.root, 'lineup.js', text(18, 'far away'));
    const state = () => [a, b, c, { root: cwd }].map(w => [git(w.root, 'status', '--porcelain'), git(w.root, 'rev-parse', 'HEAD')]).concat(git(cwd, 'count-objects'), git(cwd, 'for-each-ref'));
    const before = state();
    const { base, copies } = await survey(project);
    assert.equal(base, 'main');
    assert.deepEqual(copies[a.id].clashes, [{ with: b.id, files: ['lineup.js'] }]);
    assert.deepEqual(copies[b.id].clashes, [{ with: a.id, files: ['lineup.js'] }]);
    assert.deepEqual(copies[c.id].clashes, []); // same file, different lines: Git can combine those
    assert.deepEqual(copies[c.id].shared.map(s => s.files), [['lineup.js'], ['lineup.js']]);
    assert.deepEqual(copies[b.id].files, [{ path: 'lineup.js', kind: 'changed' }, { path: 'new.txt', kind: 'added' }]);
    assert.equal(copies[a.id].behind, false);
    assert.deepEqual(state(), before);
  });

  test('after one is merged the other clashes with the project, until it brings that in and solves it', async t => {
    const { cwd, project, copy, put, text } = setup(t);
    const b = await copy('b');
    put(b.root, 'lineup.js', text(5, 'from b')); git(b.root, 'commit', '-qam', 'b');
    put(cwd, 'lineup.js', text(5, 'merged from a')); git(cwd, 'commit', '-qam', 'a');
    const now = async () => (await survey(project)).copies[b.id];
    assert.deepEqual([(await now()).clashes, (await now()).behind], [[{ with: null, files: ['lineup.js'] }], true]);
    assert.throws(() => git(b.root, 'merge', 'main'));
    assert.equal((await now()).clashes.length, 1); // brought in, markers still there
    put(b.root, 'lineup.js', text(5, 'a and b')); git(b.root, 'add', '-A');
    assert.deepEqual([(await now()).clashes, (await now()).behind], [[], false]);
    git(b.root, 'commit', '-qm', 'join');
    assert.deepEqual([(await now()).clashes, (await now()).behind], [[], false]);
  });

  test('a second look only compares what is new, and says the same as a first one', async t => {
    const { cwd, project, copy, put, text } = setup(t);
    const [a, b, c] = [await copy('a'), await copy('b'), await copy('c')];
    for (const w of [a, b, c]) put(w.root, 'lineup.js', text(5, 'from ' + w.name));
    let kept = [];
    const known = new class extends Map { set(k, v) { kept.push(k); return super.set(k, v); } }();
    const first = await survey(project, known);
    assert.deepEqual(first.copies[b.id].clashes.map(x => x.with), [a.id, c.id]);
    assert.equal(new Set(kept).size, kept.length); // nothing asked twice
    kept = [];
    assert.deepEqual(await survey(project, known), first);
    assert.deepEqual(kept, []);
    put(c.root, 'lineup.js', text(15, 'moved')); // the same file is still changed, but not the same line
    const next = await survey(project, known);
    assert.deepEqual(next, await survey(project));
    assert.deepEqual(next.copies[c.id].clashes, []);
    assert.equal(kept.filter(k => k.startsWith('merge')).length, 2); // c with a, c with b
    put(cwd, 'lineup.js', text(15, 'mine')); // and an edit in the project folder itself
    assert.deepEqual((await survey(project, known)).copies[c.id].clashes, [{ with: null, files: ['lineup.js'] }]);
    const size = known.size;
    for (let i = 0; i < 3; i++) { put(c.root, 'lineup.js', text(15, 'again ' + i)); await survey(project, known); }
    assert.ok(known.size <= size, 'old answers are let go');
  });

  test('unsaved edits in the project folder count, and deleting what another changed is a clash', async t => {
    const { cwd, project, copy, put, text } = setup(t);
    const a = await copy('a');
    put(a.root, 'lineup.js', text(5, 'from a'));
    rmSync(path.join(cwd, 'lineup.js'));
    assert.deepEqual((await survey(project)).copies[a.id].clashes, [{ with: null, files: ['lineup.js'] }]);
  });

  test('merging an agent’s copy takes its ignored files with it, after the review listed them', async t => {
    const { cwd, project, copy, put } = setup(t);
    put(cwd, '.gitignore', 'node_modules\n'); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', 'ignore');
    const a = await copy('a');
    mkdirSync(path.join(a.root, 'node_modules')); put(a.root, 'node_modules/x.js', 'x'); put(a.root, 'new.txt', 'hello\n');
    const report = await reviewWorkspace(project, a);
    assert.deepEqual(report.ignored, ['node_modules/']);
    assert.deepEqual(await finishWorkspace({ forgetWorkspace() {}, noteWorkspace() {} }, project, a, { action: 'merge', version: report.version }, async () => {}), {});
    assert.deepEqual([existsSync(a.root), readFileSync(path.join(cwd, 'new.txt'), 'utf8'), git(cwd, 'branch', '--format=%(refname:short)')], [false, 'hello\n', 'main']);
  });

  test('the orchestrator can read a copy’s changes, but not files that look secret', async t => {
    const { project, copy, put, text } = setup(t);
    const a = await copy('a');
    put(a.root, 'lineup.js', text(5, 'from a')); put(a.root, '.env', 'KEY=hunter2\n');
    const { patch, hidden, cut } = await changesIn(project, a);
    assert.match(patch, /\+from a/);
    assert.doesNotMatch(patch, /hunter2/);
    assert.deepEqual([hidden, cut], [['.env'], false]);
    assert.equal((await changesIn(project, a, 50)).cut, true);
    put(a.root, 'lineup.js', text(0));
    assert.equal((await changesIn(project, a)).patch, '');
  });
});

test('only a few comparisons run at once, and one that fails lets the next in', async () => {
  const turn = limiter(2);
  let now = 0, most = 0;
  const job = i => turn(async () => { most = Math.max(most, ++now); await new Promise(r => setTimeout(r, 5)); now--; if (i % 3 === 0) throw new Error('no'); return i; });
  const all = await Promise.allSettled(Array.from({ length: 9 }, (_, i) => job(i)));
  assert.equal(most, 2);
  assert.deepEqual(all.map(r => r.value), [undefined, 1, 2, undefined, 4, 5, undefined, 7, 8]);
});

test('copies are compared when something happened, not on every look', async () => {
  let time = 0, looks = 0, told = 0, answer = { base: 'main', copies: { w: { clashes: [] } } };
  const p = { id: 1, workspaces: [{ id: 'w' }], sessions: [{ key: 's', completion: '1', appState: 'idle' }] };
  const watch = createCopyWatch({ project: () => p, look: async () => { looks++; return answer; }, changed: () => told++, now: () => time });
  const poll = async at => { time = at; watch.poll([p]); await new Promise(setImmediate); };
  await poll(0); await poll(2000); await poll(100_000);
  assert.deepEqual([looks, told], [1, 1]);
  p.sessions[0].completion = '2';
  await poll(101_000);
  assert.deepEqual([looks, told], [2, 1]); // looked again, nothing new to tell
  p.sessions[0].completion = '3'; answer = { base: 'main', copies: { w: { clashes: [{ with: null, files: ['a'] }] } } };
  await poll(103_000); // too soon
  assert.equal(looks, 2);
  await poll(120_000);
  assert.deepEqual([looks, told, watch.latest(1)], [3, 2, answer]);
  p.sessions[0].appState = 'working'; await poll(140_000); await poll(150_000); assert.equal(looks, 4);
  await poll(201_000); assert.equal(looks, 5); // still working a minute later
  p.sessions[0] = { ...p.sessions[0], appState: 'idle', alive: true }; await poll(220_000); assert.equal(looks, 6);
  await poll(300_000); assert.equal(looks, 6);
  await poll(401_000); assert.equal(looks, 7); // open and quiet: only now and then
  watch.poll([]); assert.equal(watch.latest(1), null);
});
