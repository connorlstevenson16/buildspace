import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import { quitCleanly } from '../src/main/quit.js';
import { createTerminalHost } from '../src/main/terminal.js';

// Like Electron: quit() asks will-quit, and one asked for while that is being refused does nothing.
function fakeApp() {
  const app = new EventEmitter(); app.ended = 0; let asking = false;
  app.quit = () => { if (asking) return; asking = true; let refused = false; app.emit('will-quit', { preventDefault: () => (refused = true) }); asking = false; if (!refused) app.ended++; };
  return app;
}
const tick = () => new Promise((r) => setTimeout(r, 10));

test('the app ends only after everything has stopped, and stops it once', async () => {
  const app = fakeApp(); let stops = 0, release;
  quitCleanly(app, { stop: () => { stops++; return new Promise((r) => (release = r)); }, force: () => assert.fail('not needed') });
  app.emit('window-all-closed'); await tick();
  app.quit(); await tick(); // asked again while it waits
  assert.deepEqual([stops, app.ended], [1, 0]);
  release(true); await tick();
  assert.deepEqual([stops, app.ended], [1, 1]);
});

test('a terminal that won’t end, or an error while stopping, can’t keep the app open', async () => {
  for (const stop of [() => false, () => { throw new Error('broken'); }]) {
    const app = fakeApp(); let forced = 0;
    quitCleanly(app, { stop, force: () => forced++ });
    app.quit(); await tick();
    assert.deepEqual([forced, app.ended], [1, 0]);
  }
});

test('closing all terminals waits until they are really gone, also ones that keep printing or were just opened', async () => {
  const host = createTerminalHost({ send: () => {} });
  const spec = (code) => ({ file: process.execPath, args: ['-e', code], cwd: os.tmpdir(), env: process.env });
  const ids = ['setInterval(() => console.log("x".repeat(5000)), 1)', 'process.on("SIGHUP", () => {}); setInterval(() => {}, 1000)'].map((c) => host.open(spec(c), { label: 't', kind: 'shell' }));
  await new Promise((r) => setTimeout(r, 1500));
  ids.push(host.open(spec('console.log("hi"); setInterval(() => {}, 1000)'), { label: 'new', kind: 'shell' }));
  const pids = ids.map(host.pidOf);
  host.end(ids[1]); // ending the same one twice would crash
  host.close(ids[0]); // its tab is gone, but it may still be ending
  assert.equal(await host.closeAll(10_000), true);
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
