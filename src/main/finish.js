// "Finish" a completed agent: review what it changed, then merge it into your branch or discard it.
// Order matters: stop the session first so nothing writes while we work, do the git part,
// and only then ask Claude Code to forget the session (its conversation is kept either way).
import { existsSync } from 'node:fs';
import path from 'node:path';
import * as git from './git.js';
import { worktreeName } from './state.js';

// Where a session's worktree is. While running, Claude Code reports the worktree as its cwd;
// once stopped it reports the project root, so fall back to what we remembered or to its name.
export function resolveWorktree(session, project, remembered) {
  if (worktreeName(session.cwd)) return session.cwd;
  if (remembered && existsSync(remembered)) return remembered;
  for (const n of [session.name, session.shortId].filter(Boolean)) {
    const p = path.join(project.path, '.claude', 'worktrees', n);
    if (existsSync(p)) return p;
  }
  return null;
}

// Another agent that is still running inside this folder (two agents can end up sharing one: a
// stopped agent is matched to its folder by name, and a later agent may have been started there).
// Deleting the folder would pull it out from under that agent, and Windows refuses anyway.
export function otherAgentIn(sessions, session, wt) {
  if (!wt) return null;
  const inside = (p) => {
    if (typeof p !== 'string' || !p) return false;
    const rel = path.relative(path.resolve(wt), path.resolve(p));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  // A provider can report live work without exposing a local process id.
  const live = (s) => s.ownsWorkspace || s.pid != null || s.turnOpen || s.state === 'working' || s.state === 'blocked' || s.activity === 'waiting';
  return (sessions ?? []).find((s) => s.key !== session.key && live(s) && inside(s.cwd)) ?? null;
}
const label = (s) => s.name ?? s.shortId ?? 'another agent';

export function createFinisher({ adapter, log = () => {} }) {
  // Stop the agent and wait (up to ~10 s) until its process has really exited, so it isn't
  // holding files in its folder open when we try to remove it.
  async function stopQuietly(session) {
    try {
      await adapter.stop(session);
    } catch (err) {
      log(`stop before finish: ${err?.message ?? err}`);
    }
    for (let i = 0; i < 20; i++) {
      const now = (await adapter.list().catch(() => [])).find((s) => s.key === session.key);
      if (!now || now.pid == null) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    log(`agent ${session.shortId} still running after stop; continuing`);
  }
  async function forget(session) {
    try {
      const r = await adapter.remove(session);
      if (!r.removed) log(`claude rm kept the session: ${r.message}`);
    } catch (err) {
      log(`claude rm: ${err?.message ?? err}`);
    }
  }

  // Throws if the agent list can't be read: better to refuse than to delete under a running agent.
  async function sharedWith(session, wt) {
    return otherAgentIn(await adapter.list(), session, wt);
  }
  const sharedError = (other) => `Another agent, “${label(other)}”, is still running in this folder, so it’s left alone. Stop or finish that one first.`;

  async function inspect(session, project, wt, review = false) {
    if (!wt) return { ok: false, error: 'Couldn’t find this agent’s worktree. It may already have been cleaned up.' };
    try {
      const other = await sharedWith(session, wt);
      if (other) return { ok: true, shared: label(other), worktree: wt, committed: [], uncommitted: [] };
      const report = await git.worktreeReport(project.path, wt);
      const version = review ? (await git.agentReview(wt, report)).version : null;
      return { ok: true, worktree: wt, ...report, version };
    } catch (err) {
      // Folder still there but git no longer treats it as a worktree: only offer to remove leftovers.
      if (err.code === 'WORKTREE_GONE') return { ok: true, leftover: true, worktree: wt, committed: [], uncommitted: [] };
      return { ok: false, error: String(err?.message ?? err) };
    }
  }

  async function merge(session, project, wt, version) {
    if (!wt) return { ok: false, error: 'Couldn’t find this agent’s worktree.' };
    const other = await sharedWith(session, wt);
    if (other) return { ok: false, error: sharedError(other) };
    if (!version) throw new Error('Review this work first.');
    await stopQuietly(session);
    const res = await git.mergeWorktree(project.path, wt, { version, label: session.name ?? session.shortId ?? 'agent' });
    if (res.ok && !res.cleanupError) await forget(session);
    return res;
  }

  async function discard(session, project, wt) {
    if (!wt) return { ok: false, error: 'Couldn’t find this agent’s worktree.' };
    const other = await sharedWith(session, wt);
    if (other) return { ok: false, error: sharedError(other) };
    await stopQuietly(session);
    const res = await git.discardWorktree(project.path, wt);
    if (res.ok) await forget(session);
    return res;
  }

  // Take the agent off the list and touch nothing on disk (its folder belongs to a running agent).
  async function forgetOnly(session) {
    await stopQuietly(session);
    const r = await adapter.remove(session);
    return r.removed ? { ok: true } : { ok: false, error: `Claude Code kept it on the list: ${String(r.message ?? '').trim().slice(0, 300) || 'no reason given'}` };
  }

  return { inspect, merge, discard, forgetOnly };
}
