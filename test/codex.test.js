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

test('a running turn whose file went quiet is shown as stopped, not working forever', () => {
  const r = newRollout();
  for (const l of lines.slice(0, -1)) feedLine(r, l);
  assert.equal(toSession(r, { idleForMs: 60 * 1000 }).state, 'working');
  assert.equal(toSession(r, { idleForMs: 11 * 60 * 1000 }).state, 'stopped'); // not known whether Codex runs
});

test('a quiet turn stays working while Codex is still running (its background server finishes it)', () => {
  const r = newRollout();
  for (const l of lines.slice(0, -1)) feedLine(r, l);
  assert.equal(toSession(r, { idleForMs: 40 * 60 * 1000, codexRunning: true }).state, 'working');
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
  assert.equal((await createCodexAdapter({ home, codexRunning, now: () => later }).list())[0].state, 'working');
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
