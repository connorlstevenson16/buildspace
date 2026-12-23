// Which models Codex offers this account. Codex keeps that list itself, in models_cache.json next to
// its sessions, and refreshes it. Only names are read from it, never its login file.
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const version = id => (/(\d+(?:\.\d+)*)/.exec(id)?.[1] ?? '0').split('.').map(Number);
const newer = (a, b) => { const x = version(a), y = version(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); return false; };

// → [{ id, name, note }], in Codex's own order, strongest first. `note` is what Codex says about it.
export function parseCodexModels(raw) {
  let list;
  try { list = JSON.parse(raw)?.models; } catch { return []; }
  if (!Array.isArray(list)) return [];
  const text = s => typeof s === 'string' ? s.replace(/[\s\x00-\x1f\x7f-\x9f]+/g, ' ').trim().slice(0, 120) : '';
  return list.filter(m => typeof m?.slug === 'string' && m.visibility === 'list')
    .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
    .map(m => ({ id: m.slug, name: text(m.display_name) || m.slug, note: text(m.description) }));
}

// Only the newest of each kind (Astra, Sol, Luna, …). The older ones can still be asked for by name.
export function codexChoices(models) {
  const kind = id => id.replace(/\d+(\.\d+)*/, ''), best = new Map();
  for (const m of models) if (!best.has(kind(m.id)) || newer(m.id, best.get(kind(m.id)))) best.set(kind(m.id), m.id);
  return models.filter(m => best.get(kind(m.id)) === m.id).map(m => ({ ids: [m.id], note: m.note }));
}

export const codexModels = async (home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) =>
  parseCodexModels(await readFile(path.join(home, 'models_cache.json'), 'utf8').catch(() => ''));
