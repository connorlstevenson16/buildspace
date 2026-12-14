import test from 'node:test';
import assert from 'node:assert/strict';
import { placeCaptions } from '../src/renderer/captions.js';

test('dense views prefer selected or hovered captions without obscuring neighbors', () => {
  const bounds = { cx: 300, cy: 200, left: 0, right: 600, top: 0, bottom: 400 };
  const planets = Array.from({ length: 16 }, (_, i) => ({
    x: 20 + 36 * i, y: 32, s: { key: String(i), appState: 'idle' },
  }));
  const hits = planets.map(({ x, y }) => ({ x, y, r: 16 }));
  const placed = placeCaptions(planets, hits, bounds, '2', planets[12].s);
  assert.deepEqual(placed.slice(0, 2).map(p => p.s.key), ['12', '2']);
  assert(placed.length < planets.length);
  for (const a of placed) {
    assert(a.x >= a.width / 2 && a.x + a.width / 2 <= bounds.right);
    for (const b of placed) if (a !== b) assert(Math.abs(a.x - b.x) >= a.width);
  }
  assert.deepEqual(placeCaptions(planets, hits, { ...bounds, right: 70 }), []);
});

test('captions move above a planet to avoid its neighbor', () => {
  const pl = { x: 100, y: 100, s: { key: 'a' } };
  const bounds = { cx: 400, cy: 200, left: 0, right: 800, top: 0, bottom: 400 };
  const [caption] = placeCaptions([pl], [{ x: 100, y: 145, r: 16 }], bounds);
  assert(caption.y < pl.y);
});
