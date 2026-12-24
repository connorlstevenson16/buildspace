import { trackTool, endTurn } from './activity.js';
// Reads a Codex CLI session file ("rollout", JSONL under ~/.codex/sessions) into the little the app
// needs: which folder it's in, and whether its current turn is running, finished or failed.
// The format is not a documented API (see SPIKE.md "Codex CLI"), so everything is defensive: unknown line
// types and malformed lines are skipped, nothing throws. Lines are fed one at a time so a growing
// file only has its new part read.

const MAX_TEXT = 4000;

export function newRollout() {
  return {
    id: null,
    cwd: null,
    startedAt: null, // ms
    subThread: false, // a helper thread spawned by another session, not one you started
    turnOpen: false,
    turns: 0,
    turnId: null,
    interrupted: false,
    hooks: null,
    steps: [],
    error: null, // message of the last turn, if it failed
    prompt: null, // your first message
    lastText: null, // Codex's closing message of the last finished turn
    lastTextAt: null,
    lastActivityAt: null, // ISO string of the newest line
    autoReview: false, // Codex's own reviewer answers its permission questions, not the user
    reviewedAt: null, // ms, when that reviewer last answered one
  };
}

export function feedLine(r, line) {
  if (!line || !line.trim()) return r;
  let e;
  try {
    e = JSON.parse(line);
  } catch {
    return r;
  }
  if (!e || typeof e !== 'object') return r;
  const p = e.payload && typeof e.payload === 'object' ? e.payload : {};
  const at = typeof e.timestamp === 'string' ? e.timestamp : null;
  if (at) r.lastActivityAt = at;

  if (e.type === 'session_meta') {
    if (!r.id) {
      r.id = safeId(p.id) ?? safeId(p.session_id);
      r.cwd = str(p.cwd);
      const t = Date.parse(p.timestamp ?? at ?? '');
      r.startedAt = Number.isFinite(t) ? t : null;
      // Threads you start have thread_source "user". Anything else that says so is a helper.
      r.subThread = (typeof p.thread_source === 'string' && p.thread_source !== 'user') || (p.source != null && typeof p.source === 'object');
    }
  } else if (e.type === 'turn_context') {
    reviewer(r, p);
  } else if (e.type === 'event_msg') {
    if (p.type === 'thread_settings_applied') {
      reviewer(r, p.thread_settings);
    } else if (p.type === 'raw_response_completed') {
      const t = Date.parse(at ?? '');
      if (p.guardian && typeof p.guardian === 'object' && p.guardian.incomplete_error !== true && Number.isFinite(t)) r.reviewedAt = t;
    } else if (p.type === 'task_started') {
      r.turnOpen = true;
      r.turnId = safeId(p.turn_id);
      r.interrupted = false;
      r.hooks = null;
      r.steps = [];
      r.lastText = null;
      r.lastTextAt = null;
      r.turns++;
      r.error = null;
    } else if (p.type === 'task_complete') {
      if (r.turnId && p.turn_id && r.turnId !== p.turn_id) return r;
      endTurn(r);
      r.error = p.error ? clip(str(p.error.message) ?? 'It stopped with an error.') : null;
      r.limit = p.error?.codex_error_info === 'usage_limit_exceeded';
      const said = str(p.last_agent_message);
      if (said) {
        r.lastText = clip(said.trim());
        r.lastTextAt = at;
      }
    } else if (p.type === 'turn_aborted') {
      // An interrupt is not a completed task.
      if (r.turnId && p.turn_id && r.turnId !== p.turn_id) return r;
      endTurn(r);
      r.interrupted = true;
      r.error = null;
    }
  } else if (e.type === 'response_item' && p.type === 'message' && p.role === 'user' && !r.prompt) {
    // Codex also files its own context notes under the "user" role; yours are marked user.text.
    const kinds = p.internal_chat_message_metadata_passthrough?.content_item_kinds;
    const text = Array.isArray(p.content) ? p.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('').trim() : '';
    const yours = Array.isArray(kinds) ? kinds.includes('user.text') : text && !text.startsWith('<');
    if (yours && text) r.prompt = clip(text);
  } else if (e.type === 'response_item') {
    trackTool(r, p, at);
  }
  return r;
}

function reviewer(r, settings) {
  if (typeof settings?.approvals_reviewer === 'string') r.autoReview = settings.approvals_reviewer === 'auto_review';
}

export function parseRollout(text) {
  const r = newRollout();
  for (const line of String(text ?? '').split('\n')) feedLine(r, line);
  return r;
}

// → a normalised Session (see ../adapter.js), or null if the file isn't a usable session.
// A running daemon alone cannot prove a specific quiet turn is still active.
export function toSession(r, { name = null, idleForMs = 0, staleMs = 10 * 60 * 1000, codexRunning = null, now = Date.now() } = {}) {
  if (!r?.id || !r.cwd || r.subThread) return null;
  let state = null;
  let activity = 'idle';
  let waitingFor = null;
  const interrupted = r.interrupted || r.hooks?.interrupted === true;
  if (interrupted) {
    state = 'stopped';
    activity = null;
  } else if (r.turnOpen) {
    const quiet = idleForMs > staleMs;
    if (quiet && codexRunning === false) {
      state = 'stopped';
      activity = null;
    } else if (r.hooks?.permission || r.steps.some(step => step.question && step.pending)) {
      state = 'blocked';
      activity = 'waiting';
      waitingFor = r.hooks?.permission ? 'permission prompt' : 'your answer';
    } else if (quiet) {
      activity = null;
    } else {
      state = 'working';
      activity = 'busy';
    }
  } else if (r.turns > 0) {
    state = r.error ? 'failed' : 'done';
  }
  return {
    key: `codex-${r.id}`,
    tool: 'codex',
    shortId: null, // nothing in the app stops, merges or types into a Codex session
    resumeId: r.id, // `codex resume <id>` reopens it in a terminal you see
    name: str(name),
    kind: 'interactive',
    cwd: r.cwd,
    startedAt: r.startedAt,
    turnId: r.turnId,
    activeAt: now - idleForMs, // when its file last changed

    pid: null,
    state,
    activity,
    waitingFor,
    interrupted,
    turnOpen: r.turnOpen && state !== 'stopped',
    hookEvents: Boolean(r.hooks),
    autoReview: r.autoReview,
    reviewedAt: r.reviewedAt,
  };
}

export function toTranscript(r) {
  return {
    prompt: r.prompt,
    steps: r.steps.map(({ at, text, pending, failed }) => ({ at, text, pending: pending && !r.hooks?.interrupted, failed })),
    error: r.error ? { text: r.error, limit: !!r.limit } : null,
    lastText: r.error ? `It stopped with an error: ${r.error}` : r.lastText,
    lastTextAt: r.lastTextAt,
    lastActivityAt: r.lastActivityAt,
  };
}

// {"id","thread_name","updated_at"} per line; later lines win. → Map<id, name>
export function parseSessionIndex(text) {
  const names = new Map();
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      const id = safeId(e?.id);
      const name = str(e?.thread_name);
      if (id && name) names.set(id, name.replace(/\s+/g, ' ').trim().slice(0, 80));
    } catch {
      // skip
    }
  }
  return names;
}

function safeId(v) {
  return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(v) ? v : null;
}
function str(v) {
  return typeof v === 'string' && v.length > 0 ? v : null;
}
function clip(s) {
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT - 1) + '…' : s;
}
