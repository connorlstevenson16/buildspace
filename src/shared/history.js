import { providerName, sessionStatus } from './session-labels.js';

export function historyRows(projects, past) {
  const rows = new Map();
  const names = new Map(projects.map(p => [p.id, p.name]));
  function add(s, projectId, current) {
    if (!names.has(projectId)) return;
    const name = s.name || 'Session ' + s.key.replace(/^(codex|antigravity)-/, '').slice(0, 8);
    rows.set(s.key, {
      key: s.key, name, projectId, project: names.get(projectId), worktree: s.worktree,
      tool: s.tool, provider: providerName(s.tool), time: s.activeAt || s.startedAt || 0,
      status: current ? sessionStatus(s) : 'History', current, resumable: !current && !!s.resumable,
    });
  }
  for (const s of past) add(s, s.projectId, false);
  for (const p of projects) for (const s of p.sessions) add(s, p.id, true);
  return [...rows.values()].sort((a, b) => b.time - a.time || a.name.localeCompare(b.name));
}

export function filterHistory(rows, query, projectId, tool) {
  const terms = query.toLowerCase().trim().split(/\s+/);
  return rows.filter(r => {
    if ((projectId && String(r.projectId) !== projectId) || (tool && r.tool !== tool)) return false;
    const text = [r.name, r.key, r.project, r.worktree, r.provider, r.status].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  });
}
