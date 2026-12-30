// What the galaxy and sidebar show for a team of terminals. Pure, so it can be tested.
import { providerName } from './session-labels.js';
export { providerName };
export const modeText = {
  manual: { name: 'Manual', sub: 'You open agents and hand out the work' },
  approval: { name: 'Approval-based', sub: 'It makes a plan and you approve it' },
  autonomous: { name: 'Autonomous', sub: 'It runs the team. It merges only when you say so' },
};
const upper = s => s[0].toUpperCase() + s.slice(1);
const many = (n, one, more = one + 's') => n + ' ' + (n === 1 ? one : more);
export const holdText = t => (t.hold === 'stopped' ? 'Stopped by you' : 'Paused') + (t.hold === 'paused' && t.reason ? ': ' + t.reason : '');
export const modeLabel = t => !t ? '' : t.hold === 'stopped' ? 'Stopped' : t.hold ? 'Paused' : modeText[t.mode].name;

// Which AI and which model does it. No model: the one that AI normally starts with here.
export const aiText = t => providerName(t.tool) + (t.model ? ' · ' + t.model : '');

// What the orchestrator (or an agent) asks for, in words. An agent asks only for its own subagents.
export function askText(ask) {
  if (ask.kind === 'checks') return { line: 'Wants to change the test commands', yes: 'Use these', title: 'Change the test commands?', body: upper(ask.from) + ' suggests these commands to test everyone’s work. They run with your account’s access to this computer.' };
  if (ask.kind === 'switch') return { line: 'Wants ' + providerName(ask.tool) + ' to take over ' + ask.task.agent, yes: 'Let it take over', title: 'Let ' + providerName(ask.tool) + ' take over?', body: ask.task.agent + ' can’t go on in ' + providerName(ask.task.tool) + '. ' + providerName(ask.tool) + (ask.model ? ' (' + ask.model + ')' : '') + ' would see this work and continue in the same copy.' };
  const agents = new Set(ask.tasks.map(t => t.agent)).size, old = [...new Set(ask.tasks.filter(t => t.join === 'known').map(t => t.agent))], fresh = agents - old.length;
  const wants = [fresh > 0 && many(fresh, old.length ? 'new agent' : 'agent'), old.length > 0 && old.join(', ') + ' to go on'].filter(Boolean).join(' and ');
  return { line: 'Has a plan: ' + many(ask.tasks.length, 'task') + ', ' + many(agents, 'agent'), yes: 'Approve', title: ask.tasks.length === 1 ? (old.length ? 'Let ' + old[0] + ' go on with this?' : 'Open ' + ask.tasks[0].agent + '?') : 'Approve this plan?',
    body: upper(ask.from) + ' wants ' + wants + ' for ' + (ask.tasks.length === 1 ? 'this' : 'these ' + ask.tasks.length + ' tasks') + '. Each works in its own copy, and nothing is merged without you. Click a task to read it.' };
}

// Does a planned task go to someone who is already there?
export const joinText = t => t.join === 'known' ? { text: 'Continues in ' + t.agent + (t.busy ? ', after ' + t.busy : ''), known: true } : t.join === 'same' ? { text: 'Then ' + t.agent + ' again', known: true } :
  t.join === 'new' ? { text: 'New agent' + (t.why ? ': ' + t.why : '') } : null;

// The task an agent is on now, and the line that says how it is going when its session doesn't.
export const taskOf = (team, m) => m?.workspace ? team?.tasks.find(t => t.workspace === m.workspace && !['proposed', 'approval', 'dependency', 'ready', 'completed', 'cancelled'].includes(t.state)) ?? null : null;
export function memberLine(team, m, session) {
  if (!team || !m || m.ended) return null;
  if (session?.waitingFor || session?.rawState === 'blocked' || ['failed', 'stopped'].includes(session?.appState)) return null;
  if (m.kind === 'orchestrator') {
    if (team.asks.length) return { text: askText(team.asks[0]).line, you: true };
    if (team.stuck?.includes(m.id)) return { text: 'News is waiting. Send it a message', you: true };
    if (team.news && !(team.goal?.state === 'running' && team.goal.question)) return { text: 'Has news for you', you: true };
    const { goal, tasks } = team, done = tasks.filter(t => t.state === 'completed').length, of = tasks.filter(t => t.state !== 'cancelled').length;
    if (goal?.state === 'running' && goal.question) return { text: 'Has a question for you', you: true };
    if (goal?.state === 'running' && of) return { text: done + ' of ' + of + ' done' + (team.hold ? ' · ' + modeLabel(team) : '') };
    return goal?.state === 'finished' && !['working', 'needs-you', 'unknown'].includes(session?.appState) ? { text: 'Plan finished' } : null;
  }
  if (team.held.includes(m.workspace)) return { text: 'You have control', held: true };
  if (team.stuck?.includes(m.id)) return { text: 'News is waiting. Send it a message', you: true };
  const t = taskOf(team, m);
  if (!t || ['assigned', 'working'].includes(t.state)) return t?.detail ? { text: t.detail } : null;
  return { text: t.detail ?? t.label, you: t.state === 'user' };
}

export const crewKind = { orchestrator: 'Orchestrator', agent: 'Agent', subagent: 'Subagent' };

// The last orchestrator conversation, unless one is open or it already runs in another terminal.
export function closedLead(project, members = [], past = null) {
  if (!project || !past || members.some(m => m.kind === 'orchestrator')) return null;
  return project.sessions.some(s => s.key === past.session && (s.alive || s.waitingFor ||
    ['working', 'failed', 'needs-you', 'unknown'].includes(s.appState))) ? null : past;
}

// The orchestrator takes the centre, also while it is closed: agents circle it and subagents
// circle their agent. Sessions the user opened alone keep their place among the agents.
// `team`: what the tasks say, and `signals`: messages that were really handed over just now.
export function crewGalaxy(project, members = [], closed = null, team = null, signals = []) {
  const lead = members.find(m => m.kind === 'orchestrator');
  if (!project || !(lead || closed)) return project;
  const byKey = new Map(project.sessions.map(s => [s.key, s]));
  const line = m => { const l = memberLine(team, m, byKey.get(m.session)); return l && { teamLine: l.text, ...(l.held && { manual: true }), ...(l.you && { appState: 'needs-you' }) }; };
  const body = m => ({ ...shown(m), ...line(m), agentId: m.workspace ?? 'lead' });
  const shown = m => m.ended ? { key: m.session, name: m.name, tool: m.tool, term: m.term, appState: 'stopped', subagents: [], teamLine: 'AI closed' } : ({ appState: 'idle', subagents: [], ...byKey.get(m.session), name: m.name, tool: m.tool, term: m.term,
    key: m.session ?? 'term:' + m.term, ...(byKey.has(m.session) ? {} : m.waiting ? { appState: 'needs-you', teamLine: 'Check its terminal' } : { teamLine: 'Terminal open' }) });
  const agents = members.filter(m => m.kind === 'agent');
  const mine = new Set(members.map(m => m.session));
  const loose = members.filter(m => m.kind === 'subagent' && !agents.some(a => a.id === m.parent)); // their agent closed
  const sun = lead ? body(lead) : { key: 'closed-lead', closedLead: true, name: 'Orchestrator', tool: closed.tool, appState: 'stopped', subagents: [], teamLine: 'Closed · click to continue' };
  return { ...project, sun, pulses: signals, sessions: [
    ...agents.map(a => {
      const own = body(a);
      return { ...own, subagents: [...own.subagents, ...members.filter(m => m.parent === a.id).map(m => ({ ...body(m), description: m.name, finished: byKey.get(m.session)?.appState !== 'working' }))] };
    }),
    ...loose.map(body),
    ...project.sessions.filter(s => !mine.has(s.key) && (lead || s.key !== closed.session)),
  ] };
}

// Sidebar order: the orchestrator, then each agent followed by its subagents.
export function crewOrder(members = []) {
  const out = [], seen = new Set();
  const add = (m, depth) => {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    out.push({ ...m, depth });
    for (const child of members.filter(c => c.parent === m.id)) add(child, depth + 1);
  };
  for (const kind of ['orchestrator', 'agent', 'subagent']) for (const m of members) if (m.kind === kind) add(m, kind === 'orchestrator' ? 0 : 1);
  return out;
}
