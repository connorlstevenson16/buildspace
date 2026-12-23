import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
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

test('a permission question in a terminal is noticed, and its end too', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bs-link-')), said = [];
  const links = createLinks({ root: path.join(root, 'link'), handle: async () => '', asks: (who, yes) => said.push(who + ' ' + yes), every: 10 });
  t.after(() => { links.close(); rmSync(root, { recursive: true, force: true, maxRetries: 3 }); });
  const dir = links.add('Data'), file = path.join(dir, 'asking'), until = async n => { for (let i = 0; i < 200 && said.length < n; i++) await new Promise(r => setTimeout(r, 10)); };
  links.add('Page'); writeFileSync(file, ''); await until(1); await new Promise(r => setTimeout(r, 60));
  rmSync(file); await until(2);
  assert.deepEqual(said, ['Data true', 'Data false']);
});

test('an answer nobody picks up is noticed, and one that is picked up too', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'bs-link-')), settled = [];
  const links = createLinks({ root: path.join(root, 'link'), every: 10, patience: 150, handle: async (_who, _request, id) => 'for ' + id, settled: (who, id, taken) => settled.push([who, id, taken]) });
  t.after(() => { links.close(); rmSync(root, { recursive: true, force: true, maxRetries: 3 }); });
  const dir = links.add('Data'), id = '0123abcd-0000-4000-8000-000000000000';
  assert.equal((await run(dir, 'updates')).code, 0);
  writeFileSync(path.join(dir, 'ask-' + id + '.json'), '{"command":"updates"}'); // its command was stopped
  for (let i = 0; i < 100 && settled.length < 2; i++) await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(settled.map(s => [s[0], s[2]]), [['Data', true], ['Data', false]]);
  assert.equal(settled[1][1], id);
  assert.deepEqual(readdirSync(dir), []);
});

test('an agent can’t make the app write somewhere else', async t => {
  const { root, links } = setup(t, async () => 'owned'), dir = links.add('Data'), id = '0123abcd-0000-4000-8000-000000000001';
  const target = path.join(root, 'profile'); writeFileSync(target, 'mine');
  for (const name of ['draft-', 'answer-']) linkSync(target, path.join(dir, name + id + '.json'));
  writeFileSync(path.join(dir, 'ask-' + id + '.json'), '{"command":"team"}');
  await new Promise(r => setTimeout(r, 200));
  assert.equal(readFileSync(target, 'utf8'), 'mine');
  assert.match(readFileSync(path.join(dir, 'answer-' + id + '.json'), 'utf8'), /owned/);
  // The same for the whole folder.
  const other = path.join(root, 'other'), two = links.add('Page'); mkdirSync(other);
  rmSync(two, { recursive: true }); symlinkSync(other, two, 'junction');
  writeFileSync(path.join(other, 'ask-' + id + '.json'), '{"command":"team"}');
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(readdirSync(other), ['ask-' + id + '.json']);
});

test('in the shell Claude Code uses, a text is only ever a text', { skip: process.platform === 'win32' && !existsSync('C:/Program Files/Git/bin/bash.exe') }, async t => {
  const seen = [], { links } = setup(t, async (_who, request) => { seen.push(request.args.name); return 'ok'; }), dir = links.add('Data');
  const texts = ['x&whoami', 'a b" & whoami & rem ', '/login works', 'R&D is at 100% of %PATH%', 'C:\\new\\folder; $HOME `id`'];
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'sh';
  for (const text of texts) {
    const out = await new Promise(done => execFile(bash, ['-c', '"$CLI" note "$TEXT"'], { env: { ...process.env, CLI: path.join(cli, 'buildspace').replaceAll('\\', '/'), TEXT: text, BUILDSPACE_LINK: dir, BUILDSPACE_APP: process.execPath }, windowsHide: true }, (_e, a, b) => done(a + b)));
    assert.equal(out.trim(), 'ok');
  }
  assert.deepEqual(seen, texts.map(s => s.trim()));
});

test('only known commands and plain text get through', () => {
  assert.deepEqual(parseRequest('{"command":"team","args":{"who":"x"}}'), { command: 'team', args: {} });
  for (const bad of ['', '[]', 'null', '{"command":"discard"}', '{"command":"start","args":{"name":5}}', '{"command":"start","args":{"task":"a\\u0000b"}}'])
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
