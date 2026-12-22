import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAutosave } from '../src/renderer/autosave.js';

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const saved = [];
  return { saved, auto: createAutosave((f) => saved.push([f, Date.now()])), tick: (ms) => t.mock.timers.tick(ms) };
}

test('saves once, a second after you stop typing', (t) => {
  const { saved, auto, tick } = setup(t);
  for (let i = 0; i < 5; i++) { auto.touch('a'); tick(300); }
  assert.deepEqual(saved, []);
  tick(700);
  assert.deepEqual(saved, [['a', 2200]]);
  tick(20000);
  assert.equal(saved.length, 1);
});

test('keeps saving while you type without a break', (t) => {
  const { saved, auto, tick } = setup(t);
  for (let i = 0; i < 100; i++) { auto.touch('a'); tick(200); }
  assert.deepEqual(saved.map(([, at]) => at), [8000, 16000]);
});

test('files are saved on their own, and a closed one not at all', (t) => {
  const { saved, auto, tick } = setup(t);
  auto.touch('a'); auto.touch('b'); tick(500); auto.touch('b'); auto.cancel('a'); tick(1000);
  assert.deepEqual(saved, [['b', 1500]]);
});
