// Parses `claude agents --json --all` output into normalised sessions (see ../adapter.js).
// Field names verified in SPIKE.md. Tolerant: unknown fields are ignored, bad entries skipped.

const STATES = new Set(['working', 'blocked', 'done', 'failed', 'stopped']);
const ACTIVITIES = new Set(['busy', 'idle', 'waiting']);

export function parseAgentsJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  // A background chat that was stopped and then continued in a terminal is listed twice under one id.
  const byKey = new Map();
  for (const s of data.map(normalizeSession).filter(Boolean)) if (!byKey.has(s.key) || (s.pid && !byKey.get(s.key).pid)) byKey.set(s.key, s);
  return [...byKey.values()];
}

export function normalizeSession(raw) {
  if (!raw || typeof raw !== 'object') return null;
  // Ids end up in file names and on command lines (`claude attach <id>`), so only plain ones are
  // accepted: no path separators, no leading dash, nothing a shell could read as syntax.
  if ((raw.sessionId != null && !safeId(raw.sessionId)) || (raw.id != null && !safeId(raw.id))) return null;
  const key = safeId(raw.sessionId) ?? safeId(raw.id);
  if (!key || !str(raw.cwd)) return null;
  return {
    key,
    shortId: safeId(raw.id),
    name: str(raw.name),
    kind: raw.kind === 'background' ? 'background' : 'interactive',
    cwd: raw.cwd,
    startedAt: Number.isFinite(raw.startedAt) ? raw.startedAt : null,
    pid: Number.isInteger(raw.pid) && raw.pid > 0 ? raw.pid : null,
    state: STATES.has(raw.state) ? raw.state : null,
    activity: ACTIVITIES.has(raw.status) ? raw.status : null,
    waitingFor: str(raw.waitingFor),
  };
}

export function safeId(v) {
  return typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(v) ? v : null;
}

function str(v) {
  return typeof v === 'string' && v.length > 0 ? v : null;
}
