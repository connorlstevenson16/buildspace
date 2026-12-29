// How each AI is started in a terminal of its own. The command line only ever holds
// the fixed sentences below. Who the agent is and what it should do comes from
// `buildspace brief`, so nothing an AI wrote is ever typed as a command.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL } from './models.js';
import { aiTerminalSpec, withProgramFolder } from './platform.js';

export const cliFolder = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli');
const ABOUT = 'You are in a BuildSpace terminal. Before your first reply, run the command: buildspace brief. It says who you are here and which buildspace commands you can use.';
// On Windows, PowerShell hands a .cmd file to cmd.exe, which would run part of a text as a command of its
// own. So Claude Code only gets `buildspace` without a question in its Bash tool, where that can't happen.
const CLAUDE = ABOUT + ' Always run buildspace commands with the Bash tool, one at a time.';
const BEGIN = 'Run the command: buildspace brief. Then do the task it gives you.';

// The AI program itself runs these, for this launch only. Nothing in the user's own settings or
// project changes. `hook` adds news to a message the user sends, `hook-end` runs when a turn ends,
// `hook-wait` lets Claude Code be woken by news while it is idle, and `hook-ask` says that Codex shows
// a permission question. None of them can answer one. Codex asks the user to review each once, and
// again if its text ever changes. Antigravity can't take a hook for one launch. It reports its state
// through its terminal title setting instead, and a `buildspace wait` in the background wakes it.
const codexHook = (event, command) => 'hooks.' + event + "=[{hooks=[{type='command',command='buildspace " + command + "',timeout=10}]}]";
const HOOKS = {
  BUILDSPACE_CODEX_HOOKS: codexHook('UserPromptSubmit', 'hook'),
  BUILDSPACE_CODEX_END: codexHook('Stop', 'hook-end'),
  BUILDSPACE_CODEX_ASK: codexHook('PermissionRequest', 'hook-ask'),
};
// What is in there: adapters/antigravity/terminal-settings.js.
const agy = ['--settings', { env: 'BUILDSPACE_AGY_SETTINGS' }];
// The other two listen from the moment they open. Antigravity has to start that itself, so while team
// work is open it gets one line when the user opens it again.
const REOPENED = 'BuildSpace opened this conversation again, so your earlier buildspace wait has ended. Run the command: buildspace updates. Then do only what it says.';
// A chat the user already had, opened again as the orchestrator.
const LEADS = 'This conversation is now the orchestrator of its project in BuildSpace. Run the command: buildspace brief. It says what that means. Then tell the user in a few sentences where the project stands, and wait for them.';
// `buildspace` commands never need a question of their own: the app decides on every one of them.
// The -agent file also lets an agent with an approved task edit files inside its own copy, and nowhere else.
// `disableAgentView` keeps the chat in its terminal: ← in an empty message box, or /background, would go on
// with a copy of it under a new id, without its line to BuildSpace.
const settings = (tool, edits) => path.join(cliFolder, tool + (edits ? '-agent' : '-hooks') + '.json');
const claude = ['--permission-mode', 'manual', '--append-system-prompt', CLAUDE, '--settings', { env: 'BUILDSPACE_CLAUDE_HOOKS' }];
// Its sandbox may write in the copy and in this terminal's own request folder, nowhere else.
// `codex resume` refuses --add-dir (0.179), so a continued conversation gets that folder as a setting.
const folder = dir => { const q = dir.includes("'") ? "'''" : "'"; return 'sandbox_workspace_write.writable_roots=[' + q + dir + q + ']'; };
// The user answers its permission questions. Left out, Codex may have a second model of its own do that.
const codex = again => ['--ask-for-approval', 'on-request', '-c', 'approvals_reviewer=user', '--sandbox', 'workspace-write', ...(again ? ['-c', { env: 'BUILDSPACE_CODEX_FOLDER' }] : ['--add-dir', { env: 'BUILDSPACE_LINK' }]), '-c', 'developer_instructions=' + ABOUT,
  '-c', { env: 'BUILDSPACE_CODEX_HOOKS' }, '-c', { env: 'BUILDSPACE_CODEX_END' }, '-c', { env: 'BUILDSPACE_CODEX_ASK' }];

// `begin`: start working right away instead of waiting for the user's first message.
const start = {
  // Always manual: it asks before anything the settings above don't name, in its own terminal.
  'claude-code': (begin, model) => ['claude', ...claude, ...model, ...(begin ? [BEGIN] : [])],
  codex: (begin, model) => ['codex', ...codex(false), ...model, ...(begin ? [BEGIN] : [])],
  // It has no way to pass instructions along, so they are its first message.
  antigravity: (begin, model) => ['agy', ...agy, ...model, '--prompt-interactive', begin ? BEGIN : ABOUT],
};
export const tools = Object.keys(start);
// Pick up a saved conversation. It already knows where it is from the first time, unless `first` tells it something.
const resume = {
  'claude-code': (id, first, model) => ['claude', '--resume', id, ...claude, ...model, ...(first ? [first] : [])],
  codex: (id, first, model) => ['codex', 'resume', id, ...codex(true), ...model, ...(first ? [first] : [])],
  antigravity: (id, first, model) => ['agy', '--resume', id, ...agy, ...model, ...(first ? ['--prompt-interactive', first] : [])],
};

// `model`: a name from that AI's own list (see models.js), or null for the one the user normally has.
export function crewTerminal(tool, { model = null, begin = false, again = null, leads = false, listen = false, edits = false, agySettings = null, link, cwd, env, app = process.execPath, pid = process.pid, platform = process.platform }) {
  if (!Object.hasOwn(start, tool)) throw new Error('Choose Claude Code, Codex or Antigravity.');
  if (again != null && !/^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/.test(again)) throw new Error('That conversation can’t be reopened.');
  if (model != null && !MODEL.test(model)) throw new Error('That model can’t be used.');
  const chosen = model ? ['--model', model] : [];
  const own = { ...withProgramFolder(env, cliFolder, platform), BUILDSPACE_LINK: link, BUILDSPACE_APP: app, BUILDSPACE_PID: String(pid), ...HOOKS,
    BUILDSPACE_CLAUDE_HOOKS: settings('claude', edits), BUILDSPACE_CODEX_FOLDER: folder(link),
    ...(tool === 'antigravity' && { BUILDSPACE_AGY_SETTINGS: agySettings }) };
  const first = leads ? LEADS : listen && tool === 'antigravity' ? REOPENED : null;
  return { ...aiTerminalSpec(again ? resume[tool](again, first, chosen) : start[tool](begin, chosen), { platform, env: own }), cwd };
}
