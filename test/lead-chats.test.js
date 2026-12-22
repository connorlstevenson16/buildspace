import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { leadChats, quitIn } from '../src/main/lead-chats.js';
import { createClaudeCodeAdapter } from '../src/main/adapters/claude-code/index.js';
import { parseAgentsJson } from '../src/main/adapters/claude-code/parse-agents.js';
import { copyWork } from '../src/main/crew-copies.js';
import { git } from '../src/main/git.js';

const chat = (key, more = {}) => ({ key, name: key, tool: 'claude-code', kind: 'background', appState: 'idle', alive: true, activeAt: 1, ...more });
const list = (sessions, more = {}) => leadChats({ sessions, here: () => false, ...more });

test('the user’s own chats can lead, but nobody’s agent and not the orchestrator itself', () => {
  const found = list([chat('main', { activeAt: 5 }), chat('lead'), chat('agent'), chat('copy', { workspaceId: 'w1' }), chat('old', { alive: false, activeAt: 3 }), chat('panel', { kind: 'structured' })],
    { lead: 'lead', agents: new Set(['agent', 'gone-agent']), copies: ['Data'],
      saved: [{ key: 'saved', name: 'Plan', tool: 'codex', activeAt: 9 }, { key: 'main', name: 'twice' }, { key: 'gone-agent' }, { key: 'in-copy', worktree: 'Data' }] });
  assert.deepEqual(found.map(c => [c.key, c.open]), [['saved', false], ['main', true], ['old', false]]);
  assert.ok(found.every(c => c.cannot === null));
});

test('a chat is never taken in the middle of something, or out of a window that isn’t ours', () => {
  const why = (more, here = false) => list([chat('x', more)], { here: () => here })[0].cannot;
  assert.match(why({ appState: 'working' }), /still working/);
  assert.match(why({ appState: 'needs-you', waitingFor: 'permission prompt' }), /waiting for your answer/);
  assert.match(why({ kind: 'interactive' }), /outside BuildSpace/);
  assert.equal(why({ kind: 'interactive' }, true), null);
  assert.equal(why({ kind: 'interactive', alive: false }), null);
  assert.equal(why({ appState: 'needs-you' }), null); // finished, not looked at yet
});

test('a program in a terminal is asked to quit, and it’s only gone when it really is', async () => {
  const typed = [];
  let looks = 0;
  assert.equal(await quitIn(t => typed.push(t), () => ++looks > 2, { pause: 0, every: 0 }), true);
  assert.deepEqual(typed, ['\x03', '\x03']); // nothing else is ever typed
  assert.equal(await quitIn(() => {}, () => false, { pause: 0, every: 0, tries: 3 }), false);
});

test('a stopped background chat that goes on in a terminal is one chat, the running one', () => {
  const rows = parseAgentsJson(JSON.stringify([
    { id: 'aaaaaaaa', sessionId: 'aaaaaaaa-1', cwd: '/p', kind: 'background', state: 'stopped', name: 'Main' },
    { pid: 7, sessionId: 'aaaaaaaa-1', cwd: '/p/.claude/worktrees/Main', kind: 'interactive', status: 'idle', name: 'Main' }, { sessionId: 'b', cwd: '/p' }]));
  assert.deepEqual(rows.map(s => [s.key, s.kind, s.pid]), [['aaaaaaaa-1', 'interactive', 7], ['b', 'interactive', null]]);
});

test('only conversations of this project and its worktrees count as saved', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'buildspace-saved-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const project = path.resolve('/code/my app'), folder = p => p.replace(/[^a-zA-Z0-9]/g, '-');
  for (const [dir, file] of [[project, 'a.jsonl'], [path.join(project, '.claude', 'worktrees', 'Main'), 'b.jsonl'], [project + '-two', 'c.jsonl'], [project, 'notes.txt']]) {
    fs.mkdirSync(path.join(home, 'projects', folder(dir)), { recursive: true });
    fs.writeFileSync(path.join(home, 'projects', folder(dir), file), '');
  }
  assert.deepEqual([...await createClaudeCodeAdapter({ claudeHome: home }).savedIn(project)].sort(), ['a', 'b']);
  assert.equal((await createClaudeCodeAdapter({ claudeHome: path.join(home, 'none') }).savedIn(project)).size, 0);
});

test('a chat with its own worktree says how far it is from the project’s branch', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buildspace-standing-')), project = { path: path.join(dir, 'app') };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(project.path);
  const run = (at, ...args) => git(at, ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args]);
  await run(project.path, 'init', '-q', '-b', 'main');
  await run(project.path, 'commit', '-q', '--allow-empty', '-m', 'start');
  const own = path.join(project.path, '.claude', 'worktrees', 'Main');
  await run(project.path, 'worktree', 'add', '-q', '-b', 'architect/next', own);
  assert.deepEqual(await copyWork.standing(project, 'Main'), { branch: 'architect/next', base: 'main', ahead: 0, unsaved: 0 });
  await run(own, 'commit', '-q', '--allow-empty', '-m', 'more');
  fs.writeFileSync(path.join(own, 'AGENTS.md'), 'x');
  assert.deepEqual(await copyWork.standing(project, 'Main'), { branch: 'architect/next', base: 'main', ahead: 1, unsaved: 1 });
  for (const none of [null, 'Gone', '..', '../..']) assert.equal(await copyWork.standing(project, none), null);
});
