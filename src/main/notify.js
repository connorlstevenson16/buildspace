import { sessionLine } from '../shared/session-labels.js';
// Decides which desktop alerts to raise by comparing session states between snapshots.
// Pure function so it can be tested; main.js turns the results into Electron notifications.

// prev / next: Map<sessionKey, { appState, rawState, name, summary, projectName }>
// The very first time a session is seen it only sets a baseline, so opening the app never
// floods you with alerts about things that were already true.
export function transitions(prev, next) {
  const events = [];
  for (const [key, cur] of next) {
    const old = prev.get(key);
    if (!old) continue;
    const newReply = cur.completion && old.completion && cur.completion !== old.completion;
    if (cur.closed) continue;
    if (cur.rawState === 'done' && (old.rawState !== 'done' || newReply)) {
      events.push({ key, kind: 'finished', ...cur });
    } else if (cur.appState === 'failed' && old.appState !== 'failed') {
      events.push({ key, kind: 'failed', ...cur });
    } else if (waiting(cur) && !sameWait(old, cur)) {
      events.push({ key, kind: 'needs-you', ...cur });
    }
  }
  return events;
}

const waiting = s => s?.appState === 'needs-you' && s.rawState !== 'done';
export function sameWait(a, b) {
  return waiting(a) && waiting(b) && a.waitingFor === b.waitingFor && a.turnId === b.turnId;
}

export function sessionStates(snapshot) {
  const m = new Map();
  for (const p of snapshot?.projects ?? []) {
    for (const s of p.sessions) {
      m.set(s.key, { appState: s.appState, rawState: s.rawState, closed: s.closed, waitingFor: s.waitingFor, turnId: s.turnId,
        completion: s.completion, name: s.name, summary: s.tool ? sessionLine(s) : s.summary, projectName: p.name });
    }
  }
  return m;
}

// While a team works by itself, most turns that end are nobody's business but the orchestrator's.
// `role`: { lead, busy, told } for a team's session. A permission question always counts as important.
export function teamWants(ev, role, settings) {
  const how = settings['alerts.team'];
  if (role?.told && ev.kind === 'finished') return false; // this very answer was announced as news already
  if (!role?.busy || how === 'all') return true;
  if (how === 'quiet' || ev.kind === 'finished') return false;
  return ev.kind === 'needs-you' || role.lead || how === 'important';
}

// Should this alert show, given your settings and whether the app window is in front?
const KIND_SETTING = { 'needs-you': 'alerts.needsYou', finished: 'alerts.finished', failed: 'alerts.failed' };
export function shouldAlert(ev, settings, windowFocused) {
  const when = settings['alerts.when'];
  if (when === 'off') return false;
  if (when === 'background' && windowFocused) return false;
  return settings[KIND_SETTING[ev.kind]] !== false;
}

// Something that needs you came up while you were in the app, so no desktop alert showed. If it still
// waits a little after you went somewhere else, you get that alert then. Once.
const AWAY_MS = 20_000;
export function createMissed({ now = Date.now, away = AWAY_MS } = {}) {
  let left = null;
  const list = new Map();
  return {
    add: (id, alert, still) => list.set(id, { alert, still }),
    // After every poll. → the alerts to show now
    due(focused) {
      for (const [id, m] of list) if (!m.still()) list.delete(id);
      if (focused) { left = null; return []; }
      if (now() - (left ??= now()) < away) return [];
      const out = [...list.values()].map(m => m.alert);
      list.clear();
      return out;
    },
  };
}

export function describe(ev) {
  const where = ev.projectName ? ` · ${ev.projectName}` : '';
  switch (ev.kind) {
    case 'finished':
      return { title: `✓ ${ev.name} finished${where}`, body: ev.summary || 'Ready for your review.' };
    case 'failed':
      return { title: `✕ ${ev.name} failed${where}`, body: ev.summary || 'Open it to see what went wrong.' };
    default:
      return { title: `● ${ev.name} needs you${where}`, body: ev.summary || 'It is waiting for your answer.' };
  }
}
