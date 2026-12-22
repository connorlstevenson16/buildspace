import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { finishWorkspace, reviewWorkspace } from '../src/main/workspaces.js';
import { git, worker, task, one, two, finished, setup } from './team-setup.js';

describe('teams that write code', { concurrency: 2 }, () => {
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
    assert.match(s.alerts[0].body, /Tests and the orchestrator’s review passed/);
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
        assert.match(body.content, /own workspace but fail/);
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
});
