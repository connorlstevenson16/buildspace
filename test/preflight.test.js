import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseVersion, compareVersions, parseWhere, buildChecks, runChecks, mergePath, MIN_CLAUDE,
} from '../src/main/preflight.js';

// Real outputs, recorded 2026-12-02 (personal fields replaced).
const CLAUDE_VERSION = '2.1.335 (Claude Code)\n';
const GIT_VERSION = 'git version 2.56.0.windows.4\n';
const WHERE_NATIVE = 'C:\\Users\\you\\.local\\bin\\claude.exe\r\n';
const WHERE_NPM = 'C:\\Users\\you\\AppData\\Roaming\\npm\\claude\r\nC:\\Users\\you\\AppData\\Roaming\\npm\\claude.cmd\r\n';

test('versions from claude and git output', () => {
  assert.deepEqual(parseVersion(CLAUDE_VERSION), [2, 1, 335]);
  assert.deepEqual(parseVersion(GIT_VERSION), [2, 56, 0]);
  assert.equal(parseVersion('Claude Code'), null);
  assert.equal(parseVersion(undefined), null);
  assert.equal(compareVersions([2, 1, 333], parseVersion(MIN_CLAUDE)), -1);
  assert.equal(compareVersions([2, 1, 334], parseVersion(MIN_CLAUDE)), 0);
  assert.equal(compareVersions([2, 2, 0], parseVersion(MIN_CLAUDE)), 1);
  assert.equal(compareVersions([3, 0, 0], [2, 99, 99]), 1);
});

test('where: native exe vs the npm wrapper', () => {
  assert.deepEqual(parseWhere(WHERE_NATIVE, 'win32'), { exe: 'C:\\Users\\you\\.local\\bin\\claude.exe', script: null });
  assert.deepEqual(parseWhere(WHERE_NPM, 'win32'), { exe: null, script: 'C:\\Users\\you\\AppData\\Roaming\\npm\\claude.cmd' });
  assert.deepEqual(parseWhere('', 'win32'), { exe: null, script: null });
});

const ids = (items) => items.map((i) => i.id);
const GOOD = { claude: { exe: 'c.exe', version: [2, 1, 335] }, git: { found: true } };

test('cards: Claude Code is optional, Git is required', () => {
  assert.deepEqual(buildChecks(GOOD), []);
  assert.deepEqual(buildChecks({ ...GOOD, claude: {} }), [], 'no Claude Code at all: nothing to say');
  const npm = buildChecks({ ...GOOD, claude: { script: 'claude.cmd' } }, 'win32');
  assert.deepEqual([npm[0].id, npm[0].level, npm[0].commands], ['claude', 'warn', ['claude install']]);
  const old = buildChecks({ ...GOOD, claude: { exe: 'c.exe', version: [2, 1, 300] } });
  assert.match(old[0].title, /2\.1\.300 is too old/);
  assert.deepEqual([old[0].level, old[0].commands], ['warn', ['claude update']]);
  assert.ok([...npm, ...old].every((i) => /Ignore this/.test(i.after)), 'Claude notes say they can be ignored');
  assert.deepEqual(buildChecks({ ...GOOD, claude: { exe: 'c.exe', version: null } }), [], 'unknown version: no note');
  const noGit = buildChecks({ claude: {}, git: {} });
  assert.deepEqual([ids(noGit), noGit[0].level], [['git'], 'error']);
});

// A fake runner: answers by program and first argument.
function fakeRun(answers) {
  const calls = [];
  const run = async (file, args, opts) => {
    calls.push({ file, args, env: opts?.env });
    const a = answers[`${file} ${args[0]}`];
    if (a === undefined || a instanceof Error) throw a ?? Object.assign(new Error('not found'), { code: 'ENOENT' });
    return a;
  };
  return { run, calls };
}

test('runChecks end to end with real outputs', async () => {
  const exe = 'C:\\Users\\you\\.local\\bin\\claude.exe';
  const ok = fakeRun({
    'git --version': { code: 0, stdout: GIT_VERSION },
    'where claude': { code: 0, stdout: WHERE_NATIVE },
    [`${exe} --version`]: { code: 0, stdout: CLAUDE_VERSION },
  });
  const env = { PATH: 'x' };
  assert.deepEqual(await runChecks({ env, run: ok.run, platform: 'win32' }), []);
  assert.ok(ok.calls.every((c) => c.env === env), 'runs with the env it was given');

  const noClaude = fakeRun({ 'git --version': { code: 0, stdout: GIT_VERSION }, 'where claude': { code: 1, stdout: '' } });
  assert.deepEqual(await runChecks({ run: noClaude.run, platform: 'win32' }), [], 'no Claude Code is fine');

  const none = fakeRun({ 'where claude': { code: 1, stdout: '' } });
  assert.deepEqual(ids(await runChecks({ run: none.run, platform: 'win32' })), ['git']);

  const old = fakeRun({
    'git --version': { code: 0, stdout: GIT_VERSION },
    'where claude': { code: 0, stdout: WHERE_NATIVE },
    [`${exe} --version`]: { code: 0, stdout: '2.1.200 (Claude Code)' },
  });
  assert.deepEqual(ids(await runChecks({ run: old.run, platform: 'win32' })), ['claude']);
  assert.ok(!ok.calls.some((c) => c.args[0] === 'auth'), 'never asks Claude Code about your account');
});

test('mergePath: registry first, then extras, no duplicates', () => {
  assert.equal(
    mergePath('C:\\Windows;C:\\Users\\you\\.local\\bin', 'c:\\windows\\;D:\\extra;;C:\\Users\\you\\.local\\bin', 'win32'),
    'C:\\Windows;C:\\Users\\you\\.local\\bin;D:\\extra',
  );
  assert.equal(mergePath(null, 'A;B', 'win32'), 'A;B');
});
