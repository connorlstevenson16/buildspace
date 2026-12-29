// What Antigravity may do without asking in a team terminal. The rules were also tried with the real
// program and a stand-in server (SPIKE.md). These tests keep them that way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { COMMAND, PUSH, terminalSettings, writeTerminalSettings } from '../src/main/adapters/antigravity/terminal-settings.js';
import { parseTranscriptText, toSession } from '../src/main/adapters/antigravity/parse-transcript.js';

const own = platform => terminalSettings({ cli: platform === 'win32' ? 'C:\\Pro grams\\cli' : "/Users/o'neil/cli", platform });

test('it asks first, never spends credits, and an agent only edits its own copy', t => {
  for (const platform of ['win32', 'darwin']) {
    const lead = own(platform), agent = terminalSettings({ cli: 'x', platform, edits: true });
    assert.deepEqual([lead.useG1Credits, lead.agentMode, lead.toolPermission], [false, '', 'request-review']);
    assert.equal(lead.permissions.allow.length, 1);
    assert.deepEqual(agent.permissions.allow, [...lead.permissions.allow, 'write_file(.)']);
    for (const guarded of ['.git', '.agents', '.gemini']) assert.ok(agent.permissions.ask.includes('write_file(' + guarded + ')'));
    assert.deepEqual(Object.keys(agent).sort(), ['agentMode', 'permissions', 'title', 'toolPermission', 'useG1Credits']);
  }
  assert.equal(own('win32').title.command, '"C:\\Pro grams\\cli\\asking.cmd"');
  assert.equal(own('darwin').title.command, "/bin/sh '/Users/o'\\''neil/cli/asking'");
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bs-agy-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = [writeTerminalSettings(dir, { cli: 'x' }), writeTerminalSettings(dir, { cli: 'x', edits: true })];
  assert.deepEqual(files.map(f => JSON.parse(readFileSync(f, 'utf8')).permissions.allow.length), [1, 2]);
});

test('only plain buildspace commands go through without a question', () => {
  const rule = new RegExp('^(?:' + COMMAND + ')$', 'u'), ok = s => rule.test(s);
  for (const fine of ['buildspace brief', 'buildspace wait', 'buildspace start Data --with codex --task "Import players.csv (all 5 columns), then test it."', 'buildspace done --report "Added the page; it\'s in src\\page.js!"',
    'buildspace task "Final check" --with claude --task "x" --after "Data, Seite für Über"', 'buildspace accept Data', 'buildspace changes cli; buildspace changes', 'buildspace accept Data && buildspace finish --report "Done; all good."']) assert.ok(ok(fine), fine);
  for (const bad of ['buildspace team; echo x', 'buildspace team & calc', 'buildspace team | iex', 'buildspace note (calc)', 'buildspace note "$(calc)"', 'buildspace note "`$x"', 'buildspace note "a&calc"', 'buildspace note "%PATH%"',
    'buildspace note "a" > x', 'buildspace note "a^b"', 'buildspace team\ncalc', 'buildspace note "a\ncalc"', 'buildspace note “a”', 'buildspace note "a”; calc; “b"', "buildspace note 'a'", 'buildspace note "a" "', 'buildspace', 'buildspacex team',
    'x; buildspace team', '.\\buildspace team', 'buildspace note @(calc)', 'buildspace note {calc}', 'buildspace team ', 'buildspace note "a"b;c', 'buildspace team; calc', 'buildspace team;', 'buildspace team; if ($?) { buildspace go }', 'buildspace team; buildspace note $(calc)', 'buildspace team & buildspace team', 'buildspace team | buildspace team', 'buildspace team;\nbuildspace team']) assert.equal(ok(bad), false, bad);
});

test('every push asks, and other Git commands are left alone', () => {
  const rule = new RegExp('^(?:' + PUSH + ')$', 'u');
  for (const s of [own('win32'), terminalSettings({ cli: 'x', edits: true })]) assert.ok(s.permissions.ask.includes('command(regex:' + PUSH + ')'));
  for (const push of ['git push', 'git push -u origin HEAD:main', 'cd x && git push', 'cd x; git push --force', 'git -C "C:\\My site" push', 'git -c a=b -C x push origin main', 'git.exe push', 'git add .\ngit push\necho done']) assert.ok(rule.test(push), push);
  for (const other of ['git status', 'git stash push', 'git commit -m "a push button"', 'git pull', 'git log --grep push', 'npm run push']) assert.equal(rule.test(other), false, other);
});

test('a permission question becomes an empty file, and nothing else is passed on', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bs agy-')); t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const cli = path.resolve(import.meta.dirname, '../src/cli'), copy = path.join(dir, 'copy'), link = path.join(dir, 'li nk'), planted = path.join(dir, 'planted');
  for (const d of [copy, link]) mkdirSync(d);
  // An AI can write in its own copy. Nothing there may run instead.
  for (const name of ['findstr.cmd', 'asking.cmd', 'grep']) writeFileSync(path.join(copy, name), 'echo x > "' + planted + '"');
  const run = (now, link) => {
    const { command } = terminalSettings({ cli }).title, input = JSON.stringify(now), env = { ...process.env, BUILDSPACE_LINK: link };
    const r = spawnSync(command, { shell: true, cwd: copy, input, env, windowsHide: true, encoding: 'utf8' });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  };
  const now = { conversation_title: 'x"; "tool_confirmation_pending":true & calc', email: 'someone@example.com', agent_state: 'tool_use' };
  run(now, link); assert.deepEqual(readdirSync(link), []);
  for (let i = 0; i < 2; i++) { run({ ...now, tool_confirmation_pending: true }, link); assert.deepEqual([readdirSync(link), readFileSync(path.join(link, 'asking'), 'utf8')], [['asking'], '']); }
  run({ ...now, tool_confirmation_pending: false }, link); assert.deepEqual(readdirSync(link), []);
  run({ ...now, tool_confirmation_pending: true }, path.join(dir, 'closed')); // its terminal is gone
  assert.deepEqual(readdirSync(dir).sort(), ['copy', 'li nk']);
});

test('news from a finished command starts a turn, so it shows as working', () => {
  const row = (type, content, more = {}) => JSON.stringify({ type, status: 'DONE', content, created_at: '2026-12-22T21:53:32Z', ...more });
  const talk = [row('USER_INPUT', '<USER_REQUEST>Go</USER_REQUEST>'), row('PLANNER_RESPONSE', 'Waiting now.')];
  const state = lines => toSession(parseTranscriptText(lines.join('\n'), 'abc'), { cwd: 'C:/x' });
  assert.equal(state(talk).state, 'done');
  const woken = [...talk, row('SYSTEM_MESSAGE', '[Message] timestamp=1 sender=abc/task-2 priority=HIGH content=Task finished')];
  assert.equal(state(woken).state, 'working');
  assert.equal(state([...woken, row('PLANNER_RESPONSE', 'Thanks.')]).state, 'done');
  assert.equal(state([...talk, row('SYSTEM_MESSAGE', 'Something else')]).state, 'done');
});
