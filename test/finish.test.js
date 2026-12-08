import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveWorktree } from '../src/main/finish.js';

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
