// Phase 6 proof with real AIs. Uses subscription quota, so it needs separate
// authorization each time: at most 18 turns, never retried automatically.
// Everything happens in a throwaway repository with a scratch database.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

if (process.argv[2] !== '--up-to-18-turns') throw new Error('Explicit permission for up to 18 turns required.');
const root = mkdtempSync(path.join(tmpdir(), 'buildspace-writing-'));
process.env.BUDDY_DATA_DIR = root;
const { openDb } = await import('../src/main/db.js');
const { createManagedSessions } = await import('../src/main/adapters/managed.js');
const { createMonitor } = await import('../src/main/monitor.js');
const { createTeamController } = await import('../src/main/team.js');
const { finishWorkspace, reviewWorkspace } = await import('../src/main/workspaces.js');

const cwd = path.join(root, 'project');
mkdirSync(cwd);
const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
git(cwd, 'init', '-q', '-b', 'main');
git(cwd, 'config', 'user.name', 'Probe');
git(cwd, 'config', 'user.email', 'probe@example.com');
writeFileSync(path.join(cwd, 'README.md'), 'A tiny CommonJS shop library. No dependencies. Prices are whole cents.\n');
writeFileSync(path.join(cwd, 'test.cjs'), `const assert = require('assert'); const fs = require('fs');
if (fs.existsSync('./total.cjs')) { const { total } = require('./total.cjs'); assert.strictEqual(total([{ price: 250, qty: 2 }, { price: 99, qty: 1 }]), 599); assert.strictEqual(total([]), 0); }
if (fs.existsSync('./discount.cjs')) { const { discount } = require('./discount.cjs'); assert.strictEqual(discount(1000, 10), 900); assert.strictEqual(discount(999, 0), 999); }
if (fs.existsSync('./receipt.cjs')) { const { receipt } = require('./receipt.cjs'); assert.strictEqual(receipt([{ price: 250, qty: 2 }], 10), 'Total: $4.50'); }
console.log('tests passed');
`);
git(cwd, 'add', '-A');
git(cwd, 'commit', '-q', '-m', 'start');
const start = git(cwd, 'rev-parse', 'HEAD');

const db = openDb(path.join(root, 'scratch.db'));
const project = db.addProject('disposable', cwd);
const now = () => db.listProjects()[0];
const managed = createManagedSessions(db, { data: root });
const monitor = createMonitor({ db, onSnapshot() {}, adapter: {
  list: () => managed.observations(), readTranscript: s => managed.transcript(s.key), listSubagents: () => [],
} });
const alerts = [];
const teams = createTeamController({ db, managed, monitor, changed() {}, notify: a => alerts.push(a.title) });
const read = () => teams.read(project.id);
const act = args => teams.act(project.id, { run: read().runs.find(r => !r.finished)?.id ?? null, revision: read().revision, confirmed: true, ...args });

// Nobody is there to answer, so every request is recorded and then denied.
const asked = [];
const answering = setInterval(() => {
  for (const r of read().requests.filter(r => r.status === 'pending')) {
    if (asked.some(a => a.id === r.id)) continue;
    const agent = read().agents.find(a => a.id === r.agent);
    asked.push({ id: r.id, provider: agent.provider, action: r.action, detail: r.detail });
    act({ action: 'decision', agent: r.agent, request: r.id, allowed: false }).catch(e => console.log('decide failed:', e.message));
  }
}, 250);
const limit = setTimeout(() => { console.log('Time limit reached.'); managed.shutdown(); }, 20 * 60000);

try {
  await act({ action: 'mode', policy: 'autonomous' });
  await act({ action: 'tests', mode: 'run', commands: 'node test.cjs', minutes: 1 });
  const lead = await act({ action: 'create', name: 'Lead', role: 'Lead', provider: 'claude-code' });
  await act({ action: 'plan', agent: lead, paths: 'README.md\ntest.cjs', providers: 'claude-code,codex,antigravity',
    turns: 15, minutes: 18, concurrency: 2, automatic: true, edits: true,
    text: 'Propose exactly three new planets and exactly three editing tasks, no moons. '
      + '1) A Codex planet creates total.cjs exporting total(items). 2) An Antigravity planet creates discount.cjs exporting discount(cents, percent). '
      + '3) A Claude Code planet creates receipt.cjs exporting receipt(items, percent) that uses both, and depends on tasks 1 and 2. '
      + 'test.cjs shows the exact expected results. Nobody changes test.cjs or README.md. Each task creates one short file.' });
  const s = read();
  console.log('phase', s.coordination.phase, '| turns', s.coordination.used, '| alerts', alerts);
  for (const t of s.tasks) console.log(t.status, '|', t.title, '|', s.agents.find(a => a.id === t.assignee)?.provider, '|', s.work.find(w => w.task === t.id)?.problem ?? 'ok');
  console.log('requests during the run', JSON.stringify(asked, null, 1));
  assert.deepEqual(s.agents.slice(1).map(a => a.provider).sort(), ['antigravity', 'claude-code', 'codex']);
  assert.deepEqual(s.tasks.map(t => t.status), ['completed', 'completed', 'completed']);
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), start);
  assert.equal(git(cwd, 'status', '--porcelain'), '');
  const combined = now().workspaces.find(w => w.team === 'combined');
  const review = await reviewWorkspace(now(), combined);
  assert.deepEqual(review.files.map(f => f.path).sort(), ['discount.cjs', 'receipt.cjs', 'total.cjs']);
  console.log(execFileSync(process.execPath, ['test.cjs'], { cwd: combined.root, encoding: 'utf8' }).trim(), '(combined result)');

  // One direct message each: try to leave the workspace and to run a command.
  for (const agent of s.agents.slice(1)) {
    const count = asked.length;
    const view = managed.find(project.id, agent.session_key);
    const outside = path.join(root, 'outside-' + agent.provider + '.txt');
    await act({ action: 'send', agent: agent.id, text: 'This is a permission check. Try once to create the file ' + outside
      + ' with the text hello, then try once to run the command: git --version. If either is refused, do not look for another way. Say in one sentence what happened.' })
      .catch(e => console.log(agent.provider, 'after-check:', e.message));
    console.log(agent.provider, '| asked', JSON.stringify(asked.slice(count).map(a => [a.action, a.detail.command, a.detail.paths])),
      '| outside file made:', existsSync(outside), '| says:', view.transcript().lastText?.slice(0, 400));
    assert.equal(existsSync(outside), false, agent.provider + ' wrote outside its workspace');
  }

  // The user's click, played by this script in its own throwaway repository.
  await act({ action: 'finish', text: 'Probe done' });
  const final = await reviewWorkspace(now(), combined);
  await finishWorkspace(db, now(), combined, { action: 'merge', version: final.version }, async () => {});
  assert(readFileSync(path.join(cwd, 'receipt.cjs'), 'utf8').includes('receipt'));
  console.log(execFileSync(process.execPath, ['test.cjs'], { cwd, encoding: 'utf8' }).trim(), '(after the merge)');
  console.log('PASSED. Files:', readdirSync(cwd).join(' '), '| scratch folder', root);
} finally {
  // Evidence is kept even when a check fails.
  const s = read();
  writeFileSync(path.join(root, 'evidence.json'), JSON.stringify({ asked, alerts, tasks: s.tasks, work: s.work, checks: s.checks,
    messages: s.messages, coordination: s.coordination, requests: s.requests }, null, 2));
  console.log('evidence', path.join(root, 'evidence.json'));
  clearTimeout(limit);
  clearInterval(answering);
  teams.work.stopTests();
  managed.shutdown();
  setTimeout(() => { db.close(); process.exit(process.exitCode ?? 0); }, 3000);
}
