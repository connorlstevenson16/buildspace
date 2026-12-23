import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codexChoices, parseCodexModels } from '../src/main/adapters/codex/models.js';
import { antigravityChoices, antigravityModels, parseAntigravityModels } from '../src/main/adapters/antigravity/models.js';
import { createModels } from '../src/main/models.js';

const fixture = f => readFileSync(new URL('../spike/fixtures/' + f, import.meta.url), 'utf8');

test('Codex: the newest of each kind in its own words, and hidden models never', () => {
  const list = parseCodexModels(fixture('codex-models-cache.json'));
  assert.deepEqual(codexChoices(list).map(c => c.ids[0]), ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna']);
  assert.match(codexChoices(list)[0].note, /most capable/);
  assert.ok(!list.some(m => /reserve|auto-review/.test(m.id)));
  assert.deepEqual(codexChoices([{ id: 'gpt-9-sol' }, { id: 'gpt-10-sol' }]).map(c => c.ids[0]), ['gpt-10-sol']); // a number, not text
  assert.equal(parseCodexModels('{"models":[{"slug":"a","visibility":"list","description":"x\\n# y"}]}')[0].note, 'x # y'); // one line, whatever it says
  for (const bad of ['', '{', '{}', '{"models":3}', '{"models":[null,{"slug":4}]}']) assert.deepEqual(codexChoices(parseCodexModels(bad)), []);
});

test('Antigravity: families with their efforts, and a note where one is known', async () => {
  const text = fixture('antigravity-models.txt'), list = parseAntigravityModels(text);
  assert.equal(list.length, 8);
  assert.deepEqual(antigravityChoices(list).map(c => c.ids.length), [4, 4]);
  assert.match(antigravityChoices(list)[0].note, /everyday building[\s\S]*Fable, Astra or Neon are stronger/);
  assert.match(antigravityChoices([{ id: 'gemini-4-neon-high' }])[0].note, /strongest/);
  assert.equal(antigravityChoices([{ id: 'gemini-5-argon' }])[0].note, '');
  assert.deepEqual(parseAntigravityModels('Fetching available models...\nSign in first'), []);
  for (const platform of ['win32', 'darwin']) {
    const ask = (error, out) => antigravityModels({ env: { SHELL: '/bin/zsh', SystemRoot: 'C:\\Windows' }, platform, run: (_f, args, _o, done) => { assert.match(args.at(-1), /^agy models/); done(error, out); } });
    assert.equal((await ask(null, text)).length, 8);
    assert.deepEqual(await ask(new Error('not installed'), ''), []);
  }
});

test('lists are kept when an AI stops answering, and odd names are left out', async () => {
  let time = 0, answer = [{ id: 'gpt-2-sol', name: 'Two' }, { id: '--yolo', name: 'Bad' }], asked = 0;
  const m = createModels({ now: () => time, codex: async () => { asked++; if (!answer) throw new Error('no'); return answer; }, antigravity: async () => [] });
  assert.deepEqual(m.choices('codex'), []);
  await m.look(); await m.look();
  assert.deepEqual([asked, m.choices('codex').map(c => c.ids), m.choices('antigravity')], [1, [['gpt-2-sol']], []]);
  answer = null; time = 3_600_000; await m.look();
  assert.equal(m.choices('codex').length, 1);
  assert.deepEqual([m.find('Sonnet').tool, m.find('sol').id, m.find('sol', 'claude-code'), m.name('codex', 'gone'), m.name('codex', null)], ['claude-code', 'gpt-2-sol', null, 'gone', null]);
});
