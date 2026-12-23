// What an AI in a team terminal may ask BuildSpace to do. Every request passes here, in the main
// process, whatever the AI was told. Pure, so each rule can be tested on its own.
import { createHash } from 'node:crypto';

export const modes = ['manual', 'approval', 'autonomous'];
export const modeName = { manual: 'Manual', approval: 'Approval-based', autonomous: 'Autonomous' };
export const NAME = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,39}$/u;

// Reading, and what the AI programs themselves report. Always allowed: none of it hands out work.
const reading = ['brief', 'updates', 'team', 'changes', 'wait', 'hook', 'hook-end', 'hook-wait', 'hook-ask'];
// Handing out, judging or changing someone's work.
const leading = ['start', 'accept', 'revise', 'answer', 'tell', 'retry', 'cancel'];
const planning = ['plan', 'task', 'go', 'finish', 'checks'];
// About its own work. Always recorded, also while everything is on hold.
const working = ['done', 'ask', 'blocked', 'note', 'check', 'sync'];
// Only on the user's own word: the orchestrator may pass it on in the turn the user started by writing to it.
const ordered = ['merge'];
// Taking such an order back only ever makes less happen.
const holding = ['keep'];
export const commands = [...reading, ...leading, ...planning, ...working, ...ordered, ...holding];

const allowed = {
  orchestrator: new Set([...reading, ...leading, ...planning, ...ordered, ...holding, 'ask', 'note']),
  agent: new Set([...reading, ...leading, ...working]),
  subagent: new Set([...reading, ...working]),
};
const starts = { orchestrator: 'agents', agent: 'subagents' };

// → null when it may go ahead, or a sentence that says why not.
// `byUser`: the user wrote to it, and this is its answer. BuildSpace sees that itself. No AI can claim it.
export function refusal({ kind, command, mode, hold, reason, held = false, byUser = false }) {
  if (!allowed[kind]?.has(command)) {
    if (kind === 'subagent' && command === 'start') return 'A subagent cannot open more subagents.';
    return kind === 'orchestrator' ? 'That command is for agents.' : 'Only the orchestrator can do that.';
  }
  if (reading.includes(command) || working.includes(command) || holding.includes(command)) return null;
  // As good as their own click, so the mode and a pause change nothing about it.
  if (ordered.includes(command)) return byUser ? null : 'Only the user decides what is merged, and this turn didn’t start with a message from them. Tell them what is ready, and merge it when they say so. If they just did, ask them to send it once more.';
  if (mode === 'manual') return 'This project is set to Manual, so only the user opens agents and hands out work. Suggest what you would do and let them decide. They can change the mode next to the project’s name.';
  if (hold) return 'The user has ' + (hold === 'stopped' ? 'stopped' : 'paused') + ' the team' + (reason ? ' (' + reason + ')' : '') + '. Nothing new can be handed out until they choose Resume. Only they can do that.';
  if (held) return 'The user took control of you, so you can’t direct anyone right now.';
  return null;
}

// Does this need the user's click first? `tools` are the AIs they allowed in Autonomous.
export function needsClick({ mode, tools = [], wanted = [] }) {
  if (mode !== 'autonomous') return true;
  return wanted.some(tool => !tools.includes(tool));
}

export const states = {
  proposed: ['approval', 'dependency', 'ready', 'cancelled'],
  approval: ['proposed', 'dependency', 'ready', 'cancelled'],
  dependency: ['ready', 'approval', 'blocked', 'cancelled'],
  ready: ['assigned', 'approval', 'dependency', 'blocked', 'failed', 'cancelled'],
  assigned: ['working', 'ready', 'user', 'clarification', 'blocked', 'review', 'failed', 'cancelled'],
  working: ['clarification', 'user', 'blocked', 'review', 'ready', 'failed', 'cancelled'],
  clarification: ['working', 'user', 'blocked', 'review', 'ready', 'failed', 'cancelled'],
  user: ['working', 'clarification', 'blocked', 'review', 'ready', 'failed', 'cancelled'],
  blocked: ['working', 'dependency', 'ready', 'user', 'clarification', 'review', 'failed', 'cancelled'],
  review: ['completed', 'revision', 'working', 'user', 'cancelled'],
  revision: ['working', 'clarification', 'user', 'blocked', 'review', 'ready', 'failed', 'cancelled'],
  failed: ['ready', 'dependency', 'cancelled'],
  completed: [],
  cancelled: [],
};
export const over = state => state === 'completed' || state === 'cancelled';
// Someone is or should be working on it right now.
export const active = state => ['assigned', 'working', 'clarification', 'user', 'blocked', 'review', 'revision'].includes(state);
export const stateName = {
  proposed: 'Proposed', approval: 'Waiting for your OK', dependency: 'Waiting for another task', ready: 'Ready', assigned: 'Starting', working: 'Working',
  clarification: 'Has a question', user: 'Waiting for you', blocked: 'Blocked', review: 'Being reviewed', revision: 'Changes asked for', completed: 'Done', failed: 'Failed', cancelled: 'Cancelled',
};

// The same request in other capitals or spacing is still the same request.
export const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts.map(p => typeof p === 'string' ? p.toLowerCase().replace(/\s+/g, ' ').trim() : p))).digest('hex').slice(0, 32);

// What an AI wrote, set apart line by line, so it can never pass for BuildSpace's words or the user's.
export const quote = s => String(s ?? '').split(/\r\n|[\r\n\u2028\u2029]/).map(l => '> ' + l.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')).join('\n');
// The same for a few words inside a line of ours.
export const flat = s => String(s ?? '').replace(/[\s\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' ').trim();

const fold = s => s.trim().toLowerCase();

// Which AI should a new agent run on? The one that got the fewest of the latest agents, and when that
// is a tie, not the one that is asking: an AI left to itself keeps picking its own kind.
// recent: the AI of each of the latest agents, newest first. → [{ tool, count }], fairest first
export function shareOut({ usable, recent = [], own }) {
  const last = tool => { const i = recent.indexOf(tool); return i < 0 ? Infinity : i; };
  return usable.map(tool => ({ tool, count: recent.filter(t => t === tool).length }))
    .sort((a, b) => a.count - b.count || (a.tool === own) - (b.tool === own) || (last(a.tool) === last(b.tool) ? 0 : last(b.tool) - last(a.tool)));
}

// Do two names look like the same part of the project? "TimeBot V3" and "timebot-replies" do. Only a
// guess from the words, so it leads to a question for the AI, never to a decision.
const COMMON = new Set(('add adds fix fixes build make update updates improve change changes test tests testing check checks review join final new next more last first part round step version ' +
  'agent subagent task work job follow followup continue again the and for with from into page pages file files code data main user users app small big').split(' '));
export function sameArea(a, b) {
  const words = s => fold(s).split(/[\s_-]+/).map(w => w.replace(/v?\d+$/, '')).filter(Boolean), x = words(a), y = words(b);
  if (!x.length || !y.length) return false;
  if (x.join('') === y.join('')) return x.join('').length > 2 && !x.every(w => ['agent', 'subagent', 'task'].includes(w));
  const own = l => l.filter(w => !COMMON.has(w)), p = own(x), q = own(y);
  if (p.some(w => w.length > 3 && q.includes(w))) return true;
  const [short, long] = [p.join(''), q.join('')].sort((s, t) => s.length - t.length);
  return short.length > 4 && long.startsWith(short);
}
// `fresh`: [{ name, agent, after: [names] }]. `known`: tasks that already exist, [{ id, name, state }].
// → each fresh task's prerequisites as { known: [ids], fresh: [names] }. Throws with a sentence for the AI.
export function checkPlan(fresh, known = []) {
  const need = (ok, text) => { if (!ok) throw new Error(text); };
  need(fresh.length, 'There is nothing new in the plan. Add tasks first: buildspace task <name> --with <ai> --task "..."');
  const mine = new Map(fresh.map(t => [fold(t.name), t])), old = new Map(known.map(t => [fold(t.name), t]));
  need(mine.size === fresh.length, 'Two tasks have the same name.');
  const waits = new Map();
  for (const t of fresh) {
    const found = { known: [], fresh: [] };
    for (const name of t.after) {
      const key = fold(name);
      need(key !== fold(t.name), t.name + ' cannot wait for itself.');
      if (mine.has(key)) found.fresh.push(mine.get(key).name);
      else {
        const before = old.get(key);
        need(before, t.name + ' waits for “' + name + '”, but there is no such task.');
        need(before.state !== 'cancelled', t.name + ' waits for “' + name + '”, which was cancelled.');
        found.known.push(before.id);
      }
    }
    waits.set(fold(t.name), found);
  }
  const done = new Set();
  while (done.size < fresh.length) {
    const next = [...mine.keys()].filter(k => !done.has(k) && waits.get(k).fresh.every(n => done.has(fold(n))));
    need(next.length, 'These tasks wait for each other in a circle: ' + [...mine.keys()].filter(k => !done.has(k)).map(k => mine.get(k).name).join(', ') + '.');
    for (const k of next) done.add(k);
  }
  return [...done].map(k => ({ task: mine.get(k), waits: waits.get(k) })); // prerequisites come first
}
