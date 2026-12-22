// Codex's own way to add a message to an open session: `codex queue`. It reaches the session through
// Codex, not through the terminal, and Codex runs it when the session is free. See SPIKE.md.
import { execFile } from 'node:child_process';
import { aiCommandSpec } from '../../platform.js';

// Codex shows this as a message in the chat, so it says who it is from. Always these exact words.
export const NEWS = 'This is BuildSpace, not the user. There is news from your team. If it is not shown with this message, run the command: buildspace updates';

export function queueNews(thread, { cwd, env, run = execFile, platform = process.platform } = {}) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(thread ?? '')) return Promise.resolve(false);
  const spec = aiCommandSpec(['codex', 'queue', '--thread', thread, '--message', NEWS], { platform, env });
  return new Promise(resolve => run(spec.file, spec.args, { cwd, env: spec.env, windowsHide: true, timeout: 20_000 }, error => resolve(!error)));
}
