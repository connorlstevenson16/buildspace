import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTabRegistry } from '../src/main/tab-registry.js';

test('open, find by session, remove', () => {
  const r = createTabRegistry();
  const a = r.add({ label: 'attach aaaa', shortId: 'aaaa' }).tab;
  const b = r.add({ label: 'trust X' }).tab;
  assert.notEqual(a.id, b.id);
  assert.equal(r.findBySession('aaaa').id, a.id);
  assert.equal(r.findBySession('zzzz'), null);
  assert.equal(r.findBySession(null), null); // trust tabs have no session
  assert.equal(r.remove(a.id).id, a.id);
  assert.equal(r.findBySession('aaaa'), null);
  assert.equal(r.size(), 1);
});

test('limit evicts the oldest tab', () => {
  const r = createTabRegistry({ limit: 3 });
  const ids = [1, 2, 3].map((n) => r.add({ label: `t${n}`, shortId: `s${n}` }).tab.id);
  const { tab, evicted } = r.add({ label: 't4', shortId: 's4' });
  assert.equal(evicted.id, ids[0]);
  assert.equal(r.size(), 3);
  assert.deepEqual(r.list().map((t) => t.label), ['t2', 't3', 't4']);
  assert.equal(tab.label, 't4');
});

test('ids are never reused', () => {
  const r = createTabRegistry();
  const a = r.add({ label: 'a' }).tab;
  r.remove(a.id);
  const b = r.add({ label: 'b' }).tab;
  assert.ok(b.id > a.id);
});

test('plain terminals are never evicted: an agent view goes instead, or nothing opens', () => {
  const r = createTabRegistry({ limit: 3 });
  const sh1 = r.add({ label: 'shell 1', kind: 'shell' }).tab;
  const ag = r.add({ label: 'attach a', shortId: 'a' }).tab;
  r.add({ label: 'shell 2', kind: 'shell' });
  const { evicted } = r.add({ label: 'shell 3', kind: 'shell' });
  assert.equal(evicted.id, ag.id); // the agent view, even though a shell is older
  assert.ok(r.get(sh1.id));
  assert.equal(r.shellCount(), 3);
  const full = r.add({ label: 'shell 4', kind: 'shell' });
  assert.equal(full.tab, null);
  assert.equal(full.full, true);
  assert.equal(r.size(), 3);
});
