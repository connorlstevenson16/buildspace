import { sessionCapabilities } from './session-capabilities.js';
// Polls the adapter, matches sessions to projects, derives app states,
// and hands a complete snapshot to the window whenever anything visible changes.
import { workspaceFor, matchProject, deriveState, summarizeCounts, worktreeName } from './state.js';

// changedFiles(session, project, rememberedWorktree) → Promise<number|null>: how many files a
// finished agent changed. Only called when an agent becomes done/stopped, then cached until its
// state changes, so git isn't run on every poll.
export function createMonitor({ adapter, db, changedFiles = null, chats = null, intervalMs = 2000, onSnapshot, onSessions = null, onPoll = null, isOpen = () => false, ignore = null, log = () => {} }) {
  const mem = new Map(); // session key -> per-session memory (completion, worktree, file count)
  let lastJson = '';
  let timer = null;
  let stopped = false;
  let lastError = null;
  let latestSessions = [];
  let missingLogged = false;

  // A slow poll must never overwrite a later rename, review or poll.
  let pending = Promise.resolve();
  function enqueue(job) {
    const result = pending.then(() => stopped ? undefined : job());
    pending = result.catch(() => {});
    return result;
  }

  async function tick() {
    try {
      const result = adapter.pollProviders
        ? await adapter.pollProviders()
        : { sessions: await adapter.list(), errors: [] };
      latestSessions = result.sessions;
      lastError = result.errors.join(' ') || null;
      await onSessions?.(latestSessions);
      if (ignore) latestSessions = latestSessions.filter((s) => !ignore(s));
    } catch (err) {
      if (/ENOENT|not recognized/i.test(String(err?.message))) {
        if (!missingLogged) log('Optional session provider not found');
        missingLogged = true;
        latestSessions = [];
        lastError = null;
      } else {
        lastError = `Could not read sessions: ${err?.message ?? err}`;
        log(lastError);
      }
    }
    if (!stopped) await publish(true);
  }

  async function publish(polled = false) {
    const projects = db.listProjects();
    for (const m of mem.values()) {
      if (m.historyProject && !projects.some(p => p.id === m.historyProject)) m.historyStamp = null;
    }
    const byProject = new Map(projects.map((p) => [p.id, []]));

    for (const s of latestSessions) {
      const project = matchProject(s.cwd, projects);
      if (!project) continue;
      const m = mem.get(s.key) ?? {};
      mem.set(s.key, m);

      // A session that leaves "done" (you replied, it's working again) needs a fresh review later.
      if ((s.state === 'working' || s.state === 'blocked' || s.activity === 'busy' || s.activity === 'waiting') && db.isReviewed(s.key)) db.setReviewed(s.key, false);
      if (worktreeName(s.cwd)) m.worktree = s.cwd; // remembered: a stopped session reports the repo root instead

      const workspace = workspaceFor(s.cwd, project);
      const capabilities = sessionCapabilities(s, workspace);
      let transcript = null;
      let subagents = [];
      try {
        transcript = await adapter.readTranscript(s);
      } catch (err) {
        log(`transcript read failed for ${s.key}: ${err?.message ?? err}`);
      }

      // A whole turn can fit between polls. Keep the last known completion
      // across transient read failures, and never treat a rename as a reply.
      // Claude Code never says "done" for a session in a terminal, only that it is idle again.
      const problem = transcript?.error && !['working', 'blocked', 'stopped'].includes(s.state) && !['busy', 'waiting'].includes(s.activity) ? transcript.error : null;
      const completion = problem ? null : s.state === 'done' ? s.turnId ?? transcript?.lastTextAt ?? m.completion ?? null :
        !s.state && s.activity === 'idle' ? transcript?.repliedAt ?? null : null;
      if (completion && m.completion && completion !== m.completion) {
        db.setReviewed(s.key, false);
        m.filesFor = m.filesPending = m.files = null;
      }
      m.completion = completion;
      const recorded = Date.parse(transcript?.lastActivityAt ?? transcript?.lastTextAt) || 0;
      const activeAt = Math.max(s.activeAt || 0, recorded, s.startedAt || 0);
      // Closing a file can advance its modification time without a new message.
      const closed = chats?.has(s.key, { running: s.pid != null || s.state === 'working', activeAt: recorded || activeAt }) === true;
      const { appState, reason: usual } = closed ? { appState: 'stopped', reason: 'Closed' }
        : deriveState(problem ? { ...s, state: 'failed' } : s, { reviewed: db.isReviewed(s.key, completion) });
      const reason = (!closed && problem?.text) || usual;

      if (capabilities.helpers) {
        try {
          subagents = await adapter.listSubagents(s);
        } catch (err) {
          log(`helper read failed for ${s.key}: ${err?.message ?? err}`);
        }
      }
      const files = fileCount(s, project, m, capabilities);
      const ownName = s.name?.trim() || workspace?.name || worktreeName(s.cwd) || clip(transcript?.prompt, 40) || 'Untitled chat';
      // A provider may create the file before the user sends anything.
      // Keep it in history and available for tab matching, without an idle dot.
      const metadataOnly = capabilities.resume && appState === 'idle' && !s.state && !s.pid && !s.waitingFor &&
        !transcript?.prompt && !transcript?.lastText && !transcript?.steps?.length && !isOpen(s.key);

      const row = {
        key: s.key,
        capabilities,
        shortId: s.shortId,
        kind: s.kind,
        tool: s.tool ?? 'claude-code', // which CLI it belongs to
        name: db.displayName(s.key) ?? ownName,
        ownName, // its name in Claude Code, shown when you rename it
        workspaceId: workspace?.id ?? null,
        worktree: workspace?.name ?? worktreeName(s.cwd) ?? worktreeName(m.worktree),
        startedAt: s.startedAt,
        activeAt,
        appState,
        metadataOnly,
        closed,
        rawState: problem ? 'failed' : s.state,
        turnId: s.turnId ?? null,
        completion,
        problem: problem && { ...problem, id: String(s.turnId ?? transcript.lastActivityAt ?? '') }, // it stopped before finishing
        interrupted: s.interrupted === true,
        waitingFor: s.waitingFor,
        autoReview: s.autoReview === true, // its AI program answers permission questions by itself (Codex)
        reviewedAt: s.reviewedAt ?? null,
        alive: s.pid != null, // its process is still running (even if idle or finished)
        changedFiles: files, // number for finished/stopped agents once known, else null
        reviewed: s.state === 'done' && appState === 'done',
        reason,
        summary: reason, // the one-line status shown under the agent's name
        prompt: transcript?.prompt ?? null,
        steps: transcript?.steps ?? [],
        lastText: transcript?.lastText ?? null,
        lastTextAt: transcript?.lastTextAt ?? null,
        subagents,
      };
      byProject.get(project.id).push(row);
      const stamp = JSON.stringify([project.id, project.path, row.activeAt, row.worktree, s.name, s.shortId]);
      if (stamp !== m.historyStamp) {
        try {
          db.rememberSession?.(project.path, s, row);
          m.historyProject = project.id;
          m.historyStamp = stamp;
        } catch (err) {
          log('Could not save session history: ' + err.message);
        }
      }
    }

    const snapshot = {
      error: lastError,
      projects: projects.map((p) => {
        const sessions = byProject.get(p.id).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
        const { counts, line } = summarizeCounts(sessions);
        return { ...p, sessions, counts, countLine: line };
      }),
    };
    try {
      db.observeSessions?.(snapshot.projects);
    } catch (error) {
      log('Could not record agent activity: ' + error.message);
    }
    const json = JSON.stringify(snapshot);
    const changed = json !== lastJson;
    lastJson = json;
    if (polled) onPoll?.(snapshot);
    if (changed) onSnapshot(snapshot);
  }

  function fileCount(s, project, m, capabilities) {
    if (!capabilities.inspectChanges || !changedFiles) {
      m.filesFor = null; // working again: recount next time it finishes
      m.filesPending = null;
      m.files = null;
      return null;
    }
    if (m.filesFor === s.state) return m.files ?? null;
    if (!m.filesPending) {
      const request = {};
      m.filesPending = request;
      changedFiles(s, project, m.worktree)
        .catch(() => null)
        .then((n) => {
          if (m.filesPending !== request) return;
          m.files = Number.isFinite(n) ? n : null;
          m.filesFor = s.state;
          m.filesPending = null;
          enqueue(publish).catch((e) => log(String(e)));
        });
    }
    return m.files ?? null;
  }

  async function loop() {
    if (stopped) return;
    try {
      await enqueue(tick);
    } catch (err) {
      if (!stopped) throw err; // the app closed its database while this was still looking
    }
    if (!stopped) timer = setTimeout(loop, intervalMs);
  }

  return {
    start: () => loop(),
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
    refresh: () => enqueue(publish), // e.g. after adding a project or marking reviewed
    poll: () => enqueue(tick), // re-read sessions now (e.g. right after starting one)
    current: () => (lastJson ? JSON.parse(lastJson) : null),
    // The raw session for a key, only if it belongs to one of your projects.
    findSession(key) {
      const s = latestSessions.find((x) => x.key === key);
      if (!s) return null;
      const project = matchProject(s.cwd, db.listProjects());
      return project ? { session: s, capabilities: sessionCapabilities(s, workspaceFor(s.cwd, project)), project, rememberedWorktree: mem.get(key)?.worktree ?? null } : null;
    },
  };
}

function clip(s, n) {
  if (!s) return null;
  s = s.replace(/\s+/g, ' ');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
