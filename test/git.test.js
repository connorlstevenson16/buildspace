// Runs real git against throwaway repos in the OS temp folder.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  git, inspectFolder, initRepo, firstCommit, previewFirstCommit, ignoreWorktrees, looksSecret,
  worktreeReport, mergeWorktree, discardWorktree, parseStatus, parseNameStatus,
  verifyWorktree, insideWorktreesDir,
} from '../src/main/git.js';

const made = [];
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'pb-git-test-'));
  made.push(d);
  return d;
};
async function identity(dir) {
  await git(dir, ['config', 'user.name', 'Test']);
  await git(dir, ['config', 'user.email', 'test@example.invalid']);
  await git(dir, ['config', 'core.autocrlf', 'false']);
}
async function repoWithCommit() {
  const dir = tmp();
  await initRepo(dir);
  await identity(dir);
  writeFileSync(path.join(dir, 'app.txt'), 'line one\n');
  await firstCommit(dir);
  return dir;
}
// Mimics what `claude --bg -w <name>` creates: a locked worktree on branch worktree-<name>.
async function agentWorktree(dir, name) {
  const wt = path.join(dir, '.claude', 'worktrees', name);
  await git(dir, ['worktree', 'add', '-b', `worktree-${name}`, wt]);
  await git(dir, ['worktree', 'lock', wt]);
  return wt;
}

// Every test has its own throwaway repo, so they run side by side.
describe('git', { concurrency: 4 }, () => {
test('inspectFolder: missing, plain folder, repo without commits, ready repo', async () => {
  assert.equal((await inspectFolder(path.join(tmp(), 'nope'))).exists, false);
  const plain = tmp();
  let i = await inspectFolder(plain);
  assert.equal(i.exists, true);
  assert.equal(i.isRepo, false);
  await initRepo(plain);
  i = await inspectFolder(plain);
  assert.equal(i.isRepo, true);
  assert.equal(i.isRoot, true);
  assert.equal(i.hasCommits, false);
  const ready = await repoWithCommit();
  i = await inspectFolder(ready);
  assert.equal(i.hasCommits, true);
  assert.equal(i.ignoresWorktrees, true); // firstCommit adds .claude/worktrees/ to .gitignore
});

test('inspectFolder: a subfolder of a repo is not the root', async () => {
  const dir = await repoWithCommit();
  mkdirSync(path.join(dir, 'sub'));
  const i = await inspectFolder(path.join(dir, 'sub'));
  assert.equal(i.isRepo, true);
  assert.equal(i.isRoot, false);
});

test('first commit keeps secret-looking files out and ignores worktrees', async () => {
  const dir = tmp();
  await initRepo(dir);
  await identity(dir);
  writeFileSync(path.join(dir, 'index.js'), 'x');
  writeFileSync(path.join(dir, '.env'), 'API_KEY=secret');
  writeFileSync(path.join(dir, '.env.example'), 'API_KEY=');
  const pre = await previewFirstCommit(dir);
  assert.deepEqual(pre.secrets, ['.env']);
  const { excluded } = await firstCommit(dir);
  assert.deepEqual(excluded, ['.env']);
  const tracked = (await git(dir, ['ls-files'])).stdout.split('\n').filter(Boolean).sort();
  assert.deepEqual(tracked, ['.env.example', '.gitignore', 'index.js']);
  assert.match(readFileSync(path.join(dir, '.gitignore'), 'utf8'), /\.claude\/worktrees\/[\s\S]*\.env/);
});

test('looksSecret', () => {
  for (const f of ['.env', '.env.local', 'server.pem', 'id_rsa', 'credentials-prod.json', 'secrets.yaml']) assert.equal(looksSecret(f), true, f);
  for (const f of ['.env.example', 'env.js', 'README.md', 'keys.ts']) assert.equal(looksSecret(f), false, f);
});

test('ignoreWorktrees commits only .gitignore', async () => {
  const dir = tmp();
  await initRepo(dir);
  await identity(dir);
  writeFileSync(path.join(dir, 'a.txt'), 'a');
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-m', 'init']);
  writeFileSync(path.join(dir, 'wip.txt'), 'uncommitted work');
  await ignoreWorktrees(dir);
  assert.equal((await inspectFolder(dir)).ignoresWorktrees, true);
  assert.match((await git(dir, ['status', '--porcelain'])).stdout, /\?\? wip\.txt/); // your other work is untouched
});

test('report + merge: uncommitted agent work is committed, merged, then cleaned up', async () => {
  const dir = await repoWithCommit();
  const wt = await agentWorktree(dir, 'fix-a');
  writeFileSync(path.join(wt, 'new.txt'), 'from the agent\n');
  const rep = await worktreeReport(dir, wt);
  assert.equal(rep.branch, 'worktree-fix-a');
  assert.deepEqual(rep.uncommitted, [{ kind: 'new', path: 'new.txt' }]);
  assert.equal(rep.ahead, 0);

  const res = await mergeWorktree(dir, wt, { label: 'fix-a' });
  assert.equal(res.ok, true, res.error);
  assert.equal(readFileSync(path.join(dir, 'new.txt'), 'utf8'), 'from the agent\n');
  assert.equal(existsSync(wt), false);
  assert.equal((await git(dir, ['branch', '--list', 'worktree-fix-a'])).stdout.trim(), '');
});

test('merge conflict is aborted and leaves your branch exactly as it was', async () => {
  const dir = await repoWithCommit();
  const wt = await agentWorktree(dir, 'clash');
  writeFileSync(path.join(wt, 'app.txt'), 'agent version\n');
  await git(wt, ['commit', '-am', 'agent edit']);
  writeFileSync(path.join(dir, 'app.txt'), 'my version\n');
  await git(dir, ['commit', '-am', 'my edit']);
  const before = (await git(dir, ['rev-parse', 'HEAD'])).stdout;

  const res = await mergeWorktree(dir, wt, { label: 'clash' });
  assert.equal(res.ok, false);
  assert.equal(res.conflict, true);
  assert.deepEqual(res.files, ['app.txt']);
  assert.equal((await git(dir, ['rev-parse', 'HEAD'])).stdout, before);
  assert.equal(readFileSync(path.join(dir, 'app.txt'), 'utf8'), 'my version\n');
  assert.equal((await git(dir, ['status', '--porcelain'])).stdout.trim(), '');
  assert.equal(existsSync(wt), true); // agent work kept for you to sort out
});

test('discard removes the worktree and branch even with changes', async () => {
  const dir = await repoWithCommit();
  const wt = await agentWorktree(dir, 'nope');
  writeFileSync(path.join(wt, 'junk.txt'), 'x');
  await git(wt, ['add', '-A']);
  await git(wt, ['commit', '-m', 'junk']);
  writeFileSync(path.join(wt, 'more-junk.txt'), 'y');
  const res = await discardWorktree(dir, wt);
  assert.equal(res.ok, true);
  assert.equal(existsSync(wt), false);
  assert.equal((await git(dir, ['branch', '--list', 'worktree-nope'])).stdout.trim(), '');
  assert.equal(existsSync(path.join(dir, 'junk.txt')), false);
});

// Reproduces the 2026-11-28 bug: a clean-up interrupted on Windows left the folder but git had
// already forgotten the worktree. A second "Merge" then ran git inside the folder, which acted on
// the MAIN repo and committed the leftover copy onto main. It must refuse instead.
async function halfRemovedWorktree(dir, name) {
  const wt = await agentWorktree(dir, name);
  writeFileSync(path.join(wt, 'agent-copy.txt'), 'x');
  await git(dir, ['worktree', 'unlock', wt]);
  rmSync(path.join(dir, '.git', 'worktrees', name), { recursive: true, force: true }); // git forgets it, folder stays
  return wt;
}

test('REGRESSION: merge refuses a half-removed worktree and never touches main', async () => {
  const dir = await repoWithCommit();
  const wt = await halfRemovedWorktree(dir, 'summary');
  const before = (await git(dir, ['rev-parse', 'HEAD'])).stdout;
  const statusBefore = (await git(dir, ['status', '--porcelain'])).stdout;

  const res = await mergeWorktree(dir, wt, { label: 'summary' });
  assert.equal(res.ok, false);
  assert.equal(res.gone, true);
  assert.equal((await git(dir, ['rev-parse', 'HEAD'])).stdout, before, 'main must not get a new commit');
  assert.equal((await git(dir, ['status', '--porcelain'])).stdout, statusBefore);
  await assert.rejects(worktreeReport(dir, wt), { code: 'WORKTREE_GONE' });
});

test('discard cleans up a half-removed worktree (folder + branch)', async () => {
  const dir = await repoWithCommit();
  const wt = await halfRemovedWorktree(dir, 'summary');
  const res = await discardWorktree(dir, wt);
  assert.equal(res.ok, true);
  assert.equal(res.leftover, true);
  assert.equal(existsSync(wt), false);
  assert.equal((await git(dir, ['branch', '--list', 'worktree-summary'])).stdout.trim(), '');
  assert.equal((await git(dir, ['worktree', 'list', '--porcelain'])).stdout.includes('summary'), false);
});

test('verifyWorktree / insideWorktreesDir only accept real agent worktrees', async () => {
  const dir = await repoWithCommit();
  const wt = await agentWorktree(dir, 'ok');
  assert.equal(await verifyWorktree(dir, wt), true);
  assert.equal(await verifyWorktree(dir, dir), false); // the project itself
  assert.equal(insideWorktreesDir(dir, path.join(dir, '.claude', 'worktrees')), false);
  assert.equal(insideWorktreesDir(dir, path.join(dir, 'src')), false);
  assert.equal(insideWorktreesDir(dir, path.join(dir, '.claude', 'worktrees', '..', '..', 'src')), false);
  await assert.rejects(discardWorktree(dir, path.join(dir, 'src')), /outside \.claude\/worktrees/);
});

test('status parsers', () => {
  assert.deepEqual(parseStatus('?? a.txt\n M b.txt\nD  c.txt\nR  old.txt -> new.txt\n'), [
    { kind: 'new', path: 'a.txt' }, { kind: 'changed', path: 'b.txt' }, { kind: 'deleted', path: 'c.txt' }, { kind: 'renamed', path: 'new.txt' },
  ]);
  assert.deepEqual(parseNameStatus('A\tx.js\nM\ty.js\nR100\told.js\tnew.js\n'), [
    { kind: 'added', path: 'x.js' }, { kind: 'changed', path: 'y.js' }, { kind: 'renamed', path: 'new.js' },
  ]);
});

test.after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

test('legacy agent review rejects changes to the same path before merge', async () => {
  const { agentReview } = await import('../src/main/git.js');
  const dir = await repoWithCommit();
  const wt = await agentWorktree(dir, 'edited');
  const file = path.join(wt, 'new.txt');
  writeFileSync(file, 'approved');
  const { version } = await agentReview(wt, await worktreeReport(dir, wt));
  writeFileSync(file, 'modified');
  await assert.rejects(mergeWorktree(dir, wt, { label: 'edited', version }), /Review again/);
  assert.equal(readFileSync(file, 'utf8'), 'modified');
});
});
