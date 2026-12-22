import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentState, feed, galaxy } from '../src/shared/team-view.js';

test('no lead preserves the original project and independent sessions', () => {
  const p = { sessions: [{ key: 'independent' }] };
  assert.equal(galaxy(p), p);
  assert.equal(galaxy(p, { agents: [] }), p);
});

test('real parentage, native helpers and uncapped team sizes survive projection without mutating sessions', () => {
  const p = { sessions: [{ key: 'p1', subagents: [{ id: 'native', description: 'Observed' }] }] };
  const agents = [{ kind: 'sun', id: 'sun', session_key: 'lead' }];
  for (let i = 0; i < 100; i++) {
    agents.push({ id: 'p' + i, kind: 'planet', session_key: 'p' + i, parent: 'sun', connected: true });
    agents.push({ id: 'm' + i, kind: 'moon', session_key: 'm' + i, parent: 'p1', connected: true });
  }
  const data = { agents, runs: [], tasks: [], dependencies: [] };
  const scene = galaxy(p, data, []);
  assert.equal(scene.sun.teamLine, 'Disconnected');
  assert.equal(scene.sessions.length, 100);
  assert.equal(scene.sessions[1].subagents.length, 101);
  assert.equal(scene.sessions[2].subagents.length, 0);
  assert.equal(p.sessions[0].subagents.length, 1);
  assert.deepEqual(scene.pulses, []);
});

test('observed state separates takeover, decisions, busy channels and prerequisites', () => {
  const a = { connected: true, id: 'a' };
  const state = opts => agentState({ ...a, ...opts }, { id: 'run' },
    [{ id: 'job', status: 'pending', run: 'run', assignee: 'a' }], [{ task: 'job', prerequisite: 'other' }]);
  assert.equal(state({}), 'Waiting');
  assert.equal(state({ manual: true }), 'Manual control');
  assert.equal(state({ requests: [{}], busy: true }), 'Approval needed');
  assert.equal(state({ busy: true }), 'Working');
});

test('feed merges project timelines and filters on either participant, run, task, approval and failure', () => {
  const records = [1, 2].map(id => ({ id, data: {
    agents: [{ id: 'a', provider: 'codex' }, { id: 'b', provider: 'claude-code' }],
    events: [{ type: 'permission', seq: id, agent: 'a' },
      { type: 'delivery-uncertain', seq: id + 2, actor: 'b', agent: 'a', run: 'R', task: 'T' }],
  } }));
  assert.deepEqual(feed(records, {}).map(e => e.seq), [4, 3, 2, 1]);
  assert.deepEqual(feed(records, { type: 'Approvals' }).map(e => e.seq), [2, 1]);
  assert.deepEqual(feed(records, { type: 'Errors', project: '1', provider: 'codex',
    agent: 'b', run: 'R', task: 'T' }).map(e => e.seq), [3]);
  assert.equal(feed(records, { run: 'unknown' }).length, 0);
});
