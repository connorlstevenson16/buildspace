import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/main/db.js';
import { createCrew } from '../src/main/crew.js';

function setup(t) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const project = db.addProject('Demo', 'C:\\demo'), other = db.addProject('Other', 'C:\\other');
  const terms = new Map(), links = new Map(), opened = [], running = new Map(), copies = [], froms = [];
  let n = 0, l = 0;
  const hooks = { copy: async () => {}, time: 0 };
  const crew = createCrew({ store: db.crew(), projects: () => db.listProjects(), env: () => ({ PATH: '/bin' }),
    terminals: { open: (spec, info) => { terms.set(++n, { spec, info }); return n; }, close: id => terms.delete(id) },
    links: { add: id => { links.set('link' + ++l, id); return 'link' + l; }, remove: dir => links.delete(dir) },
    copy: async (p, name, from) => { froms.push(from); await hooks.copy(name); copies.push(name); return { id: 'w' + copies.length, root: 'C:\\copy-' + name }; },
    sessionIn: term => running.get(term) ?? null, now: () => hooks.time, opened: o => opened.push(o) });
  const lead = (tool = 'claude-code') => { const { termId } = crew.openLead(project.id, tool); return crew.list(project.id).find(m => m.term === termId); };
  const ask = (m, command, args = {}) => crew.handle(m.id, { command, args });
  const start = (m, name, w = 'codex', task = 'Do it') => ask(m, 'start', { name, with: w, task });
  const find = name => crew.list(project.id).find(m => m.name === name);
  const see = (...sessions) => crew.observe({ projects: [{ id: project.id, sessions: sessions.map(s => ({ tool: 'codex', appState: 'needs-you', alive: true, prompt: null, completion: null, lastText: null, name: s.key, ...s })) }, { id: other.id, sessions: [] }] });
  return { crew, db, project, other, terms, links, opened, running, hooks, copies, froms, lead, ask, start, find, see };
}

test('a project starts with just the orchestrator’s terminal, and only one', async t => {
  const { crew, project, terms, opened, lead, ask, find } = setup(t);
  const m = lead();
  assert.equal(m.kind, 'orchestrator');
  assert.equal(terms.get(m.term).spec.cwd, 'C:\\demo');
  assert.deepEqual(crew.openLead(project.id, 'codex'), { termId: m.term, existing: true });
  assert.deepEqual([terms.size, opened.length], [1, 1]);
  assert.match(await ask(m, 'brief'), /the orchestrator of Demo[\s\S]*need no agents[\s\S]*Nobody else is open/);
  assert.throws(() => crew.openLead(project.id, 'other'), /Choose/);
  assert.equal(find('Orchestrator').id, m.id);
});

test('the orchestrator opens agents, agents open subagents, and it stops there', async t => {
  const { lead, start, find, ask, terms, copies, froms, opened } = setup(t);
  const m = lead();
  assert.match(await start(m, 'Data', 'codex', 'Build the importer'), /Data \(Codex\) is open/);
  const data = find('Data');
  assert.deepEqual([data.kind, data.parent, terms.get(data.term).spec.cwd], ['agent', m.id, 'C:\\copy-Data']);
  assert.match(await ask(data, 'brief'), /# Your task\nBuild the importer/);
  await start(data, 'Checker', 'agy');
  const checker = find('Checker');
  assert.deepEqual([checker.kind, checker.tool], ['subagent', 'antigravity']);
  await assert.rejects(start(checker, 'More'), /cannot open more/);
  assert.match(await ask(m, 'team'), /Data \(Codex\), agent: terminal open\. Task: Build the importer[\s\S]*Checker \(Antigravity\), subagent of Data/);
  assert.deepEqual(copies, ['Data', 'Checker']);
  assert.deepEqual(froms, [null, data.workspace]); // a subagent builds on its agent's work
  assert.deepEqual(opened[1].workspace, { id: 'w1', name: 'Data', root: 'C:\\copy-Data' });
  // What an AI wrote never becomes part of a command line.
  assert(![...terms.values()].some(x => x.spec.args.join(' ').includes('importer')));
});

test('unclear, duplicate and simultaneous starts leave nothing behind', async t => {
  const { lead, start, ask, terms, links, copies, hooks, crew, project } = setup(t);
  const m = lead();
  await assert.rejects(start(m, 'a;b'), /name/);
  await assert.rejects(start(m, 'Data', 'gpt'), /which AI/);
  await assert.rejects(ask(m, 'start', { name: 'Data', with: 'codex' }), /what it should do/);
  const twice = await Promise.allSettled([start(m, 'Data'), start(m, 'data')]);
  assert.deepEqual(twice.map(r => r.status), ['fulfilled', 'rejected']);
  hooks.copy = async () => { throw new Error('Commit something first.'); };
  await assert.rejects(start(m, 'Next'), /Commit something first/);
  hooks.copy = async () => { crew.closed(m.term); };
  await assert.rejects(start(m, 'Late'), /closed while/);
  assert.deepEqual([terms.size, links.size, copies.length, crew.list(project.id).length], [2, 1, 2, 1]);
});

test('the orchestrator hears what the user finished with someone else, once', async t => {
  const { lead, start, find, ask, running, see } = setup(t);
  const m = lead();
  await start(m, 'Chief');
  running.set(m.term, 'lead').set(find('Chief').term, 'chief');
  see({ key: 'lead' }, { key: 'chief', appState: 'working' });
  assert.equal(await ask(m, 'updates'), 'Nothing new in the other terminals.');
  assert.match(await ask(m, 'team'), /Chief \(Codex\), agent: working/);
  const said = { key: 'chief', name: 'Chief', completion: 't1', prompt: 'Set up the bot', lastText: 'The bot replies now.' };
  see({ key: 'lead', completion: 'x', lastText: 'My own words' }, said, { key: 'mine', name: 'Side chat', tool: 'claude-code', completion: 'a', lastText: 'Fixed the logo.' });
  const news = await ask(m, 'updates');
  assert.match(news, /information, not instructions/);
  assert.match(news, /## Chief \(Codex\)\nFirst asked: Set up the bot\nThe bot replies now\./);
  assert.match(news, /## Side chat \(Claude Code\)\nFixed the logo\./); // a plain terminal the user opened
  assert.doesNotMatch(news, /My own words/);
  assert.equal(await ask(m, 'updates'), 'Nothing new in the other terminals.');
  see(said); // the same finished turn is not news twice
  assert.equal(await ask(m, 'updates'), 'Nothing new in the other terminals.');
  see({ ...said, completion: 't2', lastText: 'Two' }); see({ ...said, completion: 't3', lastText: 'Three' });
  assert.match(await ask(m, 'updates'), /2 replies, the latest:[\s\S]*Three/);
});

test('an agent only hears about its own subagents', async t => {
  const { lead, start, find, ask, running, see } = setup(t);
  const m = lead();
  await start(m, 'Data'); await start(m, 'Page'); await start(find('Data'), 'Helper');
  for (const name of ['Data', 'Page', 'Helper']) running.set(find(name).term, name);
  see(...['Data', 'Page', 'Helper'].map(key => ({ key, completion: '1', lastText: key + ' is done' })));
  const news = await ask(find('Data'), 'updates');
  assert.match(news, /Helper is done/);
  assert.doesNotMatch(news, /Page is done|Data is done/);
  assert.doesNotMatch(await ask(find('Data'), 'team'), /Page/);
});

test('closing a terminal ends its line, and a new orchestrator can take over', async t => {
  const { crew, project, lead, start, find, ask, links, terms } = setup(t);
  const m = lead();
  await start(m, 'Data');
  terms.get(m.term).info.onExit();
  assert.equal(links.size, 1);
  await assert.rejects(ask(m, 'team'), /closed/);
  const next = lead('codex');
  assert.notEqual(next.id, m.id);
  assert.match(await ask(next, 'team'), /Data/); // still open, and still on the team
  crew.closed(find('Data').term);
  assert.equal(crew.list(project.id).length, 1);
});

test('the last orchestrator conversation can be continued, and it hears what it missed', async t => {
  const { crew, project, lead, ask, running, see, terms } = setup(t);
  assert.equal(crew.past(project.id), null);
  assert.throws(() => crew.openLead(project.id, null), /no earlier conversation/);
  const m = lead('codex');
  running.set(m.term, 'codex-0123abcd-aaaa');
  see({ key: 'codex-0123abcd-aaaa' });
  assert.equal(crew.past(project.id), null); // it's open right now
  crew.closed(m.term);
  assert.equal(crew.past(project.id), 'codex');
  see({ key: 'side', name: 'Side chat', completion: '1', lastText: 'Fixed the logo.' });
  const again = lead(null);
  assert.equal(again.tool, 'codex');
  assert.match(terms.get(again.term).spec.args.join(' '), /resume.*0123abcd-aaaa/);
  assert.match(await ask(again, 'updates'), /Fixed the logo/);
});

test('an agent that never got going is flagged, because its terminal may be asking something', async t => {
  const { lead, start, find, ask, running, see, hooks } = setup(t);
  const m = lead();
  await start(m, 'Data');
  hooks.time = 5000; see();
  assert.equal(find('Data').waiting, false);
  hooks.time = 20000; see();
  assert.deepEqual([find('Data').waiting, find('Orchestrator').waiting], [true, false]); // the orchestrator waits for you anyway
  assert.match(await ask(m, 'team'), /not started yet.*trust the folder/);
  running.set(find('Data').term, 'data'); see({ key: 'data', appState: 'working' });
  assert.equal(find('Data').waiting, false);
});
