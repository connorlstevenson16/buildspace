// Small pieces of the team: typing, alerts, Codex's queue, memory, the command's words and the migration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NEWS, queueNews } from '../src/main/adapters/codex/queue.js';
import { typedByHand } from '../src/main/crew-mail.js';
import { openDb } from '../src/main/db.js';
import { createLinks } from '../src/main/link.js';
import { teamWants } from '../src/main/notify.js';
import { aiCommandSpec, availableMemory } from '../src/main/platform.js';
import { askText, crewGalaxy, holdText, joinText, memberLine, modeLabel, taskOf } from '../src/shared/crew-view.js';

test('a terminal answering by itself doesn’t count as someone typing', () => {
  for (const s of ['a', '\r', '\x1b[A', '\x03', 'hello', '\x1b[200~pasted\x1b[201~', ' ']) assert.equal(typedByHand(s), true, JSON.stringify(s));
  for (const s of ['\x1b[12;40R', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[I', '\x1b[O', '\x1b[<35;12;9M', '\x1b[?2026;2$y', '\x1b]11;rgb:0a0a/0b0b/0c0c\x1b\\', '\x1b[?1u', '\x1b[I\x1b[12;1R', '', null]) assert.equal(typedByHand(s), false, JSON.stringify(s));
});

test('while a team works, only what you chose makes a sound', () => {
  const ask = (kind, role, how) => teamWants({ kind }, role, { 'alerts.team': how });
  const agent = { lead: false, busy: true }, lead = { lead: true, busy: true };
  assert.equal(ask('finished', null, 'quiet'), true); // sessions outside a team aren't affected
  assert.equal(ask('finished', { lead: true, busy: false }, 'lead'), true);
  assert.deepEqual(['finished', 'needs-you', 'failed'].map(k => ask(k, agent, 'important')), [false, true, true]);
  assert.deepEqual(['finished', 'needs-you', 'failed'].map(k => ask(k, agent, 'lead')), [false, true, false]);
  assert.equal(ask('failed', lead, 'lead'), true);
  assert.equal(ask('finished', agent, 'all'), true);
  assert.equal(ask('needs-you', agent, 'quiet'), false);
  // What was announced as news isn't announced again as a finished turn. Everything else still is.
  assert.deepEqual(['finished', 'needs-you', 'failed'].map(k => ask(k, { lead: true, busy: false, told: true }, 'all')), [false, true, true]);
});

test('Codex is woken with one fixed sentence, for a real conversation only', async () => {
  const runs = [], run = (file, args, _o, done) => { runs.push([file, args]); done(null, '', ''); };
  const id = '0193c1a2-7f00-7abc-8def-0123456789ab';
  assert.equal(await queueNews(id, { cwd: 'C:\\demo', env: {}, run, platform: 'win32' }), true);
  assert.equal(await queueNews(id, { cwd: '/demo', env: { SHELL: '/bin/zsh' }, run, platform: 'darwin' }), true);
  for (const [, args] of runs) { assert.ok(args.at(-1).includes(id)); assert.ok(args.at(-1).includes('codex') && args.at(-1).includes('queue')); assert.ok(args.at(-1).includes(NEWS)); }
  assert.doesNotMatch(NEWS, /["'`$\\;&|<>]/);
  for (const bad of [null, '', 'x; rm -rf /', id + '"', '../' + id]) assert.equal(await queueNews(bad, { cwd: '.', env: {}, run, platform: 'win32' }), false);
  assert.equal(runs.length, 2);
  assert.equal(await queueNews(id, { cwd: '.', env: {}, run: (_f, _a, _o, done) => done(new Error('no')), platform: 'win32' }), false); // never claimed as delivered
});

test('one-off AI commands and free memory, on Windows and a Mac', async () => {
  const win = aiCommandSpec(['codex', 'queue'], { platform: 'win32', env: { SystemRoot: 'C:\\Windows' } }), mac = aiCommandSpec(['codex', 'queue'], { platform: 'darwin', env: { SHELL: '/bin/zsh' } });
  assert.ok(win.args.includes('-NonInteractive') && win.args.at(-1).endsWith('exit $LASTEXITCODE'));
  assert.deepEqual(mac.args.slice(0, 2), ['-l', '-c']);
  assert.doesNotMatch(mac.args.at(-1), /exec /);
  assert.equal(await availableMemory({ platform: 'win32', free: () => 5 }), 5);
  const mem = text => availableMemory({ platform: 'darwin', total: () => 1000, run: (file, args, _o, done) => { assert.deepEqual([file, args], ['/usr/bin/memory_pressure', ['-Q']]); done(text ? null : new Error('x'), text); } });
  assert.equal(await mem('System-wide memory free percentage: 41%\n'), 410);
  assert.equal(await mem(''), null);
  assert.equal(await mem('something new'), null);
});

test('AIs can leave out --task and --report, and nothing extra gets through', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bs-words-')), seen = [];
  const links = createLinks({ root, every: 15, handle: async (_who, r) => { seen.push(r); return 'ok'; } }), link = links.add('one');
  t.after(() => { links.close(); rmSync(root, { recursive: true, force: true, maxRetries: 3 }); });
  const cli = path.resolve(import.meta.dirname, '../src/cli/buildspace.mjs');
  const run = (...args) => new Promise(done => execFile(process.execPath, [cli, ...args], { env: { ...process.env, BUILDSPACE_LINK: link, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true }, (e, out, err) => done(out + err)));
  for (const words of [['task', 'Data', '--with', 'claude', 'Import it now'], ['tell', 'My', 'agent', 'Use a CSV'], ['answer', 'Data', '--task', 'CSV'], ['done', 'It works now'], ['done', '--report', 'It works'], ['checks', 'npm test'], ['ask', 'Which one is it?'], ['accept', 'Try', 'it all']]) await run(...words);
  assert.deepEqual(seen.map(r => [r.command, r.args]), [
    ['task', { name: 'Data', with: 'claude', task: 'Import it now' }], ['tell', { name: 'My agent', task: 'Use a CSV' }], ['answer', { name: 'Data', task: 'CSV' }],
    ['done', { report: 'It works now' }], ['done', { report: 'It works' }], ['checks', { task: 'npm test' }], ['ask', { name: 'Which one is it?' }], ['accept', { name: 'Try it all' }]]);
});

test('settings for one launch never loosen anything', () => {
  const read = f => JSON.parse(readFileSync(new URL('../src/cli/' + f, import.meta.url), 'utf8'));
  const lead = read('claude-hooks.json'), agent = read('claude-agent.json');
  // Pushing asks in every mode, and in both of its shells.
  const ask = lead.permissions.ask;
  for (const shell of ['Bash', 'PowerShell']) for (const form of ['git push *', 'git -C * push *', 'git -c * push *']) assert.ok(ask.includes(shell + '(' + form + ')'));
  assert.deepEqual(lead.permissions, { allow: ['Bash(buildspace *)'], ask });
  // Only its own folder. `Edit(*)` would mean every folder in older versions of Claude Code.
  assert.deepEqual(agent.permissions, { allow: ['Edit(./**)', 'Bash(buildspace *)'], ask, blockWritesOutsideWorkingDirectories: true });
  assert.deepEqual(agent.hooks, lead.hooks);
  // Without it, ← in an empty message box moves the chat out of its terminal, under a new id (SPIKE.md).
  for (const s of [lead, agent]) assert.equal(s.disableAgentView, true);
  for (const s of [lead, agent]) assert.deepEqual(Object.keys(s).sort(), ['disableAgentView', 'hooks', 'permissions']);
  for (const h of Object.values(lead.hooks).flat().flatMap(x => x.hooks)) assert.match(h.command, /^buildspace hook(-\w+)?$/);
  const all = ['crew-terminals.js', 'crew.js', 'crew-work.js', 'adapters/codex/queue.js', 'adapters/antigravity/terminal-settings.js'].map(f => readFileSync(new URL('../src/main/' + f, import.meta.url), 'utf8')).join('');
  assert.doesNotMatch(all, /dangerously|bypassPermissions|accept-?Edits|trust-hook|skip-hook|yolo|full-auto|always-proceed|proceed-in-sandbox/i);
});

test('an older database keeps everything and gains the team’s tables once', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bs-mig-')), file = path.join(root, 'x.db');
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  let db = openDb(file); const p = db.addProject('Demo', 'C:\\demo'); db.crew().noteUpdate?.({}); db.close();
  const raw = new DatabaseSync(file), now = raw.prepare('PRAGMA user_version').get().user_version;
  assert.equal(now, 16);
  const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'crew_%' AND name <> 'crew_updates'").all().map(r => r.name);
  for (const name of tables) raw.exec('DROP TABLE ' + name);
  raw.exec('ALTER TABLE session_meta DROP COLUMN reviewed_completion; ALTER TABLE crew_updates DROP COLUMN quiet; PRAGMA user_version=11'); raw.close();
  db = openDb(file);
  assert.deepEqual([db.listProjects()[0].name, db.crew().rules(p.id).mode, db.crew().tasks(p.id)], ['Demo', 'approval', []]); // nothing runs by itself until it's switched on
  db.close(); db = openDb(file); db.close();
});

test('what the window says about a team', () => {
  const t = (o = {}) => ({ id: 1, name: 'Import', agent: 'Data', tool: 'codex', workspace: 'w1', state: 'working', label: 'Working', detail: null, after: [], ...o });
  const team = (o = {}) => ({ mode: 'approval', hold: null, asks: [], held: [], stuck: [], tasks: [], goal: null, ...o });
  const lead = { id: 'l', kind: 'orchestrator', workspace: null, term: 1, session: 's1', name: 'Orchestrator' }, data = { id: 'd', kind: 'agent', workspace: 'w1', term: 2, session: 's2', name: 'Data' };
  assert.deepEqual([modeLabel(null), modeLabel(team()), modeLabel(team({ hold: 'paused' })), holdText(team({ hold: 'paused', reason: 'x' }))], ['', 'Approval-based', 'Paused', 'Paused: x']);
  const plan = { kind: 'plan', from: 'the orchestrator', tasks: [t({ state: 'approval' }), t({ id: 2, agent: 'Page' })] };
  assert.equal(askText(plan).line, 'Has a plan: 2 tasks, 2 agents');
  const goesOn = { kind: 'plan', from: 'the orchestrator', tasks: [t({ join: 'known', busy: 'Import' })] };
  assert.equal(askText(goesOn).title, 'Let Data go on with this?');
  assert.match(askText({ ...goesOn, tasks: [...goesOn.tasks, t({ agent: 'Page', join: 'new' })] }).body, /wants 1 new agent and Data to go on for these 2 tasks/);
  assert.deepEqual([joinText(goesOn.tasks[0]).text, joinText({ join: 'new', why: 'Fresh look' }).text, joinText({})], ['Continues in Data, after Import', 'New agent: Fresh look', null]);
  assert.match(askText({ kind: 'switch', tool: 'claude-code', task: t() }).title, /Claude Code take over/);
  assert.deepEqual(memberLine(team({ news: true, goal: { state: 'running' }, tasks: [t()] }), lead), { text: 'Has news for you', you: true });
  assert.deepEqual(memberLine(team({ asks: [plan] }), lead), { text: 'Has a plan: 2 tasks, 2 agents', you: true });
  assert.deepEqual(memberLine(team({ goal: { state: 'running' }, tasks: [t({ state: 'completed' }), t({ state: 'cancelled' }), t()] }), lead), { text: '1 of 2 done' });
  assert.equal(memberLine(team({ tasks: [t()] }), data), null); // its session already says that it works
  assert.deepEqual(memberLine(team({ tasks: [t({ state: 'user', label: 'Waiting for you' })] }), data), { text: 'Waiting for you', you: true });
  assert.deepEqual(memberLine(team({ held: ['w1'], tasks: [t()] }), data), { text: 'You have control', held: true });
  assert.equal(taskOf(team({ tasks: [t({ state: 'completed' })] }), data), null);
  const signals = [{ from: 'w1', to: 'lead', start: 0 }], scene = crewGalaxy({ sessions: [{ key: 's1', appState: 'idle' }, { key: 's2', appState: 'working' }] }, [lead, data], null, team({ held: ['w1'] }), signals);
  assert.deepEqual([scene.sun.agentId, scene.sessions[0].agentId, scene.sessions[0].manual, scene.pulses], ['lead', 'w1', true, signals]);
});
