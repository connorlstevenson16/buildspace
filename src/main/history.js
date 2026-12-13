import { matchProject, workspaceFor, worktreeName } from './state.js';

// Historical records never enter the session monitor. A saved label alone
// cannot authorize an operation or establish that a CLI is running.
export function pastSessions(db, older) {
  const projects = db.listProjects();
  const rows = new Map();
  for (const p of projects) {
    for (const s of db.history(p.path)) {
      rows.set(s.key, { ...s, projectId: p.id, name: db.displayName(s.key) || s.name });
    }
  }
  for (const s of older) {
    const p = matchProject(s.cwd, projects);
    if (!p) continue;
    const previous = rows.get(s.key);
    rows.set(s.key, {
      key: s.key, tool: s.tool, activeAt: s.activeAt, projectId: p.id,
      worktree: workspaceFor(s.cwd, p)?.name ?? worktreeName(s.cwd),
      name: db.displayName(s.key) || s.name || previous?.name, resumable: true,
    });
  }
  return [...rows.values()];
}
