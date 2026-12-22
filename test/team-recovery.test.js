import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { runChecks } from '../src/main/orchestration/checks.js';
import { createTeamController } from '../src/main/team.js';
import { reviewWorkspace } from '../src/main/workspaces.js';
import { git, task, one, two, failure, finished, setup } from './team-setup.js';

// Each of these once let work slip through, get lost or get stuck.
describe('team work that is interrupted', { concurrency: 2 }, () => {
  test('pausing during acceptance adds nothing, and redone work is what joins later', async t => {
    const s = setup(t, { policy: 'approval', plan: one });
    s.hooks.edit = (b, root) => s.put(root, 'one.txt', b.kind === 'revision' ? 'REVISED' : 'first');
    await finished(s, ['one']);
    const accepting = failure(s.act('accept', { task: s.at('one').id }));
    await s.act('pause');
    await accepting;
    assert.equal(s.at('one').status, 'review');
    assert.equal(s.job('one').merged, null);
    await s.act('resume');
    await s.act('revise', { task: s.at('one').id, text: 'Change it' });
    await s.act('deliver', { message: s.read().messages.at(-1).id });
    await s.act('accept', { task: s.at('one').id });
    assert.equal(s.inTeam('one.txt'), 'REVISED');
  });

  test('a task cancelled while its combination is tested stays out of the result', async t => {
    const s = setup(t, { plan: two });
    s.hooks.edit = (b, root) => s.put(root, b.task.title + '.txt', b.task.title);
    let gone;
    s.hooks.test = async (commands, root, ...rest) => {
      if (!gone && root === s.space('Team work').root) {
        gone = s.read().tasks.find(t => t.status === 'review' && !s.read().work.find(w => w.task === t.id).merged);
        await s.act('cancelTask', { task: gone.id });
      }
      return runChecks(commands, root, ...rest);
    };
    await s.start();
    assert.deepEqual(s.read().tasks.map(t => t.status).sort(), ['cancelled', 'completed']);
    assert.equal(s.job(gone.title).merged, null);
    assert.equal(existsSync(path.join(s.space('Team work').root, gone.title + '.txt')), false);
  });

  test('closing the app during a combined test leaves nothing unproven behind', async t => {
    const s = setup(t, { policy: 'approval', plan: two });
    s.hooks.edit = (b, root) => s.put(root, b.task.title + '.txt', 'port=7');
    await finished(s, ['one', 'two']);
    await s.act('accept', { task: s.at('one').id });
    const w = s.space('Team work'), good = git(w.root, 'rev-parse', 'HEAD');
    const reached = new Promise(resolve => { s.hooks.test = () => { resolve(); return new Promise(() => {}); }; });
    s.act('accept', { task: s.at('two').id }).catch(() => {});
    await reached; // the app ends here
    assert.notEqual(git(w.root, 'rev-parse', 'HEAD'), good);
    assert.match((await reviewWorkspace(s.now(), w)).blocked, /still testing/);
    const again = createTeamController({ db: s.db, managed: { find: () => null }, monitor: { current: () => null }, changed() {} });
    await again.work.recover();
    assert.equal(git(w.root, 'rev-parse', 'HEAD'), good);
    assert.equal(existsSync(path.join(w.root, 'two.txt')), false);
    assert.equal((await reviewWorkspace(s.now(), w)).blocked, null);
  });

  test('a rollback that finds a secret still rolls back', async t => {
    const s = setup(t, { policy: 'approval', plan: two });
    s.hooks.edit = (b, root) => s.put(root, b.task.title + '.txt', 'port=7');
    await finished(s, ['one', 'two']);
    await s.act('accept', { task: s.at('one').id });
    const { root } = s.space('Team work'), good = git(root, 'rev-parse', 'HEAD');
    s.hooks.test = async (...args) => { const out = await runChecks(...args); if (args[1] === root) s.put(root, 'tmp-server.key', 'x'); return out; };
    assert.match(await failure(s.act('accept', { task: s.at('two').id })), /tmp-server\.key/);
    assert.equal(git(root, 'rev-parse', 'HEAD'), good);
    assert.equal(existsSync(path.join(root, 'tmp-server.key')), true); // never committed, never deleted
    rmSync(path.join(root, 'tmp-server.key'));
    s.hooks.test = null;
    assert.match(await failure(s.act('accept', { task: s.at('two').id })), /fail on the combined work/);
    assert.equal(git(root, 'rev-parse', 'HEAD'), good);
  });

  test('your own edits and commits during tests are kept in Git and reported', async t => {
    const s = setup(t, { policy: 'approval', plan: two });
    s.hooks.edit = (b, root) => s.put(root, b.task.title + '.txt', b.kind + b.task.title);
    let round = 0;
    s.hooks.test = async (commands, root, ...rest) => { s.put(root, 'shared.txt', 'MY EDIT ' + ++round); return runChecks(commands, root, ...rest); };
    await finished(s, ['one', 'two']);
    assert.match(s.read().checks[0].output, /put back \(a copy is kept in Git\): shared\.txt/);
    for (const n of [1, 2]) assert(git(s.cwd, 'log', '--all', '--oneline', '-S', 'MY EDIT ' + n), 'edit ' + n);
    const { root } = s.space('Team work');
    s.hooks.test = async (commands, where, ...rest) => {
      if (where === root) { s.put(root, 'mine.txt', 'x'); git(root, 'add', '-A'); git(root, 'commit', '-m', 'my fix'); }
      return runChecks(commands, where, ...rest);
    };
    assert.match(await failure(s.act('accept', { task: s.at('one').id })), /committed while the tests ran/);
    assert.equal(existsSync(path.join(root, 'mine.txt')), false);
    assert(git(s.cwd, 'log', '--all', '--oneline', '--grep', 'my fix'));
  });

  test('a copy that is in use stays, and a folder Windows holds on to does not block it', async t => {
    const s = setup(t, { plan: one });
    s.hooks.edit = (b, root) => s.put(root, 'one.txt', 'fine');
    await s.start();
    await s.act('finish', { text: 'x' });
    const w = s.space('Agent');
    s.hooks.busy = () => 'Close terminals in this workspace first.';
    await s.act('retire');
    assert.equal(existsSync(path.join(w.root, 'one.txt')), true);
    s.hooks.busy = null;
    const holder = spawn(process.execPath, ['-e', 'console.log(1);setInterval(()=>{},1000)'], { cwd: w.root });
    await new Promise(resolve => holder.stdout.once('data', resolve));
    await s.teams.work.tidy(s.now().id);
    assert.equal(s.space('Agent'), undefined);
    assert.equal(git(s.cwd, 'worktree', 'list').includes(w.id), false);
    holder.kill();
    await new Promise(resolve => holder.once('exit', resolve));
  });
});
