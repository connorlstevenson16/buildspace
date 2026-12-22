import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/main/db.js';
import { createMonitor } from '../src/main/monitor.js';
import { createCodexAdapter } from '../src/main/adapters/codex/index.js';
import { pastSessions } from '../src/main/history.js';
import { historyRows, filterHistory } from '../src/shared/history.js';

function scratch(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'buildspace-history-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test('both providers survive restart without prompt fallbacks, transcript content or stale live status', async t => {
  const cwd = scratch(t);
  const file = path.join(cwd, 'history.db');
  let db = openDb(file);
  const p = db.addProject('Demo', cwd);
  const sessions = [{ key: 'abc', tool: 'claude-code', cwd, startedAt: 12, name: 'Layout' },
    { key: 'codex-def', tool: 'codex', cwd, startedAt: 15, state: 'working' }];
  const monitor = createMonitor({ db, adapter: {
    list: async () => sessions, readTranscript: async () => ({ prompt: 'private input', lastText: 'private reply' }),
    listSubagents: async () => [],
  }, onSnapshot() {} });
  await monitor.poll();
  sessions.length = 0;
  await monitor.poll();
  assert.equal(monitor.current().projects[0].sessions.length, 0);
  db.close();
  db = openDb(file);
  const past = pastSessions(db, []);
  assert.equal(past.length, 2);
  assert.equal(JSON.stringify(past).includes('private'), false);
  assert.equal(past[1].name, 'Layout');
  db.setDisplayName('abc', 'Dark mode');
  assert.equal(pastSessions(db, [])[1].name, 'Dark mode');
  db.removeProject(p.id);
  db.addProject('Demo', cwd);
  assert.deepEqual(pastSessions(db, []), []);
  db.close();
});

test('per-project retention keeps the latest 250 and updates existing sessions', () => {
  const db = openDb(':memory:');
  db.addProject('Demo', 'demo');
  for (let i = 0; i <= 250; i++) db.rememberSession('demo', { key: String(i) },
    { tool: 'codex', activeAt: i, worktree: null });
  db.rememberSession('demo', { key: '5' }, { tool: 'codex', activeAt: 501, worktree: 'copy' });
  const rows = db.history('demo');
  assert.equal(rows.length, 250);
  assert.equal(rows[0].worktree, 'copy');
  assert.equal(rows.some(r => r.key === '0'), false);
  db.close();
});

test('old Codex metadata is on demand, rechecked on resume and never reported live', async t => {
  const home = scratch(t);
  const dir = path.join(home, 'sessions');
  fs.mkdirSync(dir);
  const file = path.join(dir, 'rollout-sample.jsonl');
  const sample = fs.readFileSync(new URL('../spike/fixtures/codex-rollout-failed-turn.jsonl', import.meta.url), 'utf8');
  fs.writeFileSync(file, sample);
  fs.utimesSync(file, 1, 1);
  const adapter = createCodexAdapter({ home });
  assert.deepEqual(await adapter.list(), []);
  const old = await adapter.history();
  assert.equal(old.length, 1);
  const db = openDb(':memory:');
  assert.deepEqual(pastSessions(db, old), []);
  db.addProject('Demo', old[0].cwd);
  assert.equal(pastSessions(db, old)[0].resumable, true);
  assert.equal((await adapter.historicalSession(old[0].key)).cwd, old[0].cwd);
  assert.deepEqual(await adapter.list(), []);
  fs.writeFileSync(file, sample.replaceAll('buildspace-codex-spike', 'elsewhere'));
  assert.equal(await adapter.historicalSession(old[0].key), null);
  fs.unlinkSync(file);
  assert.equal(await adapter.historicalSession(old[0].key), null);
  db.close();
});

test('current rows win, including hidden sessions, and search combines project, tool, ID and workspace', () => {
  const projects = [{ id: 1, name: 'Demo', sessions: [
    { key: 'abc', name: 'New label', tool: 'claude-code', rawState: 'done', reviewed: true, activeAt: 6 },
  ] }, { id: 2, name: 'Shop', sessions: [] }];
  const rows = historyRows(projects, [{ projectId: 1, key: 'abc', name: 'Old label' },
    { projectId: 2, key: 'codex-def', tool: 'codex', worktree: 'Theme', activeAt: 10 },
    { projectId: 2, key: 'antigravity-ghi12345', tool: 'antigravity', activeAt: 8 },
    { projectId: 3, key: 'gone' }]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].status, 'History');
  assert.equal(rows[1].provider, 'Antigravity');
  assert.equal(rows[1].name, 'Session ghi12345');
  assert.equal(rows[2].status, 'Reviewed');
  assert.equal(filterHistory(rows, 'demo NEW reviewed', '1', 'claude-code').length, 1);
  assert.equal(filterHistory(rows, 'def THEME', '', 'codex').length, 1);
  assert.equal(filterHistory(rows, 'antigravity ghi', '2', 'antigravity').length, 1);
  assert.equal(filterHistory(rows, 'theme', '1', '').length, 0);
});

test('failed history storage cannot interrupt live monitoring', async () => {
  const db = openDb(':memory:');
  db.addProject('Demo', 'demo');
  db.rememberSession = () => { throw new Error('unavailable'); };
  const logs = [];
  const monitor = createMonitor({ db, adapter: {
    list: async () => [{ key: 'abc', cwd: 'demo', state: 'working' }],
    readTranscript: async () => null, listSubagents: async () => [],
  }, log: message => logs.push(message), onSnapshot() {} });
  await monitor.poll();
  assert.match(logs[0], /history/);
  assert.equal(monitor.current().projects[0].sessions[0].appState, 'working');
  db.close();
});
