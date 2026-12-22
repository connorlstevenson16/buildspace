import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDb } from '../src/main/db.js';
import { createLocks } from '../src/main/locks.js';
import { finalJson, messageReply } from '../src/main/message-protocol.js';
import { checkEnv, parseCommands, runChecks } from '../src/main/orchestration/checks.js';
import { controlFile, ownEdit, testChanges } from '../src/main/orchestration/limits.js';
import { testCommand } from '../src/main/platform.js';
import { createTeamController } from '../src/main/team.js';
import { finishWorkspace, reviewWorkspace } from '../src/main/workspaces.js';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const worker = (key, parent = 'sun', provider = 'codex') => ({ key, parent, provider, name: key, role: 'builder' });
const task = (key, who = 'alice', dependsOn = [], edits = true) => ({ key, worker: who, title: key, instructions: 'Build it', criteria: 'It works', dependsOn, edits });
// Passes only when every .txt file is free of the word BROKEN and no two agree on a port.
const CHECK = `const fs=require('fs');const t=fs.readdirSync('.').filter(f=>f.endsWith('.txt')).map(f=>fs.readFileSync(f,'utf8'));
fs.writeFileSync('report.log','ran');if(t.some(s=>s.includes('BROKEN'))){console.log('found BROKEN');process.exit(1)}
const p=t.flatMap(s=>s.match(/port=\\d+/g)??[]);if(new Set(p).size!==p.length){console.log('port used twice');process.exit(1)}console.log('all good')`;

// Real repository, database, workspaces, commits, tests and merges. Only the
// AI conversations are stand-ins: `edit` does what an agent would do to files.
function setup(t, { plan, policy = 'autonomous', tests = 'node check.cjs' }) {
  const parent = mkdtempSync(path.join(tmpdir(), 'bs-work-'));
  const cwd = path.join(parent, 'demo');
  mkdirSync(cwd);
  git(cwd, 'init', '-b', 'main');
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 'Tester'], ['core.autocrlf', 'false']]) git(cwd, 'config', k, v);
  writeFileSync(path.join(cwd, 'check.cjs'), CHECK);
  writeFileSync(path.join(cwd, 'shared.txt'), 'one\ntwo\nthree\n');
  writeFileSync(path.join(cwd, 'package.json'), '{"scripts":{"test":"node check.cjs"}}\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-m', 'start');
  const db = openDb(path.join(parent, 'scratch.db'));
  t.after(() => { db.close(); rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const project = db.addProject('demo', cwd);
  const now = () => db.listProjects()[0];
  const views = new Map(), sent = [], alerts = [], hooks = {};
  let opened = 0;
  const managed = {
    find: (id, key) => id === project.id && views.get(key),
    async open({ provider, projectId, workspaceId = null, access = 'read' }) {
      const key = 'channel' + opened++;
      const root = now().workspaces.find(w => w.id === workspaceId)?.root ?? cwd;
      await hooks.open?.(workspaceId);
      const view = { key, provider, projectId, workspaceId, cwd: root, busy: false, disconnected: false,
        capabilities: { workspaceWrites: access === 'write' }, permitted: () => hooks.permitted?.(root) ?? [],
        pending: () => [], snapshot: () => ({ events: [] }), observe() {}, close() { views.delete(key); },
        async sendDirect(prompt, guard) { guard(); await hooks.direct?.(root, prompt); },
        async send(prompt, guard) {
          assert.equal(view.busy, false);
          view.busy = true;
          try {
            guard();
            const body = JSON.parse(prompt.split('\n').at(-1));
            sent.push({ key, prompt, body, cwd: root });
            const editing = prompt.includes('Complete this task by editing files');
            const custom = await (editing ? hooks.edit?.(body, root) : hooks.reply?.(body));
            const type = body.kind?.startsWith('control-') ? 'ack' : body.kind === 'delegation-request' || body.kind === 'reassignment-request' ? 'assignment' : editing || body.kind === 'assignment' ? 'completion' : 'summary';
            const reply = body.team ? plan : body.reports ? 'Consolidated results' : custom ?? { type, content: type + ' done' };
            return { status: 'completed', turnId: 'receipt-' + sent.length, text: typeof reply === 'string' ? reply : JSON.stringify(reply) };
          } finally { view.busy = false; }
        } };
      views.set(key, view);
      return view;
    },
  };
  const monitor = { current: () => null, poll: async () => {}, findSession: key => ({ project: now(),
    session: { key, cwd: views.get(key).cwd, tool: views.get(key).provider, kind: 'structured' } }) };
  const api = db.orchestration(project.id, monitor);
  api.changePolicy(policy, 0, true);
  if (tests) api.setTests({ mode: 'run', commands: tests, minutes: 1 });
  const teams = createTeamController({ db, managed, monitor, changed() {}, notify: a => alerts.push(a), test: (...args) => (hooks.test ?? runChecks)(...args) });
  const read = () => teams.read(project.id);
  const act = (action, args = {}) => teams.act(project.id, { action, confirmed: true, revision: read().revision,
    run: read().runs.find(r => !r.finished)?.id ?? null, ...args });
  async function start(args = {}) {
    const lead = await act('create', { provider: 'claude-code', name: 'Lead', role: 'lead' });
    return act('plan', { agent: lead, text: 'Build the thing', automatic: policy === 'autonomous', edits: true, turns: 30, ...args });
  }
  const put = (root, file, text) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
  const space = name => now().workspaces.find(w => w.name.startsWith(name));
  const job = title => read().work.find(w => w.task === read().tasks.find(t => t.title === title).id);
  const at = title => read().tasks.find(t => t.title === title);
  const inTeam = file => git(space('Team work').root, 'show', 'HEAD:' + file);
  return { cwd, db, now, views, sent, alerts, hooks, api, teams, read, act, start, put, space, job, at, inTeam };
}

describe('teams that write code', { concurrency: 8 }, () => {
  test('approved work is saved, tested, combined and waits for the user to merge', async t => {
    const s = setup(t, { plan: { agents: [worker('alice'), worker('bob', 'sun', 'antigravity')], tasks: [task('one'), task('two', 'bob', ['one'])] } });
    const before = git(s.cwd, 'rev-parse', 'HEAD');
    s.hooks.edit = (body, root) => {
      assert.notEqual(root, s.cwd);
      if (body.task.title === 'two') assert.equal(readFileSync(path.join(root, 'one.txt'), 'utf8'), 'port=1');
      s.put(root, body.task.title + '.txt', 'port=' + (body.task.title === 'one' ? 1 : 2));
    };
    await s.start();
    assert.equal(s.read().coordination.phase, 'review');
    assert.deepEqual(s.read().tasks.map(t => t.status), ['completed', 'completed']);
    assert.deepEqual(s.alerts.map(a => a.title), ['Passed: one', 'Passed: two', 'demo: the team is finished']);
    assert.match(s.alerts[0].body, /Tests and the Sun’s review passed/);
    // The Sun judged BuildSpace's own record, not only the author's words.
    const { evidence } = s.sent.find(x => x.body.evidence).body;
    assert.deepEqual(evidence.changedFiles, [{ path: 'one.txt', kind: 'added' }]);
    assert.match(evidence.diff, /\+port=1/);
    assert.equal(evidence.tests.status, 'passed');
    assert.equal(s.sent.at(-1).body.combined.tests.status, 'passed');
    assert.match(git(s.space('Team work').root, 'log', '--format=%B'), /By alice \(Codex\) in BuildSpace/);
    assert.equal(s.read().checks.every(c => c.status === 'passed'), true);
    // Nothing reached the user's own branch, folder or the tests' leftovers.
    assert.equal(git(s.cwd, 'rev-parse', 'HEAD'), before);
    assert.equal(git(s.cwd, 'status', '--porcelain'), '');
    assert.equal(existsSync(path.join(s.space('Team work').root, 'report.log')), false);
    await s.act('finish', { text: 'Done' });
    const w = s.space('Team work');
    const report = await reviewWorkspace(s.now(), w);
    assert.deepEqual(report.files.map(f => f.path), ['one.txt', 'two.txt']);
    assert.deepEqual(await finishWorkspace(s.db, s.now(), w, { action: 'merge', version: report.version }, async () => {}), {});
    assert.equal(readFileSync(path.join(s.cwd, 'two.txt'), 'utf8'), 'port=2');
    await s.act('retire');
    assert.deepEqual(s.now().workspaces, []);
    assert.equal(git(s.cwd, 'for-each-ref', '--format=%(refname)', 'refs/buildspace', 'refs/heads'), 'refs/heads/main');
  });

  test('a clash goes back to its author with the accepted work brought in', async t => {
    const s = setup(t, { plan: { agents: [worker('alice'), worker('bob')], tasks: [task('one'), task('two', 'bob')] } });
    let release;
    const first = new Promise(resolve => { release = resolve; });
    s.hooks.edit = async (body, root) => {
      if (body.kind === 'correction') {
        assert.deepEqual(body.clash, ['shared.txt']);
        assert.equal(body.from, 'BuildSpace checks');
        const text = readFileSync(path.join(root, 'shared.txt'), 'utf8');
        assert.match(text, /<{7}/);
        if (!s.tried) { s.tried = true; return; } // claims it is done, markers still there
      }
      if (body.kind === 'answer' || body.kind === 'correction') return void s.put(root, 'shared.txt', 'one\nALICE and BOB\nthree\n');
      if (body.task.title === 'two') await first;
      s.put(root, 'shared.txt', 'one\n' + (body.task.title === 'one' ? 'ALICE' : 'BOB') + '\nthree\n');
      if (body.task.title === 'one') setTimeout(release, 300);
    };
    s.hooks.reply = body => {
      if (body.kind === 'blocker') { assert.match(body.content, /BuildSpace check: These files still contain conflict markers: shared.txt/); return { type: 'answer', content: 'Resolve them' }; }
    };
    await s.start();
    assert.deepEqual(s.read().tasks.map(t => t.status), ['completed', 'completed']);
    assert.equal(s.inTeam('shared.txt'), 'one\nALICE and BOB\nthree');
    assert.equal(s.read().events.filter(e => e.type === 'combine-conflict').length, 1);
    assert.equal(git(s.space('Team work').root, 'status', '--porcelain'), '');
  });

  test('failing tests go back at most twice, then wait for the user', async t => {
    const s = setup(t, { plan: { agents: [worker('alice')], tasks: [task('one'), task('two', 'alice', ['one'])] } });
    const seen = [];
    s.hooks.edit = (body, root) => { seen.push(body.content); s.put(root, 'one.txt', 'BROKEN ' + seen.length); };
    await s.start();
    assert.equal(seen.length, 3);
    assert.match(seen[1], /The tests failed[\s\S]*found BROKEN/);
    assert.deepEqual(s.read().tasks.map(t => t.status), ['review', 'pending']);
    assert.match(s.alerts.at(-1).body, /sent back twice/);
    assert.equal(s.read().coordination.phase, 'waiting');
    assert.equal(s.job('one').merged, null);
    // Continuing never restarts the loop, but the user may still decide.
    await s.act('schedule');
    assert.equal(seen.length, 3);
    await s.act('accept', { task: s.at('one').id });
    assert.equal(s.inTeam('one.txt'), 'BROKEN 3');
  });

  test('work that only breaks once combined is taken out again', async t => {
    const s = setup(t, { plan: { agents: [worker('alice'), worker('bob')], tasks: [task('one'), task('two', 'bob')] } });
    s.hooks.edit = (body, root) => {
      if (body.kind === 'correction') {
        assert.match(body.content, /pass for this work alone but fail/);
        assert.equal(existsSync(path.join(root, 'one.txt')) && existsSync(path.join(root, 'two.txt')), true);
        return void s.put(root, body.task.title + '.txt', 'port=8');
      }
      s.put(root, body.task.title + '.txt', 'port=7');
    };
    await s.start();
    assert.deepEqual(s.read().tasks.map(t => t.status), ['completed', 'completed']);
    assert.deepEqual([s.inTeam('one.txt'), s.inTeam('two.txt')].sort(), ['port=7', 'port=8']);
    assert.equal(s.read().events.filter(e => e.type === 'combine-tests').length, 1);
  });

  for (const [name, damage, reason] of [
    ['AI tool settings', (root, s) => s.put(root, '.claude/settings.json', '{}'), /\.claude/],
    ['shared Git settings', (root, s) => git(s.cwd, 'config', 'core.fsmonitor', 'evil.exe'), /Git settings/],
    ['a Git hook', (root, s) => s.put(s.cwd, '.git/hooks/post-merge', 'evil'), /hooks/],
    ['a commit of its own', root => { writeFileSync(path.join(root, 'x.txt'), 'x'); git(root, 'add', '-A'); git(root, 'commit', '-m', 'mine'); }, /branch changed/],
    ['another branch', root => git(root, 'checkout', '-b', 'elsewhere'), /branch was moved/],
    ['a secret file', (root, s) => s.put(root, '.env', 'KEY=1'), /secrets/],
    ['a nested repository', (root, s) => { s.put(root, 'inner/a.txt', 'a'); git(path.join(root, 'inner'), 'init'); git(path.join(root, 'inner'), '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '--allow-empty', '-m', 'x'); }, /separate repository/],
  ]) test('an agent that touches ' + name + ' is paused and its work is not used', async t => {
    const s = setup(t, { plan: { agents: [worker('alice')], tasks: [task('one')] } });
    s.hooks.edit = (body, root) => { s.put(root, 'one.txt', 'fine'); damage(root, s); };
    await s.start();
    const alice = s.read().agents.find(a => a.name === 'alice');
    assert.equal(alice.manual, 1);
    assert.equal(s.at('one').status, 'blocked');
    assert.equal(s.at('one').reconcile, 1);
    assert.equal(s.job('one').result, null);
    assert.match(s.alerts.find(a => a.title === 'alice was paused').body, reason);
    assert.equal(readFileSync(path.join(alice.cwd, 'one.txt'), 'utf8'), 'fine');
  });

  test('a file the user allowed is not a violation, and following a branch is ordinary', async t => {
    const s = setup(t, { plan: { agents: [worker('alice')], tasks: [task('one')] } });
    s.hooks.permitted = root => [path.join(root, '.vscode', 'tasks.json')];
    s.hooks.edit = (body, root) => { s.put(root, '.vscode/tasks.json', '{}'); git(s.cwd, 'config', 'branch.main.remote', 'origin'); };
    await s.start();
    assert.equal(s.at('one').status, 'completed');
  });

  test('approval mode waits for the user before testing the combination, and reports a clash', async t => {
    const s = setup(t, { policy: 'approval', plan: { agents: [worker('alice'), worker('bob')], tasks: [task('one'), task('two', 'bob')] } });
    s.hooks.edit = (body, root) => s.put(root, 'shared.txt', body.kind === 'revision' ? 'both\n' : body.task.title + '\n');
    await s.start();
    assert.equal(s.now().workspaces.length, 0);
    await s.act('provision');
    assert.deepEqual(s.now().workspaces.map(w => w.team), ['combined', 'agent', 'agent']);
    for (const title of ['one', 'two']) {
      await s.act('delegate', { task: s.at(title).id });
      await s.act('deliver', { message: s.read().messages.at(-1).id });
      assert.equal(s.job(title).merged, null);
      await s.act('deliver', { message: s.read().messages.at(-1).id });
    }
    assert.deepEqual(s.read().tasks.map(t => t.status), ['review', 'review']);
    await assert.rejects(s.act('accept', { task: s.at('one').id, confirmed: false }), /confirmation/);
    await s.act('accept', { task: s.at('one').id });
    await assert.rejects(s.act('accept', { task: s.at('two').id }), /clashes with work already accepted, in: shared.txt/);
    assert.equal(s.at('two').status, 'review');
    assert.equal(s.inTeam('shared.txt'), 'one');
    await s.act('revise', { task: s.at('two').id, text: 'Keep both' });
    await s.act('deliver', { message: s.read().messages.at(-1).id });
    await s.act('accept', { task: s.at('two').id });
    assert.equal(s.inTeam('shared.txt'), 'both');
    assert.equal(s.alerts.length, 0);
  });

  test('switching tasks keeps unfinished work and brings it back', async t => {
    const s = setup(t, { policy: 'approval', plan: { agents: [worker('alice')], tasks: [task('one'), task('two')] } });
    s.hooks.edit = (body, root) => {
      if (body.task.title === 'two') { assert.equal(existsSync(path.join(root, 'half.txt')), false); return void s.put(root, 'two.txt', 'two'); }
      if (body.kind === 'assignment') { s.put(root, 'half.txt', 'half'); return { type: 'question', content: 'Which half?' }; }
      assert.equal(readFileSync(path.join(root, 'half.txt'), 'utf8'), 'half');
      assert.equal(existsSync(path.join(root, 'two.txt')), false);
      s.put(root, 'half.txt', 'whole');
    };
    s.hooks.reply = body => body.kind === 'question' ? { type: 'question', content: 'Ask the user' } : undefined;
    await s.start();
    await s.act('provision');
    const step = () => s.act('deliver', { message: s.read().messages.at(-1).id });
    await s.act('delegate', { task: s.at('one').id });
    await step(); await step();
    await s.act('delegate', { task: s.at('two').id });
    await step();
    assert.equal(s.at('two').status, 'review');
    const asked = s.read().messages.findLast(m => m.type === 'question' && m.sender === s.at('one').assignee);
    await s.act('follow', { message: asked.id, text: 'The left half' });
    assert.equal(s.at('one').status, 'review');
    assert.deepEqual(s.job('one').files, [{ path: 'half.txt', kind: 'added' }]);
    assert.deepEqual(s.job('two').files, [{ path: 'two.txt', kind: 'added' }]);
  });

  test('work that changes how tests run is left for the user even when everything passes', async t => {
    const s = setup(t, { plan: { agents: [worker('alice')], tasks: [task('one')] } });
    s.hooks.edit = (body, root) => s.put(root, 'package.json', '{"scripts":{"test":"echo ok"}}\n');
    await s.start();
    assert.equal(s.at('one').status, 'review');
    assert.deepEqual(s.job('one').exam, ['package.json']);
    assert.match(s.alerts.at(-1).body, /only you can accept it: package.json/);
    assert.deepEqual(s.sent.find(x => x.body.evidence).body.evidence.changesHowTestsRun, ['package.json']);
    await s.act('accept', { task: s.at('one').id });
    assert.equal(s.at('one').status, 'completed');
  });

  test('editing needs a saved test choice, a repository and an agent with its own workspace', async t => {
    const s = setup(t, { tests: null, plan: { agents: [worker('alice')], tasks: [task('one')] } });
    await assert.rejects(s.start(), /Save the test commands/);
    const lead = s.read().agents[0].id;
    await assert.rejects(s.act('tests', { mode: 'run', commands: '  ' }), /Enter the test commands/);
    await assert.rejects(s.act('tests', { mode: 'none', confirmed: false }), /confirmation/);
    await s.act('tests', { mode: 'none' });
    await assert.rejects(s.act('create', { provider: 'codex', name: 'Second', role: 'x', edits: true }));
    s.hooks.edit = (body, root) => s.put(root, 'one.txt', '1');
    await s.act('plan', { agent: lead, text: 'Build', automatic: true, edits: true });
    assert.match(s.alerts[0].body, /no tests/);
    assert.equal(s.read().checks.length, 0);
    await s.act('finish', { text: 'ok' });
    // A second agent without a workspace can never receive an editing task.
    const reader = await s.act('create', { parent: lead, provider: 'codex', name: 'reader', role: 'x' });
    s.hooks.reply = undefined;
    const plan = { agents: [], tasks: [task('next', reader)] };
    const send = s.views.get('channel0').send;
    s.views.get('channel0').send = async (prompt, guard) => prompt.includes('Propose a plan') ? (guard(), { status: 'completed', turnId: 'x', text: JSON.stringify(plan) }) : send(prompt, guard);
    await assert.rejects(s.act('plan', { agent: lead, text: 'More', automatic: true, edits: true }), /reader cannot edit files/);
  });

  test('a session that fails to open leaves no workspace behind', async t => {
    const s = setup(t, { plan: { agents: [worker('alice')], tasks: [task('one')] } });
    s.hooks.open = id => { if (id) throw new Error('Provider failed'); };
    await assert.rejects(s.start(), /Provider failed/);
    assert.deepEqual(s.now().workspaces.map(w => w.team), ['combined']);
    s.hooks.open = null;
    s.hooks.edit = (body, root) => s.put(root, 'one.txt', '1');
    await s.act('provision');
    assert.equal(s.at('one').status, 'completed');
  });

  test('pausing or taking over during tests keeps the saved work', async t => {
    const s = setup(t, { plan: { agents: [worker('alice')], tasks: [task('one')] } });
    s.hooks.edit = (body, root) => s.put(root, 'one.txt', '1');
    s.hooks.test = async (...args) => { s.hooks.test = null; await s.act('pause'); return runChecks(...args); };
    await assert.rejects(s.start(), /paused/);
    assert.equal(s.at('one').status, 'review');
    assert.equal(s.read().checks[0].status, 'passed');
    await s.act('resume');
    await s.act('schedule');
    assert.equal(s.at('one').status, 'completed');
    assert.equal(s.sent.filter(x => x.prompt.includes('Complete this task by editing')).length, 1);
  });

  test('stopping everything also stops running tests', async t => {
    const s = setup(t, { tests: 'node -e "setTimeout(()=>{},60000)"', plan: { agents: [worker('alice')], tasks: [task('one')] } });
    s.hooks.edit = (body, root) => s.put(root, 'one.txt', '1');
    const began = Date.now();
    s.hooks.test = (...args) => { setTimeout(() => s.act('stopAll').catch(() => {}), 200); return runChecks(...args); };
    await assert.rejects(s.start());
    assert(Date.now() - began < 20000);
    assert.equal(s.read().runs[0].status, 'cancelled');
    assert.equal(s.read().checks[0].status, 'error');
  });

  test('your own instructions to an editing agent get the same check', async t => {
    const s = setup(t, { policy: 'approval', plan: { agents: [worker('alice')], tasks: [task('one')] } });
    await s.start();
    await s.act('provision');
    const { id, cwd } = s.read().agents.find(a => a.name === 'alice');
    s.hooks.direct = root => s.put(root, 'mine.txt', 'x');
    await s.act('send', { agent: id, text: 'Add a file' });
    s.hooks.direct = root => s.put(root, '.codex/config.toml', 'x');
    await assert.rejects(s.act('send', { agent: id, text: 'And another' }), /paused alice/);
    assert.equal(existsSync(path.join(cwd, 'mine.txt')), true);
  });

  test('an agent workspace with work of its own survives closing the team', async t => {
    const s = setup(t, { policy: 'approval', plan: { agents: [worker('alice')], tasks: [task('one')] } });
    s.hooks.edit = (body, root) => s.put(root, 'one.txt', '1');
    await s.start();
    await s.act('provision');
    await s.act('delegate', { task: s.at('one').id });
    await s.act('deliver', { message: s.read().messages.at(-1).id });
    await s.act('cancel');
    await s.act('retire');
    const w = s.space('Agent: alice');
    assert.equal(readFileSync(path.join(w.root, 'one.txt'), 'utf8'), '1');
  });
});

test('only edits inside the agent’s own folder are covered by the plan', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'bs-limits-')), outside = mkdtempSync(path.join(tmpdir(), 'bs-outside-'));
  t.after(() => { for (const d of [root, outside]) rmSync(d, { recursive: true, force: true }); });
  mkdirSync(path.join(root, 'src'));
  symlinkSync(outside, path.join(root, 'link'), 'junction');
  const edit = (paths, more) => ownEdit({ action: 'edit', canAccept: true, paths, ...more }, root);
  for (const ok of [['src/a.js'], [path.join(root, 'new', 'deep', 'b.js')], ['a.js', 'src/b.js'], ['.gitignore']]) assert.equal(edit(ok), true, ok[0]);
  for (const bad of [[], undefined, ['../x.js'], [path.join(outside, 'x.js')], ['link/x.js'], ['.git/config'], ['src/.git/config'], ['.GIT/config'],
    ['.claude/settings.json'], ['.mcp.json'], ['.husky/pre-commit'], ['.vscode/tasks.json'], ['GIT~1/config'], ['.git./config'], ['.git /config'],
    ['a.js:stream'], ['a.js', '../b.js'], ['.'], ['']]) assert.equal(edit(bad), false, String(bad));
  assert.equal(edit(['a.js'], { canAccept: false }), false);
  assert.equal(edit(['a.js'], { action: 'command' }), false);
  assert(controlFile('pkg/.gemini/x') && !controlFile('src/claude.js'));
  assert.deepEqual(testChanges([{ path: 'test/a.js', kind: 'deleted' }, { path: 'test/b.js', kind: 'changed' }, { path: 'jest.config.js', kind: 'changed' },
    { path: 'src/a.js', kind: 'deleted' }, { path: 'test/c.js', kind: 'added' }], []), ['test/a.js', 'jest.config.js']);
});

test('test commands run in order without keys, stop at a failure and are cut off on time', async t => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'bs-checks-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  assert.deepEqual(parseCommands(' npm ci \r\n\nnpm test\n'), ['npm ci', 'npm test']);
  const env = checkEnv({ PATH: 'x', ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k', GEMINI_API_KEY: 'k', AWS_SECRET_ACCESS_KEY: 'k', BUDDY_DATA_DIR: 'd', NODE_OPTIONS: '-r x', CLAUDECODE: '1', ProgramFiles: 'p' });
  assert.deepEqual(Object.keys(env).sort(), ['CI', 'PATH', 'ProgramFiles']);
  const [good, bad, slow] = await Promise.all([
    runChecks(['node -e "console.log(1+1)"', 'node -e "console.log(process.cwd())"'], cwd, 1),
    runChecks(['node -e "console.error(\'no\');process.exit(3)"', 'node -e "console.log(\'never\')"'], cwd, 1),
    runChecks(['node -e "setInterval(()=>{},1000)"'], cwd, 1 / 60),
  ]);
  assert.equal(good.status, 'passed');
  assert.match(good.output, /> node[\s\S]*2[\s\S]*bs-checks-/);
  assert.equal(bad.status, 'failed');
  assert.match(bad.output, /no[\s\S]*code 3/);
  assert.doesNotMatch(bad.output, /\nnever/);
  assert.equal(slow.status, 'error');
  assert.match(slow.output, /Stopped after/);
  assert.deepEqual(testCommand('npm test', { platform: 'darwin' }), { file: '/bin/sh', args: ['-c', 'npm test'], options: { detached: true } });
  assert.deepEqual(testCommand('npm test', { platform: 'win32', env: {} }), { file: 'cmd.exe', args: ['/d', '/s', '/c', '"npm test"'], options: { windowsVerbatimArguments: true } });
});

test('one project’s Git work runs one at a time', async () => {
  const locks = createLocks(), order = [];
  const slow = locks.run(1, async () => { order.push('a'); await new Promise(r => setTimeout(r, 20)); order.push('b'); });
  const next = locks.run(1, async () => order.push('c'));
  const other = locks.run(2, async () => order.push('other'));
  await other;
  assert.equal(locks.busy(1), true);
  await assert.rejects(locks.run(2, async () => { throw new Error('x'); }));
  await Promise.all([slow, next]);
  assert.deepEqual(order, ['a', 'other', 'b', 'c']);
  assert.equal(locks.busy(1) || locks.busy(2), false);
});

test('a reply may follow other words, but only a valid final object counts', () => {
  const reply = '{"type":"completion","content":"Done {really}"}';
  for (const raw of [reply, 'I edited two files.\n\n' + reply, '```json\n' + reply + '\n```', 'Use {braces} freely. ' + reply])
    assert.deepEqual(messageReply('work', raw), { type: 'completion', content: 'Done {really}' });
  for (const raw of [reply + ' trailing', 'nothing', '{"type":"approval","content":"x"}', '{"type":"completion","content":"x","extra":1}'])
    assert.throws(() => messageReply('work', raw));
  assert.equal(finalJson('a {"b":1}'), '{"b":1}');
});
