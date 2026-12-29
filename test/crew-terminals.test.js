import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { crewTerminal, cliFolder, tools } from '../src/main/crew-terminals.js';
import { aiTerminalSpec, withProgramFolder } from '../src/main/platform.js';

const options = { link: 'L', cwd: 'P', app: 'A', agySettings: 'S.json', env: { Path: 'C:\\x', SystemRoot: 'C:\\Windows', SHELL: '/bin/zsh', PATH: '/bin' } };
test('each AI starts in the ordinary shell and leaves it open afterwards', () => {
  for (const tool of tools) {
    const win = crewTerminal(tool, { ...options, env: { Path: 'C:\\x', SystemRoot: 'C:\\Windows' }, platform: 'win32' });
    assert.match(win.file, /powershell\.exe$/);
    assert.deepEqual(win.args.slice(0, 3), ['-NoLogo', '-NoExit', '-Command']);
    assert.deepEqual([win.cwd, win.env.BUILDSPACE_LINK, win.env.BUILDSPACE_APP, win.env.Path], ['P', 'L', 'A', cliFolder + ';C:\\x']);
    const mac = crewTerminal(tool, { ...options, env: { SHELL: '/bin/zsh', PATH: '/bin' }, platform: 'darwin' });
    assert.equal(mac.file, '/bin/zsh');
    assert.match(mac.args.at(-1), /; exec '\/bin\/zsh' -l$/);
    assert.equal(mac.env.PATH, cliFolder + ':/bin');
  }
});

test('every AI still asks before acting, and none starts working unless told to', () => {
  const line = (tool, begin) => crewTerminal(tool, { ...options, begin, platform: 'win32' }).args.at(-1);
  assert.match(line('claude-code'), /^claude --permission-mode manual /);
  assert.match(line('codex'), /--ask-for-approval on-request -c 'approvals_reviewer=user' --sandbox workspace-write/);
  for (const tool of tools) {
    assert.doesNotMatch(line(tool, true), /bypass|dangerously|acceptEdits|accept-edits|approve-for-me|never|--mode/);
    assert.match(line(tool, true), /do the task it gives you/);
    assert.doesNotMatch(line(tool, false), /do the task/);
  }
  assert.throws(() => crewTerminal('constructor', options), /Choose/);
});

test('Claude Code and Codex get their hook for one launch only, as a variable', () => {
  const at = (tool, platform, how = {}) => crewTerminal(tool, { ...options, ...how, env: { PATH: '/bin' }, platform });
  for (const how of [{}, { begin: true }, { again: '0123abcd-aaaa' }]) {
    assert.match(at('claude-code', 'win32', how).args.at(-1), / --settings \$env:BUILDSPACE_CLAUDE_HOOKS\b/);
    assert.match(at('claude-code', 'darwin', how).args.at(-1), / --settings "\$BUILDSPACE_CLAUDE_HOOKS"/);
    assert.match(at('codex', 'win32', how).args.at(-1), / -c \$env:BUILDSPACE_CODEX_HOOKS\b/);
    assert.doesNotMatch(at('codex', 'win32', how).args.at(-1), /bypass-hook-trust/); // the user reviews it
    assert.doesNotMatch(at('antigravity', 'darwin', how).args.at(-1), /HOOKS/);
  }
  const { env } = at('claude-code', 'win32');
  assert.deepEqual(JSON.parse(readFileSync(env.BUILDSPACE_CLAUDE_HOOKS, 'utf8')).hooks.UserPromptSubmit[0].hooks[0].command, 'buildspace hook');
  assert.match(env.BUILDSPACE_CODEX_HOOKS, /command='buildspace hook'/);
  assert.doesNotMatch(env.BUILDSPACE_CODEX_HOOKS, /"/); // PowerShell 5 drops double quotes
});

test('Antigravity never starts without its settings, because it would run in its auto mode', () => {
  for (const how of [{}, { begin: true }, { again: '0123abcd-aaaa' }]) {
    assert.match(crewTerminal('antigravity', { ...options, ...how, platform: 'win32' }).args.at(-1), / --settings \$env:BUILDSPACE_AGY_SETTINGS\b/);
    assert.throws(() => crewTerminal('antigravity', { ...options, ...how, agySettings: null }), /Unsafe/);
  }
  assert.equal('BUILDSPACE_AGY_SETTINGS' in crewTerminal('codex', options).env, false);
});

test('a reopened Antigravity is told to listen again only while team work is open', () => {
  const line = (tool, listen) => crewTerminal(tool, { ...options, again: '0123abcd-aaaa', listen }).args.at(-1);
  assert.match(line('antigravity', true), /--prompt-interactive 'BuildSpace opened this conversation again, so your earlier buildspace wait has ended\. Run the command: buildspace updates\./);
  assert.doesNotMatch(line('antigravity', false), /prompt-interactive/);
  for (const tool of ['claude-code', 'codex']) assert.equal(line(tool, true), line(tool, false)); // they listen by themselves
});

test('a model is one plain name, for new and continued conversations', () => {
  for (const tool of tools) for (const how of [{ begin: true }, { again: '0123abcd-aaaa' }]) {
    assert.match(crewTerminal(tool, { ...options, ...how, model: 'gpt-6.2-sol' }).args.join(' '), / --model gpt-6\.2-sol/);
    assert.doesNotMatch(crewTerminal(tool, { ...options, ...how }).args.join(' '), /--model/);
    for (const bad of ['--yolo', 'a b', 'x;y', '$(x)', '']) assert.throws(() => crewTerminal(tool, { ...options, ...how, model: bad }), /model/);
  }
});

test('nothing but plain fixed words can reach the command line', () => {
  for (const bad of ['A', 'A;b', 'a b', '']) assert.throws(() => aiTerminalSpec(['claude', { env: bad }], { env: {} }), /Unsafe/);
  for (const bad of ["it's", 'a;b', '$(x)', '`x`', 'a"b', 'a|b', 'a&b', '%PATH%', 'a\nb', '']) assert.throws(() => aiTerminalSpec(['claude', bad]), /Unsafe/);
  assert.throws(() => aiTerminalSpec([]), /Unsafe/);
  assert.deepEqual(withProgramFolder({}, '/a', 'darwin'), { PATH: '/a:' });
});

test('a saved conversation reopens with the same safeguards, and only by a plain id', () => {
  const again = (tool, id) => crewTerminal(tool, { again: id, agySettings: '/s.json', link: '/l', cwd: '/p', env: { PATH: '/bin' }, app: '/app', platform: 'darwin' }).args.join(' ');
  assert.match(again('claude-code', '0123abcd-aaaa'), /--resume.*0123abcd-aaaa.*--permission-mode.*manual/);
  assert.match(again('codex', '0123abcd-aaaa'), /resume.*0123abcd-aaaa.*on-request.*approvals_reviewer=user.*workspace-write/);
  // `codex resume` stops with an error when it gets --add-dir, so its request folder is a setting there.
  assert.doesNotMatch(again('codex', '0123abcd-aaaa'), /add-dir/);
  assert.match(again('codex', '0123abcd-aaaa'), /-c "\$BUILDSPACE_CODEX_FOLDER"/);
  const folder = link => crewTerminal('codex', { ...options, link, again: '0123abcd-aaaa' }).env.BUILDSPACE_CODEX_FOLDER;
  assert.equal(folder('C:\\a b\\c'), "sandbox_workspace_write.writable_roots=['C:\\a b\\c']");
  assert.equal(folder("C:\\O'Neil"), "sandbox_workspace_write.writable_roots=['''C:\\O'Neil''']");
  assert.match(again('antigravity', '0123abcd-aaaa'), /agy.*--resume.*0123abcd-aaaa.*--settings "\$BUILDSPACE_AGY_SETTINGS"/);
  for (const bad of ['--dangerous', 'a b c d e f g', '$(whoami)', '']) assert.throws(() => again('codex', bad), /reopened/);
});

test('a chat that becomes the orchestrator is told so with one fixed sentence', () => {
  for (const tool of tools) for (const platform of ['win32', 'darwin']) {
    const line = more => crewTerminal(tool, { ...options, again: '0123abcd-aaaa', platform, ...more }).args.at(-1);
    assert.match(line({ leads: true }), /'This conversation is now the orchestrator of its project in BuildSpace\. Run the command: buildspace brief\./);
    assert.doesNotMatch(line({}), /is now the orchestrator/);
    assert.doesNotMatch(line({ leads: true }), /bypass|dangerously|acceptEdits/);
  }
});
