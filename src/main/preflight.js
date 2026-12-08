// First-run checks. Git is required (adding a project and merging use it). Claude Code is optional:
// BuildSpace is a terminal workspace for any CLI tool, and without Claude Code it simply shows no
// sessions. Only a Claude Code that's installed but can't be used (npm version, too old) gets a
// dismissible note. Tolerant of output it doesn't recognise: when unsure, it says nothing.
import { execFile } from 'node:child_process';
import path from 'node:path';

// --bg, `agents --json` and moving a session to the background were verified on 2.1.334 (SPIKE.md).
export const MIN_CLAUDE = '2.1.334';

const INSTALL_GIT = 'winget install --id Git.Git -e --source winget';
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

// `where claude` lists every match on PATH. BuildSpace needs the .exe (node-pty can't start the
// .cmd wrapper an npm install leaves).
export function parseWhere(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return {
    exe: lines.find((l) => /\.exe$/i.test(l)) ?? null,
    script: lines.find((l) => /\.(cmd|bat|ps1)$/i.test(l)) ?? null,
  };
}

// What was found → the cards to show (empty list = all good).
export function buildChecks({ claude = {}, git = {} } = {}) {
  const items = [];
  const min = parseVersion(MIN_CLAUDE);
  const ignore = 'Not using Claude Code with BuildSpace? Ignore this: everything else works without it.';
  if (!claude.exe && claude.script) {
    items.push({
      id: 'claude', level: 'warn',
      title: 'Claude Code: switch to its native version',
      text: 'Your Claude Code is the npm version, which BuildSpace can’t show or open. To use it with BuildSpace, switch to the native version in PowerShell:',
      commands: ['claude install'],
      after: ignore,
    });
  } else if (claude.exe && claude.version && compareVersions(claude.version, min) < 0) {
    items.push({
      id: 'claude', level: 'warn',
      title: `Claude Code ${claude.version.join('.')} is too old for BuildSpace`,
      text: `BuildSpace shows Claude Code sessions from version ${MIN_CLAUDE}. Update it in PowerShell:`,
      commands: ['claude update'],
      after: ignore,
    });
  }
  if (!git.found) {
    items.push({
      id: 'git', level: 'error',
      title: 'Git isn’t installed',
      text: 'BuildSpace needs Git to add projects, show what changed and merge agents’ work. Install it in PowerShell:',
      commands: [INSTALL_GIT],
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

export async function runChecks({ env, run = runProgram } = {}) {
  const tryRun = (file, args, opts) => run(file, args, { env, ...opts }).catch(() => null);
  const gitP = tryRun('git', ['--version']);
  const where = await tryRun('where', ['claude']);
  const found = parseWhere(where?.code === 0 ? where.stdout : '');
  const claude = { ...found, version: null };
  if (claude.exe) claude.version = parseVersion((await tryRun(claude.exe, ['--version']))?.stdout);
  const g = await gitP;
  return buildChecks({ claude, git: { found: g?.code === 0 && Boolean(parseVersion(g.stdout)) } });
}

// Programs installed while BuildSpace is open aren't on its PATH (it was copied when the app started).
// Windows keeps the up-to-date one in the registry; this reads it.
export async function freshPath(run = runProgram) {
  const ps = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const cmd = "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')";
  const r = await run(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd]);
  const out = r.code === 0 ? r.stdout.trim() : '';
  return out.replace(/;/g, '') ? out : null;
}

// The registry's PATH first, then anything this process had that isn't in it. No duplicates.
export function mergePath(fresh, current) {
  const seen = new Set();
  const out = [];
  for (const part of `${fresh ?? ''};${current ?? ''}`.split(';')) {
    const p = part.trim();
    const k = p.replace(/[\\/]+$/, '').toLowerCase();
    if (!p || seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out.join(';');
}
