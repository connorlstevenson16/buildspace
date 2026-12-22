import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionCapabilities } from '../src/main/session-capabilities.js';
import { deriveState, summarizeCounts } from '../src/main/state.js';
import { combineAdapters } from '../src/main/adapters/combined.js';
import { createMonitor } from '../src/main/monitor.js';

const managed = { tool: 'claude-code', kind: 'background', shortId: 'abcd', pid: 42, state: 'working' };

test('interactive and managed sessions have different actions even with the same id', () => {
  const terminal = sessionCapabilities({ ...managed, kind: 'interactive' });
  assert(terminal.background && !terminal.attach && !terminal.stop && !terminal.reply);
  const active = sessionCapabilities(managed);
  assert(active.attach && active.stop && !active.reply && !active.inspectChanges);
  const done = sessionCapabilities({ ...managed, state: 'done' });
  assert(done.review && done.inspectChanges && done.reply);
  const stopped = sessionCapabilities({ ...managed, state: 'stopped', pid: null });
  assert(stopped.inspectChanges && !stopped.attach && !stopped.stop && !stopped.reply);
});

test('permission prompts must be answered in the terminal', () => {
  const blocked = { ...managed, state: 'blocked' };
  assert(sessionCapabilities(blocked).reply);
  const permission = sessionCapabilities({ ...blocked, waitingFor: 'permission prompt' });
  assert(permission.attach && !permission.reply);
});

test('resume never grants managed operations, even with a short id', () => {
  const s = { ...managed, tool: 'codex', key: 'codex-123', resumeId: '123', state: 'done' };
  const c = sessionCapabilities(s);
  assert(c.resume && c.review);
  assert(!c.attach && !c.background && !c.reply && !c.stop && !c.inspectChanges);
  assert(!sessionCapabilities({ ...s, resumeId: 'other' }).resume);
  assert(!sessionCapabilities({ ...s, tool: 'unknown' }).attach);
  const agy = { ...managed, tool: 'antigravity', key: 'antigravity-123', resumeId: '123', state: 'done' };
  const ac = sessionCapabilities(agy);
  assert(ac.resume && ac.review && ac.helpers && ac.steps);
  assert(!ac.attach && !ac.background && !ac.reply && !ac.stop && !ac.inspectChanges);
  assert(!sessionCapabilities({ ...agy, resumeId: 'other' }).resume);
});

test('missing activity is distinct from working or finished', () => {
  assert.equal(deriveState({ state: null, activity: null }).appState, 'unknown');
  assert.equal(summarizeCounts(['unknown']).line, '1 unknown');
});

test('monitor isolates outages, clears stale actions and recovers on the next poll', async () => {
  let broken = null;
  const cwd = process.cwd();
  const provider = (id) => ({
    id,
    list() {
      if (broken === id) throw new Error('unavailable');
      return [{ key: id, cwd, state: 'working', tool: 'wrong' }];
    },
    readTranscript: async () => { throw new Error('missing'); },
    listSubagents: async () => [{ id: 'helper' }],
  });
  const adapter = combineAdapters(provider('claude-code'), [provider('codex')]);
  const db = { listProjects: () => [{ id: 1, path: cwd }], isReviewed: () => false, displayName: () => null };
  const mon = createMonitor({ db, adapter, onSnapshot: () => {} });
  const sessions = () => mon.current().projects[0].sessions;
  await mon.poll();
  assert.equal(sessions()[0].subagents.length, 1);
  for (broken of ['claude-code', 'codex']) {
    await mon.poll();
    assert.equal(sessions().length, 1);
    assert.notEqual(sessions()[0].tool, broken);
    assert.equal(mon.findSession(broken), null);
    assert.match(mon.current().error, /Could not read/);
  }
  broken = null;
  await mon.poll();
  assert.equal(mon.current().error, null);
  assert.equal(sessions().length, 2);
  for (const s of sessions()) assert.deepEqual(s.capabilities, mon.findSession(s.key).capabilities);
});
