import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ignoreLines, setAside } from '../src/main/bulk.js';
import { changesIn, survey } from '../src/main/clash.js';
import { gitStream } from '../src/main/git.js';
import { bulkIn, createWorkspace, finishWorkspace, ignoreBulk, reviewWorkspace } from '../src/main/workspaces.js';

const many = (n, name) => Array.from({ length: n }, (_, i) => name(i));

test('a normal amount of new files is all kept', () => {
  const files = [...many(900, i => 'node_modules/p' + i + '/x.js'), 'src/a.js'];
  assert.deepEqual(setAside(files), { keep: files, aside: [] });
});

test('packages are set aside wherever they are, and new work next to them is kept', () => {
  const { keep, aside } = setAside([...many(3000, i => 'web/node_modules/p' + (i % 90) + '/f' + i + '.js'), ...many(1200, i => 'api/.venv/Lib/site-packages/n/f' + i + '.py'), 'web/app.js', 'web/node_modules.md', 'readme.md']);
  assert.deepEqual(keep, ['web/app.js', 'web/node_modules.md', 'readme.md']);
  assert.deepEqual(aside, [{ path: 'web/node_modules/', count: 3000, packages: true }, { path: 'api/.venv/', count: 1200, packages: true }]);
  assert.deepEqual(ignoreLines(aside), ['node_modules/', '.venv/']);
});

test('any other huge folder is found too, but never offered for ignoring', () => {
  const { keep, aside } = setAside([...many(5000, i => 'app/assets/icons/set' + (i % 9) + '/i' + i + '.svg'), ...many(40, i => 'app/src/s' + i + '.js')]);
  assert.deepEqual(aside, [{ path: 'app/assets/icons/', count: 5000, packages: false }]);
  assert.equal(keep.length, 40);
  assert.deepEqual(ignoreLines(aside), []);
});

test('files spread everywhere, or loose in the main folder, still come to an end', () => {
  const spread = setAside(many(30_000, i => 'd' + (i % 6000) + '/f' + i));
  assert.equal(spread.aside.reduce((n, a) => n + a.count, 0) + spread.keep.length, 30_000);
  assert.ok(spread.aside.length <= 21);
  assert.deepEqual(setAside(many(2000, i => 'f' + i)), { keep: [], aside: [{ path: '', count: 2000, packages: false }] });
});

function setup(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bs-bulk-')), cwd = path.join(root, 'demo');
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  mkdirSync(cwd);
  const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(cwd, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com'], ['core.autocrlf', 'false']]) git(cwd, 'config', k, v);
  writeFileSync(path.join(cwd, 'app.js'), 'one\n');
  git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', 'start');
  const project = { path: cwd, workspaces: [] };
  const db = { saveWorkspace: (_p, w) => project.workspaces.push(w), forgetWorkspace: (_p, id) => { project.workspaces = project.workspaces.filter(w => w.id !== id); }, noteWorkspace() {} };
  return { cwd, git, project, db, copy: name => createWorkspace(db, project, name, { ai: true }) };
}

describe('large copies', { concurrency: 2 }, () => {
  test('packages Git isn’t told to ignore are left out of comparing, asked about, and ignored on request', async t => {
    const { cwd, git, project, copy } = setup(t);
    const a = await copy('a'), b = await copy('b');
    for (let i = 0; i < 1100; i++) {
      const dir = path.join(a.root, 'node_modules', 'p' + (i % 10));
      if (i < 10) mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, i + '.js'), 'x\n');
    }
    writeFileSync(path.join(a.root, 'app.js'), 'from a\n'); writeFileSync(path.join(b.root, 'app.js'), 'from b\n');
    writeFileSync(path.join(a.root, 'new [1].js'), 'new\n'); // a name Git could read as a pattern
    const before = git(cwd, 'count-objects');
    const { copies } = await survey(project);
    assert.deepEqual(copies[a.id].aside, [{ path: 'node_modules/', count: 1100, packages: true }]);
    assert.deepEqual(copies[a.id].files, [{ path: 'app.js', kind: 'changed' }, { path: 'new [1].js', kind: 'added' }]);
    assert.deepEqual(copies[a.id].clashes, [{ with: b.id, files: ['app.js'] }]); // the real work is still compared
    assert.equal(git(cwd, 'count-objects'), before);
    const text = await changesIn(project, a);
    assert.match(text.patch, /from a/);
    assert.doesNotMatch(text.patch, /node_modules/);
    assert.equal(text.aside[0].count, 1100);

    const bulk = await bulkIn(project, a);
    assert.equal(bulk.total, 1101);
    assert.deepEqual(await ignoreBulk(project, a), ['node_modules/']);
    assert.match(readFileSync(path.join(a.root, '.gitignore'), 'utf8'), /^node_modules\/$/m);
    assert.deepEqual((await bulkIn(project, a)).folders, []);
    assert.ok(existsSync(path.join(a.root, 'node_modules', 'p1', '1.js'))); // ignored, not deleted
    assert.deepEqual((await reviewWorkspace(project, a)).files.map(f => f.path).sort(), ['.gitignore', 'app.js', 'new [1].js']);
    await assert.rejects(ignoreBulk(project, a), /nothing to ignore/);
  });

  test('a huge committed file can still be reviewed, read and merged, and a late edit still stops the merge', async t => {
    const { cwd, git, project, db, copy } = setup(t);
    const w = await copy('data'), file = path.join(w.root, 'stats.csv');
    writeFileSync(file, 'player,week,points,é\n'.repeat(1_700_000)); // over 32 MB, the most one Git answer may hold
    git(w.root, 'add', '-A'); git(w.root, 'commit', '-qm', 'data');
    const seen = await reviewWorkspace(project, w);
    assert.equal(seen.preview.length, 64000);
    assert.equal(seen.blocked, null);
    const text = await changesIn(project, w);
    assert.equal(text.cut, true);
    assert.equal(text.patch.length, 60_000);
    writeFileSync(file, 'player,week,points,é\n'.repeat(1_699_999) + 'player,week,points,e\n'); // only the very end differs
    await assert.rejects(finishWorkspace(db, project, w, { action: 'merge', version: seen.version }, async () => {}), /changed/);
    git(w.root, 'checkout', '--', 'stats.csv');
    const again = await reviewWorkspace(project, w);
    await finishWorkspace(db, project, w, { action: 'merge', version: again.version }, async () => {});
    assert.ok(existsSync(path.join(cwd, 'stats.csv')));
  });

  test('reading in pieces stops when told to, and says when Git fails', async t => {
    const { cwd } = setup(t);
    let pieces = 0;
    await gitStream(cwd, ['cat-file', 'blob', 'HEAD:app.js'], 'Reading', () => { pieces++; return false; });
    assert.equal(pieces, 1);
    await assert.rejects(gitStream(cwd, ['cat-file', 'blob', 'HEAD:nope.js'], 'Reading', () => {}), /Reading failed: .*nope\.js/);
  });
});
