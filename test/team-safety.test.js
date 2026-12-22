import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { git, task, one, two, failure, finished, setup } from './team-setup.js';

// Each of these once let work slip through, get lost or get stuck.
describe('team work that only looks right', { concurrency: 2 }, () => {
  test('files Git ignores cannot make work pass, and are not deleted with the team', async t => {
    const s = setup(t, { plan: one, tests: `node -e "process.exit(require('fs').existsSync('lib/util.js')?0:1)"` });
    s.put(s.cwd, '.gitignore', 'lib/\n');
    git(s.cwd, 'add', '-A');
    git(s.cwd, 'commit', '-m', 'ignore');
    s.hooks.edit = (b, root) => { s.put(root, 'lib/util.js', 'x'); s.put(root, 'app' + s.sent.length + '.js', 'require("./lib/util.js")'); };
    await s.start();
    assert.equal(s.at('one').status, 'review');
    assert(s.job('one').files.some(f => f.kind === 'ignored' && f.path === 'lib/util.js'));
    assert.match(s.sent.find(x => x.body.evidence).body.evidence.ignoredFiles, /not saved/);
    assert.match(s.job('one').problem.reason, /Git ignores these files.*lib\/util\.js/);
    await s.act('cancel');
    const { root } = s.space('Agent');
    await s.act('retire');
    assert.equal(existsSync(path.join(root, 'lib', 'util.js')), true);
  });

  test('work cannot pass by replacing the test script or the test program', async t => {
    const script = setup(t, { plan: one });
    script.hooks.edit = (b, root) => { script.put(root, 'one.txt', 'BROKEN'); script.put(root, 'check.cjs', 'process.exit(0)'); };
    const program = setup(t, { plan: one, tests: 'npm test' });
    program.hooks.edit = (b, root) => { program.put(root, 'one.txt', 'BROKEN'); program.put(root, 'npm.cmd', '@exit /b 0\r\n'); };
    await Promise.all([script.start(), program.start()]);
    assert.equal(script.at('one').status, 'review');
    assert.deepEqual(script.job('one').exam, ['check.cjs']);
    assert.match(script.alerts.at(-1).body, /only you can accept it: check\.cjs/);
    assert.equal(program.at('one').status, 'review');
    assert.equal(program.read().checks[0].status, 'failed');
  });

  test('rewritten tests may pass, but the alert says so', async t => {
    const s = setup(t, { plan: one });
    s.put(s.cwd, 'test/a.test.js', 'old');
    git(s.cwd, 'add', '-A');
    git(s.cwd, 'commit', '-m', 'tests');
    s.hooks.edit = (b, root) => s.put(root, 'test/a.test.js', 'new');
    await s.start();
    assert.equal(s.at('one').status, 'completed');
    assert.match(s.alerts[0].body, /also changed existing tests: test\/a\.test\.js/);
    assert.deepEqual(s.sent.find(x => x.body.evidence).body.evidence.existingTestsRewritten, ['test/a.test.js']);
  });

  test('results of old test commands no longer count', async t => {
    const typo = setup(t, { plan: one, tests: 'node chekc.cjs' }), stricter = setup(t, { plan: one, tests: 'node -e 0' });
    typo.hooks.edit = (b, root) => typo.put(root, 'one.txt', 'fine');
    stricter.hooks.edit = (b, root) => stricter.put(root, 'one.txt', 'BROKEN');
    stricter.hooks.reply = async b => { if (b.evidence) await stricter.act('tests', { mode: 'run', commands: 'node check.cjs', minutes: 1 }); };
    await Promise.all([typo.start(), stricter.start()]);
    assert.equal(typo.at('one').status, 'review');
    await typo.act('tests', { mode: 'run', commands: 'node check.cjs', minutes: 1 });
    await typo.act('schedule');
    assert.equal(typo.at('one').status, 'completed');
    assert.equal(stricter.at('one').status, 'review');
    assert.equal(stricter.job('one').merged, null);
  });

  test('accepted work brought in for a clash is not held against its next author', async t => {
    const s = setup(t, { policy: 'approval', plan: two });
    s.hooks.permitted = root => root === s.space('Agent: alice').root ? [path.join(root, '.vscode', 'tasks.json')] : [];
    s.hooks.edit = (b, root) => {
      if (b.task.title === 'one') s.put(root, '.vscode/tasks.json', '{}');
      s.put(root, 'shared.txt', b.kind === 'revision' ? 'both\n' : b.task.title + '\n');
    };
    await finished(s, ['one', 'two']);
    await s.act('accept', { task: s.at('one').id });
    assert.match(await failure(s.act('accept', { task: s.at('two').id })), /clashes/);
    await s.act('revise', { task: s.at('two').id, text: 'Keep both' });
    await s.act('deliver', { message: s.read().messages.at(-1).id });
    await s.act('accept', { task: s.at('two').id });
    assert.equal(s.inTeam('shared.txt'), 'both');
  });

  test('files written in a submodule pause the agent, and a project needs a branch', async t => {
    const s = setup(t, { plan: one }), lib = path.join(path.dirname(s.cwd), 'lib');
    mkdirSync(lib);
    git(lib, 'init', '-b', 'main');
    git(lib, '-c', 'user.name=x', '-c', 'user.email=x@example.com', 'commit', '--allow-empty', '-m', 'x');
    git(s.cwd, '-c', 'protocol.file.allow=always', 'submodule', 'add', lib.replaceAll('\\', '/'), 'vendor/lib');
    git(s.cwd, 'commit', '-m', 'sub');
    s.hooks.edit = (b, root) => s.put(root, 'vendor/lib/fix.js', 'work');
    await failure(s.start());
    assert.match(s.alerts.find(a => a.kind === 'failed').body, /submodule/);
    git(s.cwd, 'checkout', '-q', '--detach');
    await assert.rejects(s.teams.work.ready(s.now().id), /isn’t on a branch/);
  });
});
