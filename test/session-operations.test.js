import test from 'node:test';
import assert from 'node:assert/strict';
import { createTabRegistry } from '../src/main/tab-registry.js';
import { openSession } from '../src/main/open-session.js';
import { sessionCapabilities } from '../src/main/session-capabilities.js';
import { closeWarning, draftLine, replyMode, stopMode } from '../src/shared/session-operations.js';

function setup(tool) {
  const registry = createTabRegistry();
  const session = tool === 'codex'
    ? { tool, key: 'codex-123', resumeId: '123', kind: 'interactive', cwd: 'demo' }
    : { tool, key: 'abc', shortId: 'abc', kind: 'background', pid: 1, cwd: 'demo' };
  const found = { session, capabilities: sessionCapabilities(session), project: { id: 1 } };
  const context = {
    monitor: { findSession: () => found },
    terminals: { ...registry, open: (_spec, info) => registry.add(info).tab.id },
    adapter: { attachSpec: async s => ({ cwd: s.cwd }) },
    folderExists: () => true,
  };
  return { context, registry, found, open: () => openSession(session.key, context) };
}

for (const tool of ['codex', 'claude-code']) {
  test(tool + ' simultaneous open requests reuse a single view, then allow reopening', async () => {
    const { open, registry } = setup(tool);
    const [a, b] = await Promise.all([open(), open()]);
    assert(a.ok && b.ok);
    assert.equal(a.termId, b.termId);
    assert.equal(b.existing, true);
    assert.equal(registry.size(), 1);
    assert.equal(registry.resumeCount(), tool === 'codex' ? 1 : 0);
    registry.remove(a.termId);
    assert.equal(registry.resumeCount(), 0);
    assert.notEqual((await open()).termId, a.termId);
  });

  test(tool + ' cannot launch after losing the project or session folder', async () => {
    const { open, context, registry } = setup(tool);
    context.folderExists = () => false;
    assert.equal((await open()).ok, false);
    context.folderExists = () => true;
    const original = context.adapter.attachSpec;
    context.adapter.attachSpec = async () => ({ cwd: 'untracked' });
    assert.equal((await open()).ok, false);
    context.adapter.attachSpec = original;
    const pending = open();
    context.monitor.findSession = () => null;
    assert.equal((await pending).ok, false);
    assert.equal(registry.size(), 0);
  });

  test(tool + ' interactive replies stay manual and approval prompts never allow drafts', () => {
    const s = { tool, kind: 'interactive', rawState: 'done', appState: 'needs-you', capabilities: {} };
    assert.equal(replyMode(s, true), 'copy');
    assert.equal(replyMode(s, false), null);
    assert.equal(replyMode({ ...s, waitingFor: 'permission prompt' }, true), null);
    assert.equal(stopMode(s, true), null);
    assert.equal(stopMode({ ...s, appState: 'working' }, true), 'terminal');
  });
}

test('only managed sessions offer direct replies or stop', () => {
  const s = { capabilities: { reply: true, stop: true } };
  assert.equal(replyMode(s, true), 'send');
  assert.equal(stopMode(s, true), 'stop');
  assert.equal(replyMode({ ...s, waitingFor: 'permission prompt' }, true), null);
  assert.equal(draftLine('  hello\r\nworld\x1b\u2028!  '), 'hello world !');
});

test('full tabs protect resumed sessions and allow replacing only the confirmed shell', () => {
  const r = createTabRegistry({ limit: 8 });
  const resumed = r.add({ kind: 'resume', key: 'codex-a' }).tab;
  const shells = Array.from({ length: 7 }, () => r.add({ kind: 'shell' }).tab);
  assert(r.add({ kind: 'shell' }, () => assert.fail('must not spawn')).full);
  assert(r.add({ shortId: 'abc', replaceShellId: resumed.id }).full);
  const result = r.add({ shortId: 'abc', replaceShellId: shells[3].id });
  assert.equal(result.replaced, shells[3].id);
  assert.equal(r.shellCount(), 6);
  assert.equal(r.findByKey('codex-a'), resumed);
  assert.equal(r.size(), 8);
});

test('failed start cannot evict a live tab or leave a false match', () => {
  const r = createTabRegistry({ limit: 1 });
  const old = r.add({ shortId: 'keep' }).tab;
  assert.throws(() => r.add({ kind: 'resume', key: 'new' }, () => { throw Error('spawn failed'); }));
  assert.equal(r.findBySession('keep'), old);
  assert.equal(r.findByKey('new'), null);
});

test('closing warns about uncertain persistence and the available background action', () => {
  assert.match(closeWarning({ resumed: true }), /may stop/);
  assert.match(closeWarning({ codex: true }), /Other programs/);
  assert.match(closeWarning({ background: true }), /Keep running after I close/);
  assert.match(closeWarning({}), /Hide/);
});
