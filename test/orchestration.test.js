import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { openDb } from '../src/main/db.js';
import { createMonitor } from '../src/main/monitor.js';
import { parseAgentsJson } from '../src/main/adapters/claude-code/parse-agents.js';

function scratch(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bs-orch-'));
  const cleanup = () => rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  return { root, cleanup, file: path.join(root, 'scratch.db') };
}

test('legacy data survives migration and reopen including preferences, review and history', t => {
  const { root, file, cleanup } = scratch(t);
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE session_meta(session_key TEXT PRIMARY KEY,reviewed INTEGER,updated_at INTEGER);
    INSERT INTO session_meta VALUES('old',1,12);
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    INSERT INTO settings VALUES('pref','true');
    CREATE TABLE projects(id INTEGER PRIMARY KEY,name TEXT,path TEXT UNIQUE COLLATE NOCASE,color TEXT,created_at INTEGER);`);
  old.prepare('INSERT INTO projects VALUES(7,?,?,?,1)').run('legacy', root, 'blue');
  old.close();
  const first = openDb(file);
  assert(first.isReviewed('old'));
  first.setDisplayName('old', 'Saved');
  first.saveWorkspace(root, { id: 'w', name: 'copy', root: path.join(root, 'copy'), branch: 'b', base: 'main' });
  first.rememberSession(root, { key: 'old', name: 'old' }, { tool: 'codex', worktree: 'copy', activeAt: 24 });
  first.close();
  const db = openDb(file);
  t.after(() => { db.close(); cleanup(); });
  assert.equal(db.getSetting('pref'), true);
  assert.equal(db.displayName('old'), 'Saved');
  assert.equal(db.history(root)[0].key, 'old');
  assert.equal(db.listProjects()[0].workspaces[0].id, 'w');
  assert.equal(db.orchestration(7).snapshot().mode, 'manual');
});

test('migration rolls back on conflicts and rejects future schemas without overwriting them', t => {
  const { file, cleanup } = scratch(t);
  t.after(cleanup);
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE orch_tasks (original TEXT)');
  assert.throws(() => openDb(file), /already exists/);
  assert.equal(old.prepare('PRAGMA user_version').get().user_version, 0);
  assert.equal(old.prepare("SELECT name FROM sqlite_master WHERE name='orch_projects'").get(), undefined);
  old.exec('PRAGMA user_version=99');
  assert.throws(() => openDb(file), /Unsupported/);
  assert.equal(old.prepare('PRAGMA user_version').get().user_version, 99);
  old.close();
});

async function setup(t) {
  const { root, file, cleanup } = scratch(t);
  let db = openDb(file);
  t.after(() => { db.close(); cleanup(); });
  const p = db.addProject('demo', root);
  const other = path.join(root, 'other');
  mkdirSync(other);
  const q = db.addProject('other', other);
  const copy = path.join(root, 'copy');
  mkdirSync(copy);
  db.saveWorkspace(root, { id: 'copy', root: copy, branch: 'test', base: 'main', name: 'copy' });
  const [sample] = parseAgentsJson(readFileSync(new URL('../spike/fixtures/agents-list-final.json', import.meta.url), 'utf8'));
  const sessions = [
    { ...sample, key: 'lead', tool: 'claude-code', cwd: root, state: 'working', activity: 'busy' },
    { key: 'codex-worker', resumeId: 'worker', tool: 'codex', cwd: copy, state: 'working', hookEvents: true },
    { key: 'helper', tool: 'claude-code', cwd: root, state: 'working' },
    { key: 'other', tool: 'claude-code', cwd: other, state: 'working' },
  ];
  // Exercise real monitor matching and persistence with local observations only.
  const create = () => createMonitor({ db, adapter: {
    list: async () => sessions,
    readTranscript: async () => ({ prompt: 'private prompt', lastText: 'private output' }),
    listSubagents: async s => s.key === 'codex-worker' ? [{ id: 'native', finished: false }] : [],
  }, onSnapshot() {} });
  const monitor = create();
  await monitor.poll();
  const api = db.orchestration(p.id, monitor);
  function team() {
    api.configure('orchestrated');
    const lead = api.enroll({ sessionKey: 'lead', name: 'Lead', role: 'plan', kind: 'sun' });
    const worker = api.enroll({ sessionKey: 'codex-worker', name: 'Worker', role: 'build', kind: 'planet', parent: lead });
    const run = api.startRun({ id: 'run', lead, objective: 'test objective' });
    return { lead, worker, run, user: api.user(run), sun: api.forSession(run, 'lead'), planet: api.forSession(run, 'codex-worker') };
  }
  async function reopen() {
    db.close();
    db = openDb(file);
    const next = create();
    await next.poll();
    return db.orchestration(p.id, next);
  }
  return { db, api, team, reopen, p, q, monitor, sessions, file };
}

test('manual is inert, other projects isolated, continuous configuration cannot start work', async t => {
  const { api, db, q, reopen } = await setup(t);
  assert.equal(api.snapshot().mode, 'manual');
  assert.deepEqual(api.snapshot().agents, []);
  assert.throws(() => api.startRun({}), /disabled/);
  assert.throws(() => api.configure('autonomous'), /mode/);
  api.configure('continuous');
  assert.throws(() => api.startRun({}), /budget/);
  assert.equal(db.orchestration(q.id).snapshot().mode, 'manual');
  assert.equal((await reopen()).snapshot().mode, 'continuous');
});

test('real monitor association requires scoped session, valid parent and verified helper', async t => {
  const { api, team, monitor, sessions } = await setup(t);
  const { worker, lead } = team();
  const base = { name: 'test', role: 'test', kind: 'moon', sessionKey: 'helper', parent: worker };
  assert.throws(() => api.enroll({ ...base, sessionKey: 'other' }), /outside/);
  assert.throws(() => api.enroll({ ...base, parent: lead }), /parent/);
  assert.throws(() => api.enroll({ ...base, kind: 'sun', parent: null }), /UNIQUE/);
  assert.throws(() => api.enroll({ ...base, sessionKey: 'codex-worker', helperId: 'missing' }), /helper/);
  const moon = api.enroll(base);
  assert.throws(() => api.enroll({ ...base, parent: moon }), /parent/);
  const native = api.enroll({ ...base, sessionKey: 'codex-worker', helperId: 'native' });
  assert.throws(() => api.control(native, true), /control/);
  assert.equal(api.snapshot().agents.find(a => a.id === worker).workspace, 'copy');
  assert.equal(api.snapshot().agents.find(a => a.id === native).native, 1);
  assert.doesNotMatch(JSON.stringify(api.snapshot()), /private/);
  sessions.splice(1, 1);
  await monitor.poll();
  assert.equal(api.snapshot().agents.find(a => a.id === worker).status, 'disconnected');
  assert.throws(() => api.forSession('run', 'codex-worker'), /unavailable/);
  assert.equal(api.snapshot().runs[0].status, 'planning');
});

test('transactional graph rejects cycles, missing nodes and incomplete prerequisites', async t => {
  const { team, api } = await setup(t);
  const { worker, sun, planet, user, run } = team();
  const add = (id, ...dependencies) => sun.addTask({ id, title: id, assignee: worker, dependencies });
  add('a');
  add('b', 'a');
  add('c', 'b');
  const before = api.snapshot();
  assert.throws(() => add('bad', 'a', 'missing'), /Unknown task/);
  assert.throws(() => sun.depend('a', 'c'), /Circular/);
  assert.throws(() => sun.depend('a', 'a'), /Circular/);
  assert.throws(() => planet.depend('a', 'b'), /lead/);
  assert.deepEqual(api.snapshot(), before);
  assert.throws(() => planet.transition('a', 'working'), /running/);
  api.runState(run, 'running', 'approved plan');
  assert.throws(() => add('late'), /closed/);
  assert.throws(() => planet.transition('b', 'working'), /Prerequisites/);
  planet.transition('a', 'working');
  assert.throws(() => planet.transition('a', 'working'), /transition/);
  planet.transition('a', 'review', 'result');
  assert.throws(() => planet.transition('a', 'completed'), /Cannot/);
  assert.throws(() => planet.transition('b', 'working'), /Prerequisites/);
  user.transition('a', 'completed');
  planet.transition('b', 'working');
  assert.throws(() => api.runState(run, 'completed', 'early'), /Incomplete/);
  api.runState(run, 'paused');
  assert.throws(() => planet.transition('b', 'review', 'test'), /hold/);
  api.runState(run, 'running');
  user.transition('b', 'cancelled');
  assert.throws(() => sun.assign('b', worker), /reassigned/);
  assert.throws(() => planet.transition('c', 'working'), /Prerequisites/);
  api.runState(run, 'cancelled');
  assert.throws(() => user.transition('c', 'working'), /inactive/);
});

test('takeover revokes authority and holds queued work through restart until explicit reconciliation', async t => {
  const { api, team, reopen } = await setup(t);
  const { lead, worker, run, sun, planet, user } = team();
  sun.addTask({ id: 'a', title: 'build', assignee: worker });
  sun.addTask({ id: 'b', title: 'test' });
  api.runState(run, 'running', 'plan');
  sun.message({ id: 'msg', recipient: worker, task: 'a', type: 'assignment', content: 'build' });
  planet.transition('a', 'working');
  api.control(worker, true);
  assert.equal(api.snapshot().tasks[0].status, 'blocked');
  assert.equal(api.snapshot().messages[0].delivery, 'held');
  assert.throws(() => sun.assign('b', worker), /control/);
  assert.throws(() => sun.message({ id: 'x', recipient: worker, type: 'question', content: '?' }), /manual/);
  assert.throws(() => planet.transition('a', 'working'), /Stale/);
  sun.assign('b', lead);
  sun.transition('b', 'working');
  user.message({ id: 'redirect', recipient: worker, type: 'intervention', content: 'inspect' });
  const restored = await reopen();
  assert.equal(restored.snapshot().agents[1].manual, 1);
  assert.throws(() => restored.control(worker, false), /Invalid text/);
  restored.control(worker, false, 'reviewed, keep blocked');
  assert.equal(restored.snapshot().messages[0].delivery, 'obsolete');
  assert.equal(restored.snapshot().tasks[0].status, 'blocked');
  assert.equal(restored.snapshot().events.at(-1).type, 'control-released');
  assert.throws(() => restored.forSession(run, 'lead').message({ id: 'msg', recipient: worker, type: 'question', content: '?' }), /UNIQUE/);
  assert.throws(() => restored.forSession(run, 'lead').transition('b', 'working'), /transition/);
});

test('bound identity, role, session and workspace checks reject unauthorized writes', async t => {
  const { api, team, sessions, monitor, db, p } = await setup(t);
  const { worker, lead, run, sun, planet } = team();
  sun.addTask({ id: 'a', title: 'only lead', assignee: lead });
  const msg = { id: 'm', recipient: lead, content: 'hello', sender: lead };
  assert.throws(() => planet.message({ ...msg, type: 'control-acquired' }), /Unauthorized/);
  assert.throws(() => planet.message({ ...msg, type: 'approval' }), /Unauthorized/);
  assert.throws(() => planet.message({ ...msg, type: 'progress', task: 'a' }), /Unrelated/);
  assert.throws(() => planet.message({ ...msg, type: 'answer', recipient: 'other' }), /Unknown/);
  planet.message({ ...msg, type: 'question' });
  assert.equal(api.snapshot().messages[0].sender, worker);
  assert.equal(api.snapshot().events.at(-1).actor, worker);
  assert.throws(() => api.user('different').message({ ...msg, type: 'question' }), /inactive/);
  api.runState(run, 'running', 'approved');
  assert.throws(() => planet.transition('a', 'working'), /Cannot/);
  db.forgetWorkspace(p.path, 'copy');
  assert.throws(() => planet.message({ ...msg, type: 'question' }), /unavailable|workspace/);
  sessions[1].cwd = p.path;
  await monitor.poll();
  assert.throws(() => api.forSession(run, 'codex-worker'), /workspace/);
});

test('completed history survives lead replacement, IDs and run boundaries survive restart', async t => {
  const { team, api, reopen, file } = await setup(t);
  const { lead, worker, run, sun, planet, user } = team();
  assert.throws(() => api.retireTeam(), /Finish/);
  assert.throws(() => api.configure('manual'), /Finish/);
  sun.addTask({ id: 'one', title: 'One', assignee: worker });
  api.runState(run, 'running', 'reviewed');
  planet.transition('one', 'working');
  planet.transition('one', 'review', 'passed');
  user.transition('one', 'completed');
  api.runState(run, 'completed', 'done');
  api.retireTeam();
  const next = api.enroll({ sessionKey: 'codex-worker', name: 'Lead', role: 'plan', kind: 'sun' });
  assert.notEqual(lead, next);
  const restored = await reopen();
  const run2 = restored.startRun({ lead: next, objective: 'another' });
  const second = restored.user(run2);
  assert.throws(() => second.addTask({ id: 'one', title: 'repeat' }), /UNIQUE/);
  assert.throws(() => second.addTask({ id: 'two', title: 'two', dependencies: ['one'] }), /Unknown/);
  assert.equal(restored.snapshot().runs[0].summary, 'done');
  assert.equal(restored.snapshot().tasks[0].summary, 'passed');
  assert.equal(restored.snapshot().agents.filter(a => !a.retired).length, 1);
  const inspect = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(inspect.prepare('PRAGMA foreign_key_check').all(), []);
  inspect.close();
});

test('removed project and reused rowid never authorize an old writer', async t => {
  const { db, q, monitor } = await setup(t);
  const old = db.orchestration(q.id, monitor);
  old.configure('orchestrated');
  db.removeProject(q.id);
  const fresh = db.addProject('replacement', q.path);
  assert.equal(fresh.id, q.id);
  assert.throws(() => old.configure('continuous'), /changed/);
  assert.equal(db.orchestration(fresh.id, monitor).snapshot().mode, 'manual');
});

test('human assignments, intervention and permission decisions cannot be reversed by a session', async t => {
  const { team, api } = await setup(t);
  const { lead, worker, run, user, sun, planet } = team();
  user.addTask({ id: 'job', title: 'build', assignee: worker });
  assert.throws(() => sun.assign('job', lead), /protected/);
  api.runState(run, 'running', 'approved');
  sun.message({ id: 'dir', recipient: worker, task: 'job', type: 'assignment', content: 'go' });
  user.message({ id: 'override', recipient: worker, task: 'job', type: 'intervention', content: 'hold' });
  assert.equal(api.snapshot().messages[0].delivery, 'obsolete');
  assert.throws(() => planet.transition('job', 'working'), /Reconcile/);
  api.reconcile(run, 'job', 'scope checked');
  planet.transition('job', 'working');
  api.recordDecision(run, worker, 'request1', false);
  assert.throws(() => api.recordDecision(run, worker, 'request1', true), /already/);
  assert.equal(api.snapshot().events.at(-1).type, 'denied');
  assert.equal(planet.recordDecision, undefined);
  assert.equal(sun.control, undefined);
  assert.equal(sun.runState, undefined);
});

test('release alone does not authorize queued work or a stale session handle', async t => {
  const { api, team } = await setup(t);
  const { worker, run, sun, planet } = team();
  sun.addTask({ id: 'job', title: 'build', assignee: worker });
  api.runState(run, 'running', 'approved');
  api.control(worker, true);
  api.control(worker, false, 'scope changed');
  assert.throws(() => planet.transition('job', 'working'), /Stale/);
  const fresh = api.forSession(run, 'codex-worker');
  assert.throws(() => fresh.transition('job', 'working'), /Reconcile/);
  api.reconcile(run, 'job', 'checked');
  fresh.transition('job', 'working');
  fresh.transition('job', 'failed', 'test failed');
  api.runState(run, 'failed', 'unresolved');
  assert.equal(api.snapshot().runs[0].failure, 'unresolved');
  assert.equal(api.snapshot().tasks[0].summary, 'test failed');
});
