import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTranscript, describeTool } from '../src/main/adapters/claude-code/parse-transcript.js';

const fx = readFileSync(new URL('../spike/fixtures/transcript-spike-c.jsonl', import.meta.url), 'utf8');

test('real transcript: prompt, steps and final message', () => {
  const t = parseTranscript(fx);
  assert.equal(t.prompt, 'Create a file hello.txt containing the word hi. Nothing else.');
  // the task is shown in its own box, not repeated as a "You said" step
  assert.deepEqual(t.steps.map((s) => s.text), ['Created hello.txt']);
  assert.match(t.lastText, /I created `hello.txt`/);
  assert.match(t.lastTextAt ?? '', /^\d{4}-\d\d-\d\dT/); // when it said it, for "Last reply · 2 min ago"
  assert.equal(t.lastActivityAt, '2026-11-29T05:57:42.681Z');
});

test('skips internal line types, malformed lines, sidechains and injected messages', () => {
  const lines = [
    '{"type":"mode","mode":"x"}',
    '{broken json',
    '',
    JSON.stringify({ type: 'user', message: { content: '<system-reminder>hi</system-reminder>' } }),
    JSON.stringify({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'rm x' } }] } }),
    JSON.stringify({ type: 'assistant', message: { content: 'not an array' } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm   test' } }] } }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true }] } }),
  ];
  const t = parseTranscript(lines.join('\n'));
  assert.equal(t.prompt, null);
  assert.equal(t.steps.length, 1);
  assert.equal(t.steps[0].text, 'Ran: npm test');
  assert.equal(t.steps[0].failed, true);
});

test('only human-origin messages become the task; pasted text is unwrapped', () => {
  const lines = [
    { type: 'user', origin: { kind: 'human' }, message: { content: '\n\n<pasted_content id="1">\nBuild me an app\n</pasted_content id="1">' } },
    { type: 'user', isMeta: true, message: { content: 'injected reminder' } },
    { type: 'user', origin: { kind: 'peer' }, message: { content: 'Another Claude session sent a message: hi' } },
    { type: 'user', origin: { kind: 'task-notification' }, message: { content: 'task done' } },
    { type: 'user', origin: { kind: 'human' }, message: { content: [{ type: 'text', text: 'done, trusted it' }] } },
  ].map((l) => JSON.stringify(l));
  const t = parseTranscript(lines.join('\n'));
  assert.equal(t.prompt, 'Build me an app');
  assert.deepEqual(t.steps.map((s) => s.text), ['You said: “done, trusted it”']);
});

test('a tool call with no result yet is pending (e.g. waiting for permission)', () => {
  const lines = [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Read', input: { file_path: 'x.js' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b', name: 'Write', input: { file_path: 'reply.txt' } }] } },
  ].map((l) => JSON.stringify(l));
  const t = parseTranscript(lines.join('\n'));
  assert.deepEqual(t.steps.map((s) => [s.text, s.pending]), [['Read x.js', false], ['Created reply.txt', true]]);
});

test('never throws on junk', () => {
  for (const junk of [undefined, null, '', '\n\n', 'null', '[]', '{"type":"user"}']) {
    assert.doesNotThrow(() => parseTranscript(junk));
  }
});

test('describes tools in plain English', () => {
  assert.equal(describeTool('Edit', { file_path: 'C:\\a\\b\\app.js' }), 'Edited app.js');
  assert.equal(describeTool('Bash', { command: 'x', description: 'Run the tests' }), 'Ran a command: Run the tests');
  assert.equal(describeTool('Agent', { description: 'Find auth code' }), 'Started a helper: Find auth code');
  assert.equal(describeTool('WebFetch', { url: 'https://example.com/a' }), 'Read a web page (example.com)');
  assert.equal(describeTool('mcp__github__create_issue', {}), 'Used github › create_issue');
  assert.equal(describeTool('Mystery', {}), 'Used Mystery');
});

// A real 5-hour limit, produced offline against a stand-in server (SPIKE.md, "When an AI stops").
const limited = readFileSync(new URL('../spike/fixtures/transcript-usage-limit.jsonl', import.meta.url), 'utf8');

test('a usage limit is an error, not a reply, until you write again', () => {
  const t = parseTranscript(limited);
  assert.deepEqual(t.error, { text: "You've hit your 5-hour limit · resets 12:10am (America/Denver)", limit: true });
  assert.equal(t.repliedAt, null);
  const next = JSON.stringify({ type: 'user', timestamp: '2026-12-22T08:00:00.000Z', message: { content: 'Go on' } });
  assert.equal(parseTranscript(limited + next).error, null);
  const other = JSON.stringify({ type: 'assistant', isApiErrorMessage: true, error: 'server_error', message: { content: [{ type: 'text', text: 'API Error: 500' }] } });
  assert.deepEqual(parseTranscript(other).error, { text: 'API Error: 500', limit: false });
});

test('a turn counts as answered only when it ended with words', () => {
  const at = '2026-12-22T08:00:00.000Z', row = (type, content) => JSON.stringify({ type, timestamp: at, message: { content } }) + '\n';
  const words = row('assistant', [{ type: 'text', text: 'Looking.' }]), tool = row('assistant', [{ type: 'tool_use', id: 't', name: 'Read', input: {} }]);
  assert.equal(parseTranscript(row('user', 'Hi') + words).repliedAt, at);
  assert.equal(parseTranscript(row('user', 'Hi') + words + tool).repliedAt, null);
  assert.equal(parseTranscript(row('user', 'Hi') + words + row('user', [{ type: 'text', text: '[Request interrupted by user]' }])).repliedAt, null);
  assert.equal(parseTranscript(fx).repliedAt, parseTranscript(fx).lastTextAt);
});
