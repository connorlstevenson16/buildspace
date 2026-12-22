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

test('a planet keeps its name all the way round, clear of the middle', () => {
  const cx = 500, cy = 350, bounds = { cx, cy, left: 0, right: 1000, top: 0, bottom: 700, wide: 140 };
  for (const [rr, flat] of [[115, 0.6], [145, 0.7], [175, 0.6]]) for (let deg = 0; deg < 360; deg += 3) {
    const a = deg * Math.PI / 180, x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr * flat;
    const [c] = placeCaptions([{ x, y, wide: 110, s: { key: 'a' } }], [{ x, y, r: 16 }, { x: cx, y: cy, r: 34 }], bounds);
    assert(c, rr + ' at ' + deg);
    assert.equal(c.width, 110);
    assert(Math.abs(c.x - cx) >= 55 + 70 || Math.abs(c.y - cy - 67) >= 19 + 16, 'over the middle name at ' + deg);
  }
});
