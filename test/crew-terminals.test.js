import test from 'node:test';
import assert from 'node:assert/strict';
import { crewTerminal, cliFolder, tools } from '../src/main/crew-terminals.js';
import { aiTerminalSpec, withProgramFolder } from '../src/main/platform.js';

const options = { link: 'L', cwd: 'P', app: 'A', env: { Path: 'C:\\x', SystemRoot: 'C:\\Windows', SHELL: '/bin/zsh', PATH: '/bin' } };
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
  assert.match(line('codex'), /--ask-for-approval on-request --sandbox workspace-write/);
  for (const tool of tools) {
    assert.doesNotMatch(line(tool, true), /bypass|dangerously|acceptEdits|accept-edits|approve-for-me|never|--mode/);
    assert.match(line(tool, true), /do the task it gives you/);
    assert.doesNotMatch(line(tool, false), /do the task/);
  }
  assert.throws(() => crewTerminal('constructor', options), /Choose/);
});

test('nothing but plain fixed words can reach the command line', () => {
  for (const bad of ["it's", 'a;b', '$(x)', '`x`', 'a"b', 'a|b', 'a&b', '%PATH%', 'a\nb', '']) assert.throws(() => aiTerminalSpec(['claude', bad]), /Unsafe/);
  assert.throws(() => aiTerminalSpec([]), /Unsafe/);
  assert.deepEqual(withProgramFolder({}, '/a', 'darwin'), { PATH: '/a:' });
});

test('a saved conversation reopens with the same safeguards, and only by a plain id', () => {
  const again = (tool, id) => crewTerminal(tool, { again: id, link: '/l', cwd: '/p', env: { PATH: '/bin' }, app: '/app', platform: 'darwin' }).args.join(' ');
  assert.match(again('claude-code', '0123abcd-aaaa'), /--resume.*0123abcd-aaaa.*--permission-mode.*manual/);
  assert.match(again('codex', '0123abcd-aaaa'), /resume.*0123abcd-aaaa.*on-request.*workspace-write/);
  assert.match(again('antigravity', '0123abcd-aaaa'), /agy.*--resume.*0123abcd-aaaa/);
  for (const bad of ['--dangerous', 'a b c d e f g', '$(whoami)', '']) assert.throws(() => again('codex', bad), /reopened/);
});
