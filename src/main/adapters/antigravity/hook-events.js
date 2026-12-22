// Shared by the optional Antigravity command hook and the read-only monitor.
// Stores only event names and hashed conversation IDs—never paths, prompts,
// command text, or permission decisions.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const events = ['PreInvocation', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostInvocation', 'PermissionRequest', 'Stop', 'Interrupt'];
const valid = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
const digest = (value) => createHash('sha256').update(value).digest('hex');
const fileFor = (home, conversationId) => path.join(home, 'buildspace-events', digest(conversationId) + '.jsonl');

export async function recordEvent(home, input, fallbackEvent = null) {
  const rawEvent = input?.hookEventName ?? input?.hook_event_name ?? input?.event ?? fallbackEvent;
  const conversationId = input?.conversationId ?? input?.conversation_id ?? input?.session_id;
  if (!valid(conversationId) || !events.includes(rawEvent)) return;
  const row = { event: rawEvent, at: Date.now() };
  const file = fileFor(home, conversationId);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.appendFile(file, JSON.stringify(row) + '\n', { mode: 0o600 });
}

export async function readEvents(home, conversationId, cache = {}) {
  if (!valid(conversationId)) return null;
  let file;
  try {
    const name = fileFor(home, conversationId);
    file = await fs.open(name, 'r');
    const { size, mtimeMs, ino } = await file.stat();
    const stamp = JSON.stringify([name, ino, size, mtimeMs]);
    if (cache.stamp === stamp) return cache.result;
    let permission = false;
    let interrupted = false;
    let lastEvent = null;
    let lastAt = 0;
    for await (const line of completeLines(file, size)) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (!events.includes(row?.event)) continue;
      const at = Number.isFinite(row.at) ? row.at : 0;
      lastEvent = row.event;
      if (at >= lastAt) lastAt = at;
      if (row.event === 'PreInvocation' || row.event === 'UserPromptSubmit') {
        permission = false;
        interrupted = false;
      } else if (row.event === 'PermissionRequest') {
        permission = true;
      } else if (row.event === 'PostToolUse' || row.event === 'PostInvocation' || row.event === 'Stop') {
        permission = false;
        if (row.event === 'Stop') interrupted = false;
      } else if (row.event === 'Interrupt') {
        permission = false;
        interrupted = true;
      }
    }
    cache.result = { permission, interrupted, lastEvent, lastAt };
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
    const lines = (carry + buffer.toString('utf8', 0, bytesRead)).split('\n');
    carry = lines.pop();
    if (carry.length > 1024) carry = '!';
    yield* lines;
  }
}
