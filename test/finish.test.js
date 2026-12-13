import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveWorktree, otherAgentIn, createFinisher } from '../src/main/finish.js';

test('finds the worktree whether the session is running or stopped', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pb-finish-'));
  const wt = path.join(root, '.claude', 'worktrees', 'fix-login');
  mkdirSync(wt, { recursive: true });
  const project = { path: root };
  try {
    // running: Claude Code reports the worktree as cwd
    assert.equal(resolveWorktree({ cwd: wt, name: 'x' }, project, null), wt);
    // stopped: cwd is the repo root; use what we remembered...
    assert.equal(resolveWorktree({ cwd: root, name: 'x' }, project, wt), wt);
    // ...or fall back to the session name
    assert.equal(resolveWorktree({ cwd: root, name: 'fix-login' }, project, null), wt);
    // nothing to find
    assert.equal(resolveWorktree({ cwd: root, name: 'gone', shortId: 'abcd1234' }, project, null), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// 2026-12-09: a stopped agent was matched by name to a folder a second, running agent was using.
// "Remove leftovers" emptied that folder before Windows refused to delete it (EBUSY).
test('otherAgentIn: only a different, running agent inside the folder counts', () => {
  const wt = path.join(os.tmpdir(), 'pb-proj', '.claude', 'worktrees', 'fix-login');
  const me = { key: 'a', name: 'fix-login', cwd: path.dirname(wt), pid: null };
  const live = { key: 'b', name: 'helper', cwd: wt, pid: 4268 };
  for (const state of ['working', 'blocked']) {
    const remote = { key: 'codex-b', cwd: wt, pid: null, state };
    assert.equal(otherAgentIn([me, remote], me, wt), remote);
  }
  assert.equal(otherAgentIn([me, live], me, wt), live);
  assert.equal(otherAgentIn([me, { ...live, cwd: path.join(wt, 'src') }], me, wt).key, 'b');
  assert.equal(otherAgentIn([me, { ...live, pid: null }], me, wt), null); // stopped
  assert.equal(otherAgentIn([me, { ...live, cwd: `${wt}-two` }], me, wt), null); // a sibling folder
  assert.equal(otherAgentIn([me, { ...live, cwd: path.dirname(wt) }], me, wt), null); // the parent
  assert.equal(otherAgentIn([{ ...me, cwd: wt, pid: 1 }], me, wt), null); // itself
  assert.equal(otherAgentIn([live], me, null), null);
});

test('a folder another agent is running in is never merged or deleted, only forgotten', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pb-finish-'));
  const wt = path.join(root, '.claude', 'worktrees', 'fix-login');
  mkdirSync(wt, { recursive: true });
  writeFileSync(path.join(wt, 'keep.txt'), 'x');
  const me = { key: 'a', shortId: 'aaaa1111', name: 'fix-login', cwd: root, pid: null };
  const live = { key: 'b', shortId: 'bbbb2222', name: 'helper', cwd: wt, pid: 4268 };
  const calls = [];
  const adapter = {
    list: async () => [me, live],
    stop: async (s) => calls.push(`stop ${s.shortId}`),
    remove: async (s) => (calls.push(`rm ${s.shortId}`), { removed: true, message: 'removed' }),
  };
  const finisher = createFinisher({ adapter });
  try {
    const rep = await finisher.inspect(me, { path: root }, wt);
    assert.equal(rep.ok, true);
    assert.equal(rep.shared, 'helper');
    for (const step of [finisher.discard, finisher.merge]) {
      const res = await step(me, { path: root }, wt);
      assert.equal(res.ok, false);
      assert.match(res.error, /helper/);
    }
    assert.deepEqual(calls, [], 'nothing stopped or removed');
    assert.equal(existsSync(path.join(wt, 'keep.txt')), true, 'the folder is untouched');

    assert.deepEqual(await finisher.forgetOnly(me), { ok: true });
    assert.deepEqual(calls, ['stop aaaa1111', 'rm aaaa1111']);
    assert.equal(existsSync(path.join(wt, 'keep.txt')), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
