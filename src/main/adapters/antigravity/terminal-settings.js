// What Antigravity gets with `--settings` in a terminal BuildSpace opened, for that launch only. Its own
// settings file isn't touched, and rules the user saved there still count: deny wins over ask, and ask
// over allow. Checked with the real program (1.6.2). See SPIKE.md.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { scriptCommand } from '../../platform.js';

// `buildspace` commands need no question of their own: the app decides on every one of them. But its
// shell is PowerShell on Windows, which hands the text on to cmd.exe, and a text could hide another
// command in there. So only words and double-quoted text without $ ` & | < > ^ % or line breaks go
// through. Curly quotes count as quotes in PowerShell, so they are out too. Anything else asks.
const WORD = '(--[a-z]+|[\\p{L}\\p{N}._/\\\\,:-]+)';
const TEXT = '"[\\p{L}\\p{N} .,:;_/\\\\\'?!+=@#()\\[\\]{}*~-]*"';
const ONE = 'buildspace [a-z-]+( (' + WORD + '|' + TEXT + '))*';
// Several on one line are fine when each of them is.
export const COMMAND = ONE + '( ?(;|&&) ?' + ONE + ')*';
// Pushing always asks the user, also when they once allowed it. Like the
// rule above it has to match the whole line, so a push behind another command counts too.
export const PUSH = '[\\s\\S]*\\bgit(\\.exe)?( +-[Cc] +("[^"]*"|\'[^\']*\'|[^ ]+))* +push\\b[\\s\\S]*';
// Folders in a copy that decide what runs or what counts as saved. Writing there always asks.
const GUARDED = ['.git', '.agents', '.agent', '_agents', '_agent', '.gemini'];

// `edits`: an agent with an approved task may edit files in its own copy, and nowhere else.
export function terminalSettings({ edits = false, cli, platform = process.platform }) {
  return {
    // Never use paid credits when the plan runs out.
    useG1Credits: false,
    // Left out, a personal account starts in Antigravity's own auto mode. Empty means it asks first.
    agentMode: '',
    toolPermission: 'request-review',
    permissions: { allow: ['command(regex:' + COMMAND + ')', ...(edits ? ['write_file(.)'] : [])], ask: ['command(regex:' + PUSH + ')', ...GUARDED.map(f => 'write_file(' + f + ')')] },
    // It describes its state to this command, which only looks at whether a permission question shows.
    // It runs up to three times a second while it writes, so it has to be small. The full path, because
    // Windows would otherwise look for it in the project folder first, where an AI can write.
    title: { type: 'command', command: scriptCommand(cli, 'asking', platform) },
  };
}

// Written again for every launch, so nothing that changed it in the meantime counts. → the file
export function writeTerminalSettings(dir, options) {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'antigravity' + (options.edits ? '-agent' : '') + '.json');
  writeFileSync(file, JSON.stringify(terminalSettings(options), null, 2));
  return file;
}
