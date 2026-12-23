// The models each AI offers here, for the orchestrator to choose from. It decides which one a task needs
// (owner, 2026-12-22), and the user sees it before they agree.
import { codexChoices, codexModels } from './adapters/codex/models.js';
import { antigravityChoices, antigravityModels } from './adapters/antigravity/models.js';

// A name that may stand on a command line. Everything else is left out.
export const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

// Claude Code's own short names, which always mean the newest version.
const CLAUDE = [
  { id: 'fable', name: 'Fable', note: 'the most capable, for the few hardest tasks. Uses up the user’s limits fastest' },
  { id: 'opus', name: 'Opus', note: 'strong, for large features, refactors, most bugs and other hard work' },
  { id: 'sonnet', name: 'Sonnet', note: 'fast and capable, for clear, contained building and fixing' },
  { id: 'haiku', name: 'Haiku', note: 'small and fast, for reading, finding and summarising' }];
const one = list => list.map(m => ({ ids: [m.id], note: m.note }));
const shown = { 'claude-code': one, codex: codexChoices, antigravity: antigravityChoices };

const FRESH_MS = 30 * 60_000;
export function createModels({ env, now = Date.now, codex = () => codexModels(), antigravity = () => antigravityModels({ env: env?.() }) } = {}) {
  const lists = new Map([['claude-code', CLAUDE]]), at = new Map(), sources = { codex, antigravity };
  const safe = list => list.filter(m => MODEL.test(m.id));
  return {
    // Asks each AI again now and then. An answer that fails keeps the last good one.
    look: (tools = Object.keys(sources)) => Promise.all(tools.filter(t => sources[t] && now() - (at.get(t) ?? -Infinity) > FRESH_MS).map(async tool => {
      const list = safe(await sources[tool]().catch(() => []));
      if (list.length) { lists.set(tool, list); at.set(tool, now()); }
    })),
    // → [{ ids, note }]. [] when that AI didn't say. It then starts with the model the user normally has there.
    choices: tool => shown[tool]?.(lists.get(tool) ?? []) ?? [],
    name: (tool, id) => id ? (lists.get(tool) ?? []).find(m => m.id === id)?.name ?? id : null,
    // By its id, its name or a part like "sonnet" or "astra". Only in the given AI, or in any.
    find(text, tool = null) {
      const t = text.trim().toLowerCase(), words = s => s.toLowerCase().split(/[^a-z0-9.]+/);
      for (const how of [m => m.id.toLowerCase() === t || m.name.toLowerCase() === t, m => words(m.id).includes(t) || words(m.name).includes(t)])
        for (const [of, list] of lists) { const m = (!tool || tool === of) && list.find(how); if (m) return { tool: of, ...m }; }
      return null;
    },
    all: tool => (lists.get(tool) ?? []).map(m => m.name),
  };
}
