// Optional Codex command hook. Always leave approval and tool execution to Codex.
import os from 'node:os';
import path from 'node:path';
import { events, recordEvent } from '../src/main/adapters/codex/hook-events.js';

if (process.argv[2] === '--config') {
  const command = [process.execPath, import.meta.filename].map(p => '"' + p + '"').join(' ');
  const hooks = Object.fromEntries(events.map(name => [name, [{ hooks: [{ type: 'command', command, timeout: 3 }] }]]));
  console.log(JSON.stringify({ hooks }, null, 2));
} else {
  try {
    let text = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) {
      if (text.length <= 1024 * 1024) text += chunk;
    }
    if (text.length <= 1024 * 1024) {
      await recordEvent(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), JSON.parse(text));
    }
  } catch {
    // A missing directory or malformed event must never block the user's work.
  }
}
