import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transitions, sessionStates, sameWait, describe, shouldAlert, createMissed } from '../src/main/notify.js';
import { DEFAULTS } from '../src/main/settings.js';

test('shouldAlert follows your settings', () => {
  const ev = { kind: 'finished' };
  const s = (over) => ({ ...DEFAULTS, ...over });
  assert.equal(shouldAlert(ev, s({}), false), true); // default: in the background → alert
  assert.equal(shouldAlert(ev, s({}), true), false); // default: you're looking at the app → no alert
  assert.equal(shouldAlert(ev, s({ 'alerts.when': 'always' }), true), true);
  assert.equal(shouldAlert(ev, s({ 'alerts.when': 'off' }), false), false);
  assert.equal(shouldAlert(ev, s({ 'alerts.finished': false }), false), false);
  assert.equal(shouldAlert({ kind: 'needs-you' }, s({ 'alerts.finished': false }), false), true);
  assert.equal(shouldAlert({ kind: 'failed' }, s({ 'alerts.failed': false }), false), false);
});

const m = (entries) => new Map(entries.map(([k, appState, rawState]) => [k, { appState, rawState, name: k, summary: '', projectName: 'P' }]));

test('nothing on the first sighting (app start or a new project)', () => {
  assert.deepEqual(transitions(new Map(), m([['a', 'needs-you', 'blocked'], ['b', 'needs-you', 'done']])), []);
});

test('working -> waiting raises needs-you', () => {
  const ev = transitions(m([['a', 'working', 'working']]), m([['a', 'needs-you', 'blocked']]));
  assert.deepEqual(ev.map((e) => [e.key, e.kind]), [['a', 'needs-you']]);
});

test('finishing raises one "finished" alert, not also "needs you"', () => {
  const ev = transitions(m([['a', 'working', 'working']]), m([['a', 'needs-you', 'done']]));
  assert.deepEqual(ev.map((e) => e.kind), ['finished']);
});

test('failure raises failed', () => {
  const ev = transitions(m([['a', 'working', 'working']]), m([['a', 'failed', 'failed']]));
  assert.deepEqual(ev.map((e) => e.kind), ['failed']);
});

test('a review and a question are different even when both are amber', () => {
  const review = m([['a', 'needs-you', 'done']]), ask = m([['a', 'needs-you', 'blocked']]);
  assert.deepEqual(transitions(review, ask).map(e => e.kind), ['needs-you']);
  assert.deepEqual(transitions(ask, review).map(e => e.kind), ['finished']);
  assert.equal(sameWait(ask.get('a'), review.get('a')), false);
  assert.equal(sameWait(ask.get('a'), { ...ask.get('a'), turnId: 'next' }), false);
  assert.equal(sameWait(ask.get('a'), ask.get('a')), true);
  const closed = m([['a', 'stopped', 'done']]);
  closed.get('a').closed = true;
  assert.deepEqual(transitions(ask, closed), []);
});

test('no repeats while the state stays the same, and marking reviewed is silent', () => {
  assert.deepEqual(transitions(m([['a', 'needs-you', 'blocked']]), m([['a', 'needs-you', 'blocked']])), []);
  assert.deepEqual(transitions(m([['a', 'needs-you', 'done']]), m([['a', 'done', 'done']])), []);
});

test('interactive sessions (no raw state) alert when they start waiting', () => {
  const ev = transitions(m([['i', 'working', null]]), m([['i', 'needs-you', null]]));
  assert.deepEqual(ev.map((e) => e.kind), ['needs-you']);
});

test('sessionStates + describe', () => {
  const snap = { projects: [{ name: 'Alpha', sessions: [{ key: 'k', appState: 'needs-you', rawState: 'done', name: 'fix-login', summary: 'Fixed it.' }] }] };
  const st = sessionStates(snap);
  assert.equal(st.get('k').projectName, 'Alpha');
  assert.deepEqual(describe({ kind: 'finished', ...st.get('k') }), { title: '✓ fix-login finished · Alpha', body: 'Fixed it.' });
});

test('what came up while you were in the app alerts once after you leave, if it still waits', () => {
  let time = 0, waits = true;
  const missed = createMissed({ now: () => time, away: 20 });
  missed.add('a', 'A', () => waits);
  missed.add('b', 'B', () => false);
  assert.deepEqual(missed.due(true), []);
  assert.deepEqual(missed.due(false), []); time = 19; assert.deepEqual(missed.due(false), []);
  missed.due(true); time = 30; assert.deepEqual(missed.due(false), []); // back in the app for a moment: counts again
  time = 50; assert.deepEqual(missed.due(false), ['A']);
  assert.deepEqual(missed.due(false), []);
  missed.add('a', 'A', () => waits); waits = false; time = 99;
  assert.deepEqual(missed.due(false), []);
});
