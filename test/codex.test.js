import { isTuckedAway } from '../src/shared/visibility.js';
import { execFileSync } from 'node:child_process';
import { recordEvent } from '../src/main/adapters/codex/hook-events.js';
import { sessionCapabilities } from '../src/main/session-capabilities.js';
import { transitions } from '../src/main/notify.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRollout, newRollout, feedLine, toSession, toTranscript, parseSessionIndex } from '../src/main/adapters/codex/parse-rollout.js';
import { createCodexAdapter } from '../src/main/adapters/codex/index.js';
import { combineAdapters } from '../src/main/adapters/combined.js';
import { deriveState } from '../src/main/state.js';

// A real Codex 0.174 session (SPIKE.md "Codex CLI"): one turn that ended with an error. Scrubbed of account
// ids and long built-in texts, otherwise as written.
const sample = fs.readFileSync(new URL('../spike/fixtures/codex-rollout-failed-turn.jsonl', import.meta.url), 'utf8');
const lines = sample.split('\n').filter(Boolean);
const ID = '01a25440-a789-7341-a1eb-a89efba55c7f';

test('reads the folder, start time and your first message from a real session', () => {
  const r = parseRollout(sample);
  assert.equal(r.id, ID);
  assert.equal(r.cwd, 'C:\\Projects\\buildspace-codex-spike');
  assert.equal(r.startedAt, Date.parse('2026-12-08T06:04:13.240Z'));
  assert.equal(r.prompt, 'Create a file named hello.txt containing the word hi.'); // not Codex's own context notes
  assert.equal(r.subThread, false);
});

test('a turn is working from task_started until task_complete', () => {
  const r = newRollout();
  for (const l of lines.slice(0, -1)) feedLine(r, l); // everything but the closing event
  const s = toSession(r);
  assert.equal(s.state, 'working');
  assert.equal(deriveState(s).appState, 'working');
  assert.equal(s.key, `codex-${ID}`);
  assert.equal(s.tool, 'codex');
  assert.equal(s.shortId, null);
  assert.equal(s.pid, null);
});

test('a turn that ended with an error is failed, with the reason kept', () => {
  const r = parseRollout(sample);
  assert.equal(toSession(r).state, 'failed');
  assert.match(toTranscript(r).lastText, /^It stopped with an error: example error/);
});

test('a turn that ended cleanly is done (amber until reviewed), and a new turn is working again', () => {
  const r = newRollout();
  for (const l of lines.slice(0, -1)) feedLine(r, l);
  const end = JSON.parse(lines.at(-1));
  end.payload.error = null;
  end.payload.last_agent_message = 'Created hello.txt.';
  feedLine(r, JSON.stringify(end));
  const s = toSession(r);
  assert.equal(s.state, 'done');
  assert.equal(deriveState(s).appState, 'needs-you');
  assert.equal(deriveState(s, { reviewed: true }).appState, 'done');
  assert.equal(toTranscript(r).lastText, 'Created hello.txt.');
  feedLine(r, lines[1]); // task_started
  assert.equal(toSession(r).state, 'working');
});

test('a quiet turn with no process information has unknown status', () => {
  const r = newRollout();
  for (const l of lines.slice(0, -1)) feedLine(r, l);
  assert.equal(toSession(r, { idleForMs: 60 * 1000 }).state, 'working');
  assert.equal(deriveState(toSession(r, { idleForMs: 11 * 60 * 1000 })).appState, 'unknown');
});

test('a shared daemon cannot establish the status of one quiet turn', () => {
  const r = newRollout();
  for (const l of lines.slice(0, -1)) feedLine(r, l);
  assert.equal(deriveState(toSession(r, { idleForMs: 40 * 60 * 1000, codexRunning: true })).appState, 'unknown');
  assert.equal(toSession(r, { idleForMs: 11 * 60 * 1000, codexRunning: false }).state, 'stopped');
  assert.equal(toSession(r, { idleForMs: 60 * 1000, codexRunning: false }).state, 'working'); // just a short pause
  const s = toSession(r, { idleForMs: 5000, now: 1_000_000 });
  assert.deepEqual([s.activeAt, s.resumeId], [995_000, ID]);
});

test('a session that never started a turn is idle; helper threads and bad files are not sessions', () => {
  const r = feedLine(newRollout(), lines[0]);
  assert.equal(deriveState(toSession(r)).appState, 'idle');
  const meta = JSON.parse(lines[0]);
  meta.payload.thread_source = 'subagent';
  assert.equal(toSession(feedLine(newRollout(), JSON.stringify(meta))), null);
  assert.equal(toSession(parseRollout('not json\n{"type":"session_meta"}\n{"type":"event_msg","payload":{"type":"task_started"}}')), null);
  assert.equal(toSession(parseRollout('')), null);
});

test('ids that could be read as a path are refused', () => {
  const meta = JSON.parse(lines[0]);
  meta.payload.id = '..\\..\\evil';
  meta.payload.session_id = '../evil';
  assert.equal(toSession(feedLine(newRollout(), JSON.stringify(meta))), null);
});

test('session names come from the index, later lines winning', () => {
  const names = parseSessionIndex(`{"id":"${ID}","thread_name":"old","updated_at":"x"}\nbroken\n{"id":"${ID}","thread_name":"Create  hello.txt","updated_at":"y"}\n{"id":"../x","thread_name":"no"}`);
  assert.deepEqual([...names], [[ID, 'Create hello.txt']]);
});

function scratchHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'buildspace-codex-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const d = new Date();
  const dir = path.join(home, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
  fs.mkdirSync(dir, { recursive: true });
  return { home, file: path.join(dir, `rollout-2026-12-07T23-04-13-${ID}.jsonl`) };
}

test('the adapter follows a session file as it grows, reading only what is new', async (t) => {
  const { home, file } = scratchHome(t);
  const adapter = createCodexAdapter({ home });
  assert.deepEqual(await adapter.list(), []); // nothing yet

  const half = lines.at(-1).slice(0, 40);
  fs.writeFileSync(file, lines.slice(0, -1).join('\n') + '\n' + half); // closing event half-written
  fs.writeFileSync(path.join(home, 'session_index.jsonl'), `{"id":"${ID}","thread_name":"Create hello.txt","updated_at":"x"}\n`);
  let [s] = await adapter.list();
  assert.equal(s.state, 'working');
  assert.equal(s.name, 'Create hello.txt');

  fs.appendFileSync(file, lines.at(-1).slice(40) + '\n');
  [s] = await adapter.list();
  assert.equal(s.state, 'failed');
  assert.equal((await adapter.readTranscript(s)).prompt, 'Create a file named hello.txt containing the word hi.');
  assert.deepEqual(await adapter.listSubagents(s), []);
  // Reopening it is `codex resume <id>` in a fresh shell, in the session's folder. Nothing else.
  const spec = await adapter.attachSpec(s);
  assert.deepEqual([spec.args.at(-1), spec.cwd], [`codex resume ${ID}`, s.cwd]);
  assert.equal(await adapter.attachSpec({ ...s, key: 'codex-other' }), null);
  assert.equal(await adapter.attachSpec({ ...s, resumeId: null }), null);
  await assert.rejects(() => adapter.stop(s));
  await assert.rejects(() => adapter.remove(s));
});

test('the adapter only asks whether Codex is running for a turn that has gone quiet', async (t) => {
  const { home, file } = scratchHome(t);
  fs.writeFileSync(file, lines.slice(0, -1).join('\n') + '\n');
  let asked = 0;
  const codexRunning = () => (asked++, true);
  assert.equal((await createCodexAdapter({ home, codexRunning }).list())[0].state, 'working');
  assert.equal(asked, 0); // just written: no need to look
  const later = Date.now() + 20 * 60 * 1000;
  assert.equal(deriveState((await createCodexAdapter({ home, codexRunning, now: () => later }).list())[0]).appState, 'unknown');
  assert.equal(asked, 1);
  assert.equal((await createCodexAdapter({ home, codexRunning: () => false, now: () => later }).list())[0].state, 'stopped');
});

test('sessions untouched for hours are not listed, and no Codex folder means no sessions', async (t) => {
  const { home, file } = scratchHome(t);
  fs.writeFileSync(file, sample);
  const later = Date.now() + 9 * 60 * 60 * 1000;
  assert.equal((await createCodexAdapter({ home }).list()).length, 1);
  assert.deepEqual(await createCodexAdapter({ home, now: () => later }).list(), []);
  assert.deepEqual(await createCodexAdapter({ home: path.join(home, 'nope') }).list(), []);
});

test('combined: Codex sessions still show when Claude Code is not installed', async () => {
  const codex = { id: 'codex', list: async () => [{ key: 'codex-1', tool: 'codex' }], readTranscript: async () => 'codex-transcript', stop: async () => { throw new Error('watch only'); } };
  const missing = { id: 'claude-code', list: async () => { throw new Error('spawn claude ENOENT'); }, readTranscript: async () => 'claude-transcript', stop: async () => 'stopped', start: () => 'started' };
  const both = combineAdapters(missing, [codex]);
  assert.deepEqual(await both.list(), [{ key: 'codex-1', tool: 'codex' }]);
  assert.equal(both.start(), 'started'); // Claude Code's own abilities pass through

  const present = { ...missing, list: async () => [{ key: 'c1' }] };
  const all = combineAdapters(present, [codex]);
  assert.deepEqual((await all.list()).map((s) => s.key), ['c1', 'codex-1']);
  assert.equal(await all.readTranscript({ key: 'c1' }), 'claude-transcript');
  assert.equal(await all.readTranscript({ key: 'codex-1', tool: 'codex' }), 'codex-transcript');
  assert.equal(await all.stop({ key: 'c1' }), 'stopped');
  await assert.rejects(() => all.stop({ key: 'codex-1', tool: 'codex' }));

  // The monitor can show partial results. Worktree operations need complete results.
  const broken = { id: 'codex', list: async () => { throw new Error('boom'); } };
  const partial = combineAdapters(present, [broken]);
  assert.deepEqual((await partial.pollProviders()).sessions.map((s) => s.key), ['c1']);
  await assert.rejects(() => partial.list(), /Codex sessions/);
  const failed = combineAdapters({ ...missing, list: () => { throw new Error('bad json'); } }, [codex]);
  assert.deepEqual((await failed.pollProviders()).sessions.map((s) => s.key), ['codex-1']);
  await assert.rejects(() => failed.list(), /Claude Code sessions/);
  await assert.rejects(() => all.stop({ tool: 'unknown' }), /Unknown session provider/);
});

const commandSample = fs.readFileSync(new URL('../spike/fixtures/codex-rollout-command.jsonl', import.meta.url), 'utf8').trim().split('\n');
const hook = (event, extra = {}) => ({ session_id: 'example-session', turn_id: 'example-turn', hook_event_name: event, ...extra });

test('real command rollout tracks a launched process and its later result without exposing input', () => {
  const r = parseRollout(commandSample.slice(0, 3).join('\n'));
  assert.equal(toTranscript(r).steps[0].pending, true);
  for (const line of commandSample.slice(3)) feedLine(r, line);
  const t = toTranscript(r);
  assert.deepEqual(t.steps.map(x => [x.text, x.pending, x.failed]), [['Start command', false, false], ['Check command', false, false]]);
  assert.equal(t.lastText, 'FINISHED');
  assert(!JSON.stringify(t.steps).includes('exec_command'));
  assert.equal(toSession(r).state, 'done');
  feedLine(r, commandSample[1]);
  assert.equal(toTranscript(r).lastText, null);
  assert.deepEqual(toTranscript(r).steps, []);
});

test('question results, failed commands and interrupts have distinct outcomes', () => {
  const r = parseRollout(commandSample.slice(0, 2).join('\n'));
  const item = payload => feedLine(r, JSON.stringify({ type: 'response_item', payload }));
  item({ type: 'function_call', call_id: 'q', name: 'request_user_input' });
  assert.equal(toSession(r).waitingFor, 'your answer');
  item({ type: 'function_call_output', call_id: 'q', output: 'answered' });
  assert.equal(toSession(r).state, 'working');
  item({ type: 'function_call', call_id: 'x', name: 'exec_command' });
  item({ type: 'function_call_output', call_id: 'x', output: '{"exit_code":1}' });
  assert(toTranscript(r).steps.at(-1).failed);
  feedLine(r, '{"type":"event_msg","payload":{"type":"turn_aborted","turn_id":"older"}}');
  assert.equal(toSession(r).state, 'working');
  feedLine(r, '{"type":"event_msg","payload":{"type":"turn_aborted"}}');
  assert.equal(deriveState(toSession(r)).reason, 'Interrupted');
  assert(!isTuckedAway({ rawState: 'stopped', interrupted: toSession(r).interrupted }));
  assert.equal(toSession(r).state, 'stopped');
});

test('optional hook emits no decision, redacts input, isolates turns and triggers one alert', async (t) => {
  const { home, file } = scratchHome(t);
  fs.writeFileSync(file, commandSample.slice(0, 3).join('\n') + '\n');
  const adapter = createCodexAdapter({ home });
  const poll = async () => (await adapter.list())[0];
  const before = await poll();
  assert(!sessionCapabilities(before).detectPermissions);
  await recordEvent(home, hook('PermissionRequest', { turn_id: 'earlier' }));
  assert.equal((await poll()).state, 'working');
  const script = path.resolve(import.meta.dirname, '../scripts/codex-hook.mjs');
  const output = execFileSync(process.execPath, [script], {
    cwd: home, env: { ...process.env, CODEX_HOME: home },
    input: JSON.stringify(hook('PermissionRequest', { tool_input: { command: 'private' } })),
  });
  assert.equal(output.length, 0);
  const dir = path.join(home, 'buildspace-events');
  for (const f of fs.readdirSync(dir)) assert(!fs.readFileSync(path.join(dir, f), 'utf8').includes('private'));
  const blocked = await poll();
  assert.equal(blocked.waitingFor, 'permission prompt');
  assert(!sessionCapabilities(blocked).reply);
  const map = s => new Map([[s.key, { ...deriveState(s), rawState: s.state }]]);
  assert.equal(transitions(map(before), map(blocked))[0].kind, 'needs-you');
  assert.deepEqual(transitions(map(blocked), map(await poll())), []);
  for (const event of ['PostToolUse', 'PreModelRequest', 'Stop']) {
    await recordEvent(home, hook(event));
    assert.equal((await poll()).state, 'working');
    await recordEvent(home, hook('PermissionRequest'));
  }
  fs.appendFileSync(file, commandSample.at(-1) + '\n');
  assert.equal((await poll()).state, 'done');
});

test('helpers belong to their parent and interrupts end pending activity', async (t) => {
  const { home, file } = scratchHome(t);
  fs.writeFileSync(file, commandSample.slice(0, 3).join('\n') + '\n');
  const adapter = createCodexAdapter({ home });
  const event = (name, agent_id) => recordEvent(home, hook(name, { agent_id }));
  await event('SubagentStart', 'helper');
  await event('SubagentStart', 'helper');
  await event('SubagentStart', 'second');
  await event('SubagentStop', 'helper');
  const sessions = await adapter.list();
  assert.equal(sessions.length, 1);
  assert(sessionCapabilities(sessions[0]).helpers);
  assert.deepEqual((await adapter.listSubagents(sessions[0])).map(a => a.finished), [true, false]);
  await event('Interrupt');
  const [s] = await adapter.list();
  assert.equal(s.state, 'stopped');
  assert((await adapter.listSubagents(s)).every(a => a.finished));
  assert.equal((await adapter.readTranscript(s)).steps[0].pending, false);
});

test('a large rollout stays quiet during catch-up and preserves UTF-8 split between polls', async t => {
  const { home, file } = scratchHome(t);
  const adapter = createCodexAdapter({ home });
  const start = commandSample.slice(0, 2).join('\n') + '\n';
  const message = '{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"';
  const padding = 8 * 1024 * 1024 - Buffer.byteLength(start + message) - 2;
  fs.writeFileSync(file, start + ' '.repeat(padding) + '\n' + message + '🎉 done"}}\n');
  assert.deepEqual(await adapter.list(), []);
  const [s] = await adapter.list();
  assert.equal(s.state, 'done');
  assert.equal((await adapter.readTranscript(s)).lastText, '🎉 done');
});

test('a long hook log preserves outstanding requests across helpers and ignores malformed lines', async t => {
  const { home, file } = scratchHome(t);
  fs.writeFileSync(file, commandSample.slice(0, 3).join('\n') + '\n');
  const adapter = createCodexAdapter({ home });
  const poll = async () => (await adapter.list())[0];
  await recordEvent(home, hook('PermissionRequest', { agent_id: 'secret-helper', prompt: 'private' }));
  const dir = path.join(home, 'buildspace-events');
  const log = path.join(dir, fs.readdirSync(dir)[0]);
  assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /secret-helper|private/);
  fs.appendFileSync(log, 'invalid\n' + '{"event":"PostToolUse","agent":null}\n'.repeat(2100));
  assert.equal((await poll()).waitingFor, 'permission prompt');
  await recordEvent(home, hook('PreModelRequest', { agent_id: 'secret-helper' }));
  assert.equal((await poll()).state, 'working');
  await recordEvent(home, hook('PermissionRequest'));
  assert.equal((await poll()).waitingFor, 'permission prompt');
  fs.unlinkSync(log);
  assert.equal((await poll()).state, 'working');
});

test('overlapping safety checks protect a workspace until a large session has caught up', async t => {
  const { home, file } = scratchHome(t);
  fs.writeFileSync(file, commandSample.slice(0, 2).join('\n') + '\n' + ' '.repeat(8 * 1024 * 1024) + '\n' + commandSample.at(-1) + '\n');
  const adapter = combineAdapters(createCodexAdapter({ home }));
  const [guard, live] = await Promise.all([adapter.list(), adapter.pollProviders()]);
  assert.equal(guard[0].turnOpen, true);
  assert.equal(live.sessions[0].state, 'done');
});

test('a rejected command fails its step even when Codex completes the turn normally', () => {
  const fixture = fs.readFileSync(new URL('../spike/fixtures/codex-rollout-rejected.jsonl', import.meta.url), 'utf8');
  const r = parseRollout(fixture);
  const transcript = toTranscript(r);
  assert.equal(toSession(r).state, 'done');
  assert.equal(transcript.lastText, 'Could not run the command.');
  assert.deepEqual(transcript.steps, [{ at: null, text: 'Run command', failed: true, pending: false }]);
  assert(!JSON.stringify(transcript).includes('CreateProcess'));
});

test('error wording inside successful command output cannot override the exit code', () => {
  const r = parseRollout(commandSample.slice(0, 3).join('\n'));
  const response = JSON.parse(commandSample[3]);
  response.payload.output = [{ type: 'input_text', text: JSON.stringify({ exit_code: 0, output: 'Script error:\nexample' }) }];
  feedLine(r, JSON.stringify(response));
  assert.equal(toTranscript(r).steps[0].failed, false);
});

test('a real usage limit is told apart from other errors', () => {
  const r = parseRollout(fs.readFileSync(new URL('../spike/fixtures/codex-rollout-usage-limit.jsonl', import.meta.url), 'utf8'));
  assert.equal(toSession(r).state, 'failed');
  assert.equal(toTranscript(r).error.limit, true);
  assert.match(toTranscript(r).error.text, /hit your usage limit/);
  assert.equal(toTranscript(parseRollout(sample)).error.limit, false);
});

test('Codex’s own reviewer: who answers permission questions, and when it last did', () => {
  const lines = fs.readFileSync(new URL('../spike/fixtures/codex-rollout-auto-review.jsonl', import.meta.url), 'utf8').trim().split('\n');
  const asked = toSession(parseRollout(lines.slice(0, -1).join('\n')));
  assert.deepEqual([asked.autoReview, asked.reviewedAt, asked.state], [true, null, 'working']);
  assert.equal(toSession(parseRollout(lines.join('\n'))).reviewedAt, Date.parse(JSON.parse(lines.at(-1)).timestamp));
  // A review that broke off answered nothing, and the user can switch back during a session.
  assert.equal(toSession(parseRollout(lines.join('\n').replace('"incomplete_error":false', '"incomplete_error":true'))).reviewedAt, null);
  const back = JSON.stringify({ timestamp: '2026-12-24T18:30:00.000Z', type: 'event_msg', payload: { type: 'thread_settings_applied', thread_settings: { approvals_reviewer: 'user' } } });
  assert.equal(toSession(parseRollout([...lines, back].join('\n'))).autoReview, false);
  assert.equal(toSession(parseRollout(sample)).autoReview, false);
});

test('a session file whose time stands still is as fresh as its newest record', async (t) => {
  const { home, file } = scratchHome(t), start = Date.now() - 9 * 60 * 60 * 1000;
  const stamp = (line, ms) => JSON.stringify({ ...JSON.parse(line), timestamp: new Date(ms).toISOString() }) + '\n';
  const freeze = () => fs.utimesSync(file, start / 1000, start / 1000); // as Windows does while Codex has it open
  fs.writeFileSync(file, lines.slice(0, -1).map((l) => stamp(l, start)).join(''));
  freeze();
  const adapter = createCodexAdapter({ home, codexRunning: () => true });
  assert.deepEqual(await adapter.list(), []); // nine hours old
  fs.appendFileSync(file, stamp(lines.at(-2), Date.now() - 5_000));
  freeze();
  const [s] = await adapter.list();
  assert.deepEqual([s.state, s.activity], ['working', 'busy']);
  assert.ok(Date.now() - s.activeAt < 60_000);
  // A record from a clock that runs ahead isn't activity in the future.
  fs.appendFileSync(file, stamp(lines.at(-2), Date.now() + 3_600_000));
  freeze();
  assert.ok((await adapter.list())[0].activeAt <= Date.now());
});
