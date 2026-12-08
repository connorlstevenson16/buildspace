// Phase 0 spike: can we drive `claude attach <id>` inside a pty (like the in-app terminal will)?
// Usage: node pty-test.mjs <shortId> "<text to type>"
import pty from 'node-pty';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const [id, text = 'Reply with just the word pong.'] = process.argv.slice(2);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const strip = s => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
const state = () => JSON.parse(execFileSync('claude', ['agents', '--json', '--all'], { encoding: 'utf8' }))
  .find(s => s.id === id);

let buf = '';
// node-pty on Windows needs an absolute path to the executable
const claudeExe = execFileSync('where', ['claude'], { encoding: 'utf8' }).split(/\r?\n/).find(l => l.endsWith('.exe'));
const p = pty.spawn(claudeExe, ['attach', id], { name: 'xterm-256color', cols: 120, rows: 35, cwd: process.cwd(), env: process.env });
p.onData(d => { buf += d; });
let exited = null;
p.onExit(e => { exited = e; });

console.log('before:', JSON.stringify(state()));
await sleep(4000);
console.log('received bytes after attach:', buf.length);

p.write(text);
await sleep(500);
p.write('\r');
console.log('typed + Enter');
await sleep(12000);
console.log('during:', JSON.stringify(state()));

// detach: Left arrow with empty input (sent twice, per docs' Windows "ambiguous ←" note)
p.write('\x1b[D');
await sleep(300);
p.write('\x1b[D');
await sleep(3000);
console.log('pty exited after detach?', exited);
console.log('after detach:', JSON.stringify(state()));
if (!exited) p.kill();

mkdirSync('output', { recursive: true });
writeFileSync('output/pty-screen.txt', strip(buf));
console.log('pong seen in screen output:', /pong/i.test(strip(buf)));
