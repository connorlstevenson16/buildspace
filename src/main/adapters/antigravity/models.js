// Which models Antigravity offers this account: `agy models` prints one per line, its id and its name.
import { execFile } from 'node:child_process';
import { aiCommandSpec } from '../../platform.js';

// → [{ id, name }] in its own order. Anything that isn't a model line is skipped.
export function parseAntigravityModels(text) {
  return String(text ?? '').split(/\r?\n/).map(l => /^\s*([a-z0-9][a-z0-9._-]*)\s*\t\s*(\S.*?)\s*$/i.exec(l)).filter(Boolean).map(([, id, name]) => ({ id, name }));
}

// Its models come in a family with a thinking effort at the end. It lists its newest family first
// (Helium before Hydrogen). An unknown line-up gets whatever Antigravity uses by itself.
export function antigravityLevels(models) {
  const effort = m => /-(low|medium|high|xhigh)$/.exec(m.id)?.[1], first = models.find(effort);
  if (!first) return {};
  const family = first.id.slice(0, -effort(first).length - 1), pick = (...wanted) => wanted.map(e => models.find(m => m.id === family + '-' + e)).find(Boolean) ?? first;
  return { light: pick('medium', 'high'), normal: pick('high', 'xhigh'), hard: pick('xhigh', 'high') };
}

export function antigravityModels({ env, run = execFile, platform = process.platform } = {}) {
  const spec = aiCommandSpec(['agy', 'models'], { platform, env });
  return new Promise(resolve => run(spec.file, spec.args, { env: spec.env, windowsHide: true, timeout: 10_000 }, (error, out) => resolve(error ? [] : parseAntigravityModels(out))));
}
