import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { parseTranscriptText, extractUserPrompt, toSession, toTranscript, safeId } from '../src/main/adapters/antigravity/parse-transcript.js';
import { recordEvent, readEvents } from '../src/main/adapters/antigravity/hook-events.js';
import { createAntigravityAdapter, readSummariesDb, uriToPath } from '../src/main/adapters/antigravity/index.js';
import { combineAdapters } from '../src/main/adapters/combined.js';
import { agyKind, agyResumedId, agyRunning, matchAntigravityTabs } from '../src/main/antigravity-procs.js';
import { processListCommand, parseProcessList, shellCommandSpec } from '../src/main/platform.js';

const ID1 = '8913a164-d4c2-41b1-8d09-4d08c68ce3f3';
const ID2 = '11223344-5566-7788-99aa-bbccddeeff00';
const CHILD = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buildspace-agy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeSummariesDb(dbPath, rows, parents = []) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT,
      workspace_uris TEXT,
      last_modified_time TEXT
    );
    CREATE TABLE conversation_parents (
      conversation_id TEXT PRIMARY KEY,
      parent_id TEXT
    );
  `);
  const ins = db.prepare('INSERT INTO conversation_summaries (conversation_id, title, workspace_uris, last_modified_time) VALUES (?, ?, ?, ?)');
  for (const r of rows) ins.run(r.id, r.title ?? null, r.uris ?? null, r.updatedAt ?? null);
  const insP = db.prepare('INSERT INTO conversation_parents (conversation_id, parent_id) VALUES (?, ?)');
  for (const p of parents) insP.run(p.child, p.parent);
  db.close();
}

const line = (obj) => JSON.stringify(obj) + '\n';

test('extractUserPrompt strips request wrappers and metadata blocks', () => {
  const raw = `<USER_REQUEST>\nAdd Antigravity support.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime here\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\nModel\n</USER_SETTINGS_CHANGE>`;
  assert.equal(extractUserPrompt(raw), 'Add Antigravity support.');
  assert.equal(extractUserPrompt('Plain prompt'), 'Plain prompt');
  assert.equal(extractUserPrompt('   '), null);
});

test('transcript tracks working tool calls, failed commands, questions, helpers and completion', () => {
  const t0 = '2026-12-21T21:10:00Z';
  const t1 = '2026-12-21T21:10:05Z';
  const t2 = '2026-12-21T21:10:10Z';
  const t3 = '2026-12-21T21:10:20Z';
  const t4 = '2026-12-21T21:10:30Z';

  let text = line({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: t0, content: '<USER_REQUEST>\nCheck tests\n</USER_REQUEST>' });
  text += line({
    step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: t1,
    tool_calls: [{ name: 'run_command', args: { CommandLine: 'secret-token --do-thing' } }],
  });
  let r = parseTranscriptText(text, ID1);
  let s = toSession(r, { cwd: '/repo', name: 'Test run', idleForMs: 1000 });
  assert.equal(s.state, 'working');
  assert.equal(s.activity, 'busy');
  assert.equal(s.tool, 'antigravity');
  assert.equal(s.key, `antigravity-${ID1}`);
  // Tool input is never exposed in transcript steps.
  assert.equal(toTranscript(r).steps[0].text, 'Run command');
  assert.equal(toTranscript(r).steps[0].pending, true);
  assert.equal(JSON.stringify(toTranscript(r)).includes('secret-token'), false);

  // Command finishes with nonzero exit code -> step marked failed.
  text += line({ step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', exit_code: 1, created_at: t2, content: 'failed output' });
  r = parseTranscriptText(text, ID1);
  assert.equal(toTranscript(r).steps[0].pending, false);
  assert.equal(toTranscript(r).steps[0].failed, true);

  // Pending ask_question -> blocked / needs-you ("your answer").
  text += line({
    step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: t2,
    tool_calls: [{ name: 'ask_question', args: { questions: [] } }],
  });
  r = parseTranscriptText(text, ID1);
  s = toSession(r, { cwd: '/repo', idleForMs: 1000 });
  assert.equal(s.state, 'blocked');
  assert.equal(s.activity, 'waiting');
  assert.equal(s.waitingFor, 'your answer');

  // Helper spawned and question answered.
  text += line({ step_index: 4, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: t3, content: 'option A' });
  text += line({
    step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: t3,
    tool_calls: [{ name: 'invoke_subagent', args: { Role: 'Codebase Researcher' } }],
  });
  r = parseTranscriptText(text, ID1);
  assert.equal(r.helpers.length, 1);
  assert.equal(r.helpers[0].description, 'Codebase Researcher');
  assert.equal(r.helpers[0].finished, false);

  // Closing text reply with no tool calls finishes the turn.
  text += line({ step_index: 6, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: t3, content: 'helper done' });
  text += line({ step_index: 7, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: t4, content: 'All done.' });
  r = parseTranscriptText(text, ID1);
  s = toSession(r, { cwd: '/repo', idleForMs: 1000 });
  assert.equal(s.state, 'done');
  assert.equal(s.activity, 'idle');
  assert.equal(toTranscript(r).lastText, 'All done.');
  assert.equal(toTranscript(r).prompt, 'Check tests');
  assert.equal(r.helpers[0].finished, true);
});

test('quiet turn status distinguishes unknown, stopped, and running', () => {
  const r = parseTranscriptText(line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-21T20:00:00Z', content: 'hi' }), ID1);
  const idleForMs = 15 * 60 * 1000;
  assert.equal(toSession(r, { cwd: '/repo', idleForMs, agyRunning: null }).state, null);
  assert.equal(toSession(r, { cwd: '/repo', idleForMs, agyRunning: null }).activity, null);
  assert.equal(toSession(r, { cwd: '/repo', idleForMs, agyRunning: false }).state, 'stopped');
  // A running CLI/server alone cannot prove a specific quiet turn is still active.
  assert.equal(toSession(r, { cwd: '/repo', idleForMs, agyRunning: true }).state, null);
  assert.equal(toSession(r, { cwd: '/repo', idleForMs, agyRunning: true }).activity, null);
});

test('interrupts and errors end the turn distinctly, and unsafe IDs are rejected', () => {
  assert.equal(safeId('../escape'), null);
  const aborted = parseTranscriptText(
    line({ type: 'USER_INPUT', status: 'DONE', content: 'work' }) + line({ type: 'PLANNER_RESPONSE', status: 'CANCELLED' }),
    ID1,
  );
  assert.equal(toSession(aborted, { cwd: '/repo' }).state, 'stopped');
  assert.equal(toSession(aborted, { cwd: '/repo' }).interrupted, true);

  const errored = parseTranscriptText(
    line({ type: 'USER_INPUT', status: 'DONE', content: 'work' }) + line({ type: 'PLANNER_RESPONSE', status: 'ERROR', error: { message: 'boom' } }),
    ID1,
  );
  assert.equal(toSession(errored, { cwd: '/repo' }).state, 'failed');
  assert.equal(toTranscript(errored).lastText, 'It stopped with an error: boom');
});

test('hook events track permission prompts, stop, and store no paths or prompts', async (t) => {
  const home = scratch(t);
  await recordEvent(home, {
    hookEventName: 'PermissionRequest',
    conversationId: ID1,
    workspacePaths: ['C:\\secret\\project'],
    prompt: 'sensitive prompt',
  });
  const ev = await readEvents(home, ID1);
  assert.equal(ev.permission, true);
  assert.equal(ev.lastEvent, 'PermissionRequest');
  const dir = path.join(home, 'buildspace-events');
  const saved = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8');
  assert.equal(saved.includes('secret'), false);
  assert.equal(saved.includes('sensitive'), false);
  assert.equal(saved.includes(ID1), false);

  await recordEvent(home, { hookEventName: 'Stop', conversationId: ID1 });
  const stopped = await readEvents(home, ID1);
  assert.equal(stopped.permission, false);
  assert.equal(stopped.lastEvent, 'Stop');
});

test('uriToPath and readSummariesDb handle file URIs, missing DB, and parent links', (t) => {
  const dir = scratch(t);
  assert.equal(uriToPath(pathToFileURL(dir).href), path.resolve(dir));
  assert.equal(uriToPath('not-a-uri'), null);
  assert.deepEqual(readSummariesDb(path.join(dir, 'missing.db')).meta.size, 0);

  const dbPath = path.join(dir, 'conversation_summaries.db');
  makeSummariesDb(dbPath, [
    { id: ID1, title: 'Main chat', uris: JSON.stringify([pathToFileURL(dir).href]), updatedAt: '2026-12-21T21:00:00Z' },
    { id: CHILD, title: 'Subagent', uris: JSON.stringify([pathToFileURL(dir).href]), updatedAt: '2026-12-21T21:01:00Z' },
  ], [{ child: CHILD, parent: ID1 }]);
  const info = readSummariesDb(dbPath);
  assert.equal(info.meta.get(ID1).title, 'Main chat');
  assert.equal(info.meta.get(ID1).cwd, path.resolve(dir));
  assert.equal(info.children.has(CHILD), true);
});

test('adapter follows transcript growth, ignores children, serves history, and stays watch-only', async (t) => {
  const home = scratch(t);
  const project = scratch(t);
  const logsDir = path.join(home, 'brain', ID1, '.system_generated', 'logs');
  const childDir = path.join(home, 'brain', CHILD, '.system_generated', 'logs');
  const oldDir = path.join(home, 'brain', ID2, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(childDir, { recursive: true });
  fs.mkdirSync(oldDir, { recursive: true });

  const nowMs = Date.parse('2026-12-21T21:10:00Z');
  const oldIso = '2026-12-19T12:00:00Z';
  makeSummariesDb(path.join(home, 'conversation_summaries.db'), [
    { id: ID1, title: 'Live task', uris: JSON.stringify([pathToFileURL(project).href]), updatedAt: '2026-12-21T21:09:00Z' },
    { id: CHILD, title: 'Helper', uris: JSON.stringify([pathToFileURL(project).href]), updatedAt: '2026-12-21T21:09:00Z' },
    { id: ID2, title: 'Old task', uris: JSON.stringify([pathToFileURL(project).href]), updatedAt: oldIso },
  ], [{ child: CHILD, parent: ID1 }]);

  const transcript = path.join(logsDir, 'transcript.jsonl');
  fs.writeFileSync(transcript, line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-21T21:09:00Z', content: '<USER_REQUEST>\nBuild it\n</USER_REQUEST>' }));
  fs.utimesSync(transcript, new Date(nowMs - 5000), new Date(nowMs - 5000));
  const childFile = path.join(childDir, 'transcript.jsonl');
  fs.writeFileSync(childFile, line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', content: 'sub' }));
  fs.utimesSync(childFile, new Date(nowMs - 5000), new Date(nowMs - 5000));

  const adapter = createAntigravityAdapter({ home, now: () => nowMs, platform: 'win32', env: () => ({ SystemRoot: 'C:\\Windows' }) });
  let list = await adapter.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].key, `antigravity-${ID1}`);
  assert.equal(list[0].name, 'Live task');
  assert.equal(list[0].state, 'working');

  // Append completion line -> done.
  fs.appendFileSync(transcript, line({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-21T21:09:59Z', content: 'Finished.' }));
  fs.utimesSync(transcript, new Date(nowMs - 1000), new Date(nowMs - 1000));
  list = await adapter.list();
  assert.equal(list[0].state, 'done');
  assert.equal((await adapter.readTranscript(list[0])).lastText, 'Finished.');

  // Resume spec uses `agy --resume <id>`.
  const spec = await adapter.attachSpec(list[0]);
  assert.deepEqual(spec.args, ['-NoLogo', '-Command', `agy --resume ${ID1}`]);
  assert.equal(spec.cwd, path.resolve(project));
  assert.throws(() => shellCommandSpec(['agy', '--dangerously-skip-permissions'], { platform: 'win32', env: {} }));

  // Watch-only operations refuse.
  await assert.rejects(() => adapter.start(project), /only watched/i);
  await assert.rejects(() => adapter.stop(list[0]), /only watched/i);
  await assert.rejects(() => adapter.remove(list[0]), /only watched/i);

  // Older session shows in history and revalidates before resume.
  const hist = await adapter.history();
  assert.equal(hist.length, 1);
  assert.equal(hist[0].key, `antigravity-${ID2}`);
  assert.equal((await adapter.historicalSession(hist[0].key)).cwd, path.resolve(project));

  // Combined adapter keeps Antigravity working even if Claude Code is missing.
  const combined = combineAdapters({
    id: 'claude-code',
    list: async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
  }, [adapter]);
  const res = await combined.pollProviders();
  assert.deepEqual(res.errors, []);
  assert.equal(res.sessions.length, 1);
  assert.equal(res.sessions[0].tool, 'antigravity');
});

test('missing Antigravity home simply returns no sessions', async (t) => {
  const missing = path.join(scratch(t), 'nope');
  const adapter = createAntigravityAdapter({ home: missing });
  assert.deepEqual(await adapter.list(), []);
  assert.deepEqual(await adapter.history(), []);
});

test('agy process parsing, tab matching, and platform process list', () => {
  const win = processListCommand('win32');
  assert.match(win.args.at(-1), /-like 'codex\*'/);
  assert.match(win.args.at(-1), /-like 'agy\*'/);

  const macOut = [
    '  501   320      01:30 /opt/homebrew/bin/agy --resume ' + ID1,
    '  502   320      02:00 /usr/bin/ssh secret@host',
  ].join('\n');
  const parsed = parseProcessList(macOut, { platform: 'darwin', now: 1_000_000 });
  assert.equal(parsed[0].cmd.includes(ID1), true);
  assert.equal(parsed[1].cmd, '');

  assert.equal(agyKind('"C:\\Users\\you\\AppData\\Local\\agy.exe"'), 'tui');
  assert.equal(agyKind('agy --resume ' + ID1), 'tui');
  assert.equal(agyKind('agy server start'), 'server');
  assert.equal(agyKind('agy usage'), null);
  assert.equal(agyKind('agy --print "hi"'), null);
  assert.equal(agyResumedId(`agy --resume ${ID1.toUpperCase()}`), ID1);
  assert.equal(agyResumedId(`agy --conversation=${ID2}`), ID2);
  assert.equal(agyRunning([{ cmd: 'agy usage' }]), false);
  assert.equal(agyRunning([{ cmd: 'agy server start' }]), true);

  const shells = [{ id: 7, pid: 100, cwd: 'C:\\Repo' }];
  const procs = [{ pid: 101, ppid: 100, startMs: 1000, cmd: `agy.exe --resume ${ID2}` }];
  const sessions = [
    { key: `antigravity-${ID1}`, cwd: 'C:\\Repo', startedAt: 2000, activeAt: 3000 },
    { key: `antigravity-${ID2}`, cwd: 'C:\\Repo', startedAt: 500, activeAt: 1500 },
  ];
  const matched = matchAntigravityTabs({ shells, procs, sessions, platform: 'win32' });
  assert.equal(matched.get(7)?.key, `antigravity-${ID2}`);
});
