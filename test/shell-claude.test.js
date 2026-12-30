import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShellClaudeWatch, parseParents } from '../src/main/shell-claude.js';

// Shapes from the real spike (SPIKE.md #11): claude pid 36380, its parent = the tab's shell 2568.
const claudeIn = (pid, key = 'sess-1') => ({ key, kind: 'interactive', pid, cwd: 'C:\\Throwaway\\repo', activity: 'idle' });

test('matches a claude to the terminal tab whose shell started it', async () => {
  const w = createShellClaudeWatch({ lookupParents: async () => new Map([[36380, 2568]]) });
  const map = await w.update([claudeIn(36380)], [{ id: 1, pid: 9999 }, { id: 2, pid: 2568 }]);
  assert.deepEqual([...map.keys()], [2]);
  assert.equal(map.get(2).key, 'sess-1');
});

test('ignores background agents and claudes started elsewhere', async () => {
  const w = createShellClaudeWatch({ lookupParents: async () => new Map([[50, 7777]]) });
  const bg = { key: 'b', kind: 'background', pid: 60, shortId: 'abcd1234' };
  const map = await w.update([claudeIn(50), bg], [{ id: 1, pid: 2568 }]);
  assert.equal(map.size, 0);
});

test('looks each pid up once', async () => {
  let calls = 0;
  const w = createShellClaudeWatch({ lookupParents: async (pids) => (calls++, new Map(pids.map((p) => [p, 2568]))) });
  const shells = [{ id: 1, pid: 2568 }];
  await w.update([claudeIn(1)], shells);
  await w.update([claudeIn(1)], shells);
  assert.equal(calls, 1);
  await w.update([claudeIn(1), claudeIn(2, 'sess-2')], shells);
  assert.equal(calls, 2);
});

test('a failed lookup just means no match', async () => {
  const w = createShellClaudeWatch({ lookupParents: async () => { throw new Error('nope'); } });
  const map = await w.update([claudeIn(1)], [{ id: 1, pid: 2568 }]);
  assert.equal(map.size, 0);
});

test('parseParents reads "pid parent" lines and skips junk', () => {
  const m = parseParents('36380 2568\r\n\r\nWARNING: x\r\n  40 41 \r\n');
  assert.equal(m.get(36380), 2568);
  assert.equal(m.get(40), 41);
  assert.equal(m.size, 2);
});

test('a partial process listing does not leave a duplicate chat forever', async () => {
  let calls = 0;
  const watch = createShellClaudeWatch({ lookupParents: async () => new Map(calls++ ? [[50, 10]] : []) });
  const poll = () => watch.update([claudeIn(50)], [{ id: 1, pid: 10 }]);
  assert.equal((await poll()).size, 0);
  assert.equal((await poll()).get(1).key, 'sess-1');
});
