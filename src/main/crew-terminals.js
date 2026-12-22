// How each AI is started in a terminal of its own. The command line only ever holds
// the fixed sentences below. Who the agent is and what it should do comes from
// `buildspace brief`, so nothing an AI wrote is ever typed as a command.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { aiTerminalSpec, withProgramFolder } from './platform.js';

export const cliFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli');
const ABOUT = 'You are in a BuildSpace terminal. Before your first reply, run the command: buildspace brief. It says who you are here and which buildspace commands you can use.';
const BEGIN = 'Run the command: buildspace brief. Then do the task it gives you.';

// `begin`: start working right away instead of waiting for the user's first message.
const start = {
  // Always manual: it asks before edits and commands, in its own terminal.
  'claude-code': begin => ['claude', '--permission-mode', 'manual', '--append-system-prompt', ABOUT, ...(begin ? [BEGIN] : [])],
  codex: begin => ['codex', '--ask-for-approval', 'on-request', '--sandbox', 'workspace-write', '-c', 'developer_instructions=' + ABOUT, ...(begin ? [BEGIN] : [])],
  // It has no way to pass instructions along, so they are its first message.
  antigravity: begin => ['agy', '--prompt-interactive', begin ? BEGIN : ABOUT],
};
export const tools = Object.keys(start);
// Pick up a saved conversation. It already knows where it is from the first time.
const resume = {
  'claude-code': id => ['claude', '--resume', id, '--permission-mode', 'manual', '--append-system-prompt', ABOUT],
  codex: id => ['codex', 'resume', id, '--ask-for-approval', 'on-request', '--sandbox', 'workspace-write', '-c', 'developer_instructions=' + ABOUT],
  antigravity: id => ['agy', '--resume', id],
};


export function crewTerminal(tool, { begin = false, again = null, link, cwd, env, app = process.execPath, platform = process.platform }) {
  if (!Object.hasOwn(start, tool)) throw new Error('Choose Claude Code, Codex or Antigravity.');
  if (again != null && !/^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/.test(again)) throw new Error('That conversation can’t be reopened.');
  const own = { ...withProgramFolder(env, cliFolder, platform), BUILDSPACE_LINK: link, BUILDSPACE_APP: app };
  return { ...aiTerminalSpec(again ? resume[tool](again) : start[tool](begin), { platform, env: own }), cwd };
}
