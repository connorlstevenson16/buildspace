// What each saved kind is called on screen and in instructions to the AIs.
export const kindName = { sun: 'Orchestrator', planet: 'Agent', moon: 'Subagent' };

// What an editing task has produced so far, in BuildSpace's own words.
export function workStatus(t, data) {
  const job = data.work?.find(w => w.task === t.id);
  if (!job) return null;
  const tests = job.result ? data.checks.findLast(c => c.commit_id === job.result && c.commands === data.tests?.commands) : null;
  const count = job.files.filter(f => f.kind !== 'ignored').length;
  const line = [!job.result ? 'Edits files in its own workspace' : !count ? 'No files changed' : count + (count === 1 ? ' file changed' : ' files changed'),
    !job.result || !count ? null : tests ? { passed: 'Tests passed', failed: 'Tests failed', error: 'Tests could not finish' }[tests.status] :
      data.tests?.mode === 'none' ? 'No tests in this project' : t.status === 'working' ? 'Testing…' : 'Not tested',
    job.merged ? 'Added to the team’s result' : job.problem ? { conflict: 'Clashes with accepted work', tests: 'Breaks the combined result' }[job.problem.kind] : null];
  return { job, tests, line: line.filter(Boolean).join(' · ') };
}

// Why BuildSpace itself stopped an agent, until the user releases it.
export function pausedReason(a, events) {
  const last = a.manual ? events.findLast(e => e.agent === a.id && ['outside-limits', 'control-released'].includes(e.type)) : null;
  return last?.type === 'outside-limits' ? last.detail : null;
}

export function agentState(a, run, tasks, deps) {
  if (a.manual) return 'Manual control';
  if (a.native) return a.status;
  if (!a.connected) return 'Disconnected';
  if (a.requests?.length) return 'Approval needed';
  if (a.busy) return 'Working';
  if (a.status === 'failed') return 'Failed';
  if (run?.status === 'paused') return 'Paused';
  if (a.kind === 'sun' && run) return run.status;
  const work = tasks.filter(t => t.assignee === a.id && t.run === run?.id);
  if (work.some(t => t.reconcile || t.status === 'blocked')) return 'Blocked';
  if (work.some(t => t.status === 'review')) return 'In review';
  if (work.some(t => t.status === 'working')) return 'In progress';
  if (work.some(t => t.status === 'pending' && deps.some(d => d.task === t.id &&
    !tasks.some(p => p.id === d.prerequisite && p.status === 'completed')))) return 'Waiting';
  if (work.length && work.every(t => t.status === 'completed')) return 'Completed';
  return 'Idle';
}

export function galaxy(project, data, pulses) {
  const agents = data?.agents.filter(a => !a.retired) ?? [];
  const lead = agents.find(a => a.kind === 'sun');
  if (!lead) return project;
  const run = data.runs.find(r => !r.finished);
  const byKey = new Map(project.sessions.map(s => [s.key, s]));
  function body(a) {
    const status = agentState(a, run, data.tasks, data.dependencies);
    const appState = a.requests?.length || status === 'Blocked' || pausedReason(a, data.events ?? []) ? 'needs-you' :
      a.busy ? 'working' : status === 'Failed' ? 'failed' : !a.connected ? 'stopped' :
        status === 'Completed' ? 'done' : 'idle';
    return { ...byKey.get(a.session_key), key: a.session_key, agentId: a.id, name: a.name,
      teamLine: status, appState, manual: a.manual, tool: a.provider };
  }
  const planets = agents.filter(a => a.kind === 'planet').map(body);
  const parents = new Map(planets.map(p => [p.agentId, p]));
  for (const p of planets) p.subagents = [...(p.subagents ?? [])];
  for (const a of agents) {
    if (a.kind !== 'moon' || a.native) continue;
    const moon = body(a);
    parents.get(a.parent)?.subagents.push({ ...moon, description: a.name, finished: !a.busy });
  }
  return { ...project, sun: body(lead), sessions: planets, pulses };
}

export function feed(records, filters) {
  const rows = [];
  for (const { id, name, data } of records) {
    if (filters.project && String(id) !== filters.project) continue;
    const agents = new Map(data.agents.map(a => [a.id, a]));
    for (const e of data.events) {
      const a = agents.get(e.agent), sender = agents.get(e.actor);
      if (filters.agent && ![e.agent, e.actor].includes(filters.agent)) continue;
      if (filters.provider && ![a?.provider, sender?.provider].includes(filters.provider)) continue;
      if (filters.run && filters.run !== e.run || filters.task && filters.task !== e.task) continue;
      if (filters.type === 'Errors' ? !/failed|error|uncertain|blocked/.test(e.type + ' ' + e.detail) :
        filters.type === 'Approvals' ? !/permission|approved/.test(e.type) :
          filters.type && e.type !== filters.type) continue;
      rows.push({ ...e, projectId: id, project: name, name: a?.name ?? sender?.name });
    }
  }
  return rows.sort((a, b) => b.seq - a.seq);
}

const wants = { command: 'run a command', execute: 'run a command', edit: 'change files', delete: 'delete files', move: 'move files',
  read: 'read files', search: 'search files', fetch: 'use the internet' };
export const requestTitle = (r, agents) => (agents.find(a => a.id === r.agent)?.name ?? 'An agent') + ' wants to ' + (wants[r.action] ?? 'use a tool');
export const requestStatus = { pending: 'Waiting for you', allowed: 'You allowed this once', denied: 'You denied this', expired: 'Expired without a decision' };

// Waiting requests first, then the newest decisions.
export function inbox(data, agent = null) {
  const list = (data?.requests ?? []).filter(r => !agent || r.agent === agent);
  return { waiting: list.filter(r => r.status === 'pending'),
    past: list.filter(r => r.status !== 'pending').sort((a, b) => b.decided - a.decided).slice(0, 50) };
}
