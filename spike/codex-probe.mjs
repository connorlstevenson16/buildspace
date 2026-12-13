/** Offline protocol check. Pass the path to the native Codex executable. No model turns. */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';

const bin = process.argv[2];
assert(bin && path.isAbsolute(bin), 'Pass the absolute path to the Codex executable');
const root = mkdtempSync(path.join(tmpdir(), 'buildspace-protocol-'));
console.log('Scratch directory:', root);
const cwd = path.join(root, 'repo');
const home = path.join(root, 'home');
const data = path.join(root, 'data');
for (const dir of [cwd, home, data]) mkdirSync(dir);
const env = { CODEX_HOME: home, BUDDY_DATA_DIR: data };
for (const [key, value] of Object.entries(process.env)) {
  if (/^(path|pathext|systemroot|comspec|temp|tmp|home|userprofile|localappdata|appdata|shell|lang)$/i.test(key)) env[key] = value;
}
const opts = { cwd, env, windowsHide: true };
execFileSync('git', ['init', '-q'], opts);
console.log(execFileSync(bin, ['--version'], { ...opts, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim());
const schema = path.join(root, 'schema');
execFileSync(bin, ['app-server', 'generate-ts', '--out', schema], {
  ...opts, stdio: 'ignore', timeout: 15000,
});
// These are protocol declarations. They do not describe the on-disk JSONL format.
for (const [type, fields] of Object.entries({
  ThreadActiveFlag: ['waitingOnApproval', 'waitingOnUserInput'],
  Thread: ['parentThreadId', 'status'],
  TurnStatus: ['completed', 'interrupted', 'failed', 'inProgress'],
  ThreadItem: ['commandExecution', 'fileChange', 'collabAgentToolCall', 'subAgentActivity'],
})) {
  const declaration = readFileSync(path.join(schema, 'v2', type + '.ts'), 'utf8');
  for (const field of fields) assert(declaration.includes(field), type + ' missing ' + field);
  console.log(type, fields.join(', '));
}
const events = ['PermissionRequest', 'PreToolUse', 'PostToolUse', 'SubagentStart', 'SubagentStop',
  'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'Interrupt', 'Stop'];
const hooks = Object.fromEntries(events.map(name => [name, [{ hooks: [{ type: 'command', command: 'echo {}' }] }]]));
const script = path.resolve(import.meta.dirname, '../scripts/codex-hook.mjs');
const config = JSON.parse(execFileSync(process.execPath, [script, '--config'], opts));
Object.assign(hooks, config.hooks);
writeFileSync(path.join(home, 'hooks.json'), JSON.stringify({ hooks }));
const proc = spawn(bin, ['app-server', '--stdio'], { ...opts, stdio: ['pipe', 'pipe', 'ignore'] });
const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
const send = message => proc.stdin.write(JSON.stringify(message) + '\n');
async function request(id, method, params) {
  send({ id, method, params });
  for (;;) {
    const line = await lines.next();
    assert(!line.done, method + ' ended before response');
    const response = JSON.parse(line.value);
    if (response.id !== id) continue;
    assert(!response.error, method + ' error ' + response.error?.code);
    return response.result;
  }
}
const timer = setTimeout(() => proc.kill(), 15000);
try {
  await request(1, 'initialize', { clientInfo: { name: 'buildspace_probe', version: '1' }, capabilities: null });
  send({ method: 'initialized' });
  console.log('Initialized');
  const threads = await request(2, 'thread/list', { cwd, useStateDbOnly: true });
  assert.equal(threads.data.length, 0);
  console.log('Empty scratch thread list');
  const result = await request(3, 'hooks/list', { cwds: [cwd] });
  const [entry] = result.data;
  console.log('Errors:', entry.errors.length, 'Warnings:', entry.warnings.length);
  for (const h of entry.hooks) console.log(h.eventName, h.trustStatus, 'enabled:', h.enabled);
  assert(entry.hooks.every(h => h.trustStatus === 'untrusted'), 'Fresh hook trust behavior changed');
  assert.equal(entry.errors.length, 0);
  assert.deepEqual(entry.hooks.map(h => h.eventName.toLowerCase()).sort(), Object.keys(hooks).map(e => e.toLowerCase()).sort());
} finally {
  clearTimeout(timer);
  proc.stdin.end();
  proc.kill();
}
