// Which model does a task? The orchestrator says how hard the task is, and this turns that into a
// model of whichever AI gets it, so it never has to know every AI's line-up. The user sees the result
// before they agree. When in doubt, the better model.
import { codexLevels, codexModels } from './adapters/codex/models.js';
import { antigravityLevels, antigravityModels } from './adapters/antigravity/models.js';

export const levels = ['light', 'normal', 'hard'];
export const higher = (a, b) => levels.indexOf(a) >= levels.indexOf(b) ? a : b;
// A name that may stand on a command line. Everything else is left out.
export const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

// Claude Code's own short names, which always mean the newest version.
const CLAUDE = [{ id: 'fable', name: 'Fable' }, { id: 'opus', name: 'Opus' }, { id: 'sonnet', name: 'Sonnet' }, { id: 'haiku', name: 'Haiku' }];
const claude = id => CLAUDE.find(m => m.id === id);
const pickers = { 'claude-code': () => ({ light: claude('haiku'), normal: claude('opus'), hard: claude('fable') }), codex: codexLevels, antigravity: antigravityLevels };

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
    // → { id, name }, or null: then that AI starts with the model the user normally has there.
    pick: (tool, level) => pickers[tool]?.(lists.get(tool) ?? [])[level] ?? null,
    name: (tool, id) => id ? (lists.get(tool) ?? []).find(m => m.id === id)?.name ?? id : null,
    // One the user asked for by name, like "sonnet" or "gpt-6.2-sol". Only in the given AI, or in any.
    find(text, tool = null) {
      const t = text.trim().toLowerCase(), words = s => s.toLowerCase().split(/[^a-z0-9.]+/);
      for (const how of [m => m.id.toLowerCase() === t || m.name.toLowerCase() === t, m => words(m.id).includes(t) || words(m.name).includes(t)])
        for (const [of, list] of lists) { const m = (!tool || tool === of) && list.find(how); if (m) return { tool: of, ...m }; }
      return null;
    },
    all: tool => (lists.get(tool) ?? []).map(m => m.name),
  };
}
