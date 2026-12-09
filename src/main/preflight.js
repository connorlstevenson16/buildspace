// First-run checks. Git is required (adding a project and merging use it). Claude Code is optional:
// BuildSpace is a terminal workspace for any CLI tool, and without Claude Code it simply shows no
// sessions. Only a Claude Code that's installed but can't be used (npm version, too old) gets a
// dismissible note. Tolerant of output it doesn't recognise: when unsure, it says nothing.
import { execFile } from 'node:child_process';
import * as os from './platform.js';

// --bg, `agents --json` and moving a session to the background were verified on 2.1.334 (SPIKE.md).
export const MIN_CLAUDE = '2.1.334';

// Where you type commands, and how Git is installed there.
const TERMINAL = (platform) => (os.isWindows(platform) ? 'PowerShell' : 'Terminal');
const INSTALL_GIT = (platform) => (os.isWindows(platform) ? 'winget install --id Git.Git -e --source winget' : 'xcode-select --install');
const NOTICES = 'BuildSpace notices by itself once it’s done. If it doesn’t, close BuildSpace completely and open it again.';

// "2.1.335 (Claude Code)" / "git version 2.56.0.windows.4" → [2, 1, 335]
export function parseVersion(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text ?? ''));
  return m ? m.slice(1, 4).map(Number) : null;
}

export function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

// `where claude` (Windows) / `which -a claude` (Mac) lists every match on PATH. On Windows
// BuildSpace needs the .exe (node-pty can't start the .cmd wrapper an npm install leaves).
export const parseWhere = (text, platform = process.platform) => os.pickProgram(text, platform);

// What was found → the cards to show (empty list = all good).
export function buildChecks({ claude = {}, git = {} } = {}, platform = process.platform) {
  const items = [];
  const min = parseVersion(MIN_CLAUDE);
  const ignore = 'Not using Claude Code with BuildSpace? Ignore this: everything else works without it.';
  if (!claude.exe && claude.script) {
    items.push({
      id: 'claude', level: 'warn',
      title: 'Claude Code: switch to its native version',
      text: `Your Claude Code is the npm version, which BuildSpace can’t show or open. To use it with BuildSpace, switch to the native version in ${TERMINAL(platform)}:`,
      commands: ['claude install'],
      after: ignore,
    });
  } else if (claude.exe && claude.version && compareVersions(claude.version, min) < 0) {
    items.push({
      id: 'claude', level: 'warn',
      title: `Claude Code ${claude.version.join('.')} is too old for BuildSpace`,
      text: `BuildSpace shows Claude Code sessions from version ${MIN_CLAUDE}. Update it in ${TERMINAL(platform)}:`,
      commands: ['claude update'],
      after: ignore,
    });
  }
  if (!git.found) {
    items.push({
      id: 'git', level: 'error',
      title: 'Git isn’t installed',
      text: `BuildSpace needs Git to add projects, show what changed and merge agents’ work. Install it in ${TERMINAL(platform)}:`,
      commands: [INSTALL_GIT(platform)],
      after: `Or download it from git-scm.com. ${NOTICES}`,
    });
  }
  return items;
}

// Runs a program; resolves { code, stdout } for any exit code, rejects only if it can't start.
export function runProgram(file, args, { env, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { env, timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err && typeof err.code !== 'number') return reject(err);
      resolve({ code: err ? err.code : 0, stdout: String(stdout ?? '') });
    });
  });
}

export async function runChecks({ env, run = runProgram, platform = process.platform } = {}) {
  const tryRun = (file, args, opts) => run(file, args, { env, ...opts }).catch(() => null);
  const gitP = gitFound(tryRun, platform);
  const find = os.locateCommand('claude', platform);
  const where = await tryRun(find.file, find.args);
  const found = parseWhere(where?.code === 0 ? where.stdout : '', platform);
  const claude = { ...found, version: null };
  if (claude.exe) claude.version = parseVersion((await tryRun(claude.exe, ['--version']))?.stdout);
  return buildChecks({ claude, git: { found: await gitP } }, platform);
}

async function gitFound(tryRun, platform) {
  if (platform === 'darwin') {
    // Every Mac has a /usr/bin/git, but until Apple's developer tools are installed it is only a
    // stand-in that pops up an "install?" window each time it runs. So don't run that one (this
    // check repeats every 15 s): ask whether the tools are there instead.
    const find = os.locateCommand('git', platform);
    const where = await tryRun(find.file, find.args);
    const first = os.pickProgram(where?.code === 0 ? where.stdout : '', platform).exe;
    if (!first) return false;
    if (first === '/usr/bin/git' && (await tryRun('xcode-select', ['-p']))?.code !== 0) return false;
  }
  const g = await tryRun('git', ['--version']);
  return g?.code === 0 && Boolean(parseVersion(g.stdout));
}

// The PATH a newly opened terminal would have (see platform.js for why it can differ from ours).
export async function freshPath(run = runProgram, { platform = process.platform, env = process.env } = {}) {
  const { file, args } = os.pathCommand({ platform, env });
  const r = await run(file, args, { env });
  return r.code === 0 ? os.parsePathOutput(r.stdout, platform) : null;
}

export const mergePath = os.mergePath;
