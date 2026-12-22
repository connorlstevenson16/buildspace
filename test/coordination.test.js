import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDb } from '../src/main/db.js';
import { createTeamController } from '../src/main/team.js';
import { bounds, parsePlan } from '../src/main/orchestration/plan.js';
import { excerpts } from '../src/main/orchestration/briefing.js';

const agent = (key, parent = 'sun') => ({ key, parent, provider: 'codex', name: key, role: 'analyst' });
const task = (key, worker = 'alice', dependsOn = []) => ({ key, worker, title: key,
  instructions: 'Inspect evidence', criteria: 'Show reasoning from facts', dependsOn });
const proposal = () => ({ agents: [agent('alice')], tasks: [task('one')] });

// Only the provider transport is test-local. The real planner, controller,
// authority checks, transactions, delivery and restart logic run on disk.
function setup(t, plan = proposal(), policy = 'autonomous') {
  const cwd = mkdtempSync(path.join(tmpdir(), 'bs-coord-'));
  const file = path.join(cwd, 'scratch.db');
  let db = openDb(file);
  t.after(() => { db.close(); rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); });
  const project = db.addProject('demo', cwd);
  const views = new Map(), sent = [];
  const hooks = { overlap: 0, peak: 0 };
  const managed = {
    find: (id, key) => id === project.id && views.get(key),
    async open({ provider, projectId }) {
      const key = 'channel' + views.size;
      const view = { key, provider, projectId, workspaceId: null, cwd, busy: false, disconnected: false,
        pending: () => [], snapshot: () => ({ events: [] }), observe() {}, close() { views.delete(key); },
        async send(prompt, guard) {
          assert.equal(view.busy, false);
          view.busy = true;
          try {
            await hooks.before?.(key);
            guard();
            const body = JSON.parse(prompt.split('\n').at(-1));
            sent.push({ key, prompt, body });
            hooks.overlap++;
            hooks.peak = Math.max(hooks.peak, hooks.overlap);
            await new Promise(resolve => setImmediate(resolve));
            hooks.overlap--;
            await hooks.after?.(body);
            const type = body.kind === 'delegation-request' ? 'assignment' :
              body.kind === 'assignment' ? 'completion' : 'summary';
            const reply = body.team ? plan : body.reports ? 'Consolidated results' :
              { type, content: type + ' evidence' };
            return { status: 'completed', turnId: 'receipt-' + sent.length,
              text: hooks.reply?.(body) ?? (typeof reply === 'string' ? reply : JSON.stringify(reply)) };
          } finally { view.busy = false; }
        },
      };
      views.set(key, view);
      await hooks.open?.(key);
      return view;
    },
  };
  const monitor = { current: () => null, poll: async () => {}, findSession: key => ({
    project, session: { key, cwd, tool: views.get(key).provider, kind: 'structured' },
  }) };
  const api = db.orchestration(project.id, monitor);
  api.changePolicy(policy, 0, true);
  const teams = createTeamController({ db, managed, monitor, changed() {} });
  const read = () => teams.read(project.id);
  const act = (action, args = {}) => teams.act(project.id, { action, confirmed: true,
    revision: read().revision, run: read().runs.find(r => !r.finished)?.id ?? null, ...args });
  async function start(args = {}) {
    const lead = await act('create', { provider: 'claude-code', name: 'Lead', role: 'lead' });
    return act('plan', { agent: lead, text: 'Investigate a regression', automatic: policy === 'autonomous', ...args });
  }
  function reopen() {
    db.close();
    db = openDb(file);
    return db.orchestration(project.id);
  }
  return { cwd, hooks, sent, views, read, act, start, reopen, api };
}

test('new team, private bootstrap and independent channels lead to advisory review', async t => {
  const plan = { agents: [agent('alice'), agent('bob')], tasks: [task('one'), task('two', 'bob')] };
  const { start, sent, read, hooks, cwd } = setup(t, plan);
  writeFileSync(path.join(cwd, 'README.md'), 'Project convention');
  await start({ paths: 'README.md', turns: 8 });
  assert.equal(hooks.peak, 2);
  assert.equal(read().coordination.used, 8);
  assert(sent[0].prompt.includes('# Sun'));
  assert(sent[0].prompt.includes('Project convention'));
  assert(sent.some(s => s.prompt.includes('# Planet') && s.prompt.includes('reportsTo')));
  assert.equal(read().coordination.report, 'Consolidated results');
  assert.deepEqual(read().tasks.map(t => t.status), ['review', 'review']);
  assert.equal(read().runs[0].finished, null);
});

test('approval mode provisions a moon after its parent and never dispatches a second turn on its own', async t => {
  const plan = { agents: [agent('helper', 'alice'), agent('alice')], tasks: [task('one', 'helper')] };
  const { start, act, views, read, sent } = setup(t, plan, 'approval');
  await start();
  assert.equal(views.size, 1);
  assert.equal(read().coordination.phase, 'proposed');
  await assert.rejects(act('provision', { confirmed: false }));
  await act('provision');
  assert.equal(views.size, 3);
  assert.equal(sent.length, 1);
  assert.equal(read().agents[2].parent, read().agents[1].id);
  await assert.rejects(act('schedule'));
  await act('delegate', { task: read().tasks[0].id });
  assert.equal(sent.length, 2);
  await act('deliver', { message: read().messages.at(-1).id });
  assert(sent.at(-1).prompt.includes('# Moon'));
  assert.equal(sent.at(-1).key, 'channel2');
});

test('prerequisite evidence is delivered only after human acceptance and explicit continuation', async t => {
  const plan = proposal();
  plan.tasks.push(task('two', 'alice', ['one']));
  const { start, act, read, sent } = setup(t, plan);
  await start();
  assert.deepEqual(read().tasks.map(t => t.status), ['review', 'pending']);
  await act('accept', { task: read().tasks[0].id });
  await act('schedule');
  assert.equal(read().coordination.phase, 'review');
  assert(sent.some(s => s.body.prerequisites?.[0]?.summary === 'completion evidence'));
});

test('malformed, recursive, duplicate, unsupported and over-budget plans are rejected', () => {
  const limits = bounds({}, 'approval');
  for (const patch of [
    { agents: [agent('alice', 'alice')] }, { agents: [agent('alice'), agent('alice')] },
    { agents: [{ ...agent('alice'), provider: 'other' }] }, { tasks: [task('one', 'alice', ['one'])] },
    { tasks: [task('one', 'alice', ['two']), task('two', 'alice', ['one'])] },
    { tasks: [task('one', 'unknown')] }, { tasks: [task('one'), task('one')] },
    { tasks: [task('one', 'alice', ['missing'])] }, { approved: true },
  ]) assert.throws(() => parsePlan(JSON.stringify({ ...proposal(), ...patch }), [], limits));
  assert.throws(() => parsePlan(JSON.stringify(proposal()), [], { ...limits, turns: 4 }));
  assert.throws(() => bounds({ automatic: true }, 'approval'));
  assert.throws(() => bounds({ concurrency: Infinity }, 'autonomous'));
});

test('untrusted response cannot provision agents or commit partial tasks', async t => {
  const { start, read, views } = setup(t, { ...proposal(), permission: true });
  await assert.rejects(start(), /Invalid plan/);
  assert.equal(read().coordination.phase, 'interrupted');
  assert.equal(views.size, 1);
  assert.equal(read().tasks.length, 0);
});

test('manual mode change during launch closes the unbound session and revokes the pass', async t => {
  const { start, hooks, act, read, views } = setup(t);
  hooks.open = async key => { if (key === 'channel1') await act('mode', { policy: 'manual' }); };
  await assert.rejects(start());
  assert.equal(views.size, 1);
  assert.equal(read().policy, 'manual');
  assert.equal(read().tasks.length, 0);
});

test('restart pauses coordinated runs without redispatching waiting tasks', async t => {
  const { start, sent, reopen } = setup(t);
  await start();
  const after = reopen();
  const run = after.snapshot().runs[0];
  assert.equal(run.status, 'paused');
  assert.equal(after.coordination(run.id).report, 'Consolidated results');
  after.user(run.id).transition(after.snapshot().tasks[0].id, 'completed');
  after.runState(run.id, 'completed', 'Reviewed offline');
  assert.equal(after.snapshot().runs[0].status, 'completed');
  assert.equal(sent.length, 5);
});

test('excerpts are opt-in, bounded and reject traversal, links and likely secrets', async t => {
  const { cwd } = setup(t);
  const f = path.join(cwd, 'test.md');
  writeFileSync(f, 'x'.repeat(6000));
  assert.deepEqual(await excerpts(cwd), []);
  assert.equal((await excerpts(cwd, 'test.md'))[0].excerpt.length, 3500);
  for (const name of ['../test.md', '.env', '.git/config.md', 'C:/tmp/test.md']) await assert.rejects(excerpts(cwd, name));
  writeFileSync(f, 'password = exampleplaceholder');
  await assert.rejects(excerpts(cwd, 'test.md'), /Possible secret/);
  linkSync(f, path.join(cwd, 'duplicate.md'));
  await assert.rejects(excerpts(cwd, 'duplicate.md'), /Linked/);
});

test('pause all during planning prevents provisioning even when the lead returns a valid plan', async t => {
  const { hooks, act, start, views, read } = setup(t);
  hooks.after = async body => { if (body.team) await act('pauseAll'); };
  await assert.rejects(start(), /paused/);
  assert.equal(read().coordination.phase, 'interrupted');
  assert.equal(views.size, 1);
});

test('clarification loops consume the budget once and never silently restart', async t => {
  const { start, hooks, act, read, sent } = setup(t);
  hooks.reply = body => ['assignment', 'answer'].includes(body.kind) ? '{"type":"question","content":"Clarify"}' :
    body.kind === 'question' ? '{"type":"answer","content":"Details"}' : null;
  await start({ turns: 5 });
  assert.equal(sent.length, 5);
  assert.equal(read().coordination.used, 5);
  assert.equal(read().tasks[0].status, 'blocked');
  await assert.rejects(act('deliver', { message: read().messages.at(-1).id }), /budget/);
  assert.equal(sent.length, 5);
});

test('pre-existing workers are reused only by project-bound id', async t => {
  const plan = proposal();
  const { start, hooks, read, views, act } = setup(t, plan, 'approval');
  // A first run creates a worker, then the next plan can reference it.
  await start();
  await act('provision');
  await act('cancel');
  const [sun, worker] = read().agents;
  plan.agents = [];
  plan.tasks = [task('next', worker.id)];
  hooks.reply = body => body.team && JSON.stringify(plan);
  await act('plan', { agent: sun.id, text: 'Another objective' });
  await act('provision');
  assert.equal(views.size, 2);
  assert.equal(read().tasks.at(-1).assignee, worker.id);
});

test('redacted live Claude proposal parses under the original five-turn budget', () => {
  const raw = readFileSync(new URL('../spike/fixtures/coordination.json', import.meta.url), 'utf8');
  const p = parsePlan(raw, [], bounds({ turns: 5, providers: 'codex' }, 'autonomous'));
  assert.equal(p.minimum, 5);
  assert.equal(p.tasks[0].worker, p.agents[0].key);
});

test('blocked work remains assigned until user confirms a replacement and no old assignment replays', async t => {
  const plan = { agents: [agent('alice'), agent('bob')], tasks: [task('one'), task('two', 'bob')] };
  const { start, read, act, hooks, sent } = setup(t, plan);
  let first = true;
  hooks.reply = body => {
    if (first && body.kind === 'assignment') {
      first = false;
      return '{"type":"blocker","content":"Missing context"}';
    }
    if (body.kind === 'reassignment-request') return '{"type":"assignment","content":"Investigate again"}';
  };
  await start();
  const t1 = read().tasks.find(t => t.status === 'blocked');
  const other = read().agents.find(a => a.kind === 'planet' && a.id !== t1.assignee);
  const input = { task: t1.id, agent: other.id };
  await assert.rejects(act('replace', { ...input, confirmed: false }));
  assert.equal(sent.length, 7);
  await act('replace', input);
  const updated = read().tasks.find(t => t.id === t1.id);
  assert.equal(updated.assignee, other.id);
  assert.equal(updated.status, 'review');
  assert.equal(updated.retries, 1);
  await assert.rejects(act('replace', input));
  assert.equal(sent.length, 10);
});
