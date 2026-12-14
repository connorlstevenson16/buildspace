// Shared by the optional command hook and the read-only monitor. No paths from
// hook input, no command text, no prompts and no permission decisions.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const events = ['PermissionRequest', 'PostToolUse', 'PreModelRequest', 'SubagentStart', 'SubagentStop', 'Interrupt', 'Stop'];
const valid = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
const digest = value => createHash('sha256').update(value).digest('hex');
const fileFor = (home, session, turn) => path.join(home, 'buildspace-events', digest(JSON.stringify([session, turn])) + '.jsonl');

export async function recordEvent(home, input) {
  const { hook_event_name: event, session_id: session, turn_id: turn, agent_id: agent } = input ?? {};
  if (!valid(session) || !valid(turn) || !events.includes(event)) return;
  const helper = event === 'SubagentStart' || event === 'SubagentStop';
  if (helper && !valid(agent)) return;
  const row = { event, agent: valid(agent) ? digest(agent) : null };
  const file = fileFor(home, session, turn);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.appendFile(file, JSON.stringify(row) + '\n', { mode: 0o600 });
}

export async function readEvents(home, session, turn, cache = {}) {
  if (!valid(session) || !valid(turn)) return null;
  const waiting = new Set();
  const helpers = new Map();
  let interrupted = false;
  let file;
  try {
    const name = fileFor(home, session, turn);
    file = await fs.open(name, 'r');
    const { size, mtimeMs, ino } = await file.stat();
    const stamp = JSON.stringify([name, ino, size, mtimeMs]);
    if (cache.stamp === stamp) return cache.result;
    // A pending request can predate the last block. Replay changed logs in
    // chunks and ignore incomplete records until their newline is present.
    for await (const line of completeLines(file, size)) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (!events.includes(row?.event) || (row.agent !== null && !valid(row.agent))) continue;
      const { event, agent } = row;
      if (event === 'PermissionRequest') waiting.add(agent);
      if (['PostToolUse', 'PreModelRequest', 'SubagentStop', 'Stop', 'Interrupt'].includes(event)) waiting.delete(agent);
      if (event === 'Interrupt' && !agent) interrupted = true;
      if (agent && (event === 'SubagentStart' || event === 'SubagentStop')) {
        const description = helpers.get(agent)?.description ?? 'Codex helper ' + (helpers.size + 1);
        helpers.set(agent, { id: agent, description, finished: event === 'SubagentStop' });
      }
    }
    cache.result = { permission: waiting.size > 0, interrupted, helpers: [...helpers.values()].slice(-32) };
    cache.stamp = stamp;
    return cache.result;
  } catch {
    cache.stamp = null;
    return null;
  } finally {
    await file?.close().catch(() => {});
  }
}

async function* completeLines(file, size) {
  const buffer = Buffer.alloc(Math.min(size, 65536));
  let carry = '';
  for (let offset = 0; offset < size;) {
    const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
    if (!bytesRead) throw new Error('Hook log changed while reading');
    offset += bytesRead;
    // Event names and hashed IDs are ASCII. Bound partial malformed records.
    const lines = (carry + buffer.toString('utf8', 0, bytesRead)).split('\n');
    carry = lines.pop();
    if (carry.length > 1024) carry = '!';
    yield* lines;
  }
}
