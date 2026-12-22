// Reads an Antigravity CLI transcript JSONL file:
//   ~/.gemini/antigravity-cli/brain/<conversation-id>/.system_generated/logs/transcript.jsonl
// Defensive like parse-rollout.js: unknown line types and malformed lines are skipped,
// nothing throws. Lines are fed one at a time so a growing file only has new bytes read.
import { trackToolCalls, resolveToolResult, endTurn } from './activity.js';

const MAX_TEXT = 4000;

export function newTranscript(id = null) {
  return {
    id: safeId(id),
    startedAt: null, // ms
    turnOpen: false,
    turns: 0,
    interrupted: false,
    hooks: null,
    steps: [],
    helpers: [],
    seq: 1,
    error: null,
    prompt: null, // your first message
    lastText: null, // Antigravity's closing reply of the last finished turn
    lastTextAt: null,
    lastActivityAt: null, // ISO timestamp string
  };
}

export function extractUserPrompt(content) {
  if (typeof content !== 'string') return null;
  const req = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(content);
  const raw = req ? req[1] : content.replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*?<\/\1>/gi, '');
  const trimmed = raw.trim();
  return trimmed ? clip(trimmed) : null;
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

  const at = typeof e.created_at === 'string' ? e.created_at
    : typeof e.timestamp === 'string' ? e.timestamp : null;
  if (at) {
    r.lastActivityAt = at;
    const ms = Date.parse(at);
    if (Number.isFinite(ms) && r.startedAt == null) r.startedAt = ms;
  }

  const type = typeof e.type === 'string' ? e.type.toUpperCase() : '';
  const status = typeof e.status === 'string' ? e.status.toUpperCase() : '';

  if (status === 'CANCELLED' || status === 'CANCELED' || status === 'INTERRUPTED') {
    endTurn(r);
    r.interrupted = true;
    r.error = null;
    return r;
  }

  if (type === 'USER_INPUT') {
    r.turnOpen = true;
    r.interrupted = false;
    r.error = null;
    r.steps = [];
    r.lastText = null;
    r.lastTextAt = null;
    r.turns++;
    if (!r.prompt) {
      const text = extractUserPrompt(e.content);
      if (text) r.prompt = text;
    }
    return r;
  }

  // Something it left running has finished, or another agent wrote. That starts a turn by itself.
  if (type === 'SYSTEM_MESSAGE' && !r.turnOpen && typeof e.content === 'string' && /\[Message\][^\n]*\bsender=/.test(e.content)) {
    Object.assign(r, { turnOpen: true, interrupted: false, error: null, steps: [], lastText: null, lastTextAt: null });
    r.turns++;
    return r;
  }

  if (type === 'PLANNER_RESPONSE') {
    const toolCalls = Array.isArray(e.tool_calls) ? e.tool_calls : [];
    const text = str(e.content);
    if (toolCalls.length > 0) {
      r.turnOpen = true;
      r.interrupted = false;
      trackToolCalls(r, toolCalls, at);
    } else if (text) {
      r.lastText = clip(text.trim());
      r.lastTextAt = at;
      if (status === 'DONE' || !status) {
        endTurn(r);
        r.error = null;
      }
    } else if (status === 'ERROR' || status === 'FAILED') {
      endTurn(r);
      r.error = clip(str(e.error?.message ?? e.error) ?? 'It stopped with an error.');
    } else if (status === 'DONE') {
      endTurn(r);
      r.error = null;
    }
    return r;
  }

  if (type === 'GENERIC') {
    resolveToolResult(r, e);
    return r;
  }

  if (type === 'ERROR' || (type === 'SYSTEM_ERROR' && status !== 'DONE')) {
    endTurn(r);
    r.error = clip(str(e.error?.message ?? e.error ?? e.content) ?? 'It stopped with an error.');
  }
  return r;
}

export function parseTranscriptText(text, id = null) {
  const r = newTranscript(id);
  for (const line of String(text ?? '').split('\n')) feedLine(r, line);
  return r;
}

// → normalised Session (see ../adapter.js), or null if the conversation lacks an id or cwd.
export function toSession(r, {
  cwd = null,
  name = null,
  idleForMs = 0,
  staleMs = 10 * 60 * 1000,
  agyRunning = null,
  now = Date.now(),
} = {}) {
  if (!r?.id || !str(cwd)) return null;
  let state = null;
  let activity = 'idle';
  let waitingFor = null;

  const hook = r.hooks;
  const lastTranscriptMs = r.lastActivityAt ? Date.parse(r.lastActivityAt) : 0;
  const hookNewer = hook && hook.lastAt > (Number.isFinite(lastTranscriptMs) ? lastTranscriptMs : 0);
  const hookTurnOpen = hookNewer && (hook.lastEvent === 'PreInvocation' || hook.lastEvent === 'UserPromptSubmit' || hook.lastEvent === 'PreToolUse' || hook.lastEvent === 'PostToolUse' || hook.lastEvent === 'PermissionRequest');
  const hookStopped = hookNewer && (hook.lastEvent === 'Stop' || hook.lastEvent === 'PostInvocation');

  const interrupted = r.interrupted || hook?.interrupted === true;
  const turnOpen = (r.turnOpen || hookTurnOpen) && !hookStopped && !interrupted;
  const hasQuestion = r.steps.some((step) => step.question && step.pending);

  if (interrupted) {
    state = 'stopped';
    activity = null;
  } else if (turnOpen) {
    const quiet = idleForMs > staleMs;
    if (quiet && agyRunning === false) {
      state = 'stopped';
      activity = null;
    } else if (hook?.permission || hasQuestion) {
      state = 'blocked';
      activity = 'waiting';
      waitingFor = hook?.permission ? 'permission prompt' : 'your answer';
    } else if (quiet) {
      activity = null;
    } else {
      state = 'working';
      activity = 'busy';
    }
  } else if (r.turns > 0 || hookStopped) {
    state = r.error ? 'failed' : 'done';
  }

  return {
    key: `antigravity-${r.id}`,
    tool: 'antigravity',
    shortId: null, // watch-only: nothing stops, merges, or types into Antigravity
    resumeId: r.id, // `agy --resume <id>` reopens it in a terminal you see
    name: str(name),
    kind: 'interactive',
    cwd,
    startedAt: r.startedAt,
    activeAt: now - idleForMs,
    pid: null,
    state,
    activity,
    waitingFor,
    interrupted,
    turnOpen: turnOpen && state !== 'stopped',
    hookEvents: Boolean(hook),
  };
}

export function toTranscript(r) {
  return {
    prompt: r.prompt,
    steps: r.steps.map(({ at, text, pending, failed }) => ({
      at,
      text,
      pending: pending && !r.hooks?.interrupted,
      failed,
    })),
    // How it words a usage limit hasn't been seen yet, so go by what the message says.
    error: r.error ? { text: r.error, limit: /\b(quota|usage limit|rate limit|resource.?exhausted)/i.test(r.error) } : null,
    lastText: r.error ? `It stopped with an error: ${r.error}` : r.lastText,
    lastTextAt: r.lastTextAt,
    lastActivityAt: r.lastActivityAt,
  };
}

export function safeId(v) {
  return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(v) ? v : null;
}

function str(v) {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function clip(s) {
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT - 1) + '…' : s;
}
