// Optional Antigravity command hook. Passive only: never approves, denies, or
// alters tool execution. Omits PreToolUse from --config so it can never fail closed
// on a permission check.
import os from 'node:os';
import path from 'node:path';
import { recordEvent } from '../src/main/adapters/antigravity/hook-events.js';

const HOOK_EVENTS = ['PreInvocation', 'PostToolUse', 'PostInvocation', 'Stop'];

if (process.argv[2] === '--config') {
  const quote = (p) => '"' + p + '"';
  const entry = (event) => [event, [{ hooks: [{ type: 'command', command: `${quote(process.execPath)} ${quote(import.meta.filename)} ${event}`, timeout: 5 }] }]];
  console.log(JSON.stringify({ buildspace: Object.fromEntries(HOOK_EVENTS.map(entry)) }, null, 2));
} else {
  const fallbackEvent = process.argv[2] || null;
  try {
    let text = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) {
      if (text.length <= 1024 * 1024) text += chunk;
    }
    if (text.length <= 1024 * 1024) {
      const home = process.env.ANTIGRAVITY_HOME || path.join(os.homedir(), '.gemini', 'antigravity-cli');
      await recordEvent(home, JSON.parse(text), fallbackEvent);
    }
  } catch {
    // A missing directory or malformed event must never block the user's work.
  }
  console.log('{}');
}
