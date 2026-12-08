import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBgOutput } from '../src/main/adapters/claude-code/parse-bg.js';

test('parses the real --bg output', () => {
  const out = 'backgrounded · 9405c667 · spike-c\n  claude agents             list sessions\n  claude attach 9405c667    open in this terminal\n';
  assert.deepEqual(parseBgOutput(out), { shortId: '9405c667', name: 'spike-c' });
});

test('ignores the "Starting background service" preamble and CRLF', () => {
  assert.deepEqual(parseBgOutput('Starting background service…\r\nbackgrounded · ab12cd34 · my task name\r\n'),
    { shortId: 'ab12cd34', name: 'my task name' });
});

test('returns null on errors', () => {
  assert.equal(parseBgOutput('Workspace not trusted. Run `claude` in C:\\x once'), null);
  assert.equal(parseBgOutput(undefined), null);
});

test('parses the real `--bg --resume` output, which has no name', async () => {
  const { readFileSync } = await import('node:fs');
  const out = readFileSync(new URL('../spike/fixtures/bg-resume-stdout.txt', import.meta.url), 'utf8');
  assert.deepEqual(parseBgOutput(out), { shortId: '62af0fbd', name: null });
});
