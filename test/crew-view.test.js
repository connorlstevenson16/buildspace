import test from 'node:test';
import assert from 'node:assert/strict';
import { closedLead, crewGalaxy, crewOrder, memberLine } from '../src/shared/crew-view.js';

const member = (id, kind, parent = null, session = id) => ({ id, kind, parent, name: id, tool: 'codex', session, term: id + '-term' });
const session = (key, appState = 'working') => ({ key, name: 'run buildspace brief', appState, subagents: [] });
const members = [member('helper', 'subagent', 'data'), member('data', 'agent', 'lead'), member('lead', 'orchestrator'), member('page', 'agent', 'lead', null)];

test('an old finished plan cannot cover a new turn or permission prompt', () => {
  const team = { goal: { state: 'finished' }, tasks: [], asks: [] };
  for (const state of ['working', 'needs-you', 'failed']) {
    const s = session('lead', state);
    assert.equal(memberLine(team, members[2], s), null);
    assert.equal(closedLead({ sessions: [s] }, [], { session: 'lead' }), null);
  }
});

test('the orchestrator is the centre, with agents around it and subagents around them', () => {
  const project = { id: 1, sessions: [session('data'), session('lead', 'needs-you'), session('helper', 'done'), session('mine')] };
  const g = crewGalaxy(project, members);
  assert.deepEqual([g.sun.key, g.sun.name, g.sun.appState], ['lead', 'lead', 'needs-you']);
  assert.deepEqual(g.sessions.map(s => s.name), ['data', 'page', 'run buildspace brief']);
  assert.deepEqual(g.sessions[0].subagents.map(s => [s.description, s.finished]), [['helper', true]]);
  assert.deepEqual([g.sessions[1].key, g.sessions[1].teamLine], ['term:page-term', 'Terminal open']); // no AI session seen yet
  assert.equal(project.sessions[0].subagents.length, 0);
});

test('without an orchestrator nothing changes, and a subagent whose agent closed stays visible', () => {
  const project = { id: 1, sessions: [] };
  assert.equal(crewGalaxy(project, [member('data', 'agent', 'gone')]), project);
  assert.equal(crewGalaxy(null, members), null);
  assert.deepEqual(crewGalaxy(project, [member('lead', 'orchestrator'), member('helper', 'subagent', 'gone')]).sessions.map(s => s.name), ['helper']);
  assert.deepEqual(crewOrder(members).map(m => [m.name, m.depth]), [['lead', 0], ['data', 1], ['helper', 2], ['page', 1]]);
});

test('a closed orchestrator keeps its place until it is reopened', () => {
  const past = { tool: 'codex', session: 'lead' }, team = [member('data', 'agent', 'gone')];
  const project = { id: 1, sessions: [session('data'), { ...session('lead', 'done'), alive: false }, session('mine')] };
  assert.equal(closedLead(project, team, past), past);
  const g = crewGalaxy(project, team, past);
  assert.deepEqual([g.sun.name, g.sun.tool, g.sun.closedLead, g.sun.term], ['Orchestrator', 'codex', true, undefined]);
  assert.deepEqual(g.sessions.map(s => s.key), ['data', 'mine']); // its old session isn't listed twice
  assert.equal(closedLead(project, members, past), null); // one is open
  assert.equal(closedLead({ id: 1, sessions: [{ ...session('lead'), alive: true }] }, team, past), null); // it runs in another terminal
  assert.equal(closedLead(project, team, null), null);
  assert.equal(closedLead(undefined, [], past), null);
});
