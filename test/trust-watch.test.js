import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTrustWatch } from '../src/main/trust-watch.js';

// Shape of the real entry seen right after choosing "Yes, I trust this folder".
const listed = (pid) => ({ key: 'b6bdd706', pid, cwd: 'C:\\tmp\\probe', kind: 'interactive', activity: 'idle' });

test('nothing is accepted while the trust prompt is still showing (process not listed)', () => {
  const w = createTrustWatch();
  w.add(1, 37100);
  assert.deepEqual(w.accepted([]), []);
  assert.deepEqual(w.accepted([listed(999)]), []);
});

test('a listed session with the trust tab pid means trust was accepted, reported once', () => {
  const w = createTrustWatch();
  w.add(1, 37100);
  w.add(2, 4000);
  assert.deepEqual(w.accepted([listed(999), listed(37100)]), [1]);
  assert.deepEqual(w.accepted([listed(37100)]), []);
  assert.deepEqual(w.accepted([listed(4000)]), [2]);
});

test('an accepted trust process stays hidden until its tab has exited', () => {
  const w = createTrustWatch();
  w.add(1, 37100);
  w.accepted([listed(37100)]);
  assert.equal(w.isTrustSession(listed(37100)), true);
  w.remove(1);
  assert.equal(w.isTrustSession(listed(37100)), false);
});

test('removed tabs (cancelled or exited) are never reported', () => {
  const w = createTrustWatch();
  w.add(1, 37100);
  w.remove(1);
  assert.deepEqual(w.accepted([listed(37100)]), []);
});

test('isTrustSession hides only the trust tab process', () => {
  const w = createTrustWatch();
  w.add(1, 37100);
  assert.equal(w.isTrustSession(listed(37100)), true);
  assert.equal(w.isTrustSession(listed(5)), false);
  assert.equal(w.isTrustSession({ pid: null }), false);
  assert.equal(w.isTrustSession(null), false);
});

test('tolerates junk input', () => {
  const w = createTrustWatch();
  w.add(1, undefined);
  w.add(2, 10);
  assert.deepEqual(w.accepted(null), []);
  assert.deepEqual(w.accepted([null, {}, listed(10)]), [2]);
});
