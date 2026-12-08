// Phase 0 spike: poll `claude agents --json --all` and log each state change.
// Usage: node spike/poll.mjs <repoPath> [seconds=120]
import { execFile } from 'node:child_process';
import { mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [repo, secs = '120'] = process.argv.slice(2);
if (!repo) { console.error('usage: node poll.mjs <repoPath> [seconds]'); process.exit(1); }

const outDir = join(here, 'output');
const fixDir = join(here, 'fixtures');
mkdirSync(outDir, { recursive: true });
mkdirSync(fixDir, { recursive: true });
const log = join(outDir, 'states.jsonl');

const agentsJson = () => new Promise((resolve, reject) =>
  execFile('claude', ['agents', '--json', '--all', '--cwd', repo],
    { windowsHide: true, timeout: 30000 },
    (err, stdout) => (err ? reject(err) : resolve(JSON.parse(stdout)))));

const last = new Map();
const seenCombos = new Set();
const deadline = Date.now() + Number(secs) * 1000;

while (Date.now() < deadline) {
  const t0 = Date.now();
  const list = await agentsJson();
  const ms = Date.now() - t0;
  for (const s of list) {
    const key = s.id ?? s.sessionId;
    const sig = `${s.state}|${s.status}|${s.waitingFor ?? ''}`;
    if (last.get(key) !== sig) {
      last.set(key, sig);
      const row = { t: new Date().toISOString(), cmdMs: ms, ...s };
      appendFileSync(log, JSON.stringify(row) + '\n');
      console.log(row.t, s.name, sig, `(${ms}ms)`);
      // keep one real sample per distinct state combo for parser tests
      const combo = sig.replace(/[^a-z|]/gi, '_');
      if (!seenCombos.has(combo)) {
        seenCombos.add(combo);
        writeFileSync(join(fixDir, `agent-${combo.replace(/\|/g, '-')}.json`), JSON.stringify(s, null, 2));
      }
    }
  }
  await new Promise(r => setTimeout(r, 2000));
}
writeFileSync(join(fixDir, 'agents-list-final.json'), JSON.stringify(await agentsJson(), null, 2));
console.log('done; log at', log);
