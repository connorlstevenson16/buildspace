// Explicitly authorized subscription proof only. Exactly one bounded exchange.
// No project discovery, personal watchers, arbitrary command input or retries.
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { openDb } from '../src/main/db.js';
import { createManagedSessions } from '../src/main/adapters/managed.js';
import { createMonitor } from '../src/main/monitor.js';

if (process.argv[2] !== '--three-turns') throw new Error('Explicit permission for three subscription turns required.');
const root = mkdtempSync(path.join(tmpdir(), 'buildspace-exchange-'));
const cwd = path.join(root, 'project');
mkdirSync(cwd);
process.env.BUDDY_DATA_DIR = root;
execFileSync('git', ['init', '-q'], { cwd });
const file = path.join(root, 'scratch.db');
const db = openDb(file);
const project = db.addProject('diagnostic', cwd);
const managed = createManagedSessions(db);
// Only the two owned conversations are visible to the test monitor.
const monitor = createMonitor({ db, onSnapshot() {}, adapter: {
  list: () => managed.observations(),
  readTranscript: s => managed.transcript(s.key),
  listSubagents: () => [],
} });
const api = db.orchestration(project.id, monitor);
api.configure('orchestrated');
const open = provider => managed.open({ provider, projectId: project.id });
const code = randomBytes(5).toString('hex');
let finalId;
try {
  const sun = await open('claude-code');
  const planet = await open('codex');
  for (const view of [sun, planet]) view.observe(e => {
    if (e.type === 'permission') view.decide(e.request, false).catch(() => {});
    if (e.type === 'result') console.log(view.provider, e.status);
  });
  await monitor.poll();
  const lead = api.enroll({ sessionKey: sun.key, kind: 'sun', name: 'Lead', role: 'reviewer' });
  const worker = api.enroll({ sessionKey: planet.key, kind: 'planet', parent: lead, name: 'Worker', role: 'trace analyst' });
  const run = api.startRun({ lead, objective: 'Diagnose a cache TTL bug. Delegate trace analysis, then summarize the result with its exact trace ID and fix.' });
  const task = 'cache';
  api.user(run).addTask({ id: task, assignee: worker, title: 'Investigate stale cache hits',
    instructions: 'The worker receives the trace in the task description. Ask only for the boundary diagnosis, comparison and regression cases. Preserve the exact trace ID in all findings and the final summary.',
    description: 'Trace ID ' + code + '. Single monotonic clock in seconds. Write at 1000, TTL 60, expiry 1060. No refresh or rounding. Contract valid for age < 60. Reads at 1059 HIT, 1060 HIT, 1061 MISS. Implementation: if (age <= 60) return cached.',
    criteria: 'Include trace ID, cause, proposed comparison and boundary regression test.' });
  api.runState(run, 'running', 'One approved read-only task, one delegation, one report and one summary.');
  const broker = api.communication(run, managed);
  const timer = setTimeout(() => managed.shutdown(), 120000);
  try { finalId = await broker.relay(broker.delegate(task), 3); }
  finally { clearTimeout(timer); }
  const { messages, tasks, dispatch } = api.snapshot();
  assert(!sun.snapshot().events.find(e => e.type === 'delivery').text.includes(code));
  assert(messages[2].content.includes(code) && messages[3].content.includes(code));
  assert.deepEqual(messages.map(m => m.type), ['delegation-request', 'assignment', 'completion', 'summary']);
  assert.deepEqual(messages.map(m => m.sender), [null, lead, worker, lead]);
  assert.equal(messages.at(-1).id, finalId);
  assert.equal(tasks[0].status, 'review');
  assert(dispatch.slice(0, 3).every(d => d.status === 'acknowledged' && d.turn));
  assert(messages[3].content.includes('60'));
  console.log('Verified Claude -> Codex -> Claude. Worker-only trace ID and boundary reached final report.');
  console.log('Summary:', messages[3].content.replaceAll(code, '[trace]').slice(0, 600));
} finally {
  managed.shutdown();
  db.close();
}
const check = openDb(file);
try {
  const snapshot = check.orchestration(project.id).snapshot();
  assert.equal(snapshot.messages.at(-1).id, finalId);
  assert.equal(snapshot.tasks[0].status, 'review');
  console.log('Restart verified. Result awaiting user review.');
} finally { check.close(); }
