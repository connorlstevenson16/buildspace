// Shared by the tests of teams that write code. Not a test itself.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDb } from '../src/main/db.js';
import { runChecks } from '../src/main/orchestration/checks.js';
import { createTeamController } from '../src/main/team.js';

export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export const worker = (key, parent = 'sun', provider = 'codex') => ({ key, parent, provider, name: key, role: 'builder' });
export const task = (key, who = 'alice', dependsOn = [], edits = true) => ({ key, worker: who, title: key, instructions: 'Build it', criteria: 'It works', dependsOn, edits });
// Passes only when every .txt file is free of the word BROKEN and no two agree on a port.
const CHECK = `const fs=require('fs');const t=fs.readdirSync('.').filter(f=>f.endsWith('.txt')).map(f=>fs.readFileSync(f,'utf8'));
fs.writeFileSync('report.log','ran');if(t.some(s=>s.includes('BROKEN'))){console.log('found BROKEN');process.exit(1)}
const p=t.flatMap(s=>s.match(/port=\\d+/g)??[]);if(new Set(p).size!==p.length){console.log('port used twice');process.exit(1)}console.log('all good')`;

const template = mkdtempSync(path.join(tmpdir(), 'bs-template-'));
after(() => rmSync(template, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
git(template, 'init', '-b', 'main');
for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 'Tester'], ['core.autocrlf', 'false']]) git(template, 'config', k, v);
writeFileSync(path.join(template, 'check.cjs'), CHECK);
writeFileSync(path.join(template, 'shared.txt'), 'one\ntwo\nthree\n');
writeFileSync(path.join(template, 'package.json'), '{"scripts":{"test":"node check.cjs"}}\n');
git(template, 'add', '-A');
git(template, 'commit', '-m', 'start');

// Real repository, database, workspaces, commits, tests and merges. Only the
// AI conversations are stand-ins: `edit` does what an agent would do to files.
export function setup(t, { plan, policy = 'autonomous', tests = 'node check.cjs' }) {
  const parent = mkdtempSync(path.join(tmpdir(), 'bs-work-'));
  const cwd = path.join(parent, 'demo');
  cpSync(template, cwd, { recursive: true });
  const db = openDb(path.join(parent, 'scratch.db'));
  t.after(() => { db.close(); rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const project = db.addProject('demo', cwd);
  const now = () => db.listProjects()[0];
  const views = new Map(), sent = [], alerts = [], hooks = {};
  let opened = 0;
  const managed = {
    find: (id, key) => id === project.id && views.get(key),
    async open({ provider, projectId, workspaceId = null, access = 'read' }) {
      const key = 'channel' + opened++;
      const root = now().workspaces.find(w => w.id === workspaceId)?.root ?? cwd;
      await hooks.open?.(workspaceId);
      const view = { key, provider, projectId, workspaceId, cwd: root, busy: false, disconnected: false,
        capabilities: { workspaceWrites: access === 'write' }, permitted: () => hooks.permitted?.(root) ?? [],
        pending: () => [], snapshot: () => ({ events: [] }), observe() {}, close() { views.delete(key); },
        async sendDirect(prompt, guard) { guard(); await hooks.direct?.(root, prompt); },
        async send(prompt, guard) {
          assert.equal(view.busy, false);
          view.busy = true;
          try {
            guard();
            const body = JSON.parse(prompt.split('\n').at(-1));
            sent.push({ key, prompt, body, cwd: root });
            const editing = prompt.includes('Complete this task by editing files');
            const custom = await (editing ? hooks.edit?.(body, root) : hooks.reply?.(body));
            const type = body.kind?.startsWith('control-') || body.kind === 'cancellation' ? 'ack' : body.kind === 'delegation-request' || body.kind === 'reassignment-request' ? 'assignment' : editing || body.kind === 'assignment' ? 'completion' : 'summary';
            const reply = body.team ? plan : body.reports ? 'Consolidated results' : custom ?? { type, content: type + ' done' };
            return { status: 'completed', turnId: 'receipt-' + sent.length, text: typeof reply === 'string' ? reply : JSON.stringify(reply) };
          } finally { view.busy = false; }
        } };
      views.set(key, view);
      return view;
    },
  };
  const monitor = { current: () => null, poll: async () => {}, findSession: key => ({ project: now(),
    session: { key, cwd: views.get(key).cwd, tool: views.get(key).provider, kind: 'structured' } }) };
  const api = db.orchestration(project.id, monitor);
  api.changePolicy(policy, 0, true);
  if (tests) api.setTests({ mode: 'run', commands: tests, minutes: 1 });
  const teams = createTeamController({ db, managed, monitor, changed() {}, notify: a => alerts.push(a), busyIn: async () => hooks.busy?.() ?? null, test: (...args) => (hooks.test ?? runChecks)(...args) });
  const read = () => teams.read(project.id);
  const act = (action, args = {}) => teams.act(project.id, { action, confirmed: true, revision: read().revision,
    run: read().runs.find(r => !r.finished)?.id ?? null, ...args });
  async function start(args = {}) {
    const lead = await act('create', { provider: 'claude-code', name: 'Lead', role: 'lead' });
    return act('plan', { agent: lead, text: 'Build the thing', automatic: policy === 'autonomous', edits: true, turns: 30, ...args });
  }
  const put = (root, file, text) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
  const space = name => now().workspaces.find(w => w.name.startsWith(name));
  const job = title => read().work.find(w => w.task === read().tasks.find(t => t.title === title).id);
  const at = title => read().tasks.find(t => t.title === title);
  const inTeam = file => git(space('Team work').root, 'show', 'HEAD:' + file);
  return { cwd, db, now, views, sent, alerts, hooks, api, teams, read, act, start, put, space, job, at, inTeam };
}

export const one = { agents: [worker('alice')], tasks: [task('one')] };
export const two = { agents: [worker('alice'), worker('bob')], tasks: [task('one'), task('two', 'bob')] };
export const failure = promise => promise.then(() => null, e => e.message);
// Approval-based, up to the point where the user can accept these tasks.
export async function finished(s, titles, plan = {}) {
  await s.start(plan);
  await s.act('provision');
  for (const title of titles) {
    await s.act('delegate', { task: s.at(title).id });
    for (let i = 0; i < 2; i++) await s.act('deliver', { message: s.read().messages.at(-1).id });
    assert.equal(s.at(title).status, 'review');
  }
}
