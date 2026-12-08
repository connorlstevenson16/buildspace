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

  async function inspect(session, project, wt) {
    if (!wt) return { ok: false, error: 'Couldn’t find this agent’s worktree. It may already have been cleaned up.' };
    try {
      return { ok: true, worktree: wt, ...(await git.worktreeReport(project.path, wt)) };
    } catch (err) {
      // Folder still there but git no longer treats it as a worktree: only offer to remove leftovers.
      if (err.code === 'WORKTREE_GONE') return { ok: true, leftover: true, worktree: wt, committed: [], uncommitted: [] };
      return { ok: false, error: String(err?.message ?? err) };
    }
  }

  async function merge(session, project, wt) {
    if (!wt) return { ok: false, error: 'Couldn’t find this agent’s worktree.' };
    await stopQuietly(session);
    const res = await git.mergeWorktree(project.path, wt, { label: session.name ?? session.shortId ?? 'agent' });
    if (res.ok && !res.cleanupError) await forget(session);
    return res;
  }

  async function discard(session, project, wt) {
    if (!wt) return { ok: false, error: 'Couldn’t find this agent’s worktree.' };
    await stopQuietly(session);
    const res = await git.discardWorktree(project.path, wt);
    if (res.ok) await forget(session);
    return res;
  }

  return { inspect, merge, discard };
}
