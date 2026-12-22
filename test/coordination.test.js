import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDb } from '../src/main/db.js';
import { createTeamController } from '../src/main/team.js';
import { bounds, parsePlan } from '../src/main/orchestration/plan.js';
import { excerpts } from '../src/main/orchestration/briefing.js';
import { allowedProviders, providerMixes, reviewedBy } from '../src/shared/providers.js';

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
  const views = new Map(), sent = [], alerts = [];
  let opened = 0;
  const hooks = { overlap: 0, peak: 0 };
  const managed = {
    find: (id, key) => id === project.id && views.get(key),
    async open({ provider, projectId }) {
      const key = 'channel' + opened++;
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
              body.kind === 'assignment' ? 'completion' : body.kind === 'review-request' ? 'review-result' : 'summary';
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
  const teams = createTeamController({ db, managed, monitor, changed() {}, notify: a => alerts.push(a) });
  const read = () => teams.read(project.id);
  const act = (action, args = {}) => teams.act(project.id, { action, confirmed: true,
    revision: read().revision, run: read().runs.find(r => !r.finished)?.id ?? null, ...args });
  async function start({ sun = 'claude-code', ...args } = {}) {
    const lead = await act('create', { provider: sun, name: 'Lead', role: 'lead' });
    return act('plan', { agent: lead, text: 'Investigate a regression', automatic: policy === 'autonomous', ...args });
  }
  function reopen() {
    db.close();
    db = openDb(file);
    return db.orchestration(project.id);
  }
  return { cwd, hooks, sent, alerts, views, read, act, start, reopen, api };
}

test('new team, private bootstrap and independent channels lead to advisory review', async t => {
  const plan = { agents: [agent('alice'), agent('bob')], tasks: [task('one'), task('two', 'bob')] };
  const { start, sent, read, hooks, cwd } = setup(t, plan);
  writeFileSync(path.join(cwd, 'README.md'), 'Project convention');
  await start({ paths: 'README.md', turns: 8 });
  assert.equal(hooks.peak, 2);
  assert.equal(read().coordination.used, 8);
  assert(sent[0].prompt.includes('# Orchestrator'));
  assert(sent[0].prompt.includes('Project convention'));
  assert(sent.some(s => s.prompt.includes('# Agent') && s.prompt.includes('reportsTo')));
  assert.equal(read().coordination.report, 'Consolidated results');
  assert.deepEqual(read().tasks.map(t => t.status), ['completed', 'completed']);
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
  assert(sent.at(-1).prompt.includes('# Subagent'));
  assert.equal(sent.at(-1).key, 'channel2');
});

test('in Autonomous the next task starts once the Sun approves, with an alert', async t => {
  const plan = proposal();
  plan.tasks.push(task('two', 'alice', ['one']));
  const { start, read, sent, alerts } = setup(t, plan);
  await start();
  assert.deepEqual(read().tasks.map(t => t.status), ['completed', 'completed']);
  assert.equal(read().coordination.phase, 'review');
  assert(sent.some(s => s.body.prerequisites?.[0]?.summary === 'completion evidence'));
  assert.deepEqual(alerts.map(a => a.title), ['Passed: one', 'Passed: two', 'demo: the team is finished']);
  assert.equal(read().events.filter(e => e.type === 'auto-accepted').length, 2);
  assert.equal(read().runs[0].finished, null);
});

test('in Approval-based a finished prerequisite waits for the user', async t => {
  const plan = proposal();
  plan.tasks.push(task('two', 'alice', ['one']));
  const { start, act, read, api, sent, alerts } = setup(t, plan, 'approval');
  await start();
  await act('provision');
  const [one, two] = read().tasks;
  const step = () => act('deliver', { message: read().messages.at(-1).id });
  await act('delegate', { task: one.id });
  await step(); await step();
  assert.equal(read().tasks[0].status, 'review');
  assert.throws(() => api.pass(read().runs[0].id, read().coordination.epoch, one.id, 'x'), /off/);
  await assert.rejects(act('delegate', { task: two.id }), /Prerequisites/);
  await act('accept', { task: one.id });
  await act('delegate', { task: two.id });
  assert(sent.at(-1).body.prerequisites[0].summary.startsWith('completion'));
  assert.equal(alerts.length, 0);
});

test('the Sun can send work back twice, then it waits for the user', async t => {
  const { start, read, act, hooks, sent, alerts } = setup(t);
  hooks.reply = body => ['completion', 'revision'].includes(body.kind) && body.from === 'analyst' ? '{"type":"revision-request","content":"Cite the file"}' :
    body.kind === 'revision' ? '{"type":"completion","content":"Tried again"}' : undefined;
  await start({ turns: 30 });
  const work = sent.filter(s => s.body.kind === 'revision');
  assert.equal(work.length, 2);
  assert.equal(work[0].body.from, 'lead');
  assert.equal(read().tasks[0].status, 'review');
  assert.match(alerts.at(-1).body, /twice/);
  const count = sent.length;
  await act('schedule');
  assert.equal(sent.length, count);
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
  // Nobody sets these, but a team that never settles still stops.
  assert.deepEqual([bounds({}, 'autonomous').turns, bounds({}, 'autonomous').minutes], [100, 120]);
  assert.equal(parsePlan(JSON.stringify({ ...proposal(), agents: [{ ...agent('alice'), parent: 'orchestrator' }] }), [], limits).agents[0].parent, 'sun');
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
  await assert.rejects(act('deliver', { message: read().messages.at(-1).id }), /safety stop/);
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

test('switching modes while the orchestrator plans keeps the objective and its agents', async t => {
  const { start, hooks, act, api, read, sent } = setup(t);
  let first = true;
  hooks.after = async body => {
    if (body.team && first) { first = false; api.changePolicy('approval', api.preferences().revision, true); }
  };
  await assert.rejects(start({ turns: 12 }), /paused/);
  assert.equal(read().coordination.phase, 'interrupted');
  await act('mode', { policy: 'autonomous' });
  assert.equal(sent.length, 1);
  await act('replan');
  assert.equal(sent.length, 2);
  assert.equal(sent[1].body.objective, 'Investigate a regression');
  assert.equal(sent[1].body.limits.turns, 11);
  assert.equal(read().runs.length, 1);
  assert.equal(read().coordination.phase, 'proposed');
  await act('provision');
  assert.equal(read().coordination.phase, 'review');
  await assert.rejects(act('replan'), /already started/);
});

test('switching modes while the team opens keeps finished workers and creates only the rest', async t => {
  const { start, hooks, act, api, read, views } = setup(t, {
    agents: [agent('alice'), agent('bob')], tasks: [task('one'), task('two', 'bob')] });
  hooks.open = async key => { if (key === 'channel2') api.changePolicy('approval', api.preferences().revision, true); };
  await assert.rejects(start(), /changed|paused/);
  hooks.open = null;
  assert.equal(read().coordination.phase, 'proposed');
  const alice = read().agents.find(a => a.name === 'alice');
  await act('provision');
  assert.equal(views.size, 3);
  assert.equal(read().agents.filter(a => a.name === 'alice').length, 1);
  assert.equal(read().tasks[0].assignee, alice.id);
  assert.equal(read().runs[0].status, 'running');
});

test('a worker that closed before starting is replaced when the team is finished', async t => {
  const { start, hooks, act, read, views } = setup(t, {
    agents: [agent('alice'), agent('bob')], tasks: [task('one'), task('two', 'bob')] }, 'approval');
  await start();
  hooks.open = async key => { if (key === 'channel2') throw new Error('Provider failed'); };
  await assert.rejects(act('provision'), /Provider failed/);
  hooks.open = null;
  views.get('channel1').disconnected = true;
  await act('provision');
  const alices = read().agents.filter(a => a.name === 'alice');
  assert.deepEqual(alices.map(a => !!a.retired), [true, false]);
  assert.equal(read().tasks[0].assignee, alices[1].id);
});

test('waiting for the user is free, a long run stops and only the user keeps it going', async t => {
  const { start, act, api, read, hooks } = setup(t, proposal(), 'approval');
  const real = Date.now;
  let skip = 0;
  Date.now = () => real() + skip;
  t.after(() => { Date.now = real; });
  await start({ turns: 12, minutes: 15 });
  skip += 3 * 60 * 60000;
  await act('provision');
  hooks.after = async () => { skip += 16 * 60000; };
  await act('delegate', { task: read().tasks[0].id });
  hooks.after = null;
  assert(read().coordination.spent >= 16 * 60000);
  assert.equal(read().coordination.since, null);
  const next = { message: read().messages.at(-1).id };
  await assert.rejects(act('deliver', next), /safety stop/);
  await assert.rejects(act('extend', { turns: 0, minutes: 10, confirmed: false }), /confirmation/);
  for (const bad of [{ turns: 0, minutes: 0 }, { turns: -1, minutes: 5 }, { turns: 501, minutes: 0 }])
    await assert.rejects(act('extend', bad));
  await act('extend', { turns: 2, minutes: 10 });
  assert.deepEqual([read().coordination.limits.turns, read().coordination.limits.minutes], [14, 25]);
  await act('deliver', next);
  assert.equal(api.user(read().runs[0].id).extend, undefined);
});

test('a slow worker holds up only the tasks that need it', async t => {
  const { start, hooks, read } = setup(t, { agents: [agent('alice'), agent('bob')],
    tasks: [task('slow', 'bob'), task('quick'), task('next')] });
  const order = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  hooks.after = async body => {
    if (body.kind !== 'assignment') return;
    order.push(body.task.title);
    if (body.task.title === 'slow') { await gate; order.push('slow done'); }
    if (body.task.title === 'next') release();
  };
  await start({ turns: 20 });
  assert.deepEqual(order, ['slow', 'quick', 'next', 'slow done']);
  assert.equal(read().coordination.phase, 'review');
  assert.equal(read().coordination.used, 11);
  assert(hooks.peak <= 2);
});

test('a question the planet cannot settle reaches the Sun and its answer returns to the moon', async t => {
  const { start, hooks, read } = setup(t, { agents: [agent('alice'), agent('helper', 'alice')], tasks: [task('one', 'helper')] });
  let asked = false;
  hooks.reply = body => {
    if (body.kind === 'assignment' && !asked) { asked = true; return '{"type":"question","content":"Which version?"}'; }
    if (body.kind === 'question') return body.from === 'analyst' && body.role === 'analyst'
      ? '{"type":"question","content":"Which version should the helper use?"}' : '{"type":"answer","content":"Version 2"}';
    if (body.kind === 'answer') return '{"type":"completion","content":"Used version 2"}';
  };
  await start({ turns: 20 });
  const names = new Map(read().agents.map(a => [a.id, a.name]));
  const route = read().messages.map(m => m.type + ':' + (names.get(m.sender) ?? 'user') + '>' + (names.get(m.recipient) ?? 'user'));
  assert.deepEqual(route.slice(2, 6), ['question:helper>alice', 'question:alice>Lead', 'answer:Lead>helper', 'completion:helper>alice']);
  assert.equal(read().tasks[0].status, 'completed');
});

test('a turn finishing after a mode change keeps its result and continues where it stopped', async t => {
  for (const policy of ['approval', 'manual']) {
    const { start, hooks, act, api, read, sent } = setup(t);
    hooks.after = async body => {
      if (body.kind === 'assignment') { hooks.after = null; api.changePolicy(policy, api.preferences().revision, true); }
    };
    await assert.rejects(start(), /paused/);
    assert.equal(read().runs[0].status, 'paused');
    assert.equal(read().tasks[0].status, 'review');
    assert.equal(read().tasks[0].summary, 'completion evidence');
    assert.equal(read().dispatch.at(-1).status, 'queued');
    assert.equal(sent.length, 3);
    await act('mode', { policy: 'autonomous' });
    await act('resume');
    await act('schedule');
    assert.equal(sent.length, 5);
    assert.equal(read().coordination.phase, 'review');
  }
});

test('a message stopped before it was sent stays queued and is sent once', async t => {
  const { start, hooks, act, api, read, sent } = setup(t);
  hooks.before = async key => {
    if (key === 'channel1') { hooks.before = null; api.changePolicy('approval', api.preferences().revision, true); }
  };
  await assert.rejects(start());
  assert.equal(sent.length, 2);
  assert.equal(read().dispatch.at(-1).status, 'queued');
  assert.equal(read().tasks[0].status, 'pending');
  await act('mode', { policy: 'autonomous' });
  await act('resume');
  await act('schedule');
  assert.equal(sent.filter(s => s.body.kind === 'assignment').length, 1);
  assert.equal(read().coordination.phase, 'review');
});

test('a lost turn can be tried again by the same worker only after the user reconciles it', async t => {
  const { start, hooks, act, read, sent } = setup(t);
  hooks.reply = body => body.kind === 'assignment' ? 'not json' : undefined;
  await assert.rejects(start(), /JSON/);
  const { id, assignee } = read().tasks[0];
  assert.equal(read().dispatch.at(-1).status, 'uncertain');
  await assert.rejects(act('replace', { task: id, agent: assignee }), /reconciliation/);
  await act('reconcile', { task: id, text: 'Checked' });
  hooks.reply = body => body.kind === 'reassignment-request' ? '{"type":"assignment","content":"Look again"}' : undefined;
  const before = sent.length;
  await act('replace', { task: id, agent: assignee });
  assert(sent.length > before);
  assert.equal(read().tasks[0].status, 'review');
  assert.equal(read().tasks[0].retries, 1);
});

const using = (provider, key, parent) => ({ ...agent(key, parent), provider });
const looks = sent => sent.filter(s => s.body.kind === 'review-request');

test('any AI can lead or work, and the same AI can report to itself', async t => {
  assert.deepEqual(bounds({}, 'approval').providers, ['claude-code', 'codex', 'antigravity']);
  assert.deepEqual(allowedProviders('both'), ['claude-code', 'codex']);
  assert.equal(providerMixes().length, 7);
  for (const [value] of providerMixes()) assert(bounds({ providers: value }, 'approval').providers.length);
  for (const provider of ['claude-code', 'codex', 'antigravity']) {
    const { start, read, sent } = setup(t, { agents: [using(provider, 'alice')], tasks: [task('one')] });
    await start({ sun: provider });
    assert.equal(read().coordination.phase, 'review');
    assert.equal(sent.length, 5);
    assert.equal(reviewedBy(read().tasks[0], read()), 'Reviewed by the same AI');
  }
});

test('a different AI looks first when the Sun and the author share one', async t => {
  const { start, read, sent } = setup(t, { agents: [using('claude-code', 'alice'), using('antigravity', 'bob')],
    tasks: [task('one'), task('two', 'bob')] });
  await start({ turns: 20 });
  assert.equal(looks(sent).length, 1);
  const { tasks, agents, messages } = read();
  const one = tasks.find(t => t.title === 'one');
  assert.equal(messages.find(m => m.type === 'review-request').recipient, agents.find(a => a.name === 'bob').id);
  assert.equal(sent.find(s => s.body.submission)?.body.submission, 'completion evidence');
  assert.equal(reviewedBy(one, read()), 'Reviewed by a different AI (Antigravity)');
  assert.equal(read().coordination.phase, 'review');
});

test('work never waits for a different AI that is closed, failing or beyond the budget', async t => {
  const plan = { agents: [using('claude-code', 'alice'), using('codex', 'bob')], tasks: [task('one'), task('two', 'bob')] };
  const tight = setup(t, plan);
  await tight.start({ turns: 8 });
  assert.equal(looks(tight.sent).length, 0);
  assert.equal(tight.read().coordination.phase, 'review');
  const failing = setup(t, plan);
  failing.hooks.reply = body => body.kind === 'review-request' ? 'not json' : undefined;
  await failing.start({ turns: 20 });
  assert.equal(failing.read().coordination.phase, 'review');
  const one = failing.read().tasks.find(t => t.title === 'one');
  assert.equal(one.reconcile, 0);
  assert.equal(reviewedBy(one, failing.read()), 'Reviewed by the same AI');
  const closed = setup(t, plan);
  closed.hooks.after = async body => {
    if (body.kind === 'assignment' && body.task.title === 'one') setImmediate(() => {
      const bob = closed.read().agents.find(a => a.name === 'bob');
      if (closed.read().dispatch.some(d => d.stage === 'peer' && d.status === 'queued')) closed.views.get(bob.session_key).disconnected = true;
    });
  };
  await closed.start({ turns: 20 });
  assert.notEqual(closed.read().tasks.find(t => t.title === 'one').status, 'blocked');
});

test('the Sun can advise on a request but never decide it, and a restart expires it', async t => {
  const { start, act, api, read, sent, hooks, reopen } = setup(t, proposal(), 'approval');
  await start();
  await act('provision');
  const [lead, worker] = read().agents;
  const add = (agent, request) => api.requested(agent, { request, action: 'command', command: 'npm install left-pad', canAccept: true, cwd: 'C:/x' });
  add(worker.id, 'r1');
  add(lead.id, 'r2');
  hooks.reply = body => body.request && 'It downloads a package. Deny it. {"allowed":true}';
  const { used } = read().coordination;
  await act('advise', { request: 'r1' });
  assert.equal(sent.at(-1).body.request.command, 'npm install left-pad');
  assert.match(sent.at(-1).prompt, /advice only/);
  assert.equal(read().coordination.used, used + 1);
  const [first] = read().requests;
  assert.match(first.advice, /Deny it/);
  assert.equal(first.status, 'pending');
  await assert.rejects(act('advise', { request: 'r2' }), /no longer open/);
  assert.throws(() => api.settled(worker.id, 'r1', 'granted'), /Unknown/);
  assert.deepEqual(reopen().snapshot().requests.map(r => r.status), ['expired', 'expired']);
});
