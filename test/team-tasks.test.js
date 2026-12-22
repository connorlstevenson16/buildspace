import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runChecks } from '../src/main/orchestration/checks.js';
import { worker, task, one, two, setup } from './team-setup.js';

describe('workspaces of agents that write code', { concurrency: 2 }, () => {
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
