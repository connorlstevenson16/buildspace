import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLinks, parseRequest } from '../src/main/link.js';

const cli = path.resolve(import.meta.dirname, '../src/cli');
function setup(t, handle) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bs-link-'));
  const links = createLinks({ root: path.join(root, 'link'), handle, every: 20 });
  t.after(() => { links.close(); rmSync(root, { recursive: true, force: true, maxRetries: 3 }); });
  return { root, links };
}
// Runs the real command the way a terminal would: by name, in PowerShell on Windows and a shell elsewhere.
const run = (link, ...args) => new Promise(done => {
  const env = { ...process.env, BUILDSPACE_LINK: link ?? '', BUILDSPACE_APP: process.execPath };
  const name = Object.keys(env).find(k => k.toUpperCase() === 'PATH');
  env[name] = cli + path.delimiter + env[name];
  const line = 'buildspace ' + args.map(a => "'" + a + "'").join(' ');
  const windows = process.platform === 'win32';
  execFile(windows ? 'powershell.exe' : 'sh', windows ? ['-NoProfile', '-NonInteractive', '-Command', line + '; exit $LASTEXITCODE'] : ['-c', line],
    { env, windowsHide: true }, (error, stdout, stderr) => done({ code: error?.code ?? 0, out: stdout.trim(), err: stderr.trim() }));
});

test('the command reaches the app, which knows who asked from the terminal alone', async t => {
  const seen = [];
  const { links } = setup(t, async (who, request) => { seen.push([who, request]); return 'Hello ' + who; });
  const [one, two] = [links.add('Orchestrator'), links.add('Data')];
  const replies = await Promise.all([run(one, 'brief'), run(two, 'start', 'New', 'one', '--with', 'codex', '--task', 'Say Orchestrator')]);
  assert.deepEqual(replies.map(r => [r.code, r.out]), [[0, 'Hello Orchestrator'], [0, 'Hello Data']]);
  assert.deepEqual(seen.find(s => s[0] === 'Data')[1], { command: 'start', args: { with: 'codex', task: 'Say Orchestrator', name: 'New one' } });
  assert.deepEqual(readdirSync(one), []);
});

test('refusals, unknown commands and other terminals are explained', async t => {
  const { links } = setup(t, async () => { throw new Error('Only the orchestrator can do that.'); });
  const dir = links.add('Data');
  const [refused, unknown, outside, help] = await Promise.all([run(dir, 'team'), run(dir, 'delete'), run(null, 'team'), run(null, 'help')]);
  assert.deepEqual([refused.code, refused.err], [1, 'Only the orchestrator can do that.']);
  assert.match(unknown.err, /Unknown command/);
  assert.match(outside.err, /opened by BuildSpace/);
  assert.match(help.out, /buildspace updates/);
});

test('the hook adds only what is new, and never gets in the way of a message', async t => {
  const news = { Data: 'Fixed the logo.', Quiet: '' };
  const { links } = setup(t, async (who, request) => { assert.deepEqual(request, { command: 'hook', args: {} }); if (who === 'Broken') throw new Error('Oops'); return news[who]; });
  const replies = await Promise.all([run(links.add('Data'), 'hook'), run(links.add('Quiet'), 'hook'), run(links.add('Broken'), 'hook'), run(null, 'hook')]);
  assert.deepEqual(replies, [{ code: 0, out: 'Fixed the logo.', err: '' }, ...Array(3).fill({ code: 0, out: '', err: '' })]);
});

test('only known commands and plain text get through', () => {
  assert.deepEqual(parseRequest('{"command":"team","args":{"who":"x"}}'), { command: 'team', args: {} });
  for (const bad of ['', '[]', 'null', '{"command":"merge"}', '{"command":"start","args":{"name":5}}', '{"command":"start","args":{"task":"a\\u0000b"}}'])
    assert.equal(parseRequest(bad), null);
});

test('links and oversized requests are refused, and a closed terminal loses its line', async t => {
  let asked = 0;
  const { root, links } = setup(t, async () => { asked++; return 'yes'; });
  const dir = links.add('Data'), id = n => String(n).repeat(8) + '-1111-1111-1111-111111111111';
  writeFileSync(path.join(root, 'secret.json'), '{"command":"team"}');
  writeFileSync(path.join(dir, 'ask-' + id(1) + '.json'), JSON.stringify({ command: 'team', args: { task: 'x'.repeat(40000) } }));
  try { symlinkSync(path.join(root, 'secret.json'), path.join(dir, 'ask-' + id(2) + '.json')); } catch { /* needs rights on Windows */ }
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(asked, 0);
  assert(existsSync(path.join(root, 'secret.json')));
  links.remove(dir);
  assert(!existsSync(dir));
  assert.match((await run(dir, 'team')).err, /opened by BuildSpace/);
});
