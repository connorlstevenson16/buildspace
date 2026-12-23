// Which models Antigravity offers this account: `agy models` prints one per line, its id and its name.
import { execFile } from 'node:child_process';
import { aiCommandSpec } from '../../platform.js';

// → [{ id, name }] in its own order. Anything that isn't a model line is skipped.
export function parseAntigravityModels(text) {
  return String(text ?? '').split(/\r?\n/).map(l => /^\s*([a-z0-9][a-z0-9._-]*)\s*\t\s*(\S.*?)\s*$/i.exec(l)).filter(Boolean).map(([, id, name]) => ({ id, name }));
}

// Its models come in families with a thinking effort at the end. Antigravity says nothing about what they
// are good at, so this does, for the ones known on 2026-12-22. New ones are listed without a word.
const NOTES = [[/neon/i, 'Google’s strongest, for hard work'], [/helium/i, 'fast and capable, for everyday building, fixing, testing and a second opinion, with more effort for trickier work. For the few hardest tasks Fable, Astra or Neon are stronger'], [/hydrogen/i, 'older and weaker than Helium']];
export function antigravityChoices(models) {
  const families = new Map();
  for (const { id } of models) { const f = id.replace(/-(low|medium|high|xhigh)$/, ''); families.set(f, [...(families.get(f) ?? []), id]); }
  return [...families].map(([f, ids]) => ({ ids, note: NOTES.find(([like]) => like.test(f))?.[1] ?? '' }));
}

export function antigravityModels({ env, run = execFile, platform = process.platform } = {}) {
  const spec = aiCommandSpec(['agy', 'models'], { platform, env });
  return new Promise(resolve => run(spec.file, spec.args, { env: spec.env, windowsHide: true, timeout: 10_000 }, (error, out) => resolve(error ? [] : parseAntigravityModels(out))));
}
