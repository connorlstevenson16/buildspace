import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampWidth } from '../src/renderer/resizer.js';

test('clampWidth keeps a remembered or dragged width in range', () => {
  assert.equal(clampWidth(300, 220, 520), 300);
  assert.equal(clampWidth(100, 220, 520), 220);
  assert.equal(clampWidth(9999, 220, 520), 520);
  assert.equal(clampWidth('333.6', 220, 520), 334, 'stored as text');
  assert.equal(clampWidth(null, 220, 520), null, 'nothing saved yet');
  assert.equal(clampWidth('', 220, 520), null);
  assert.equal(clampWidth('junk', 220, 520), null);
  assert.equal(clampWidth(undefined, 220, 520), null);
});
