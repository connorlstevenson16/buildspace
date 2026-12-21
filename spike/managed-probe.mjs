// Explicit developer check only. No CLI is started by the test suite.
// node spike/managed-probe.mjs codex|claude-code [--two-turns]
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDb } from '../src/main/db.js';
import { createManagedSessions } from '../src/main/adapters/managed.js';

const [, , provider, option] = process.argv;
if (!['codex', 'claude-code'].includes(provider) || (option && option !== '--two-turns')) {
  throw new Error('Choose codex or claude-code, optionally --two-turns with explicit permission.');
}
const root = mkdtempSync(path.join(tmpdir(), 'buildspace-managed-'));
const cwd = path.join(root, 'project');
mkdirSync(cwd);
process.env.BUDDY_DATA_DIR = root;
execFileSync('git', ['init', '-q'], { cwd });
const db = openDb(path.join(root, 'probe.db'));
const projectId = db.addProject('probe', cwd).id;
db.orchestration(projectId).configure('orchestrated');
const sessions = createManagedSessions(db);
const options = { provider, projectId };
let chat;
try {
  if (!option) {
    const state = await sessions.readiness(options);
    console.log(provider, 'ready', state.ready, state.reason ?? '');
    if (!state.ready) process.exitCode = 1;
  } else {
    chat = await sessions.open(options);
    console.log(provider, 'opened');
    chat.observe(event => {
      console.log('event', event.type, event.item?.type ?? '');
      if (event.type === 'permission') chat.decide(event.request, false).catch(() => {});
    });
    const word = randomBytes(6).toString('hex');
    for (const prompt of [
      'No tools. Remember this random test word and reply with only the word: ' + word,
      'No tools. Repeat only the exact random test word from my previous message.',
    ]) {
      const timer = setTimeout(() => { chat.interrupt().catch(() => {}); }, 90000);
      let result;
      try { result = await chat.send(prompt); }
      finally { clearTimeout(timer); }
      const matched = result.text?.trim() === word;
      console.log('turn', result.status, 'matched', !!matched);
      if (result.status !== 'completed' || !matched) { process.exitCode = 1; break; }
    }
  }
} finally {
  sessions.shutdown();
  db.close();
}
