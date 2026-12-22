import { createTeamController } from '../src/main/team.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { openDb } from '../src/main/db.js';
import { createMonitor } from '../src/main/monitor.js';
import { combineAdapters } from '../src/main/adapters/combined.js';
import { managedPrograms, PROGRAM_SEARCH, trustedSearch } from '../src/main/platform.js';
import { childEnv } from '../src/main/adapters/claude-code/index.js';
import { inbox, requestTitle } from '../src/shared/team-view.js';
import { managedEnv } from '../src/main/adapters/stdio.js';
import { managedCapabilities } from '../src/main/adapters/managed.js';
import { claudeLogin, includedUsage as claudeUsage, claudeResult } from '../src/main/adapters/claude-code/managed.js';
import { includedUsage, checkedThread, codexActivity } from '../src/main/adapters/codex/managed.js';
import { googleLogin, includedUsage as agyUsage, checkedSession, settings } from '../src/main/adapters/antigravity/managed.js';
import { writeSettings } from '../src/main/adapters/antigravity/managed.js';
import { createWorkspace } from '../src/main/workspaces.js';
import { execFileSync } from 'node:child_process';
import { otherAgentIn } from '../src/main/finish.js';

const frames = JSON.parse(readFileSync(new URL('../spike/fixtures/managed-turns.json', import.meta.url)));
const agy = JSON.parse(readFileSync(new URL('../spike/fixtures/antigravity-acp.json', import.meta.url)));
const account = { type: 'chatgpt', planType: 'pro' };
const quota = { ordinaryUsageAllowed: true, rateLimits: { credits: { hasCredits: false, unlimited: false }, primary: { usedPercent: 12 } } };
const login = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' };
const usage = { rate_limits_available: true, rate_limits: {
  limits: [{ is_active: true, percent: 3 }], spend: { enabled: false }, extra_usage: { is_enabled: false, credits_can_pay: 'no' },
} };
const thread = { thread: { id: 'thread' }, modelProvider: 'openai', approvalPolicy: 'untrusted',
  approvalsReviewer: 'user', sandbox: { type: 'readOnly', networkAccess: false } };

test('provider detection avoids relative paths, scripts and credentials on Windows and Mac', () => {
  const paths = managedPrograms('codex', 'bad;.;C:\\tools', 'win32', 'x64');
  assert.equal(paths[0], 'C:\\tools\\codex.exe');
  assert.match(paths[1], /codex-win32-x64.*windows-msvc.*codex.exe$/);
  assert.deepEqual(managedPrograms('claude', 'relative:/bin:/opt/bin', 'darwin'), ['/bin/claude', '/opt/bin/claude']);
  assert.deepEqual(managedPrograms('other', '/bin', 'darwin'), []);
  assert.deepEqual(managedEnv({ Path: 'safe', CODEX_API_KEY: 'x', CODEX_THREAD_ID: 'x', OPENAI_API_KEY: 'x',
    ANTHROPIC_AUTH_TOKEN: 'x', ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_OAUTH_TOKEN: 'x', NODE_OPTIONS: 'x' }), { Path: 'safe', ...trustedSearch() });
  // Never the current folder, where an agent could leave its own git or npm.
  assert.deepEqual([trustedSearch('win32'), trustedSearch('darwin')], [{ [PROGRAM_SEARCH]: 'buildspace' }, {}]);
  assert.equal(childEnv({ [PROGRAM_SEARCH]: 'buildspace', A: '1' })[PROGRAM_SEARCH], undefined);
  assert.equal(childEnv({ [PROGRAM_SEARCH]: '1' })[PROGRAM_SEARCH], '1');
  assert.deepEqual(managedPrograms('agy', 'C:\\tools', 'win32'), ['C:\\tools\\agy.exe']);
  for (const provider of ['claude-code', 'codex', 'antigravity']) assert.equal(managedCapabilities(provider).managed, true);
  assert.equal(managedCapabilities('other').managed, false);
  assert.equal(managedCapabilities('codex').terminal, false);
});

test('reject API billing, unknown quotas, exhausted plans and credits', () => {
  assert(claudeLogin(JSON.stringify(login)));
  for (const change of [{ loggedIn: false }, { authMethod: 'apiKey' }, { apiProvider: 'other' }, { subscriptionType: null }]) {
    assert(!claudeLogin(JSON.stringify({ ...login, ...change })));
  }
  assert(!claudeLogin('invalid'));
  assert(claudeUsage(usage));
  for (const change of [{ spend: { enabled: true } }, { extra_usage: {} }, { limits: [] },
    { limits: [{ is_active: true, percent: 100 }] }]) {
    assert(!claudeUsage({ ...usage, rate_limits: { ...usage.rate_limits, ...change } }));
  }
  assert(includedUsage(account, quota));
  for (const invalid of [null, { ...account, type: 'apiKey' }, { ...account, planType: 'unknown' }]) {
    assert(!includedUsage(invalid, quota));
  }
  for (const change of [{ credits: { hasCredits: true } }, { secondary: { usedPercent: 100 } },
    { spendControlReached: true }, { credits: null }]) {
    assert(!includedUsage(account, { ...quota, rateLimits: { ...quota.rateLimits, ...change } }));
  }
  assert(!includedUsage(account, { ...quota, ordinaryUsageAllowed: null }));
});

test('reject directory changes, automatic reviewers, permissive policies and private activity', () => {
  const cwd = tmpdir();
  for (const change of [{ approvalsReviewer: 'auto_review' }, { approvalPolicy: 'never' }, { cwd: path.join(cwd, 'other') },
    { sandbox: { type: 'workspaceWrite', networkAccess: false } }, { sandbox: { type: 'readOnly', networkAccess: true } }, { modelProvider: 'other' }]) {
    assert.throws(() => checkedThread({ ...thread, cwd, ...change }, cwd), /policy/);
  }
  // Writing is accepted only when Codex confirms this folder and nothing more.
  const sandbox = { type: 'workspaceWrite', networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true, writableRoots: [] };
  checkedThread({ ...thread, cwd, sandbox }, cwd, 'write');
  checkedThread({ ...thread, cwd, sandbox: { ...sandbox, writableRoots: [cwd] } }, cwd, 'write');
  for (const change of [{ type: 'dangerFullAccess' }, { networkAccess: true }, { networkAccess: undefined }, { excludeSlashTmp: false },
    { excludeTmpdirEnvVar: undefined }, { writableRoots: [path.dirname(cwd)] }, { writableRoots: [cwd, 'C:/other'] }]) {
    assert.throws(() => checkedThread({ ...thread, cwd, sandbox: { ...sandbox, ...change } }, cwd, 'write'), /policy/);
  }
  assert.equal(codexActivity({ type: 'reasoning', id: 'x', content: 'private' }), null);
  assert.equal(claudeResult({ ...frames.claude[1], permission_denials: [{}] }, 'session').status, 'completed');
  assert.equal(claudeResult({ ...frames.claude[1], is_error: true }, 'session').status, 'failed');
});

// Replay only protocol boundaries. No CLI, model or account access during npm test.
function setup(t, provider = 'codex') {
  const cwd = mkdtempSync(path.join(tmpdir(), 'managed-'));
  const db = openDb(':memory:');
  t.after(() => { db.close(); rmSync(cwd, { recursive: true, force: true }); });
  const projectId = db.addProject('test', cwd).id;
  const config = db.orchestration(projectId);
  config.configure('orchestrated');
  const writes = [];
  const transport = { usage: quota };
  function connect(file, args, dir, receive, ended) {
    assert.equal(transport.cwd ?? cwd, dir);
    transport.receive = receive;
    transport.end = ended;
    transport.args = args;
    const session = args[args.indexOf('--session-id') + 1];
    transport.session = provider === 'antigravity' ? transport.session : session;
    return {
      abort: () => ended(null), close: () => ended(0),
      write(frame) {
        writes.push(frame);
        const { method, id } = frame;
        if (frame.type === 'control_request') {
          const init = { account: { apiProvider: 'firstParty', subscriptionType: 'Claude Ultra' },
            current_permission_mode: 'default', capabilities: ['get_usage_detached_v1'] };
          const response = { initialize: init, get_usage: usage, interrupt: {} }[frame.request.subtype];
          queueMicrotask(() => receive({ type: 'control_response', response: { request_id: frame.request_id, subtype: 'success', response } }));
        } else if (method && id != null) {
          const result = { initialize: {}, 'account/read': { account }, 'account/rateLimits/read': transport.usage,
            'thread/start': { ...thread, cwd: dir, ...(frame.params?.sandbox === 'workspace-write' ? { sandbox: transport.sandbox } : {}) }, 'turn/start': { turn: { id: 'turn' } }, 'turn/interrupt': {} }[method];
          if (method.startsWith('session/') || provider === 'antigravity') {
            const reply = { initialize: agy.initialize, 'session/new': { ...agy.session, ...transport.session } }[method];
            if (method === 'session/prompt') transport.prompt = id;
            else queueMicrotask(() => receive({ jsonrpc: '2.0', id, result: reply }));
            return;
          }
          queueMicrotask(() => receive({ id, result }));
        }
      },
    };
  }
  const adapter = combineAdapters({ id: provider, list: async () => [], listSubagents: async () => [] });
  const manager = adapter.bindManaged(db, { resolve: async () => provider, connect, data: path.join(cwd, 'settings'),
    read: async (file, args) => provider !== 'antigravity' ? JSON.stringify(login) : args[0] === 'login' ? agy.login : JSON.stringify(transport.quota ?? agy.usage) });
  t.after(() => manager.shutdown());
  const monitor = createMonitor({ adapter, db, onSnapshot() {} });
  const options = { projectId, provider };
  return { db, cwd, config, manager, monitor, transport, writes, options, open: () => manager.open(options) };
}

test('only known, enabled projects and owned workspaces may start', async t => {
  const { config, manager, options, open, writes } = setup(t);
  await assert.rejects(manager.open({ ...options, workspaceId: 'other' }), /workspace/);
  await assert.rejects(manager.open({ ...options, projectId: 404 }), /orchestrated/);
  await assert.rejects(manager.open({ ...options, provider: 'other' }), /observation/);
  config.configure('manual');
  await assert.rejects(open(), /orchestrated/);
  assert.equal(writes.length, 0);
});

test('owned thread is observable and enrollable, with no duplicate turns or completion from idle', async t => {
  const { open, manager, options, cwd, monitor, transport, writes, db } = setup(t);
  const chat = await open();
  assert.equal(manager.find(options.projectId, chat.key), chat);
  assert.equal(manager.find(404, chat.key), null);
  const seen = [];
  const detach = chat.observe(e => seen.push(e.type));
  const turn = chat.send('test');
  await assert.rejects(chat.send('duplicate'), /unavailable/);
  await untilSent(writes);
  transport.receive({ method: 'thread/status/changed', params: { threadId: 'thread', status: { type: 'idle' } } });
  transport.receive({ method: 'turn/completed', params: { threadId: 'other', turn: { id: 'turn', status: 'completed' } } });
  await monitor.poll();
  assert.equal(monitor.findSession(chat.key).session.state, 'working');
  assert(otherAgentIn([chat.observation()], {}, cwd));
  const api = db.orchestration(options.projectId, monitor);
  api.enroll({ sessionKey: chat.key, kind: 'sun', role: 'plan', name: 'lead' });
  assert.equal(chat.snapshot().busy, true);
  detach();
  frames.codex.forEach(transport.receive);
  assert.equal((await turn).text, 'word');
  await monitor.poll();
  assert.equal(monitor.current().projects[0].sessions[0].lastText, 'word');
  assert.deepEqual(seen, ['user']);
  assert.equal(writes.filter(m => m.method === 'turn/start').length, 1);
  transport.usage = { ...quota, ordinaryUsageAllowed: false };
  await assert.rejects(chat.send('follow-up'), /usage/);
  assert.equal(writes.filter(m => m.method === 'turn/start').length, 1);
  chat.close();
  assert.equal(manager.find(options.projectId, chat.key), null);
});

async function untilSent(writes) {
  // Workspace checks run real Git first, so wait by time, not by turns.
  for (const end = Date.now() + 10000; Date.now() < end;) {
    if (writes.some(m => ['turn/start', 'session/prompt'].includes(m.method) || m.type === 'user')) return;
    await tick();
  }
  assert.fail('No turn submitted');
}

test('requests require the correct turn and expire after a single response or interruption', async t => {
  const { open, transport, writes, cwd } = setup(t);
  const chat = await open();
  const turn = chat.send('test');
  await untilSent(writes);
  const ask = (id, turnId = 'turn') => transport.receive({ id, method: 'item/commandExecution/requestApproval',
    params: { threadId: 'thread', turnId, command: 'test', cwd, itemId: 'item' + id } });
  ask(7, 'wrong');
  assert(writes.at(-1).error);
  ask(8);
  assert.equal(chat.observation().state, 'blocked');
  const request = chat.snapshot().events.at(-1).request;
  assert(!writes.some(m => m.result?.decision));
  await chat.decide(request, false);
  assert.deepEqual(writes.at(-1), { id: 8, result: { decision: 'decline' } });
  await assert.rejects(chat.decide(request, true), /expired/);
  ask(9);
  const stale = chat.snapshot().events.at(-1).request;
  await chat.interrupt();
  assert.equal(chat.snapshot().busy, true);
  transport.receive({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'interrupted' } } });
  assert.equal((await turn).status, 'interrupted');
  await assert.rejects(chat.decide(stale, true), /expired/);
});

test('disconnect never marks an unknown turn successful or sends it again', async t => {
  const { open, transport, writes } = setup(t);
  const chat = await open();
  const turn = chat.send('test');
  await untilSent(writes);
  transport.end(0);
  await assert.rejects(turn, /unknown/);
  await assert.rejects(chat.send('again'), /unavailable/);
  assert.equal(writes.filter(m => m.method === 'turn/start').length, 1);
  assert.equal(chat.snapshot().disconnected, true);
});

test('Claude uses an owned manual stream, filters private blocks and validates session and mode', async t => {
  const { open, transport, writes, config } = setup(t, 'claude-code');
  const chat = await open();
  assert.equal(transport.args[transport.args.indexOf('--permission-mode') + 1], 'manual');
  assert(transport.args.includes('--restricted'));
  await assert.rejects(chat.send('/command'), /ordinary/);
  const turn = chat.send('test');
  await untilSent(writes);
  transport.receive(frames.claude[1]);
  assert(chat.snapshot().busy);
  transport.receive({ type: 'assistant', session_id: transport.session, message: { content: [{ type: 'thinking', text: 'private' }] } });
  const want = id => transport.receive({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Read',
    input: { file_path: 'C:/elsewhere/notes.txt' }, tool_use_id: 'tool-' + id } });
  want('a');
  const [first] = chat.pending();
  assert.equal(first.command, 'Read C:/elsewhere/notes.txt');
  assert.equal(first.action, 'read');
  await chat.decide(first.request, false);
  assert.equal(writes.at(-1).response.response.behavior, 'deny');
  want('b');
  await chat.decide(chat.pending()[0].request, true);
  assert.deepEqual(writes.at(-1).response, { subtype: 'success', request_id: 'b', response: { behavior: 'allow', updatedInput: { file_path: 'C:/elsewhere/notes.txt' } } });
  want('c');
  transport.receive({ type: 'control_cancel_request', request_id: 'c' });
  assert.equal(chat.pending().length, 0);
  for (const frame of frames.claude) transport.receive({ ...frame, session_id: transport.session });
  assert.equal((await turn).text, 'word');
  assert.doesNotMatch(JSON.stringify(chat.snapshot()), /private/);
  config.configure('manual');
  await assert.rejects(chat.send('another'), /mode/);
  assert.equal(writes.filter(m => m.type === 'user').length, 1);
});

// What each AI sends when it wants to change files.
const wantsEdit = {
  codex(transport, cwd, id, files) {
    const params = { threadId: 'thread', turnId: 'turn' };
    transport.receive({ method: 'item/started', params: { ...params, item: { type: 'fileChange', id: 'f' + id, changes: files.map(f => ({ path: f, kind: { type: 'update', move_path: null }, diff: '' })) } } });
    transport.receive({ id, method: 'item/fileChange/requestApproval', params: { ...params, itemId: 'f' + id, reason: null, grantRoot: null } });
  },
  'claude-code'(transport, cwd, id, files) {
    transport.receive({ type: 'control_request', request_id: String(id), request: { subtype: 'can_use_tool', tool_name: 'Edit', input: { file_path: files[0] }, tool_use_id: 't' + id } });
  },
  antigravity(transport, cwd, id, files) {
    transport.receive({ id, method: 'session/request_permission', params: { sessionId: 'session', toolCall: { toolCallId: 'c' + id, title: 'Edit', kind: 'edit', locations: files.map(path => ({ path })) },
      options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
  },
};
for (const provider of Object.keys(wantsEdit)) {
  test(provider + ' edits its own workspace freely and asks about everything else', async t => {
    const { db, cwd, manager, options, transport, writes } = setup(t, provider);
    const git = (...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
    git('init', '-b', 'main');
    git('-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '--allow-empty', '-m', 'start');
    const project = () => db.listProjects()[0];
    const own = await createWorkspace(db, project(), 'Mine');
    const made = await createWorkspace(db, project(), 'Agent: x', { team: id => db.orchestration(options.projectId).addWorkspace(id, null, 'agent') });
    t.after(() => { for (const w of [own, made]) rmSync(w.root, { recursive: true, force: true, maxRetries: 3 }); });
    // Only a workspace BuildSpace made for an agent can be opened for writing.
    for (const workspaceId of [null, own.id]) await assert.rejects(manager.open({ ...options, workspaceId, access: 'write' }), /workspace BuildSpace made/);
    await assert.rejects(manager.open({ ...options, workspaceId: made.id, access: 'all' }), /workspace BuildSpace made/);
    transport.cwd = made.root;
    transport.sandbox = { type: 'workspaceWrite', networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true, writableRoots: [] };
    const chat = await manager.open({ ...options, workspaceId: made.id, access: 'write' });
    assert.equal(chat.capabilities.workspaceWrites, true);
    const line = transport.args.join(' ');
    assert.doesNotMatch(line, /skip-permissions|bypass|acceptEdits|accept-edits|danger|never|Bash|PowerShell/);
    if (provider === 'claude-code') assert.match(line, /--permission-mode manual .*--tools Read,Glob,Grep,Edit,Write /);
    if (provider === 'codex') assert.match(line, /network_access=false/);
    if (provider === 'antigravity') {
      const home = transport.args[transport.args.indexOf('--gemini-dir') + 1];
      assert.equal(path.basename(home), 'write');
      assert.deepEqual(JSON.parse(readFileSync(path.join(home, 'antigravity-cli', 'settings.json'))), writeSettings);
      assert.deepEqual(writeSettings.permissions.ask, settings.permissions.deny);
    }
    const turn = chat.send('test');
    turn.catch(() => {});
    await untilSent(writes);
    const answered = () => writes.at(-1).result?.decision ?? writes.at(-1).result?.outcome?.optionId ?? writes.at(-1).response?.response?.behavior;
    const inside = path.join(made.root, 'src', 'a.js'), outside = path.join(cwd, 'a.js');
    wantsEdit[provider](transport, cwd, 70, [inside]);
    assert.match(answered(), /accept|yes|allow/);
    assert.equal(chat.pending().length, 0);
    assert.deepEqual(chat.snapshot().events.at(-1).paths, [inside]);
    const before = writes.length;
    for (const [i, file] of [outside, path.join(made.root, '.claude', 'settings.json'), path.join(made.root, '.git')].entries()) wantsEdit[provider](transport, cwd, 71 + i, [file]);
    assert.equal(chat.pending().length, 3);
    assert.equal(writes.length, before);
    assert.deepEqual(chat.permitted(), []);
    await chat.decide(chat.pending()[0].request, true);
    assert.deepEqual(chat.permitted(), [outside]);
    await chat.decide(chat.pending()[0].request, false);
    assert.equal(chat.permitted().length, 1);
    // An edit asked for just after Interrupt is void. Throwing here would end the agent.
    chat.interrupt().catch(() => {});
    wantsEdit[provider](transport, cwd, 80, [inside]);
    assert.equal(chat.pending().some(p => p.paths?.includes(inside)), false);
    assert.equal(chat.disconnected, false);
    transport.end(0);
    await assert.rejects(turn, /disconnected|unknown/i);
  });
}

for (const provider of ['codex', 'claude-code', 'antigravity']) {
  test(provider + ' final authorization failure writes no prompt', async t => {
    const { open, writes } = setup(t, provider);
    const chat = await open();
    await assert.rejects(chat.send('stale', () => { throw new Error('taken over'); }), /taken over/);
    assert(!writes.some(f => ['turn/start', 'session/prompt'].includes(f.method) || f.type === 'user'));
    assert(!chat.snapshot().events.some(e => e.type === 'delivery'));
    assert(!chat.snapshot().busy);
  });
}

test('team controller enrolls once, inspects without sending, and preserves direct access in manual mode', async t => {
  const { manager, monitor, transport, options, db, writes } = setup(t);
  const teams = createTeamController({ db, monitor, managed: manager, changed() {} });
  const id = options.projectId;
  const input = { action: 'create', provider: 'codex', role: 'Lead', name: 'Sun', revision: 0, run: null };
  await assert.rejects(teams.act(id, input), /confirmation/);
  const agent = await teams.act(id, { ...input, confirmed: true });
  assert.equal(teams.read(id, agent).agents[0].connected, true);
  assert.equal(teams.read(id, agent).agents[0].session_id, 'thread');
  assert(!writes.some(m => m.method === 'turn/start'));
  await teams.act(id, { action: 'mode', policy: 'manual', run: null, revision: 0 });
  const sent = teams.act(id, { action: 'send', agent, text: 'test', run: null, revision: 1, confirmed: true });
  await untilSent(writes);
  frames.codex.forEach(transport.receive);
  await sent;
  const state = teams.read(id, agent);
  assert.equal(state.agents[0].conversation.at(-1).text, 'word');
  assert.equal(state.agents[0].manual, 1);
  assert.equal(state.policy, 'manual');
  assert.equal(writes.filter(m => m.method === 'turn/start').length, 1);
});

test('Antigravity needs its Google sign-in, included quota and the mode that asks first', () => {
  assert(googleLogin(agy.login));
  assert(!googleLogin('Not signed in.'));
  assert(!googleLogin('Signed in with an API key.'));
  assert(agyUsage(JSON.stringify(agy.usage), 'Gemini Helium (High)'));
  const spent = structuredClone(agy.usage);
  spent.command.data.groups[0].buckets[1].remaining_fraction = 0;
  assert(!agyUsage(JSON.stringify(spent), 'Gemini Helium (High)'));
  spent.command.data.groups.unshift({ ...agy.usage.command.data.groups[0], description: 'Models within this group: Other' });
  assert(agyUsage(JSON.stringify(spent), 'Other (High)'));
  assert(!agyUsage(JSON.stringify(spent), 'Unlisted'));
  for (const raw of ['', '{}', '{"command":{"data":{"groups":[]}}}', 'text']) assert(!agyUsage(raw));
  assert.equal(checkedSession(agy.session).model, 'Gemini Helium (High)');
  for (const mode of ['auto', 'accept-edits', undefined])
    assert.throws(() => checkedSession({ ...agy.session, modes: { currentModeId: mode } }), /asks before/);
  assert.equal(settings.useG1Credits, false);
});

test('Antigravity conversations keep reasoning private, ask through BuildSpace and use its own settings folder', async t => {
  const { open, transport, writes, cwd } = setup(t, 'antigravity');
  const chat = await open();
  assert.equal(chat.key, 'antigravity-session');
  assert(transport.args.includes('--sandbox'));
  assert(!transport.args.some(a => /skip-permissions|accept-edits|^auto$/.test(a)));
  const home = transport.args[transport.args.indexOf('--gemini-dir') + 1];
  assert.equal(path.basename(home), 'read');
  assert.deepEqual(JSON.parse(readFileSync(path.join(home, 'antigravity-cli', 'settings.json'))), settings);
  await assert.rejects(chat.send('/swarm'), /ordinary/);
  const turn = chat.send('test');
  await untilSent(writes);
  const update = u => transport.receive({ method: 'session/update', params: { sessionId: 'session', update: u } });
  const say = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'private' } });
  say('Let me look.');
  update({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Run tests', kind: 'execute' });
  const ask = (id, sessionId = 'session') => transport.receive({ id, method: 'session/request_permission', params: { sessionId,
    toolCall: { toolCallId: 'c' + id, title: 'Run tests', kind: 'execute', rawInput: { command: 'npm test' } },
    options: [{ optionId: 'always', kind: 'allow_always' }, { optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
  ask(50, 'other');
  assert.equal(writes.at(-1).error.code, -32601);
  ask(51);
  const [request] = chat.pending();
  assert.equal(request.command, 'npm test');
  assert.equal(request.canAccept, true);
  await chat.decide(request.request, true);
  assert.deepEqual(writes.at(-1).result, { outcome: { outcome: 'selected', optionId: 'yes' } });
  transport.receive({ id: 52, method: 'fs/write_text_file', params: { sessionId: 'session', path: path.join(cwd, 'x'), content: '' } });
  assert(writes.at(-1).error);
  say('{"type":"completion",');
  say('"content":"done"}');
  transport.receive({ id: transport.prompt, result: { stopReason: 'end_turn' } });
  assert.equal((await turn).text, '{"type":"completion","content":"done"}');
  assert.doesNotMatch(JSON.stringify(chat.snapshot()), /private/);
  transport.quota = {};
  await assert.rejects(chat.send('again'), /quota/);
});

test('denying an Antigravity request ends its turn, and says why', async t => {
  const { open, transport, writes, cwd } = setup(t, 'antigravity');
  const chat = await open(), turn = chat.send('test');
  await untilSent(writes);
  // The input fields a real write request carried on 2026-12-21. The rest is ACP v1.
  transport.receive({ id: 60, method: 'session/request_permission', params: { sessionId: 'session',
    toolCall: { toolCallId: 'c60', title: 'Write outside.txt', kind: 'edit', locations: [{ path: path.join(cwd, '..', 'outside.txt') }],
      rawInput: { Content: 'hello', Overwrite: false, Path: path.join(cwd, '..', 'outside.txt') } },
    options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
  assert.equal(chat.pending()[0].command, 'Write outside.txt');
  await chat.decide(chat.pending()[0].request, false);
  transport.receive({ id: transport.prompt, result: { stopReason: 'cancelled' } });
  const result = await turn;
  assert.equal(result.status, 'interrupted');
  assert.match(result.error, /because a request was denied/);
  assert.match(chat.transcript().lastText, /because a request was denied/);
});

test('Antigravity stops if its mode changes, and never starts beside project hooks', async t => {
  const { open, transport, writes, cwd } = setup(t, 'antigravity');
  const chat = await open();
  const turn = chat.send('test');
  await untilSent(writes);
  transport.receive({ method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'current_mode_update', currentModeId: 'auto' } } });
  await assert.rejects(turn, /unknown/);
  assert(chat.disconnected);
  mkdirSync(path.join(cwd, '.agents'));
  writeFileSync(path.join(cwd, '.agents', 'hooks.json'), '{}');
  await assert.rejects(open(), /hooks/);
});

test('every permission request is saved with its exact action, and only the user decides it', async t => {
  const { manager, monitor, transport, options, db, writes, cwd } = setup(t);
  const id = options.projectId;
  const teams = createTeamController({ db, monitor, managed: manager, changed() {} });
  const agent = await teams.act(id, { action: 'create', provider: 'codex', role: 'Lead', name: 'Nova', revision: 0, run: null, confirmed: true });
  const revision = () => teams.read(id).revision;
  const sent = teams.act(id, { action: 'send', agent, text: 'test', run: null, revision: revision(), confirmed: true });
  await untilSent(writes);
  const ask = n => transport.receive({ id: n, method: 'item/commandExecution/requestApproval',
    params: { threadId: 'thread', turnId: 'turn', command: 'npm run build', reason: 'Check the build', cwd, itemId: 'item' + n } });
  ask(60);
  await tick();
  let { waiting } = inbox(teams.read(id));
  assert.equal(waiting[0].detail.command, 'npm run build');
  assert.equal(requestTitle(waiting[0], teams.read(id).agents), 'Nova wants to run a command');
  assert.equal(teams.read(id).events.at(-1).detail, 'npm run build');
  const decide = extra => teams.act(id, { action: 'decision', agent, request: waiting[0].id, allowed: true, run: null, revision: revision(), ...extra });
  await assert.rejects(decide(), /confirmation/);
  assert(!writes.some(w => w.result?.decision));
  await decide({ confirmed: true });
  assert.deepEqual(writes.at(-1), { id: 60, result: { decision: 'accept' } });
  await assert.rejects(decide({ confirmed: true }), /unavailable/);
  ask(61);
  frames.codex.forEach(transport.receive);
  await sent;
  await tick();
  assert.deepEqual(teams.read(id).requests.map(r => r.status), ['allowed', 'expired']);
  assert.equal(inbox(teams.read(id)).waiting.length, 0);
});
