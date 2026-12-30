import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processListCommand, parseProcessList, programName, shellCommandSpec } from '../src/main/platform.js';
import { codexKind, resumedId, codexRunning, matchCodexTabs, createCodexProcs } from '../src/main/codex-procs.js';
import { createTabRegistry } from '../src/main/tab-registry.js';
import { matchAntigravityTabs } from '../src/main/antigravity-procs.js';

// The Windows command lines are shaped like the ones seen on 2026-12-12 (SPIKE.md "Codex CLI"); the
// Mac lines are typed by hand from ps's documented output: nothing here was recorded on a Mac.
const MAC = 'darwin';
const ID1 = '01a26cad-c0fc-7f23-b527-4706fd292e35';
const ID2 = '01a26cb9-146d-7793-b27e-9483dc47cd6a';
const VENDOR = 'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe';

test('process list: one PowerShell call on Windows, ps on a Mac, command lines only for codex', () => {
  const win = processListCommand('win32');
  assert.equal(win.file, 'powershell.exe');
  assert.match(win.args.at(-1), /Get-CimInstance Win32_Process/);
  assert.match(win.args.at(-1), /-like 'codex\*'/);
  assert.deepEqual(processListCommand(MAC), { file: 'ps', args: ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'etime=', '-o', 'command='] });

  const winOut = `100\t4\t1797120000000\t\r\n36264\t31476\t1797120645000\t${VENDOR} "Run it"\r\nbroken line\r\n`;
  assert.deepEqual(parseProcessList(winOut, { platform: 'win32' }), [
    { pid: 100, ppid: 4, startMs: 1797120000000, cmd: '' },
    { pid: 36264, ppid: 31476, startMs: 1797120645000, cmd: `${VENDOR} "Run it"` },
  ]);

  const macOut = [
    '    1     0 3-04:05:06 /sbin/launchd',
    '  501   320      01:30 /opt/homebrew/lib/node_modules/@openai/codex/vendor/aarch64-apple-darwin/codex/codex resume ' + ID1,
    '  502   320   02:00:00 /usr/bin/ssh secret@host',
  ].join('\n');
  const now = 10_000_000_000;
  const mac = parseProcessList(macOut, { platform: MAC, now });
  assert.deepEqual(mac.map((p) => [p.pid, p.ppid, now - p.startMs]), [[1, 0, ((3 * 24 + 4) * 3600 + 5 * 60 + 6) * 1000], [501, 320, 90_000], [502, 320, 7_200_000]]);
  assert.equal(mac[1].cmd.endsWith(ID1), true);
  assert.equal(mac[2].cmd, ''); // other programs' command lines are dropped
});

test('which codex program a command line is', () => {
  assert.equal(programName(`"C:\\Program Files\\x\\codex.exe" app-server`), 'codex');
  assert.equal(codexKind(`${VENDOR} "Run exactly this"`), 'tui');
  assert.equal(codexKind(`${VENDOR} resume ${ID1}`), 'tui');
  assert.equal(codexKind('"\\\\?\\C:\\Users\\me\\.codex\\packages\\app-server-daemon\\bin\\codex.exe" app-server --listen unix:// --managed-daemon'), 'daemon');
  assert.equal(codexKind('"C:\\Program Files\\WindowsApps\\OpenAI.Codex\\app\\resources\\codex.exe" -c x=1 app-server --analytics-default-enabled'), 'server');
  assert.equal(codexKind('C:\\Users\\me\\.codex\\.sandbox-bin\\codex-command-runner-0.177.3.exe --pipe-in=x'), null);
  assert.equal(codexKind('/usr/bin/vim codex.txt'), null);
  assert.equal(resumedId(`${VENDOR} resume ${ID1.toUpperCase()}`), ID1);
  assert.equal(resumedId(`${VENDOR} resume`), null);
  assert.equal(resumedId(`${VENDOR} "resume ${ID1}x"`), null);
  // The desktop app's own server alone doesn't count: it doesn't run terminal sessions.
  assert.equal(codexRunning([{ cmd: '"C:\\x\\codex.exe" app-server' }]), false);
  assert.equal(codexRunning([{ cmd: '"C:\\x\\codex.exe" app-server --managed-daemon' }]), true);
  assert.equal(codexRunning([{ cmd: `${VENDOR}` }, { cmd: '' }]), true);
});

// Shell 10 → cmd 11 → node 12 → codex 13, as on Windows (SPIKE.md).
const chain = (shell, base, startMs, args = '"do it"') => [
  { pid: base, ppid: shell, startMs, cmd: '' },
  { pid: base + 1, ppid: base, startMs, cmd: '' },
  { pid: base + 2, ppid: base + 1, startMs, cmd: `${VENDOR} ${args}` },
];
const session = (id, { cwd = 'C:\\Proj', startedAt, activeAt = startedAt }) => ({ key: `codex-${id}`, cwd, startedAt, activeAt });

for (const [tool, match, command, resume] of [
  ['codex', matchCodexTabs, 'codex.exe', 'resume'],
  ['antigravity', matchAntigravityTabs, 'agy.exe', '--resume'],
]) {
  test(tool + ' keeps its chat when another chat in the same folder speaks', () => {
    const shells = [{ id: 1, pid: 10, cwd: 'C:\\Proj' }], bindings = new Map();
    const mine = { key: tool + '-' + ID1, cwd: shells[0].cwd, startedAt: 101000 };
    const other = { ...mine, key: tool + '-' + ID2, startedAt: 202000, activeAt: 300000 };
    const lookup = (sessions, args = '', startMs = 100000) => match({ shells, bindings, sessions,
      procs: [{ pid: 11, ppid: 10, startMs, cmd: command + ' ' + args }] }).get(1);
    assert.equal(lookup([mine, other]), undefined, 'ambiguous new sessions');
    assert.equal(lookup([mine]), mine);
    assert.equal(lookup([other, mine], '', 100700), mine, 'rounded process age');
    assert.equal(lookup([other]), undefined, 'temporary gap');
    assert.equal(lookup([other, mine]), mine);
    assert.equal(lookup([other, mine], '', 201000), other, 'new process using the same pid');
    assert.equal(lookup([other], resume + ' ' + ID1), undefined, 'missing exact resume never falls back');
    assert.equal(lookup([other, mine], resume + ' ' + ID1), mine);
  });
}

test('matching: the session that began after the codex in that terminal, a few levels down', () => {
  const shells = [{ id: 1, pid: 10, cwd: 'C:\\Proj' }];
  const procs = chain(10, 11, 100_000);
  const old = session(ID2, { startedAt: 0, activeAt: 50_000 });
  const mine = session(ID1, { startedAt: 101_000 });
  const m = matchCodexTabs({ shells, procs, sessions: [old, mine], platform: 'win32' });
  assert.deepEqual([...m].map(([id, s]) => [id, s.key]), [[1, `codex-${ID1}`]]);
  // Same folder written differently (case, trailing slash) still matches on Windows.
  const m2 = matchCodexTabs({ shells: [{ id: 1, pid: 10, cwd: 'c:\\proj\\' }], procs, sessions: [mine], platform: 'win32' });
  assert.equal(m2.get(1)?.key, `codex-${ID1}`);
});

test('matching: codex resume <id> is exact, even for an old session', () => {
  const shells = [{ id: 1, pid: 10, cwd: 'C:\\Proj' }];
  const procs = chain(10, 11, 500_000, `resume ${ID2}`);
  const m = matchCodexTabs({ shells, procs, sessions: [session(ID1, { startedAt: 600_000 }), session(ID2, { startedAt: 0 })], platform: 'win32' });
  assert.equal(m.get(1)?.key, `codex-${ID2}`);
});

test('matching: two terminals in one folder each get their own session', () => {
  const shells = [{ id: 1, pid: 10, cwd: 'C:\\Proj' }, { id: 2, pid: 20, cwd: 'C:\\Proj' }];
  const procs = [...chain(10, 11, 100_000), ...chain(20, 21, 500_000)];
  const a = session(ID1, { startedAt: 200_000, activeAt: 900_000 });
  const b = session(ID2, { startedAt: 600_000, activeAt: 700_000 });
  const m = matchCodexTabs({ shells, procs, sessions: [a, b], platform: 'win32' });
  assert.deepEqual([m.get(1)?.key, m.get(2)?.key], [a.key, b.key]);
});

test('matching: no guess when it can’t tell, and nothing without a codex in the terminal', () => {
  const s = session(ID1, { startedAt: 0, activeAt: 900_000 }); // older than either codex, active since
  const shells = [{ id: 1, pid: 10, cwd: 'C:\\Proj' }, { id: 2, pid: 20, cwd: 'C:\\Proj' }];
  // One terminal picked an old session from codex resume's list: the only one active since → matched.
  assert.equal(matchCodexTabs({ shells: shells.slice(0, 1), procs: chain(10, 11, 100_000, 'resume'), sessions: [s], platform: 'win32' }).get(1)?.key, s.key);
  // Two such terminals in the same folder: can't tell which → neither.
  const two = matchCodexTabs({ shells, procs: [...chain(10, 11, 100_000, 'resume'), ...chain(20, 21, 200_000, 'resume')], sessions: [s], platform: 'win32' });
  assert.equal(two.size, 0);
  // A session in another folder, a codex outside any terminal, and the background server: never matched.
  const elsewhere = session(ID2, { cwd: 'C:\\Other', startedAt: 500_000 });
  const daemon = { pid: 99, ppid: 1, startMs: 0, cmd: '"C:\\x\\codex.exe" app-server --managed-daemon' };
  const loose = matchCodexTabs({ shells: shells.slice(0, 1), procs: [...chain(77, 78, 100_000), daemon], sessions: [elsewhere, s], platform: 'win32' });
  assert.equal(loose.size, 0);
  assert.equal(matchCodexTabs({ shells: shells.slice(0, 1), procs: chain(10, 11, 100_000), sessions: [elsewhere], platform: 'win32' }).size, 0);
  // Started a second or two before its codex (clocks round differently): still counted.
  assert.equal(matchCodexTabs({ shells: shells.slice(0, 1), procs: chain(10, 11, 100_000), sessions: [session(ID2, { startedAt: 98_500 })], platform: 'win32' }).size, 1);
});

test('matching on a Mac: folder names are compared as the Mac does (not case-sensitive by default)', () => {
  const shells = [{ id: 1, pid: 10, cwd: '/Users/me/Proj' }];
  const procs = [{ pid: 11, ppid: 10, startMs: 1000, cmd: '/opt/homebrew/bin/codex' }];
  const m = matchCodexTabs({ shells, procs, sessions: [session(ID1, { cwd: '/users/me/proj', startedAt: 1500 })], platform: MAC });
  assert.equal(m.get(1)?.key, `codex-${ID1}`);
});

test('the process list is read at most every few seconds; a failed read keeps the last one', async () => {
  let t = 0;
  let reads = 0;
  let fail = false;
  const run = async () => {
    reads++;
    if (fail) throw new Error('nope');
    return `5\t1\t0\t${VENDOR}\n`;
  };
  const procs = createCodexProcs({ platform: 'win32', run, now: () => t, minGapMs: 6000 });
  assert.equal(procs.running(), null); // nothing read yet: not known (a read starts)
  await procs.get();
  assert.equal(reads, 1);
  assert.equal(procs.running(), true);
  t = 3000;
  await procs.get();
  assert.equal(reads, 1); // recent enough
  t = 10_000;
  fail = true;
  assert.equal((await procs.get()).length, 1); // read failed: the last list is kept
  assert.equal(reads, 2);
});

test('reopening is typed into a fresh shell, and only with safe words', () => {
  const win = shellCommandSpec(['codex', 'resume', ID1], { platform: 'win32', env: { SystemRoot: 'C:\\Windows' } });
  assert.deepEqual([win.file, win.args], ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoLogo', '-Command', `codex resume ${ID1}`]]);
  const mac = shellCommandSpec(['codex', 'resume', ID1], { platform: MAC, env: { SHELL: '/bin/zsh' } });
  assert.deepEqual([mac.file, mac.args], ['/bin/zsh', ['-l', '-c', `codex resume ${ID1}`]]);
  assert.throws(() => shellCommandSpec(['codex', 'resume', 'x; rm -rf ~'], { platform: MAC, env: {} }));
  assert.throws(() => shellCommandSpec(['codex', '--yolo'], { platform: 'win32', env: {} }));
});

test('tab registry: a reopened Codex tab is found by its session key and remembers its folder', () => {
  const reg = createTabRegistry();
  const { tab } = reg.add({ label: 'codex', key: `codex-${ID1}`, cwd: 'C:\\Proj' });
  assert.equal(reg.findByKey(`codex-${ID1}`)?.id, tab.id);
  assert.equal(reg.findByKey(null), null);
  assert.equal(reg.findBySession(null), null);
  assert.equal(tab.cwd, 'C:\\Proj');
});

test('a second codex that Codex starts for a moment doesn’t hide the one in the terminal', () => {
  assert.equal(codexKind(VENDOR + ' --codex-run-as-fs-helper'), null); // seen with 0.180.0
  const shells = [{ id: 1, pid: 10, cwd: 'C:\\Proj' }], mine = session(ID1, { startedAt: 101_000 });
  for (const args of ['--codex-run-as-fs-helper', 'exec "a command of its own"']) {
    const procs = [...chain(10, 11, 100_000), { pid: 50, ppid: 13, startMs: 900_000, cmd: '' }, { pid: 51, ppid: 50, startMs: 900_000, cmd: VENDOR + ' ' + args }];
    assert.equal(matchCodexTabs({ shells, procs, sessions: [mine], platform: 'win32' }).get(1)?.key, mine.key, args);
  }
});
