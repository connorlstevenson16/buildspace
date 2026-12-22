// What the galaxy and sidebar show for a team of terminals. Pure, so it can be tested.
export const crewKind = { orchestrator: 'Orchestrator', agent: 'Agent', subagent: 'Subagent' };

// The last orchestrator conversation, unless one is open or it already runs in another terminal.
export function closedLead(project, members = [], past = null) {
  if (!project || !past || members.some(m => m.kind === 'orchestrator')) return null;
  return project.sessions.some(s => s.key === past.session && s.alive) ? null : past;
}

// The orchestrator takes the centre, also while it is closed: agents circle it and subagents
// circle their agent. Sessions the user opened alone keep their place among the agents.
export function crewGalaxy(project, members = [], closed = null) {
  const lead = members.find(m => m.kind === 'orchestrator');
  if (!project || !(lead || closed)) return project;
  const byKey = new Map(project.sessions.map(s => [s.key, s]));
  const body = m => m.ended ? { key: m.session, name: m.name, tool: m.tool, term: m.term, appState: 'stopped', subagents: [], teamLine: 'AI closed' } : ({ appState: 'idle', subagents: [], ...byKey.get(m.session), name: m.name, tool: m.tool, term: m.term,
    key: m.session ?? 'term:' + m.term, ...(byKey.has(m.session) ? {} : m.waiting ? { appState: 'needs-you', teamLine: 'Check its terminal' } : { teamLine: 'Terminal open' }) });
  const agents = members.filter(m => m.kind === 'agent');
  const mine = new Set(members.map(m => m.session));
  const loose = members.filter(m => m.kind === 'subagent' && !agents.some(a => a.id === m.parent)); // their agent closed
  const sun = lead ? body(lead) : { key: 'closed-lead', closedLead: true, name: 'Orchestrator', tool: closed.tool, appState: 'stopped', subagents: [], teamLine: 'Closed · click to continue' };
  return { ...project, sun, sessions: [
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
