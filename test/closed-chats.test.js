import test from 'node:test';
import assert from 'node:assert/strict';
import { createClosedChats, endChat } from '../src/main/closed-chats.js';
import { createMonitor } from '../src/main/monitor.js';
import { sessionCapabilities } from '../src/main/session-capabilities.js';
import { openSession } from '../src/main/open-session.js';
import { openDb } from '../src/main/db.js';
import { visibleProjects } from '../src/shared/visibility.js';
import { sessionLine } from '../src/shared/session-labels.js';
import { historyRows } from '../src/shared/history.js';
import { closeChatLines } from '../src/shared/session-operations.js';

const store = () => {
  const kept = {};
  return { kept, getSetting: (k, f) => k in kept ? JSON.parse(kept[k]) : f, putSetting: (k, v) => { kept[k] = JSON.stringify(v); } };
};
const claude = (more = {}) => ({ tool: 'claude-code', key: 'abcd-1', shortId: 'abcd', kind: 'background', name: 'Discovery', pid: null, state: 'blocked', ...more });

test('a closed chat stays closed after a restart, until it does something again', () => {
  const db = store();
  let t = 100;
  const chats = createClosedChats(db, { now: () => t });
  assert.equal(chats.has('a'), false);
  chats.close('a');
  assert.equal(chats.has('a', { activeAt: 90 }), true);
  assert.equal(createClosedChats(db).has('a', { activeAt: 100 }), true);
  assert.equal(chats.has('a', { activeAt: 101 }), false); // it said something
  assert.equal(createClosedChats(db).has('a', { activeAt: 90 }), false); // and that is remembered
  chats.close('a');
  assert.equal(chats.has('a', { running: true, activeAt: 1 }), false);
  for (t = 200; t < 700; t++) chats.close('k' + t);
  assert.equal(Object.keys(JSON.parse(db.kept['chats.closed'])).length, 400);
  assert.ok(chats.has('k699') && !chats.has('k200'));
});

test('unreadable saved data closes nothing', () => {
  assert.equal(createClosedChats({ getSetting: () => ({ a: 'soon', b: null }), putSetting() {} }).has('a'), false);
  assert.equal(createClosedChats({ getSetting: () => null, putSetting() {} }).has('a'), false);
});

test('closing a transcript file cannot bring back a chat until a new record arrives', async t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.addProject('Demo', process.cwd());
  const chats = createClosedChats(db, { now: () => 5000 });
  chats.close('codex-test');
  let time = 4000;
  const monitor = createMonitor({ db, chats, onSnapshot() {}, adapter: {
    list: async () => [{ key: 'codex-test', tool: 'codex', resumeId: 'test', cwd: process.cwd(), state: 'done', activeAt: 6000 }],
    readTranscript: async () => ({ lastActivityAt: new Date(time).toISOString() }),
  } });
  const shown = () => visibleProjects(monitor.current().projects, false)[0].sessions.length;
  await monitor.poll();
  assert.equal(shown(), 0);
  time = 7000;
  await monitor.poll();
  assert.equal(shown(), 1);
});

test('ending a chat waits for its program, and one that isn’t running is left alone', async () => {
  const calls = [];
  const adapter = { stop: async (s) => calls.push(s.shortId), list: async () => [{ key: 'abcd-1', pid: calls.length++ < 3 ? 5 : null }] };
  assert.equal(await endChat(claude(), adapter), true);
  assert.deepEqual(calls, []);
  assert.equal(await endChat(claude({ pid: 5 }), adapter, { every: 0 }), true);
  assert.equal(await endChat(claude({ pid: 5 }), { stop: async () => {}, list: async () => [{ key: 'abcd-1', pid: 5 }] }, { every: 0, tries: 3 }), false);
  await assert.rejects(endChat(claude({ pid: 5 }), { stop: async () => { throw new Error('no'); } }), /no/);
});

test('every chat BuildSpace can’t show in a terminal of its own can still be closed', () => {
  for (const state of ['blocked', 'done', 'stopped', 'working', 'failed']) assert.ok(sessionCapabilities(claude({ state })).close, state);
  assert.equal(sessionCapabilities(claude({ kind: 'interactive', pid: 7 })).close, false); // its own terminal closes it
  for (const tool of ['codex', 'antigravity']) {
    const s = { tool, key: tool + '-1', resumeId: '1', kind: 'interactive' };
    assert.equal(sessionCapabilities({ ...s, state: 'done' }).close, true);
    assert.equal(sessionCapabilities({ ...s, state: 'working', activity: 'busy' }).close, false);
  }
});

test('a closed chat leaves the list and the counts, and stays in Session history', async (t) => {
  const db = openDb(':memory:');
  const project = db.addProject('Demo', process.cwd()), chats = createClosedChats(db, { now: () => 5000 });
  let row = { ...claude(), cwd: process.cwd(), activeAt: 1000 }, snap;
  const mon = createMonitor({ db, chats, onSnapshot: (s) => { snap = s; }, adapter: { list: async () => [row], readTranscript: async () => null, listSubagents: async () => [] } });
  t.after(() => mon.stop());
  await mon.poll();
  assert.equal(snap.projects[0].counts['needs-you'], 1);
  chats.close(row.key);
  await mon.poll();
  assert.equal(snap.projects[0].counts['needs-you'], 0);
  assert.equal(sessionLine(snap.projects[0].sessions[0]), 'Claude Code · Closed');
  for (const all of [false, true]) {
    const [p] = visibleProjects(snap.projects, all);
    assert.deepEqual([p.sessions.length, p.hiddenCount], [0, 0]);
  }
  assert.deepEqual(historyRows(snap.projects, []).map((r) => [r.name, r.status]), [['Discovery', 'Closed']]);
  row = { ...row, pid: 9, state: 'working', activity: 'busy' }; // someone carried on with it
  await mon.poll();
  assert.equal(visibleProjects(snap.projects, false)[0].sessions.length, 1);
  assert.ok(project);
});

test('a chat whose folder is gone says so, and a stopped one opens again only when asked for', async () => {
  const open = (session, exists) => openSession(session.key, {
    monitor: { findSession: () => ({ session, capabilities: sessionCapabilities(session), project: { id: 1 } }) },
    adapter: { attachSpec: async (s) => ({ cwd: s.cwd }) }, folderExists: () => exists,
    terminals: { findBySession: () => null, findByKey: () => null, open: () => 3 },
  });
  assert.deepEqual(await open(claude({ cwd: 'x' }), false), { ok: false, gone: true, error: 'The folder this chat worked in no longer exists.' });
  assert.deepEqual(await open(claude({ cwd: 'x', state: 'stopped' }), true), { ok: true, termId: 3 });
});

test('the card says what ends, what stays and what isn’t merged', () => {
  const lines = (more) => closeChatLines({ appState: 'needs-you', alive: false, ...more }).join(' ');
  assert.match(lines({}), /isn’t running.*Session history/);
  assert.match(lines({ alive: true }), /still runs in the background/);
  assert.match(lines({ alive: true, appState: 'working' }), /that work stops/);
  assert.match(lines({ worktree: 'Main', changedFiles: 3 }), /3 changed files .* stay in the copy “Main”.*Review & merge/);
  assert.match(lines({ worktree: 'Main', changedFiles: null }), /“Main” isn’t deleted/);
  assert.doesNotMatch(lines({ worktree: 'Main', changedFiles: 0 }), /Main/);
});
