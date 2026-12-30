import path from 'node:path';
import { caseInsensitiveFs } from './platform.js';

// Codex and Antigravity don't put a terminal pid in their transcripts. Match
// explicit resumes first. Otherwise only bind an unambiguous start, and keep
// that association for the same process while the transcript is still present.
export function matchSessions({ inTab, sessions, platform, bindings = new Map(), resumeKey }) {
  const fold = p => {
    const root = path.resolve(p).replace(/[\\/]+$/, '');
    return caseInsensitiveFs(platform) ? root.toLowerCase() : root;
  };
  const result = new Map(), claimed = new Set(), previous = new Map(bindings);
  bindings.clear();
  function claim({ tab, proc }, s) {
    if (!s || claimed.has(s.key)) return;
    claimed.add(s.key);
    result.set(tab.id, s);
    bindings.set(tab.id, { key: s.key, pid: proc.pid, start: proc.startMs });
  }
  const free = tab => sessions.filter(s => !claimed.has(s.key) && s.cwd && tab.cwd && fold(s.cwd) === fold(tab.cwd));
  const rest = [];
  for (const entry of inTab.values()) {
    const key = resumeKey(entry.proc.cmd);
    if (key) claim(entry, sessions.find(s => s.key === key));
    else if (entry.proc.startMs != null && entry.tab.cwd) rest.push(entry);
  }
  for (const entry of rest) {
    const { tab, proc } = entry, old = previous.get(tab.id);
    // A process age reported in whole seconds shifts the estimated start
    // slightly between polls. Keep the original estimate to bound drift.
    if (!old || old.pid !== proc.pid || Math.abs(old.start - proc.startMs) >= 1000) continue;
    // A temporarily missing transcript isn't evidence that the tab switched chats.
    claim(entry, free(tab).find(s => s.key === old.key));
    bindings.set(tab.id, old);
  }
  // Newer terminals have a narrower time window. A later message in a
  // different chat must never decide which terminal owns a conversation.
  const unmatched = rest.filter(e => !bindings.has(e.tab.id)).sort((a, b) => b.proc.startMs - a.proc.startMs);
  for (const entry of unmatched) {
    const { tab, proc } = entry;
    const candidates = free(tab);
    const after = slack => candidates.filter(s => s.startedAt != null && s.startedAt >= proc.startMs - slack);
    const exact = after(0), possible = exact.length ? exact : after(3000); // process clock rounding
    if (possible.length === 1) claim(entry, possible[0]);
  }
  // An older chat chosen from a resume menu.
  const left = unmatched.filter(e => !result.has(e.tab.id));
  for (const entry of left) {
    const { tab, proc } = entry;
    if (left.some(e => e !== entry && fold(e.tab.cwd) === fold(tab.cwd))) continue;
    const candidates = free(tab);
    if (candidates.some(s => s.startedAt >= proc.startMs - 3000)) continue;
    const active = candidates.filter(s => s.activeAt >= proc.startMs);
    if (active.length === 1) claim(entry, active[0]);
  }
  return result;
}
