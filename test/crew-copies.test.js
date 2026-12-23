// Handing finished work from one agent's copy to the next, with real Git in throwaway folders.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyWork as copies } from '../src/main/crew-copies.js';
import { createWorkspace } from '../src/main/workspaces.js';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
async function setup(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bs-copies-')), cwd = path.join(root, 'demo');
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  mkdirSync(cwd);
  git(cwd, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com'], ['core.autocrlf', 'false']]) git(cwd, 'config', k, v);
  writeFileSync(path.join(cwd, 'a.js'), '1\n2\n3\n'); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', 'start');
  const project = { path: cwd, workspaces: [] };
  const db = { saveWorkspace: (_p, w) => project.workspaces.push(w), forgetWorkspace() {}, noteWorkspace() {} };
  const main = () => [git(cwd, 'rev-parse', 'main'), git(cwd, 'status', '--porcelain'), readFileSync(path.join(cwd, 'a.js'), 'utf8')];
  return { cwd, project, main, put: (w, file, body) => writeFileSync(path.join(w.root, file), body), read: (w, file) => readFileSync(path.join(w.root, file), 'utf8'),
    copy: name => createWorkspace(db, project, name, { ai: true }) };
}

describe('work moving between copies', { concurrency: 4 }, () => {
  test('finished work is really in the next copy, and the project never moves', async t => {
    const { project, main, copy, put, read } = await setup(t), before = main();
    const [back, front, join] = [await copy('back'), await copy('front'), await copy('join')];
    put(back, 'api.js', 'api\n'); put(front, 'page.js', 'page\n');
    const [one, two] = [await copies.save(project, back, 'Backend'), await copies.save(project, front, 'Frontend')];
    assert.equal(await copies.tip(back), one);
    assert.equal(await copies.save(project, back, 'Again'), one); // nothing changed, so nothing new to test or review
    put(join, 'notes.txt', 'mine\n'); // unfinished work there is kept
    assert.deepEqual(await copies.bring(project, join, one, 'Backend'), []);
    assert.deepEqual(await copies.bring(project, join, two, 'Frontend'), []);
    assert.deepEqual(['api.js', 'page.js', 'notes.txt'].map(f => read(join, f)), ['api\n', 'page\n', 'mine\n']);
    const tip = await copies.tip(join);
    assert.deepEqual([await copies.contains(join, one, tip), await copies.contains(join, two, tip), await copies.contains(back, two, one)], [true, true, false]);
    assert.deepEqual((await copies.between(back, git(back.root, 'rev-parse', 'main'), one)).map(f => f.path), ['api.js']);
    assert.deepEqual(main(), before);
    assert.equal(await copies.mainTip(project, join), before[0]);
  });

  test('an agent whose work was merged goes on from the latest version', async t => {
    const { cwd, project, copy, put, read } = await setup(t), w = await copy('one');
    put(w, 'b.js', 'b\n'); const first = await copies.save(project, w, 'One');
    git(cwd, 'merge', '-q', '--no-ff', '--no-edit', first); writeFileSync(path.join(cwd, 'c.js'), 'c\n'); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', 'later');
    put(w, 'open.txt', 'unfinished\n');
    const main = await copies.mainTip(project, w);
    assert.equal(await copies.contains(w, main, await copies.tip(w)), false);
    assert.deepEqual(await copies.bring(project, w, main, 'main'), []);
    assert.deepEqual([await copies.contains(w, main, await copies.tip(w)), read(w, 'c.js'), read(w, 'open.txt')], [true, 'c\n', 'unfinished\n']);
  });

  test('a clash stays in that copy with both sides, and can’t be reported as finished', async t => {
    const { project, main, copy, put, read } = await setup(t), before = main();
    const [one, two] = [await copy('one'), await copy('two')];
    put(one, 'a.js', '1\nfrom one\n3\n'); put(two, 'a.js', '1\nfrom two\n3\n');
    const first = await copies.save(project, one, 'One'); await copies.save(project, two, 'Two');
    assert.deepEqual(await copies.bring(project, two, first, 'One'), ['a.js']);
    assert.match(read(two, 'a.js'), /from two[\s\S]*from one/);
    await assert.rejects(copies.save(project, two, 'Two'), /both sides of a clash: a\.js/);
    await assert.rejects(copies.bring(project, two, first, 'One'), /Solve the clash/);
    put(two, 'a.js', '1\nboth\n3\n');
    const solved = await copies.save(project, two, 'Two');
    assert.equal(await copies.contains(two, first, solved), true);
    assert.equal(await copies.tip(one), first);
    assert.deepEqual(main(), before);
  });

  test('repository hooks never run for it, and packages by the thousand are refused', async t => {
    const { cwd, project, copy, put } = await setup(t), w = await copy('one'), sign = path.join(cwd, 'hook-ran').replaceAll('\\', '/');
    for (const hook of ['pre-commit', 'post-commit', 'post-merge', 'commit-msg']) writeFileSync(path.join(cwd, '.git', 'hooks', hook), '#!/bin/sh\ntouch "' + sign + '"\n', { mode: 0o755 });
    put(w, 'b.js', 'b\n'); await copies.save(project, w, 'One');
    assert.equal(existsSync(sign), false);
    mkdirSync(path.join(w.root, 'node_modules'));
    for (let i = 0; i < 1100; i++) writeFileSync(path.join(w.root, 'node_modules', i + '.js'), '');
    await assert.rejects(copies.save(project, w, 'One'), /node_modules/);
  });

  test('changes that steer tests, installs or AI tools are pointed out, harmless ones aren’t', async t => {
    const { project, copy, put } = await setup(t), w = await copy('one'), pkg = o => put(w, 'package.json', JSON.stringify(o));
    pkg({ name: 'x', scripts: { test: 'node --test check.js' } }); put(w, 'check.js', '1\n'); mkdirSync(path.join(w.root, 'test')); put(w, 'test/a.test.js', '1\n');
    const first = await copies.save(project, w, 'One'), what = async to => copies.notable(w, first, to, await copies.between(w, first, to), ['npm test']);
    pkg({ name: 'renamed', scripts: { test: 'node --test check.js' } }); put(w, 'src.js', '1\n');
    assert.deepEqual(await what(await copies.save(project, w, 'Two')), { rules: [], tests: [] });
    put(w, 'check.js', '2\n'); put(w, 'test/a.test.js', '2\n'); put(w, 'CLAUDE.md', 'x\n'); pkg({ name: 'x', scripts: { test: 'exit 0' } });
    const { rules, tests } = await what(await copies.save(project, w, 'Three'));
    assert.deepEqual([rules.sort(), tests], [['CLAUDE.md', 'check.js', 'package.json'], ['test/a.test.js']]);
    assert.ok((await copies.notableIn(w, await copies.tip(w), ['npm test'])).rules.includes('package.json')); // for the user, on Review
  });
});
