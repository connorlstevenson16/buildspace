import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchProject, deriveState, summarizeCounts, worktreeName, cleanDisplayName, MAX_DISPLAY_NAME } from '../src/main/state.js';

const projects = [
  { id: 1, path: 'C:\\Projects\\Alpha' },
  { id: 2, path: 'C:\\Projects\\Alpha\\packages\\inner' },
  { id: 3, path: 'C:\\Projects\\Beta' },
];

test('matches the project folder itself, case-insensitively', () => {
  assert.equal(matchProject('c:\\projects\\beta', projects).id, 3);
  assert.equal(matchProject('C:\\Projects\\Beta\\', projects).id, 3);
});

test('matches worktrees under <project>\\.claude\\worktrees', () => {
  assert.equal(matchProject('C:\\Projects\\Beta\\.claude\\worktrees\\spike-a', projects).id, 3);
});

test('does not match sibling folders or arbitrary subfolders', () => {
  assert.equal(matchProject('C:\\Projects\\Beta2', projects), null);
  assert.equal(matchProject('C:\\Projects\\Beta\\src', projects), null);
  assert.equal(matchProject(null, projects), null);
});

test('deepest project wins for nested projects', () => {
  assert.equal(matchProject('C:\\Projects\\Alpha\\packages\\inner', projects).id, 2);
  assert.equal(matchProject('C:\\Projects\\Alpha', projects).id, 1);
});

test('worktreeName', () => {
  assert.equal(worktreeName('C:\\P\\Beta\\.claude\\worktrees\\spike-a'), 'spike-a');
  assert.equal(worktreeName('C:\\P\\Beta'), null);
});

test('state mapping from SPIKE.md', () => {
  const d = (s, o) => deriveState(s, o).appState;
  assert.equal(d({ state: 'working', activity: 'busy' }), 'working');
  assert.equal(d({ state: 'working', activity: null }), 'working');
  assert.equal(d({ state: 'working', activity: 'idle' }), 'idle');
  assert.equal(d({ state: 'blocked', activity: 'waiting', waitingFor: 'permission prompt' }), 'needs-you');
  assert.equal(d({ state: 'blocked', activity: 'idle' }), 'needs-you');
  assert.equal(d({ state: 'done' }), 'needs-you');
  assert.equal(d({ state: 'done' }, { reviewed: true }), 'done');
  assert.equal(d({ state: 'failed' }), 'failed');
  assert.equal(d({ state: 'stopped' }), 'stopped');
  // interactive sessions report no state
  assert.equal(d({ state: null, activity: 'busy' }), 'working');
  assert.equal(d({ state: null, activity: 'waiting' }), 'needs-you');
  assert.equal(d({ state: null, activity: 'idle' }), 'idle');
  assert.equal(deriveState({ state: 'blocked', waitingFor: 'permission prompt' }).reason, 'Waiting: permission prompt');
});

test('count line', () => {
  assert.equal(summarizeCounts(['needs-you', 'needs-you']).line, '2 need you');
  assert.equal(summarizeCounts(['working', 'needs-you', 'done']).line, '1 working, 1 needs you, 1 done');
  assert.equal(summarizeCounts([]).line, 'No sessions');
  const mixed = summarizeCounts([{ appState: 'needs-you', rawState: 'done' }, { appState: 'needs-you', rawState: 'blocked' }]);
  assert.equal(mixed.line, '1 needs you, 1 ready for review');
  assert.equal(mixed.counts['needs-you'], 2);
});

test('cleanDisplayName: one tidy line, capped, empty means reset', () => {
  assert.equal(cleanDisplayName('  Fix   the\nlogin  '), 'Fix the login');
  assert.equal(cleanDisplayName('a\u0000b'), 'a b');
  assert.equal(cleanDisplayName('x'.repeat(100)).length, MAX_DISPLAY_NAME);
  assert.equal(cleanDisplayName('   '), null);
  assert.equal(cleanDisplayName(''), null);
  assert.equal(cleanDisplayName(42), null);
  assert.equal(cleanDisplayName(null), null);
});
