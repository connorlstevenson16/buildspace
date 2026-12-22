import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTrustError } from '../src/main/adapters/claude-code/parse-bg.js';
import { childEnv, sanitizeName, nameFromTask, taskArg, MAX_TASK_CHARS } from '../src/main/adapters/claude-code/index.js';

test('detects the real trust error from SPIKE.md', () => {
  const real = "claude : Workspace not trusted. Run `claude` in C:\\Users\\you\\AppData\\Local\\Temp\\project-buddy-spike-1795930046 once \r\nand accept the trust prompt, then retry.";
  assert.equal(isTrustError(real), true);
  assert.equal(isTrustError('backgrounded · ab12cd34 · x'), false);
  assert.equal(isTrustError(undefined), false);
});

test('sessions never inherit an API key from the environment', () => {
  const env = childEnv({ PATH: 'x', ANTHROPIC_API_KEY: 'sk-secret', ANTHROPIC_AUTH_TOKEN: 't', ELECTRON_RUN_AS_NODE: '1' });
  assert.deepEqual(env, { PATH: 'x' });
});

test('sessions never inherit a parent Claude Code, Antigravity, or terminal identity', () => {
  const env = childEnv({
    PATH: 'x', TERM: 'xterm-256color', CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_SESSION_ID: 'abc',
    CLAUDE_CODE_MESSAGING_TOKEN: 't', CLAUDE_PID: '1', CLAUDE_EFFORT: 'medium',
    ANTIGRAVITY_AGENT: '1', ANTIGRAVITY_CONVERSATION_ID: 'xyz', ANTIGRAVITY_CSRF_TOKEN: 'tok',
    TERM_PROGRAM: 'vscode', TERM_PROGRAM_VERSION: '3',
  });
  assert.deepEqual(env, { PATH: 'x', TERM: 'xterm-256color' });
});

test('worktree names are made safe', () => {
  assert.equal(sanitizeName('  Fix the login bug! '), 'Fix-the-login-bug');
  assert.equal(sanitizeName('../../evil'), 'evil');
  assert.equal(sanitizeName('a;rm -rf /'), 'arm-rf');
  assert.equal(sanitizeName('   '), null);
  assert.equal(sanitizeName(null), null);
  assert.equal(sanitizeName('x'.repeat(80)).length, 40);
});

test('agent names are made from the task you typed', () => {
  assert.equal(nameFromTask('Hey Claude, can you summarize the trading bot for me?'), 'summarize-trading-bot');
  assert.equal(nameFromTask('Fix the login bug on the settings page'), 'fix-login-bug-settings');
  assert.equal(nameFromTask('   '), null);
  assert.equal(nameFromTask('the a an'), null);
  assert.match(nameFromTask('Ünïcödé émojis 🚀 only') ?? '', /^[a-z0-9-]*$/); // odd characters are dropped, never throws
  assert.ok((nameFromTask('supercalifragilisticexpialidocious wordy words') ?? '').length <= 30);
});

test('the task is passed as one safe argument', () => {
  assert.equal(taskArg('  do the thing  '), 'do the thing');
  assert.equal(taskArg(''), null);
  assert.equal(taskArg(null), null);
  assert.equal(taskArg('--dangerously-skip-permissions'), ' --dangerously-skip-permissions'); // never read as an option
  assert.equal(taskArg('x'.repeat(MAX_TASK_CHARS + 50)).length, MAX_TASK_CHARS);
});
