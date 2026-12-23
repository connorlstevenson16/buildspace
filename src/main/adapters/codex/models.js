// Which models Codex offers this account. Codex keeps that list itself, in models_cache.json next to
// its sessions, and refreshes it. Only names are read from it, never its login file.
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const version = id => (/(\d+(?:\.\d+)*)/.exec(id)?.[1] ?? '0').split('.').map(Number);
const newer = (a, b) => { const x = version(a.id), y = version(b.id); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0); return 0; };

// → [{ id, name }], strongest first as Codex ranks them. [] when it says nothing usable.
export function parseCodexModels(raw) {
  let list;
  try { list = JSON.parse(raw)?.models; } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.filter(m => typeof m?.slug === 'string' && m.visibility === 'list')
    .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
    .map(m => ({ id: m.slug, name: typeof m.display_name === 'string' && m.display_name ? m.display_name : m.slug }));
}

// Sol is its everyday model, and the one Codex ranks first is its strongest. Luna is smaller still, but
// a wrong answer from a model that is too small costs more than it saves. An unknown line-up gets the strongest.
export function codexLevels(models) {
  if (!models.length) return {};
  const light = models.filter(m => /(^|[-_ ])sol$/i.test(m.id)).sort(newer)[0] ?? models[0];
  return { light, normal: models[0], hard: models[0] };
}

export const codexModels = async (home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) =>
  parseCodexModels(await readFile(path.join(home, 'models_cache.json'), 'utf8').catch(() => ''));
