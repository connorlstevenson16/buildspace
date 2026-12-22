// Requires separate user authorization for one five-turn subscription proof.
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { openDb } from '../src/main/db.js';
import { createManagedSessions } from '../src/main/adapters/managed.js';
import { createMonitor } from '../src/main/monitor.js';
import { createTeamController } from '../src/main/team.js';

if (process.argv[2] !== '--five-turns') throw new Error('Explicit permission for five turns required.');
const root = mkdtempSync(path.join(tmpdir(), 'buildspace-coordination-'));
const cwd = path.join(root, 'project');
mkdirSync(cwd);
process.env.BUDDY_DATA_DIR = root;
execFileSync('git', ['init', '-q'], { cwd });
const trace = randomBytes(5).toString('hex');
writeFileSync(path.join(cwd, 'README.md'), 'Trace ' + trace + '. Single monotonic clock in seconds. Write at 1000, TTL 60, expiry 1060. No refresh or rounding. Valid for age < 60. Reads at 1059 HIT, 1060 HIT, 1061 MISS. Current comparison age <= 60.');
const file = path.join(root, 'scratch.db');
const db = openDb(file), project = db.addProject('disposable', cwd);
const managed = createManagedSessions(db);
const monitor = createMonitor({ db, onSnapshot() {}, adapter: {
  list: () => managed.observations(), readTranscript: s => managed.transcript(s.key), listSubagents: () => [],
} });
const controller = createTeamController({ db, managed, monitor, changed() {} });
const read = () => controller.read(project.id);
const act = args => controller.act(project.id, { run: null, revision: read().revision, confirmed: true, ...args });
const timer = setTimeout(() => managed.shutdown(), 180000);
try {
  await act({ action: 'mode', policy: 'autonomous' });
  const lead = await act({ action: 'create', name: 'Lead', role: 'Reviewer', provider: 'claude-code' });
  await act({ action: 'plan', agent: lead, paths: 'README.md', providers: 'codex',
    turns: 5, minutes: 3, concurrency: 1, automatic: true,
    text: 'Propose exactly one new Codex planet and one task. Diagnose the cache boundary bug in the supplied README. Scope strictly to the comparison and a proposed boundary test. Include the exact trace ID in every report and the final review. No tools.' });
  const s = read();
  assert.equal(s.agents.length, 2);
  assert.equal(s.agents[1].provider, 'codex');
  assert.equal(s.agents[1].parent, lead);
  assert.equal(s.coordination.used, 5);
  assert.equal(s.tasks[0].status, 'review');
  assert.equal(s.messages[2].sender, s.agents[1].id);
  assert.equal(s.messages[2].type, 'completion');
  assert(s.messages[2].content.includes(trace));
  assert(s.coordination.report.includes(trace) && s.coordination.report.includes('60'));
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' }).trim(), '?? README.md');
  console.log('Five turns. Automatically provisioned worker, delegated, reviewed and consolidated. Task awaiting user review.');
} finally {
  clearTimeout(timer);
  managed.shutdown();
  db.close();
}
const check = openDb(file);
try {
  const api = check.orchestration(project.id);
  const run = api.snapshot().runs[0];
  assert.equal(run.status, 'paused');
  assert.equal(api.coordination(run.id).used, 5);
  assert(api.coordination(run.id).report.includes(trace));
  console.log('Verified paused recovery and persisted review.');
} finally { check.close(); }
