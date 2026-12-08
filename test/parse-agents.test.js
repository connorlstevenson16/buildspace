import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAgentsJson, normalizeSession } from '../src/main/adapters/claude-code/parse-agents.js';

const fx = (n) => readFileSync(new URL(`../spike/fixtures/${n}`, import.meta.url), 'utf8');

test('parses a real background session waiting on a permission prompt', () => {
  const s = normalizeSession(JSON.parse(fx('agent-blocked-waiting-permission_prompt.json')));
  assert.equal(s.kind, 'background');
  assert.equal(s.state, 'blocked');
  assert.equal(s.activity, 'waiting');
  assert.equal(s.waitingFor, 'permission prompt');
  assert.match(s.key, /^[0-9a-f-]{36}$/);
  assert.equal(s.shortId, s.key.slice(0, 8));
});

test('handles status missing right after start', () => {
  const s = normalizeSession(JSON.parse(fx('agent-working-undefined-.json')));
  assert.equal(s.state, 'working');
  assert.equal(s.activity, null);
});

test('real list parses; every entry keeps a cwd', () => {
  const list = parseAgentsJson(fx('agents-list-final.json'));
  assert.ok(list.length >= 1);
  for (const s of list) assert.ok(s.cwd);
});

test('interactive sessions have no state and no shortId', () => {
  const [s] = parseAgentsJson(JSON.stringify([
    { pid: 1, cwd: 'C:\\x', kind: 'interactive', startedAt: 1, sessionId: 'abc', status: 'busy' },
  ]));
  assert.equal(s.kind, 'interactive');
  assert.equal(s.state, null);
  assert.equal(s.shortId, null);
  assert.equal(s.activity, 'busy');
});

test('tolerates garbage, unknown values and missing fields', () => {
  assert.deepEqual(parseAgentsJson('not json'), []);
  assert.deepEqual(parseAgentsJson('{"a":1}'), []);
  const list = parseAgentsJson(JSON.stringify([null, 5, { cwd: 'C:\\x' }, { sessionId: 'k' },
    { sessionId: 'k2', cwd: 'C:\\y', state: 'exploded', status: 'dancing', newField: true }]));
  assert.equal(list.length, 1);
  assert.equal(list[0].state, null);
  assert.equal(list[0].activity, null);
});

test('ids that could act as a path or a command-line option are rejected', () => {
  const ok = { id: 'ab12cd34', sessionId: 'ab12cd34-0000-4000-8000-000000000000', cwd: 'C:/p' };
  assert.equal(parseAgentsJson(JSON.stringify([ok])).length, 1);
  for (const bad of ['..' + String.fromCharCode(92) + 'x', '../x', '-rf', '--resume', 'a b', 'a;calc', 'a&calc', 'a"b', '', 'x'.repeat(101)]) {
    assert.equal(normalizeSession({ ...ok, id: bad }), null, `id ${JSON.stringify(bad)}`);
    assert.equal(normalizeSession({ ...ok, sessionId: bad }), null, `sessionId ${JSON.stringify(bad)}`);
  }
  assert.equal(normalizeSession({ ...ok, pid: -1 }).pid, null);
  assert.equal(normalizeSession({ ...ok, pid: 0 }).pid, null);
  assert.equal(normalizeSession({ ...ok, pid: 1234 }).pid, 1234);
});
