import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClaudeCodeAdapter } from '../src/main/adapters/claude-code/index.js';

const said = (text) => JSON.stringify({ type: 'user', timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: text } }) + '\n';

test('a conversation is found as soon as it starts, and one that moved is found by looking everywhere', async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'bs-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const put = (dir, key, text) => {
    mkdirSync(path.join(home, 'projects', dir), { recursive: true });
    writeFileSync(path.join(home, 'projects', dir, key + '.jsonl'), said(text));
  };
  put('C--elsewhere', 'other', 'hi');
  let time = 1_000_000;
  const a = createClaudeCodeAdapter({ claudeHome: home, now: () => time });
  const fresh = { key: 'aaaa', cwd: 'C:\\Projects\\My shop' }, moved = { key: 'bbbb', cwd: 'C:\\Projects\\My shop' };
  assert.equal(await a.readTranscript(fresh), null); // open, but nothing said yet
  assert.equal(await a.readTranscript(moved), null);
  put('C--Projects-My-shop', 'aaaa', 'Build it');
  put('C--Projects-My-shop--claude-worktrees-x', 'bbbb', 'Fix it');
  assert.equal((await a.readTranscript(fresh))?.prompt, 'Build it'); // straight away
  assert.equal(await a.readTranscript(moved), null); // looked everywhere a moment ago
  time += 21_000;
  assert.equal((await a.readTranscript(moved))?.prompt, 'Fix it');
});
