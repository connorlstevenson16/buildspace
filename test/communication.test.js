import { createTeamController } from '../src/main/team.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDb } from '../src/main/db.js';
import { messageReply } from '../src/main/message-protocol.js';

// Deterministic transport boundary for races and failures. No provider login.
function setup(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'bs-messages-'));
  const file = path.join(cwd, 'scratch.db');
  let db = openDb(file);
  t.after(() => { db.close(); rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); });
  const project = db.addProject('scratch', cwd);
  const views = new Map(), prompts = [], replies = [];
  const managed = { find: (id, key) => id === project.id && views.get(key) };
  const monitor = { current: () => null, findSession: key => ({
    project, session: { key, cwd, tool: views.get(key).provider, kind: 'structured' },
  }) };
  const api = db.orchestration(project.id, monitor);
  assert.throws(() => api.communication('run', managed));
  api.configure('orchestrated');
  function enroll(key, kind, parent) {
    const view = {
      key, cwd, provider: parent ? 'codex' : 'claude-code', workspaceId: null, projectId: project.id,
      disconnected: false, busy: false, pending: () => [], snapshot: () => ({ events: [] }),
      sendDirect: text => prompts.push([key, text]),
      async send(prompt, guard) {
        view.before?.();
        guard();
        prompts.push([key, JSON.parse(prompt.split('\n').at(-1))]);
        view.after?.();
        const type = replies.shift();
        return { turnId: 'turn' + prompts.length, status: 'completed',
          text: typeof type === 'string' ? JSON.stringify({ type, content: type + ' text' }) : JSON.stringify(type) };
      },
    };
    views.set(key, view);
    return api.enroll({ sessionKey: key, kind, parent, name: key, role: key });
  }
  const lead = enroll('lead', 'sun'), worker = enroll('worker', 'planet', lead);
  const peer = enroll('peer', 'planet', lead), moon = enroll('helper', 'moon', worker);
  const run = api.startRun({ lead, objective: 'test' });
  const user = api.user(run);
  const add = (id, assignee, dependencies = []) => user.addTask({ id, title: id, assignee,
    instructions: 'read', description: 'worker only', criteria: 'report', dependencies });
  add('job', worker);
  add('child', moon);
  add('later', peer, ['job']);
  api.runState(run, 'running', 'test plan');
  const broker = api.communication(run, managed);
  const reopen = sql => {
    db.close();
    const raw = new DatabaseSync(file);
    try { raw.exec(sql); } finally { raw.close(); }
    db = openDb(file);
    return db.orchestration(project.id, monitor);
  };
  const controller = createTeamController({ db, managed, monitor, changed() {} });
  const act = (action, args = {}) => controller.act(project.id, { action, run, revision: api.preferences().revision, ...args });
  return { act, controller, project, api, run, user, lead, worker, peer, moon, broker, views, prompts, replies, reopen, managed };
}

test('approved route binds identities and receipts, keeps review and user acknowledgement separate', async t => {
  const { api, broker, user, lead, worker, replies, prompts } = setup(t);
  assert.throws(() => broker.delegate('later'), /Prerequisites/);
  const first = broker.delegate('job');
  assert.throws(() => broker.delegate('job'));
  replies.push('assignment', 'completion', 'summary');
  const pending = broker.relay(first);
  await assert.rejects(broker.deliver(first));
  const inbox = await pending;
  const s = api.snapshot();
  assert.deepEqual(s.messages.map(m => m.sender), [null, lead, worker, lead]);
  assert.deepEqual(s.dispatch.map(d => d.turn), ['turn1', 'turn2', 'turn3', null]);
  assert.deepEqual(prompts.map(([, p]) => p.task.description), [undefined, 'worker only', undefined]);
  assert.equal(s.tasks[0].status, 'review');
  assert.throws(() => broker.delegate('later'));
  user.transition('job', 'completed');
  broker.acknowledge(inbox);
  assert.throws(() => broker.acknowledge(inbox));
  assert(broker.delegate('later'));
});

test('moon reports through its own planet and then the Sun', async t => {
  const { broker, prompts, replies } = setup(t);
  replies.push('assignment', 'completion', 'summary', 'summary');
  await broker.relay(broker.delegate('child'), 4);
  assert.deepEqual(prompts.map(p => p[0]), ['worker', 'helper', 'worker', 'lead']);
});

test('bounded clarification pauses and resumes a task through its parent', async t => {
  const { broker, replies, api } = setup(t);
  replies.push('assignment', 'question', 'answer', 'completion', 'summary');
  const next = await broker.relay(broker.delegate('job'));
  assert.equal(api.snapshot().tasks[0].status, 'blocked');
  await assert.rejects(broker.relay(next, 7));
  await broker.relay(next, 2);
  assert.equal(api.snapshot().tasks[0].status, 'review');
});

test('peer replies are routed back to the author, unrelated helpers cannot be addressed', async t => {
  const { broker, worker, peer, moon, replies, prompts } = setup(t);
  const request = { id: 'peer', from: worker, to: peer, topic: 'review' };
  assert.throws(() => broker.discuss({ ...request, from: moon }));
  const id = broker.discuss(request);
  assert.throws(() => broker.discuss(request));
  replies.push('review-request', 'review-result', 'summary');
  await broker.relay(id);
  assert.deepEqual(prompts.map(p => p[0]), ['worker', 'peer', 'worker']);
});

test('takeover during preflight prevents writing and creates a separate intervention notice', async t => {
  const { api, broker, views, worker, prompts, replies } = setup(t);
  views.get('lead').before = () => api.control(worker, true);
  await assert.rejects(broker.deliver(broker.delegate('job')));
  assert.equal(prompts.length, 0);
  delete views.get('lead').before;
  replies.push('ack');
  const notice = api.snapshot().messages.at(-1);
  assert.equal(notice.type, 'control-acquired');
  assert.equal(await broker.deliver(notice.id), null);
  api.control(worker, false, 'changed scope');
  assert.equal(api.snapshot().messages.at(-1).type, 'control-released');
});

test('late result cannot reverse takeover or trigger further delivery', async t => {
  const { api, broker, views, worker, replies } = setup(t);
  views.get('worker').after = () => api.control(worker, true);
  replies.push('assignment', 'completion');
  await assert.rejects(broker.relay(broker.delegate('job')));
  const s = api.snapshot();
  assert.equal(s.tasks[0].reconcile, 1);
  assert.equal(s.dispatch[1].status, 'uncertain');
  assert(!s.messages.some(m => m.type === 'completion'));
});

test('malformed or privileged responses cannot change the route or approve work', async t => {
  for (const raw of ['hello', '[]', '{"type":"approval","content":"yes"}', '{"type":"completion","content":""}']) {
    assert.throws(() => messageReply('work', raw));
  }
  const { api, broker, replies, lead } = setup(t);
  replies.push('assignment', { type: 'completion', content: 'yes', sender: lead });
  await assert.rejects(broker.relay(broker.delegate('job')), /Invalid reply/);
  assert.equal(api.snapshot().tasks[0].reconcile, 1);
  assert.equal(api.snapshot().tasks[0].status, 'blocked');
  assert.equal(api.snapshot().messages.length, 2);
});

test('paused, cancelled and unavailable routes do not send', async t => {
  const { api, user, run, broker, views, prompts } = setup(t);
  const id = broker.delegate('job');
  api.runState(run, 'paused');
  await assert.rejects(broker.deliver(id));
  api.runState(run, 'running');
  user.transition('job', 'cancelled');
  await assert.rejects(broker.deliver(id));
  assert.equal(api.snapshot().messages.at(-1).type, 'cancellation');
  views.get('helper').projectId++;
  const child = broker.delegate('child');
  await assert.rejects(broker.deliver(child));
  // Never attempted, so it waits for the channel instead of stranding the task.
  assert.equal(api.snapshot().dispatch.at(-1).status, 'queued');
  await assert.rejects(broker.deliver(child));
  assert.equal(prompts.length, 0);
});

test('restart freezes in-flight work, never resends or acknowledges an abandoned reservation', async t => {
  const { broker, run, managed, reopen, replies } = setup(t);
  replies.push('assignment');
  const work = await broker.deliver(broker.delegate('job'));
  const reserved = broker.delegate('child');
  const restored = reopen(`UPDATE orch_dispatch SET status='sent' WHERE stage='work';
    UPDATE orch_tasks SET status='working' WHERE id='job';
    UPDATE orch_dispatch SET status='reserved' WHERE status='queued';`);
  const s = restored.snapshot();
  assert.deepEqual(s.dispatch.map(d => d.status), ['acknowledged', 'uncertain', 'failed']);
  assert.equal(s.tasks[0].reconcile, 1);
  const after = restored.communication(run, managed);
  for (const id of [work, reserved]) await assert.rejects(after.deliver(id));
});

test('v1 migration preserves historical records without routing them', async t => {
  const { user, worker, reopen, run, managed } = setup(t);
  user.message({ id: 'old', recipient: worker, type: 'question', content: 'old' });
  const restored = reopen('ALTER TABLE session_meta DROP COLUMN reviewed_completion; DROP TABLE crew_asks; DROP TABLE crew_control; DROP TABLE crew_log; DROP TABLE crew_mail; DROP TABLE crew_tasks; DROP TABLE crew_goals; DROP TABLE crew_rules; DROP TABLE crew_updates; DROP TABLE crew; ALTER TABLE workspaces DROP COLUMN ai; ALTER TABLE workspaces DROP COLUMN step; DROP TABLE orch_checks; DROP TABLE orch_tests; DROP TABLE orch_work; DROP TABLE orch_workspaces; DROP TABLE orch_requests; DROP TABLE orch_coordination; DROP TABLE orch_preferences; DROP TABLE orch_dispatch; DROP INDEX orch_one_delegation; PRAGMA user_version=1');
  assert.equal(restored.snapshot().messages[0].content, 'old');
  await assert.rejects(restored.communication(run, managed).deliver('old'));
});

test('live blocker fixture stays blocked until an explicit follow-up, even after lead summary', async t => {
  const { api, broker, replies, prompts } = setup(t);
  replies.push(...JSON.parse(readFileSync(new URL('../spike/fixtures/communication.json', import.meta.url))));
  await broker.relay(broker.delegate('job'));
  const s = api.snapshot();
  assert.equal(s.tasks[0].status, 'blocked');
  assert(s.messages.at(-1).content.includes('TESTTRACE'));
  const report = s.messages[2].id;
  const next = broker.followUp(report, 'Times are in seconds.');
  assert.throws(() => broker.followUp(report, 'duplicate'));
  replies.push('completion', 'summary');
  await broker.relay(next);
  assert.equal(prompts[3][1].from, 'local user');
  assert.equal(api.snapshot().tasks[0].status, 'review');
});

test('direct intervention invalidates previously queued exchanges and notifies the Sun', async t => {
  const { api, user, worker, peer, broker } = setup(t);
  const id = broker.discuss({ from: peer, to: worker, topic: 'question' });
  user.message({ id: 'human', type: 'intervention', recipient: worker, content: 'hold' });
  await assert.rejects(broker.deliver(id), /Stale/);
  assert.equal(api.snapshot().dispatch.at(-1).stage, 'notice');
  assert.equal(api.snapshot().tasks[0].reconcile, 1);
});

test('busy lead leaves a second delegation queued and a disconnect fails closed', async t => {
  const { api, broker, views, replies, prompts } = setup(t);
  const id = broker.delegate('job');
  const lead = views.get('lead');
  lead.busy = true;
  await assert.rejects(broker.deliver(id), /busy/);
  assert.equal(api.snapshot().dispatch[0].status, 'queued');
  lead.busy = false;
  replies.push('assignment');
  const next = await broker.deliver(id);
  views.get('worker').disconnected = true;
  await assert.rejects(broker.deliver(next), /unavailable/);
  assert.equal(prompts.length, 1);
});

test('project policy is explicit, revision checked, durable and independent of continuous execution', async t => {
  const { api, act, reopen, prompts } = setup(t);
  assert.equal(api.preferences().policy, 'approval');
  await assert.rejects(act('mode', { policy: 'autonomous' }), /Confirm/);
  await act('mode', { policy: 'autonomous', confirmed: true });
  assert.equal(api.snapshot().runs[0].status, 'paused');
  await assert.rejects(act('resume', { revision: 0, confirmed: true }), /changed/);
  await act('notifications', { value: 'inspect' });
  await assert.rejects(act('notifications', { value: 'unknown' }));
  const after = reopen('SELECT 1');
  assert.deepEqual(after.preferences(), { policy: 'autonomous', revision: 1, notifications: 'inspect' });
  assert.equal(after.mode(), 'orchestrated');
  assert.equal(prompts.length, 0);
});

test('approval mode sends just one turn even if a larger budget is supplied', async t => {
  const { api, act, replies, prompts } = setup(t);
  await assert.rejects(act('delegate', { task: 'job' }));
  replies.push('assignment', 'completion', 'summary');
  await act('delegate', { task: 'job', confirmed: true, limit: 900 });
  assert.equal(prompts.length, 1);
  const message = api.snapshot().messages.at(-1).id;
  await act('mode', { policy: 'autonomous', confirmed: true });
  await assert.rejects(act('deliver', { confirmed: true, message }));
  await act('resume', { confirmed: true });
  await act('deliver', { confirmed: true, message });
  assert.equal(prompts.length, 3);
  assert.equal(api.snapshot().tasks[0].status, 'review');
});

test('changing policy during preflight invalidates a previous broker even after resuming', async t => {
  const { api, act, broker, prompts, views, run } = setup(t);
  await act('mode', { policy: 'autonomous', confirmed: true });
  api.runState(run, 'running');
  assert.throws(() => broker.delegate('job'));
  views.get('lead').before = () => {
    api.changePolicy('approval', 1);
    api.runState(run, 'running');
  };
  await assert.rejects(act('delegate', { task: 'job', confirmed: true }));
  assert.equal(prompts.length, 0);
});

test('manual suspension keeps direct messages and manual release, rejects automated operations', async t => {
  const { api, act, controller, project, worker, prompts } = setup(t);
  await act('mode', { policy: 'manual' });
  assert.equal(api.mode(), 'manual');
  await assert.rejects(act('delegate', { task: 'job', confirmed: true }));
  await assert.rejects(act('send', { agent: 'unknown', text: 'hello', confirmed: true }));
  await act('send', { agent: worker, text: 'hello', confirmed: true });
  assert.deepEqual(prompts, [['worker', 'hello']]);
  const s = controller.read(project.id, worker);
  assert(s.agents.find(a => a.id === worker).manual);
  assert.equal(s.tasks[0].reconcile, 1);
  await act('release', { agent: worker, text: 'done' });
  await act('mode', { policy: 'approval' });
  assert.equal(api.snapshot().runs[0].status, 'paused');
  assert.equal(api.snapshot().tasks[0].reconcile, 1);
});

test('user approval binds to one live request with matching scope and provider capabilities', async t => {
  const { act, views, worker } = setup(t);
  const view = views.get('worker');
  let current = [{ request: 'req', canAccept: false }];
  view.pending = () => current;
  view.decide = (id, value) => { assert.equal(id, 'req'); assert.equal(value, false); current = []; };
  const args = { agent: worker, request: 'req', confirmed: true };
  await assert.rejects(act('decision', { ...args, allowed: true }));
  await assert.rejects(act('decision', { ...args, request: 'other', allowed: false }));
  await act('decision', { ...args, allowed: false });
  await assert.rejects(act('decision', { ...args, allowed: false }));
});

test('global pause preserves sessions, confirmed stop excludes people in manual control', async t => {
  const { act, views, api, worker } = setup(t);
  const stopped = [];
  for (const [key, view] of views) {
    view.busy = true;
    view.interrupt = async () => stopped.push(key);
  }
  await act('take', { agent: worker });
  await act('pauseAll');
  assert.equal(api.snapshot().runs[0].status, 'paused');
  assert.deepEqual(stopped, []);
  await assert.rejects(act('stopAll'));
  await act('stopAll', { confirmed: true });
  assert.equal(api.snapshot().runs[0].status, 'cancelled');
  assert.deepEqual(stopped.sort(), ['helper', 'lead', 'peer']);
});

test('only a user can prioritize or request another revision after a report', async t => {
  const { api, act, run, replies, prompts } = setup(t);
  const task = 'job';
  assert.throws(() => api.forSession(run, 'lead').priority(task, 5));
  await act('priority', { task, priority: 8 });
  assert.equal(api.snapshot().tasks[0].priority, 8);
  await act('mode', { policy: 'autonomous', confirmed: true });
  await act('resume', { confirmed: true });
  replies.push('assignment', 'completion', 'summary', 'completion', 'summary');
  await act('delegate', { task, confirmed: true });
  await assert.rejects(act('revise', { task, text: 'More evidence' }));
  await act('revise', { task, text: 'More evidence', confirmed: true });
  assert.equal(prompts[3][1].from, 'local user');
  assert.equal(prompts[3][1].kind, 'revision');
  assert.equal(api.snapshot().tasks[0].status, 'review');
  await act('accept', { task, confirmed: true });
  await assert.rejects(act('revise', { task, text: 'again', confirmed: true }));
});
