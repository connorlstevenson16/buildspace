// Claude Code adapter: the only place that knows how to talk to the `claude` CLI and its files.
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseAgentsJson } from './parse-agents.js';
import { parseTranscript } from './parse-transcript.js';
import { parseBgOutput, isTrustError } from './parse-bg.js';
import { locateCommand, pickProgram, PROGRAM_SEARCH } from '../../platform.js';

export class TrustRequiredError extends Error {
  constructor(projectPath) {
    super(`This folder hasn't been trusted by Claude Code yet: ${projectPath}`);
    this.code = 'TRUST_REQUIRED';
  }
}

// Sessions use your Claude Code login (subscription), never an API key that happens to be in the
// environment, so a stray ANTHROPIC_API_KEY can't quietly switch them to pay-per-use API billing.
export function childEnv(base = process.env) {
  const env = { ...base };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.ELECTRON_RUN_AS_NODE;
  if (env[PROGRAM_SEARCH] === 'buildspace') delete env[PROGRAM_SEARCH];
  // If the app itself was started from inside a Claude Code session (or a VS Code terminal), these
  // leak through and make every session think it's a child of that one: transcripts off, not listed
  // in `claude agents` (so trust auto-close fails), and drawn for the wrong terminal.
  for (const k of Object.keys(env)) {
    if (/^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_PID|CLAUDE_EFFORT|ANTIGRAVITY_.*|TERM_PROGRAM|TERM_PROGRAM_VERSION)$/i.test(k)) delete env[k];
  }
  return env;
}

// Worktree/session names: letters, digits, dash, underscore, dot; 1-40 chars.
export function sanitizeName(name) {
  const s = String(name ?? '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, 40)
    .replace(/[.-]+$/, '');
  return s || null;
}

// A short agent name from the task you typed: "Summarize the trading bot for me" → summarize-trading-bot.
const FILLER = new Set('a an the and or of to for in on at by with me my our your this that it is are be please can could would you hey hi claude just like kind sort some'.split(' '));
export function nameFromTask(task) {
  const words = String(task ?? '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter(Boolean);
  const picked = [];
  for (const w of words) {
    if (FILLER.has(w)) continue;
    picked.push(w);
    if (picked.length === 4 || picked.join('-').length >= 28) break;
  }
  return sanitizeName(picked.join('-').slice(0, 30));
}

// The first message as a command-line argument: capped, and never mistaken for an option.
export const MAX_TASK_CHARS = 8000;
export function taskArg(task) {
  const t = String(task ?? '').trim();
  if (!t) return null;
  return (t.startsWith('-') ? ` ${t}` : t).slice(0, MAX_TASK_CHARS);
}

const SEARCH_AGAIN_MS = 20_000;
const MAX_TRANSCRIPT_BYTES = 4 * 1024 * 1024; // read only the tail of very long transcripts

export function createClaudeCodeAdapter({ claudeHome = path.join(os.homedir(), '.claude'), platform = process.platform, now = Date.now } = {}) {
  let exePromise = null;
  const transcriptPaths = new Map(); // session key -> path
  const searched = new Map(); // session key -> when looking in every folder last found nothing
  const transcriptCache = new Map(); // path -> { mtimeMs, size, parsed }

  function resolveExe() {
    // node-pty needs an absolute path, so resolve it once (`where` on Windows, `which` on a Mac).
    const find = locateCommand('claude', platform);
    exePromise ??= run(find.file, find.args).then(
      (out) => pickProgram(out, platform).exe ?? 'claude',
      () => 'claude',
    );
    return exePromise;
  }

  async function list() {
    const exe = await resolveExe();
    const out = await run(exe, ['agents', '--json', '--all']);
    return parseAgentsJson(out);
  }

  async function findTranscript(session) {
    if (transcriptPaths.has(session.key)) return transcriptPaths.get(session.key);
    const projectsDir = path.join(claudeHome, 'projects');
    const found = (p) => {
      transcriptPaths.set(session.key, p);
      searched.delete(session.key);
      return p;
    };
    // Claude Code names the folder after the one it runs in. There is no file until the first message,
    // so the slow way, looking in every folder, is for sessions that moved and only now and then.
    const usual = path.join(projectsDir, String(session.cwd ?? '').replace(/[^a-zA-Z0-9]/g, '-'), `${session.key}.jsonl`);
    if (session.cwd && (await exists(usual))) return found(usual);
    if (now() - searched.get(session.key) < SEARCH_AGAIN_MS) return null;
    searched.set(session.key, now());
    let dirs = [];
    try {
      dirs = await fs.readdir(projectsDir);
    } catch {
      return null;
    }
    for (const d of dirs) {
      const p = path.join(projectsDir, d, `${session.key}.jsonl`);
      if (await exists(p)) return found(p);
    }
    return null;
  }

  async function readTranscript(session) {
    const p = await findTranscript(session);
    if (!p) return null;
    let st;
    try {
      st = await fs.stat(p);
    } catch {
      transcriptPaths.delete(session.key);
      return null;
    }
    const cached = transcriptCache.get(p);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.parsed;
    const text = await readTail(p, st.size);
    const parsed = parseTranscript(text);
    if (st.size > MAX_TRANSCRIPT_BYTES) {
      // The tail misses the opening request; take the task from the start of the file instead.
      const head = await readHead(p, 512 * 1024);
      parsed.prompt = parseTranscript(head).prompt ?? parsed.prompt;
    }
    transcriptCache.set(p, { mtimeMs: st.mtimeMs, size: st.size, parsed });
    return parsed;
  }

  async function listSubagents(session) {
    const p = await findTranscript(session);
    if (!p) return [];
    const dir = path.join(path.dirname(p), session.key, 'subagents');
    let files = [];
    try {
      files = (await fs.readdir(dir)).filter((f) => f.endsWith('.meta.json'));
    } catch {
      return [];
    }
    const subs = [];
    for (const f of files) {
      try {
        const meta = JSON.parse(await fs.readFile(path.join(dir, f), 'utf8'));
        subs.push({
          id: f.replace(/^agent-/, '').replace(/\.meta\.json$/, ''),
          description: typeof meta.description === 'string' ? meta.description : 'Helper',
          finished: meta.finished === true,
        });
      } catch {
        /* half-written file; try again next poll */
      }
    }
    return subs;
  }

  // Start a background session in its own worktree. Always manual permissions (see CLAUDE.md).
  // `task` (optional) becomes the agent's first message, so it starts working straight away.
  async function start(projectPath, { name, task } = {}) {
    const exe = await resolveExe();
    const wanted = sanitizeName(name) ?? nameFromTask(task) ?? `task-${Date.now().toString(36).slice(-5)}`;
    const safe = await freeName(projectPath, wanted);
    const args = ['--bg', '-w', safe, '-n', safe, '--permission-mode', 'manual'];
    const first = taskArg(task);
    if (first) args.push(first);
    const { stdout, stderr, code } = await runFull(exe, args, { cwd: projectPath, env: childEnv(), timeout: 60000 });
    const out = `${stdout}\n${stderr}`;
    if (isTrustError(out)) throw new TrustRequiredError(projectPath);
    const parsed = parseBgOutput(out);
    if (!parsed) throw new Error(`Claude Code didn't start (exit ${code}): ${out.trim().slice(0, 300) || 'no output'}`);
    return parsed;
  }

  // Adds -2, -3… if that worktree folder or its branch already exists in this project.
  async function freeName(projectPath, base) {
    for (let i = 1; i < 50; i++) {
      const n = i === 1 ? base : `${base.slice(0, 36)}-${i}`;
      const dirTaken = await exists(path.join(projectPath, '.claude', 'worktrees', n));
      const branchTaken = !dirTaken && (await runFull('git', ['show-ref', '--verify', '--quiet', `refs/heads/worktree-${n}`], { cwd: projectPath })
        .then((r) => r.code === 0, () => false));
      if (!dirTaken && !branchTaken) return n;
    }
    return `${base.slice(0, 30)}-${Date.now().toString(36).slice(-5)}`;
  }

  // Continue a conversation as a background agent under the same id (verified, SPIKE.md #11).
  // The interactive `claude` holding it must have exited first, or Claude Code starts a copy.
  async function resumeInBackground(sessionId, cwd) {
    const { stdout, stderr, code } = await runFull(
      await resolveExe(),
      ['--bg', '--resume', sessionId, '--permission-mode', 'manual'],
      { cwd, env: childEnv(), timeout: 60000 },
    );
    const out = `${stdout}
${stderr}`;
    const parsed = parseBgOutput(out);
    if (!parsed) throw new Error(`Claude Code didn't move it (exit ${code}): ${out.trim().slice(0, 300) || 'no output'}`);
    return parsed;
  }

  // What to run inside a terminal to open a background session.
  async function attachSpec(session) {
    if (!session.shortId) return null; // interactive sessions live in their own window
    return { file: await resolveExe(), args: ['attach', session.shortId], cwd: session.cwd, env: childEnv() };
  }

  // A plain interactive `claude` in the folder, used once so you can accept the trust prompt.
  async function trustSpec(projectPath) {
    return { file: await resolveExe(), args: [], cwd: projectPath, env: childEnv() };
  }

  async function stop(session) {
    if (!session.shortId) throw new Error('Only background sessions can be stopped from here.');
    await runFull(await resolveExe(), ['stop', session.shortId], { env: childEnv() });
  }

  // `claude rm` refuses when work would be lost; returns { removed, message }.
  async function remove(session) {
    if (!session.shortId) throw new Error('Only background sessions can be removed from here.');
    const { stdout, stderr } = await runFull(await resolveExe(), ['rm', session.shortId], { env: childEnv() });
    const out = `${stdout}\n${stderr}`.trim();
    return { removed: /^removed /m.test(out), message: out };
  }

  // Conversations saved for this project: its own folder and its worktrees. File names only. → Set of ids
  async function savedIn(projectPath) {
    const root = path.join(claudeHome, 'projects'), plain = (p) => p.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();
    const own = plain(projectPath), trees = plain(path.join(projectPath, '.claude', 'worktrees') + path.sep);
    const dirs = (await fs.readdir(root).catch(() => [])).filter((d) => d.toLowerCase() === own || d.toLowerCase().startsWith(trees));
    const files = await Promise.all(dirs.map((d) => fs.readdir(path.join(root, d)).catch(() => [])));
    return new Set(files.flat().filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -6)));
  }

  // Forget where claude was found (after it's installed or moved while the app is open).
  const resetExe = () => { exePromise = null; };

  return { id: 'claude-code', list, readTranscript, listSubagents, resolveExe, resetExe, start, resumeInBackground, attachSpec, trustSpec, stop, remove, savedIn };
}

function run(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 20000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
  });
}

// Like run(), but never rejects on a non-zero exit: callers need stdout/stderr to explain failures.
function runFull(file, args, { cwd, env, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd, env, windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && typeof err.code !== 'number') return reject(err); // couldn't run at all (ENOENT, timeout)
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), code: err ? err.code : 0 });
    });
  });
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function readHead(p, bytes) {
  const fh = await fs.open(p, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    return text.slice(0, text.lastIndexOf('\n') + 1); // drop the partial last line
  } finally {
    await fh.close();
  }
}

async function readTail(p, size) {
  if (size <= MAX_TRANSCRIPT_BYTES) return fs.readFile(p, 'utf8');
  const fh = await fs.open(p, 'r');
  try {
    const buf = Buffer.alloc(MAX_TRANSCRIPT_BYTES);
    await fh.read(buf, 0, MAX_TRANSCRIPT_BYTES, size - MAX_TRANSCRIPT_BYTES);
    const text = buf.toString('utf8');
    return text.slice(text.indexOf('\n') + 1); // drop the partial first line
  } finally {
    await fh.close();
  }
}
