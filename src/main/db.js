// Local SQLite store (Node's built-in node:sqlite, so nothing to compile).
import { crewStore } from './crew-store.js';
import { orchestration, observeSessions } from './orchestration.js';
import { migrateOrchestration } from './orchestration-schema.js';
import { DatabaseSync } from 'node:sqlite';

const PALETTE = ['#7c9cff', '#5fd4c4', '#f48fb1', '#ffb86b', '#b39dff', '#8bd17c', '#ff8a80', '#64c8ff'];

function legacySchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE COLLATE NOCASE,
      color TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY,
      project_path TEXT NOT NULL COLLATE NOCASE,
      name TEXT NOT NULL COLLATE NOCASE,
      root TEXT NOT NULL UNIQUE,
      branch TEXT NOT NULL,
      base TEXT NOT NULL,
      UNIQUE(project_path, name)
    );
    CREATE TABLE IF NOT EXISTS session_meta (
      session_key TEXT PRIMARY KEY,
      reviewed INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS session_history (
      session_key TEXT PRIMARY KEY,
      project_path TEXT NOT NULL COLLATE NOCASE,
      tool TEXT NOT NULL,
      title TEXT,
      workspace TEXT,
      activity INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS history_project ON session_history(project_path, activity DESC);
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  // Added later: a name you gave the agent in BuildSpace (its worktree and branch keep their own).
  const metaCols = db.prepare('PRAGMA table_info(session_meta)').all().map((c) => c.name);
  if (!metaCols.includes('display_name')) db.exec('ALTER TABLE session_meta ADD COLUMN display_name TEXT');
}

export function openDb(file) {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    migrateOrchestration(db, legacySchema);
  } catch (error) {
    db.close();
    throw error;
  }

  const q = {
    workspaces: db.prepare(`SELECT w.id, name, root, branch, base, ai, step, o.kind AS team FROM workspaces w
      LEFT JOIN orch_workspaces o ON o.id = w.id WHERE project_path = ? ORDER BY w.rowid`),
    saveWorkspace: db.prepare('INSERT INTO workspaces(id,project_path,name,root,branch,base,ai,step) VALUES (?,?,?,?,?,?,?,?)'),
    noteWorkspace: db.prepare('UPDATE workspaces SET step = ? WHERE id = ? AND project_path = ?'),
    forgetWorkspace: db.prepare('DELETE FROM workspaces WHERE id = ? AND project_path = ?'),
    listProjects: db.prepare('SELECT id, name, path, color FROM projects ORDER BY created_at'),
    addProject: db.prepare('INSERT INTO projects (name, path, color, created_at) VALUES (?, ?, ?, ?)'),
    projectByPath: db.prepare('SELECT id, name, path, color FROM projects WHERE path = ?'),
    removeProject: db.prepare('DELETE FROM projects WHERE id = ?'),
    remember: db.prepare(`INSERT OR REPLACE INTO session_history
      (session_key, project_path, tool, title, workspace, activity)
      SELECT ?, path, ?, ?, ?, ? FROM projects WHERE path = ?`),
    prune: db.prepare(`DELETE FROM session_history WHERE project_path = ? AND rowid IN
      (SELECT rowid FROM session_history WHERE project_path = ? ORDER BY activity DESC, rowid DESC LIMIT -1 OFFSET 250)`),
    history: db.prepare(`SELECT session_key AS key, tool, title AS name, workspace AS worktree, activity AS activeAt
      FROM session_history WHERE project_path = ? ORDER BY activity DESC`),
    clearHistory: db.prepare('DELETE FROM session_history WHERE project_path = (SELECT path FROM projects WHERE id = ?)'),
    getReviewed: db.prepare('SELECT reviewed, reviewed_completion FROM session_meta WHERE session_key = ?'),
    setReviewed: db.prepare(`INSERT INTO session_meta (session_key, reviewed, reviewed_completion, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(session_key) DO UPDATE SET reviewed = excluded.reviewed,
        reviewed_completion = excluded.reviewed_completion, updated_at = excluded.updated_at`),
    getDisplayName: db.prepare('SELECT display_name FROM session_meta WHERE session_key = ?'),
    setDisplayName: db.prepare(`INSERT INTO session_meta (session_key, display_name, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(session_key) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at`),
    getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
    putSetting: db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
  };

  return {
    observeSessions: projects => observeSessions(db, projects),
    crew: () => crewStore(db),
    orchestration: (projectId, monitor) => orchestration(db, projectId, monitor),
    listProjects: () => q.listProjects.all().map(r => ({ ...r, workspaces: q.workspaces.all(r.path).map(({ team, ai, step, ...w }) => ({ ...w, ...(team && { team }), ...(ai && { ai: true }), ...(step && { step: JSON.parse(step) }) })) })),
    saveWorkspace: (projectPath, w, step = null) => q.saveWorkspace.run(w.id, projectPath, w.name, w.root, w.branch, w.base, w.ai ? 1 : 0, step && JSON.stringify(step)),
    // What BuildSpace is in the middle of doing to a copy, or null. See mend.js.
    noteWorkspace: (projectPath, id, step) => q.noteWorkspace.run(step && JSON.stringify(step), id, projectPath),
    forgetWorkspace: (projectPath, id) => q.forgetWorkspace.run(id, projectPath),
    addProject(name, path) {
      const existing = q.projectByPath.get(path);
      if (existing) return { ...existing };
      const used = new Set(q.listProjects.all().map((p) => p.color));
      const color = PALETTE.find((c) => !used.has(c)) ?? PALETTE[used.size % PALETTE.length];
      q.addProject.run(name, path, color, Date.now());
      return { ...q.projectByPath.get(path) };
    },
    removeProject(id) {
      q.clearHistory.run(id);
      return q.removeProject.run(id);
    },
    // Never persist the fallback session name derived from a prompt.
    rememberSession(path, s, row) {
      q.remember.run(s.key, row.tool, s.name?.slice(0, 120) || s.shortId || null, row.worktree, row.activeAt, path);
      q.prune.run(path, path);
    },
    history: path => q.history.all(path),
    isReviewed(key, completion) {
      const row = q.getReviewed.get(key);
      if (!row?.reviewed) return false;
      if (!completion) return true;
      // Older versions only stored a flag. Keep it for the first known reply.
      if (row.reviewed_completion == null) this.setReviewed(key, true, completion);
      else if (row.reviewed_completion !== String(completion)) {
        this.setReviewed(key, false);
        return false;
      }
      return true;
    },
    setReviewed: (key, reviewed, completion) => q.setReviewed.run(key, reviewed ? 1 : 0, reviewed && completion ? String(completion) : null, Date.now()),
    displayName: (key) => q.getDisplayName.get(key)?.display_name ?? null,
    setDisplayName: (key, name) => q.setDisplayName.run(key, name ?? null, Date.now()),
    // Raw key/value storage (values are JSON). User-facing settings are validated in settings.js.
    getSetting(key, fallback = null) {
      const row = q.getSetting.get(key);
      if (!row) return fallback;
      try {
        return JSON.parse(row.value);
      } catch {
        return fallback;
      }
    },
    putSetting: (key, value) => q.putSetting.run(key, JSON.stringify(value)),
    close: () => db.close(),
  };
}
