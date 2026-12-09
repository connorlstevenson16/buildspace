import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shellSpec, locateCommand, pickProgram, parentLookupCommand, forceStop, pathCommand, parsePathOutput,
  mergePath, popoutScript, caseInsensitiveFs, PATH_MARK,
} from '../src/main/platform.js';
import { parseParents } from '../src/main/shell-claude.js';
import { buildChecks, runChecks, freshPath } from '../src/main/preflight.js';

// The Mac outputs below are what the commands are documented to print, typed by hand: nothing here
// was recorded on a real Mac yet (STATUS.md lists what still needs one).
const MAC = 'darwin';

test('new terminal: PowerShell on Windows, your login shell on a Mac', () => {
  const win = shellSpec({ platform: 'win32', env: { SystemRoot: 'D:\\Win' } });
  assert.equal(win.file, 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual([win.args, win.label], [['-NoLogo'], 'PowerShell']);

  const mac = shellSpec({ platform: MAC, env: { SHELL: '/opt/homebrew/bin/fish', LANG: 'de_DE.UTF-8' } });
  assert.deepEqual([mac.file, mac.args, mac.label, mac.env.LANG], ['/opt/homebrew/bin/fish', ['-l'], 'fish', 'de_DE.UTF-8']);
  const bare = shellSpec({ platform: MAC, env: {} });
  assert.deepEqual([bare.file, bare.env.LANG], ['/bin/zsh', 'en_US.UTF-8'], 'no SHELL or language set (opened from the Dock)');
  assert.equal(shellSpec({ platform: MAC, env: { SHELL: 'zsh; rm -rf x' } }).file, '/bin/zsh', 'SHELL must be a full path');
});

test('finding a program', () => {
  assert.deepEqual(locateCommand('claude', 'win32'), { file: 'where', args: ['claude'] });
  assert.deepEqual(locateCommand('claude', MAC), { file: 'which', args: ['-a', 'claude'] });
  assert.deepEqual(pickProgram('/Users/you/.local/bin/claude\n/opt/homebrew/bin/claude\n', MAC), { exe: '/Users/you/.local/bin/claude', script: null });
  assert.deepEqual(pickProgram('claude not found\n', MAC), { exe: null, script: null });
  assert.deepEqual(pickProgram('C:\\x\\claude\r\nC:\\x\\claude.cmd\r\n', 'win32'), { exe: null, script: 'C:\\x\\claude.cmd' });
});

test('parent lookup: ps on a Mac, and its output parses like the Windows one', () => {
  const c = parentLookupCommand([501, 777], MAC);
  assert.deepEqual(c, { file: 'ps', args: ['-o', 'pid=', '-o', 'ppid=', '-p', '501,777'] });
  assert.deepEqual([...parseParents('  501   320\n  777     1\n')], [[501, 320], [777, 1]]);
  assert.equal(parentLookupCommand([5], 'win32').file, 'powershell.exe');
});

test('forceStop: taskkill on Windows; TERM then KILL on a Mac', async () => {
  const ran = [];
  await forceStop(42, { platform: 'win32', run: (file, args, _o, cb) => (ran.push([file, ...args]), cb()) });
  assert.deepEqual(ran, [['taskkill', '/PID', '42', '/T', '/F']]);

  const signals = [];
  await forceStop(42, { platform: MAC, kill: (pid, sig) => signals.push([pid, sig]), wait: 1 });
  assert.deepEqual(signals, [[42, 'SIGTERM'], [42, 'SIGKILL']]);
  const gone = [];
  await forceStop(42, { platform: MAC, wait: 1, kill: (pid, sig) => { gone.push(sig); throw new Error('ESRCH'); } });
  assert.deepEqual(gone, ['SIGTERM'], 'already gone: no second signal');
});

test('PATH on a Mac comes from the login shell, between markers', async () => {
  const c = pathCommand({ platform: MAC, env: { SHELL: '/bin/zsh' } });
  assert.equal(c.file, '/bin/zsh');
  assert.equal(c.args[0], '-ilc');
  const noisy = `Welcome back!\n${PATH_MARK}\n/opt/homebrew/bin:/usr/bin:/Users/you/.local/bin\n${PATH_MARK}\nbye\n`;
  assert.equal(parsePathOutput(noisy, MAC), '/opt/homebrew/bin:/usr/bin:/Users/you/.local/bin');
  assert.equal(parsePathOutput('no markers here', MAC), null);
  assert.equal(parsePathOutput(`${PATH_MARK}\n\n${PATH_MARK}\n`, MAC), null);
  assert.equal(parsePathOutput('C:\\Windows;C:\\x\r\n', 'win32'), 'C:\\Windows;C:\\x');
  assert.equal(parsePathOutput(';;\r\n', 'win32'), null);

  const run = async (file, args) => ({ code: 0, stdout: noisy, file, args });
  assert.equal(await freshPath(run, { platform: MAC, env: {} }), '/opt/homebrew/bin:/usr/bin:/Users/you/.local/bin');
  assert.equal(await freshPath(async () => ({ code: 1, stdout: noisy }), { platform: MAC, env: {} }), null);
});

test('mergePath on a Mac: colons, and case matters', () => {
  assert.equal(mergePath('/opt/homebrew/bin:/usr/bin', '/usr/bin/:/Users/you/bin::/usr/Bin', MAC), '/opt/homebrew/bin:/usr/bin:/Users/you/bin:/usr/Bin');
  assert.equal(mergePath(null, '/a:/b', MAC), '/a:/b');
});

test('pop out script: everything quoted, API keys removed', () => {
  const s = popoutScript({ file: '/Users/you/.local/bin/claude', args: ['attach', 'ab12cd34'], cwd: "/Users/you/it's; rm -rf $HOME" });
  const lines = s.split('\n');
  assert.equal(lines[0], '#!/bin/sh');
  assert.ok(lines.includes('unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN'));
  assert.ok(lines.includes(`cd '/Users/you/it'\\''s; rm -rf $HOME' || exit 1`));
  assert.equal(lines.at(-2), `exec '/Users/you/.local/bin/claude' 'attach' 'ab12cd34'`);
});

test('file names: Windows and Mac ignore case', () => {
  assert.deepEqual(['win32', 'darwin', 'linux'].map(caseInsensitiveFs), [true, true, false]);
});

// A fake runner: answers by program and first argument.
const fakeRun = (answers) => {
  const calls = [];
  return {
    calls,
    run: async (file, args) => {
      calls.push(`${file} ${args.join(' ')}`);
      const a = answers[`${file} ${args[0]}`];
      if (a === undefined) throw Object.assign(new Error('not found'), { code: 'ENOENT' });
      return a;
    },
  };
};

test('Mac setup checks: Claude Code found by which; no npm-version note', async () => {
  const exe = '/Users/you/.local/bin/claude';
  const base = {
    'which -a': { code: 0, stdout: '/opt/homebrew/bin/git\n' },
    'git --version': { code: 0, stdout: 'git version 2.50.1\n' },
  };
  // `which -a git` and `which -a claude` share a key in the fake, so answer by the whole call.
  const mk = (claudeOut, version) => {
    const f = fakeRun({ ...base, [`${exe} --version`]: { code: 0, stdout: version } });
    const inner = f.run;
    f.run = async (file, args, opts) => (file === 'which' && args[1] === 'claude' ? (f.calls.push('which -a claude'), claudeOut) : inner(file, args, opts));
    return f;
  };
  const ok = mk({ code: 0, stdout: `${exe}\n` }, '2.1.335 (Claude Code)');
  assert.deepEqual(await runChecks({ run: ok.run, platform: MAC }), []);
  assert.ok(!ok.calls.some((c) => c.startsWith('where')), 'never runs the Windows "where"');
  assert.deepEqual(await runChecks({ run: mk({ code: 1, stdout: '' }, '').run, platform: MAC }), [], 'no Claude Code is fine');
  const old = await runChecks({ run: mk({ code: 0, stdout: `${exe}\n` }, '2.1.200 (Claude Code)').run, platform: MAC });
  assert.match(old[0].text, /in Terminal:/);
});

test('Mac setup checks: the stand-in /usr/bin/git is never run without the developer tools', async () => {
  const stub = fakeRun({ 'which -a': { code: 0, stdout: '/usr/bin/git\n' }, 'xcode-select -p': { code: 2, stdout: '' }, 'git --version': { code: 0, stdout: 'git version 2.39.5 (Apple Git-154)\n' } });
  const items = await runChecks({ run: stub.run, platform: MAC });
  assert.deepEqual(items.map((i) => [i.id, i.commands]), [['git', ['xcode-select --install']]]);
  assert.match(items[0].text, /in Terminal:/);
  assert.ok(!stub.calls.includes('git --version'), 'would pop up Apple’s install window every 15 s');

  const tools = fakeRun({ 'which -a': { code: 0, stdout: '/usr/bin/git\n' }, 'xcode-select -p': { code: 0, stdout: '/Library/Developer/CommandLineTools\n' }, 'git --version': { code: 0, stdout: 'git version 2.39.5 (Apple Git-154)\n' } });
  assert.deepEqual(await runChecks({ run: tools.run, platform: MAC }), []);
  assert.equal(buildChecks({ claude: {}, git: {} }, 'win32')[0].commands[0], 'winget install --id Git.Git -e --source winget');
});

test('menu: none of our own on Windows; a short one on a Mac, without reload or developer tools', async () => {
  const { appMenuTemplate } = await import('../src/main/platform.js');
  assert.equal(appMenuTemplate('BuildSpace', 'win32'), null);
  const menu = appMenuTemplate('BuildSpace', MAC);
  assert.deepEqual(menu.map((m) => m.label), ['BuildSpace', 'Edit', 'Window']);
  const roles = menu.flatMap((m) => m.submenu.map((i) => i.role)).filter(Boolean);
  for (const r of ['quit', 'hide', 'copy', 'paste', 'selectAll', 'close', 'minimize']) assert.ok(roles.includes(r), r);
  for (const r of ['reload', 'forceReload', 'toggleDevTools']) assert.ok(!roles.includes(r), r);
});
