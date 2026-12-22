import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocks } from '../src/main/locks.js';
import { finalJson, messageReply } from '../src/main/message-protocol.js';
import { checkEnv, parseCommands, runChecks } from '../src/main/orchestration/checks.js';
import { changedTests, controlFile, namedByTests, needsUser, ownEdit, packageRules } from '../src/main/orchestration/limits.js';
import { testCommand, trustedSearch } from '../src/main/platform.js';
import { git, worker, task, one, two, failure, setup } from './team-setup.js';

describe('limits of agents that write code', { concurrency: 2 }, () => {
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

  test('work that changes how tests run is left for the user even when everything passes', async t => {
    const s = setup(t, { plan: { agents: [worker('alice')], tasks: [task('one')] } });
    s.hooks.edit = (body, root) => s.put(root, 'package.json', '{"scripts":{"test":"echo ok"}}\n');
    await s.start();
    assert.equal(s.at('one').status, 'review');
    assert.deepEqual(s.job('one').exam, ['package.json']);
    assert.match(s.alerts.at(-1).body, /only you can accept it: package.json/);
    assert.deepEqual(s.sent.find(x => x.body.evidence).body.evidence.onlyTheUserCanAccept, ['package.json']);
    await s.act('accept', { task: s.at('one').id });
    assert.equal(s.at('one').status, 'completed');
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
  for (const file of ['.cursor/mcp.json', '.idea/a.xml', 'demo.code-workspace', '.envrc']) assert.equal(edit([file]), false, file);
  const files = [{ path: 'test/a.js', kind: 'deleted' }, { path: 'test/b.js', kind: 'changed' }, { path: 'jest.config.js', kind: 'changed' },
    { path: 'src/a.js', kind: 'deleted' }, { path: 'test/c.js', kind: 'added' }];
  assert.deepEqual(needsUser(files), ['test/a.js', 'jest.config.js']);
  assert.deepEqual(changedTests(files), ['test/b.js']);
  for (const path of ['conftest.py', 'sub/pytest.ini', 'vitest.config.ts', '.npmrc', 'Makefile', 'package-lock.json', 'pyproject.toml', 'AGENTS.md', 'docs/CLAUDE.md', '.github/workflows/a.yml']) {
    assert.deepEqual(needsUser([{ path, kind: 'added' }]), [path]);
  }
  for (const path of ['src/makefile.js', 'src/agents.js', 'requirements.md', 'a.txt']) assert.deepEqual(needsUser([{ path, kind: 'changed' }]), [], path);
  // Only what the saved commands reach, not every script in the project.
  const named = namedByTests(['npm ci', 'npm test', '.\\tools\\run.ps1 --all'], { pretest: 'node lint.mjs', test: 'node "scripts/check.js" test/*.test.js', start: 'node server.js' });
  assert.deepEqual(['lint.mjs', 'scripts/check.js', 'tools/run.ps1', 'server.js', 'test/a.test.js', 'lint.md'].map(named), [true, true, true, false, false, false]);
  assert.equal(packageRules('{"version":"1","scripts":{}}'), packageRules('{"version":"2","scripts":{}}'));
  assert.notEqual(packageRules('{"jest":{}}'), packageRules('{"jest":{"testMatch":[]}}'));
});

test('test commands run in order without keys, stop at a failure and are cut off on time', async t => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'bs-checks-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  assert.deepEqual(parseCommands(' npm ci \r\n\nnpm test\n'), ['npm ci', 'npm test']);
  const env = checkEnv({ PATH: 'x', ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k', GEMINI_API_KEY: 'k', AWS_SECRET_ACCESS_KEY: 'k', BUDDY_DATA_DIR: 'd', NODE_OPTIONS: '-r x', CLAUDECODE: '1', ProgramFiles: 'p' });
  assert.deepEqual(Object.keys(env).sort(), [...Object.keys(trustedSearch()), 'CI', 'PATH', 'ProgramFiles'].sort());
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
