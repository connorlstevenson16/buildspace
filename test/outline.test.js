import test from 'node:test';
import assert from 'node:assert/strict';
import { outline, sentences } from '../src/shared/outline.js';

const words = blocks => blocks.map(b => [b.n && '(' + b.n + ')', b.text, ...(b.more ?? [])].filter(Boolean).join(' ')).join(' ');
const TASK = 'One more round, in your own copy. Your last round was not saved. If it is missing, look in C:/Projects/backups/2026-12-22-round. DECISIONS (Sam, 2026-12-22). (1) A reply of only a time, like 3pm, is enough. Only when it is clear which time it is about: one shift, one open question. If several could be meant, it stays unclear. (2) The quote may stay for 180 days. (3) Reuse unclear_answer, e.g. for "No. Not at all." and keep docs/bots/bot.md. ALSO: say so in the recommendation. Add tests for each.';

test('a task on one line becomes labels, numbers and bullets', () => {
  assert.deepEqual(outline(TASK).map(b => [b.kind, b.n ?? null, b.text, b.more?.length ?? 0]), [
    ['point', null, 'One more round, in your own copy.', 0], ['point', null, 'Your last round was not saved.', 0], ['point', null, 'If it is missing, look in C:/Projects/backups/2026-12-22-round.', 0],
    ['label', null, 'DECISIONS (Sam, 2026-12-22).', 0],
    ['point', 1, 'A reply of only a time, like 3pm, is enough.', 2], ['point', 2, 'The quote may stay for 180 days.', 0], ['point', 3, 'Reuse unclear_answer, e.g. for "No. Not at all." and keep docs/bots/bot.md.', 0],
    ['label', null, 'ALSO:', 0], ['point', null, 'say so in the recommendation.', 0], ['point', null, 'Add tests for each.', 0]]);
});

test('no word is lost or moved, whatever the text looks like', () => {
  for (const s of [TASK, 'Short.', 'no end', 'See (2) and (1) first. Then (3) go.', 'Use CSV. API: yes. A: b', 'Open "quote. Never closed. Really (not', '(1) one (2) two (4) four', 'WHAT TO DO: (1) a (2) b CHECKS: (1) c (2) d', 'x'.repeat(5000), '((((. A (1) ', '<b>Hi</b>. <img src=x>. Ok.'])
    assert.equal(words(outline(s)).replace(/\s+/g, ' '), s.trim().replace(/\s+/g, ' '), s.slice(0, 40));
  assert.deepEqual([outline(''), outline(null), outline('\n \n')], [[], [], []]);
});

test('text that already has lines keeps them', () => {
  assert.deepEqual(outline('# Plan\nBuild it\n- one\n  - part\n- two\n1. first\n2) second').map(b => [b.kind, b.n ?? null, b.text, b.more ?? null]),
    [['label', null, 'Plan', null], ['text', null, 'Build it', null], ['point', null, 'one', ['part']], ['point', null, 'two', []], ['point', 1, 'first', []], ['point', 2, 'second', []]]);
  assert.deepEqual(sentences('Ask Dr. Lee. Then go! Is it v2.1? Yes'), ['Ask Dr. Lee.', 'Then go!', 'Is it v2.1?', 'Yes']);
});

test('a very long text stays quick', () => {
  const t = Date.now(); outline(TASK.repeat(60)); outline('A '.repeat(15000)); outline('('.repeat(20000)); assert.ok(Date.now() - t < 2000);
});
