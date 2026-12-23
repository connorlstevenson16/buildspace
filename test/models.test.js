import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codexLevels, parseCodexModels } from '../src/main/adapters/codex/models.js';
import { antigravityLevels, antigravityModels, parseAntigravityModels } from '../src/main/adapters/antigravity/models.js';
import { createModels, higher, levels } from '../src/main/models.js';

const fixture = f => readFileSync(new URL('../spike/fixtures/' + f, import.meta.url), 'utf8');
const ids = l => levels.map(x => l[x]?.id);

test('Codex: Sol for light work, its strongest for the rest, and hidden models never', () => {
  const list = parseCodexModels(fixture('codex-models-cache.json'));
  assert.deepEqual(ids(codexLevels(list)), ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6.3-astra']);
  assert.ok(!list.some(m => /reserve|auto-review/.test(m.id)));
  assert.equal(codexLevels([{ id: 'gpt-9-sol' }, { id: 'gpt-10-sol' }]).light.id, 'gpt-10-sol'); // a number, not text
  assert.deepEqual(ids(codexLevels([{ id: 'new-1' }, { id: 'new-2' }])), ['new-1', 'new-1', 'new-1']); // unknown names: the better one
  for (const bad of ['', '{', '{}', '{"models":3}', '{"models":[null,{"slug":4}]}']) assert.deepEqual(codexLevels(parseCodexModels(bad)), {});
});

test('Antigravity: its newest family, thinking harder for harder work', async () => {
  const text = fixture('antigravity-models.txt'), list = parseAntigravityModels(text);
  assert.equal(list.length, 8);
  assert.deepEqual(ids(antigravityLevels(list)), ['gemini-helium-medium', 'gemini-helium-high', 'gemini-helium-xhigh']);
  assert.deepEqual(antigravityLevels(parseAntigravityModels('Fetching available models...\nSign in first')), {});
  for (const platform of ['win32', 'darwin']) {
    const ask = (error, out) => antigravityModels({ env: { SHELL: '/bin/zsh', SystemRoot: 'C:\\Windows' }, platform, run: (_f, args, _o, done) => { assert.match(args.at(-1), /^agy models/); done(error, out); } });
    assert.equal((await ask(null, text)).length, 8);
    assert.deepEqual(await ask(new Error('not installed'), ''), []);
  }
});

test('lists are kept when an AI stops answering, and odd names are left out', async () => {
  let time = 0, answer = [{ id: 'gpt-2-sol', name: 'Two' }, { id: '--yolo', name: 'Bad' }], asked = 0;
  const m = createModels({ now: () => time, codex: async () => { asked++; if (!answer) throw new Error('no'); return answer; }, antigravity: async () => [] });
  assert.equal(m.pick('codex', 'hard'), null);
  await m.look(); await m.look();
  assert.deepEqual([asked, m.all('codex'), m.pick('antigravity', 'light')], [1, ['Two'], null]);
  answer = null; time = 3_600_000; await m.look();
  assert.equal(m.pick('codex', 'light').id, 'gpt-2-sol');
  assert.deepEqual([m.find('Sonnet').tool, m.find('sol').id, m.find('sol', 'claude-code'), m.name('codex', 'gone'), m.name('codex', null)], ['claude-code', 'gpt-2-sol', null, 'gone', null]);
  assert.deepEqual([higher('light', 'hard'), higher('normal', 'light')], ['hard', 'normal']);
});
