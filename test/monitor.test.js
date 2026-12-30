import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/main/db.js';
import { sessionStates, transitions } from '../src/main/notify.js';
import { createMonitor } from '../src/main/monitor.js';
import { visibleProjects } from '../src/shared/visibility.js';

const project = 'C:\\Throwaway\\demo';
function setup() {
  const db = openDb(':memory:');
  db.addProject('demo', project);
  let state = 'done';
  const adapter = {
    list: async () => [{
      key: 'k1', shortId: 'abcd1234', name: 'fix', kind: 'background',
      cwd: `${project}\\.claude\\worktrees\\fix`, pid: null, state, activity: 'idle', waitingFor: null, startedAt: 1,
    }],
    readTranscript: async () => null,
    listSubagents: async () => [],
  };
  let calls = 0;
  const snaps = [];
  const mon = createMonitor({
    adapter,
    db,
    changedFiles: async () => {
      calls++;
      return 3;
    },
    onSnapshot: (s) => snaps.push(s),
  });
  return { mon, setState: (s) => (state = s), calls: () => calls, last: () => snaps.at(-1) };
}
const settle = () => new Promise((r) => setTimeout(r, 20));

test('an empty transcript is searchable but gets no separate row until it runs or opens', async t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.addProject('Demo', project);
  let open = false, working = false;
  const mon = createMonitor({ db, isOpen: () => open, onSnapshot() {}, adapter: {
    list: async () => [{ key: 'codex-test', resumeId: 'test', tool: 'codex', cwd: project, activity: working ? 'busy' : 'idle' }],
    readTranscript: async () => ({ steps: [] }),
  } });
  const visible = () => visibleProjects(mon.current().projects, true)[0];
  await mon.poll();
  assert.equal(mon.current().projects[0].sessions.length, 1);
  assert.equal(visible().sessions.length, 0);
  assert.equal(visible().counts.idle, 0);
  open = true;
  await mon.refresh();
  assert.equal(visible().sessions.length, 1);
  open = false;
  working = true;
  await mon.poll();
  assert.equal(visible().sessions[0].appState, 'working');
});

test('a late file count for an older reply cannot replace the new one', async t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.addProject('Demo', project);
  let reply = 0;
  const counts = [];
  const mon = createMonitor({ db, onSnapshot() {}, changedFiles: () => new Promise(resolve => counts.push(resolve)), adapter: {
    list: async () => [{ key: 'a', cwd: project, kind: 'background', shortId: 'a', state: 'done', turnId: String(++reply) }],
    readTranscript: async () => null, listSubagents: async () => [],
  } });
  await mon.poll();
  await mon.poll();
  counts[1](2);
  counts[0](99);
  await settle();
  assert.equal(mon.current().projects[0].sessions[0].changedFiles, 2);
});

test('a fresh monitor keeps the same review but notices a new turn completed while away', async t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.addProject('Demo', project);
  const start = async turnId => {
    const mon = createMonitor({ db, onSnapshot() {}, adapter: {
      list: async () => [{ key: 'k', cwd: project, tool: 'codex', state: 'done', turnId }],
      readTranscript: async () => null,
    } });
    await mon.poll();
    return mon.current().projects[0].sessions[0];
  };
  db.setReviewed('k', true); // migrated flag
  assert.equal((await start('one')).reviewed, true);
  db.setDisplayName('k', 'Renamed');
  assert.equal((await start('one')).reviewed, true);
  assert.equal((await start('two')).reviewed, false);
  assert.equal(db.isReviewed('k'), false);
});

test('polls wait for terminal matching, publish in order and check quiet sessions once per poll', async t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.addProject('Demo', project);
  let release, calls = 0;
  const first = new Promise(resolve => { release = resolve; });
  const seen = [], changes = [];
  const mon = createMonitor({ db, adapter: {
    list: async () => [{ key: 'a', cwd: project, state: ++calls === 1 ? 'working' : 'done' }],
    readTranscript: async () => null, listSubagents: async () => [],
  }, onSessions: async () => { if (calls === 1) await first; },
  onPoll: snap => seen.push(snap.projects[0].sessions[0].rawState),
  onSnapshot: snap => changes.push(snap.projects[0].sessions[0].rawState) });
  const polls = [mon.poll(), mon.poll(), mon.poll()];
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.deepEqual(changes, []);
  release();
  await Promise.all(polls);
  assert.deepEqual(seen, ['working', 'done', 'done']);
  assert.deepEqual(changes, ['working', 'done']);
});

test('closing the app during a check is not an error', async () => {
  const db = openDb(':memory:');
  db.addProject('demo', project);
  let answer;
  const mon = createMonitor({ db, onSnapshot() {}, adapter: {
    list: async () => [{ key: 'k1', shortId: 'abcd1234', name: 'fix', kind: 'background', cwd: project, pid: null, state: 'done', activity: 'idle', waitingFor: null, startedAt: 1 }],
    readTranscript: () => new Promise((r) => { answer = r; }),
    listSubagents: async () => [],
  } });
  const running = mon.start();
  while (!answer) await new Promise((r) => setImmediate(r));
  mon.stop();
  db.close();
  answer(null);
  await running;
});

test('counts changed files once per finish, not on every poll', async () => {
  const t = setup();
  await t.mon.poll();
  await settle();
  await t.mon.poll();
  await t.mon.poll();
  assert.equal(t.calls(), 1);
  assert.equal(t.last().projects[0].sessions[0].changedFiles, 3);
});

test('recounts after the agent works again and finishes again', async () => {
  const t = setup();
  await t.mon.poll();
  await settle();
  t.setState('working');
  await t.mon.poll();
  assert.equal(t.last().projects[0].sessions[0].changedFiles, null);
  t.setState('done');
  await t.mon.poll();
  await settle();
  assert.equal(t.calls(), 2);
});

test('a name you gave the agent replaces its own, and clearing it goes back', async () => {
  const db = openDb(':memory:');
  db.addProject('demo', project);
  db.setReviewed('k1', true);
  const adapter = {
    list: async () => [{
      key: 'k1', shortId: 'abcd1234', name: 'fix', kind: 'background',
      cwd: `${project}\\.claude\\worktrees\\fix`, pid: 1, state: 'done', activity: 'idle', waitingFor: null, startedAt: 1,
    }],
    readTranscript: async () => null,
    listSubagents: async () => [],
  };
  const snaps = [];
  const mon = createMonitor({ adapter, db, onSnapshot: (s) => snaps.push(s) });
  const session = () => snaps.at(-1).projects[0].sessions[0];
  await mon.poll();
  assert.equal(session().name, 'fix');

  db.setDisplayName('k1', 'Login bug');
  await mon.refresh();
  assert.equal(session().name, 'Login bug');
  assert.equal(session().ownName, 'fix');
  assert.equal(session().worktree, 'fix'); // the worktree keeps its real name
  assert.equal(session().reviewed, true); // renaming doesn't touch "reviewed"

  db.setDisplayName('k1', null);
  await mon.refresh();
  assert.equal(session().name, 'fix');
});

test('no Claude Code on the PC is not an error: projects show with no sessions', async () => {
  const db = openDb(':memory:');
  db.addProject('demo', project);
  const missing = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
  const snaps = [];
  const logs = [];
  const mon = createMonitor({
    adapter: { list: async () => { throw missing; }, readTranscript: async () => null, listSubagents: async () => [] },
    db,
    onSnapshot: (s) => snaps.push(s),
    log: (m) => logs.push(m),
  });
  await mon.poll();
  await mon.poll();
  assert.equal(snaps.at(-1).error, null);
  assert.equal(snaps.at(-1).projects.length, 1);
  assert.equal(snaps.at(-1).projects[0].sessions.length, 0);
  assert.equal(logs.filter((m) => /not found/.test(m)).length, 1, 'logged once, not on every poll');
});

test('other Claude Code failures are still reported', async () => {
  const db = openDb(':memory:');
  const snaps = [];
  const mon = createMonitor({
    adapter: { list: async () => { throw new Error('agents: unexpected output'); }, readTranscript: async () => null, listSubagents: async () => [] },
    db,
    onSnapshot: (s) => snaps.push(s),
  });
  await mon.poll();
  assert.match(snaps.at(-1).error, /Could not read sessions/);
});

for (const tool of ['codex', 'claude-code']) {
  test(tool + ' needs review and alerts once when a follow-up completes between polls', async t => {
    const db = openDb(':memory:');
    t.after(() => db.close());
    db.addProject('demo', project);
    let reply = 1;
    let missing = false;
    const adapter = {
      list: async () => [{ key: 'k', cwd: project, tool, state: 'done', turnId: tool === 'codex' ? 'turn-' + reply : null }],
      readTranscript: async () => missing ? null : { lastText: 'same', lastTextAt: new Date(reply * 1000).toISOString() },
      listSubagents: async () => [],
    };
    let previous = new Map();
    const events = [];
    const mon = createMonitor({ db, adapter, onSnapshot(snapshot) {
      const next = sessionStates(snapshot);
      events.push(...transitions(previous, next));
      previous = next;
    } });
    await mon.poll();
    db.setReviewed('k', true);
    db.setDisplayName('k', 'Renamed');
    await mon.refresh();
    missing = true;
    await mon.poll();
    missing = false;
    await mon.poll();
    assert.equal(db.isReviewed('k'), true);
    assert.deepEqual(events, []);
    reply++;
    await mon.poll();
    await mon.poll();
    assert.equal(db.isReviewed('k'), false);
    assert.equal(previous.get('k').appState, 'needs-you');
    assert.deepEqual(events.map(e => e.kind), ['finished']);
  });
}
