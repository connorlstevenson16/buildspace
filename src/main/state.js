// Tool-agnostic rules: which project a session belongs to, and what colour/state the app shows.
import path from 'node:path';
import { caseInsensitiveFs } from './platform.js';
import { attentionLine } from '../shared/session-labels.js';

const caseInsensitive = caseInsensitiveFs();

function norm(p) {
  let r = path.resolve(p).replace(/[\\/]+$/, '');
  return caseInsensitive ? r.toLowerCase() : r;
}

export function workspaceFor(cwd, project) {
  if (!cwd) return null;
  const c = norm(cwd);
  return project.workspaces?.find(w => c === norm(w.root) || c.startsWith(norm(w.root) + path.sep)) ?? null;
}

// Match the main folder, a registered workspace or a legacy Claude worktree.
export function matchProject(cwd, projects) {
  if (!cwd) return null;
  const c = norm(cwd);
  let best = null;
  for (const p of projects) {
    const root = norm(p.path);
    const wt = norm(path.join(p.path, '.claude', 'worktrees')) + path.sep;
    const hit = workspaceFor(cwd, p) || c === root || c.startsWith(caseInsensitive ? wt.toLowerCase() : wt);
    if (hit && (!best || root.length > norm(best.path).length)) best = p;
  }
  return best;
}

export function worktreeName(cwd) {
  const m = /[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/i.exec(cwd ?? '');
  return m ? m[1] : null;
}

// App states: 'working' | 'needs-you' | 'idle' | 'done' | 'failed' | 'stopped' | 'unknown'
// Returns { appState, reason } where reason is a short raw-status fallback text.
export function deriveState(s, { reviewed = false } = {}) {
  if (s.state === 'failed') return { appState: 'failed', reason: 'Failed' };
  if (s.state === 'stopped') return { appState: 'stopped', reason: s.interrupted ? 'Interrupted' : 'Stopped' };
  if (s.state === 'blocked' || s.activity === 'waiting') {
    return { appState: 'needs-you', reason: s.waitingFor ? `Waiting: ${s.waitingFor}` : 'Waiting for you' };
  }
  if (s.state === 'done') {
    return reviewed
      ? { appState: 'done', reason: 'Finished' }
      : { appState: 'needs-you', reason: 'Finished — ready for your review' };
  }
  // state 'working' (background) or no state at all (interactive session)
  if (s.activity === 'idle') return { appState: 'idle', reason: 'Idle' };
  if (s.state !== 'working' && s.activity !== 'busy') return { appState: 'unknown', reason: 'Status unknown' };
  return { appState: 'working', reason: 'Working' };
}

export function summarizeCounts(sessions) {
  const rows = sessions.filter(s => !s.metadataOnly && !s.closed).map(s => typeof s === 'string' ? { appState: s } : s);
  const c = { working: 0, 'needs-you': 0, idle: 0, done: 0, failed: 0, stopped: 0, unknown: 0 };
  for (const { appState } of rows) if (appState in c) c[appState]++;
  const parts = [];
  if (c.working) parts.push(`${c.working} working`);
  if (c['needs-you']) parts.push(attentionLine(rows));
  if (c.failed) parts.push(`${c.failed} failed`);
  if (c.idle) parts.push(`${c.idle} idle`);
  if (c.unknown) parts.push(c.unknown + ' unknown');
  if (c.done) parts.push(`${c.done} done`);
  return { counts: c, line: parts.length ? parts.join(', ') : 'No sessions' };
}

// A name you typed for an agent: one line, no control characters, at most 60 characters.
// Empty → null, which means "go back to its own name".
export const MAX_DISPLAY_NAME = 60;
export function cleanDisplayName(name) {
  if (typeof name !== 'string') return null;
  const s = name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, MAX_DISPLAY_NAME).trim() : null;
}
