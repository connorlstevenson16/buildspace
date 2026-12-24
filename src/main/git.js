// Git operations for project setup and for finishing agent worktrees.
// Every call is `git` with an argument list (no shell), and nothing destructive happens
// unless the caller asked for it after you confirmed in the app.
import { execFile, spawn } from 'node:child_process';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const WORKTREES_LINE = '.claude/worktrees/';

// core.fsmonitor=false: a repo's own config can name a program for git to run on every `status`.
// The app reads status as soon as you pick a folder, so that is switched off for our calls.
// Hooks are off for the same reason: a repo can keep them in an ordinary tracked folder, so an
// agent could edit one and have our next `status` or commit run it. Only a commit or merge of
// your own work turns them on. (Nothing can exist inside a file, so NO_HOOKS can't be planted.)
const NO_HOOKS = path.join(process.execPath, 'none');
export function git(cwd, args, { timeout = 60000, env = {}, hooks = false } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', ...(hooks ? [] : ['-c', 'core.hooksPath=' + NO_HOOKS]), ...args],
      { cwd, windowsHide: true, timeout, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0' } },
      (err, stdout, stderr) => {
        if (err && typeof err.code !== 'number') return reject(err); // git missing, timeout
        resolve({ code: err ? err.code : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
}

export async function gitOk(cwd, args, what, options) {
  const r = await git(cwd, args, options);
  if (r.code !== 0) throw new Error(`${what} failed: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
  return r.stdout;
}

// For output that can be larger than fits in memory comfortably. `each` gets the pieces as they come
// and can return false to stop there.
export function gitStream(cwd, args, what, each, { timeout = 600_000, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=' + NO_HOOKS, ...args],
      { cwd, windowsHide: true, timeout, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0' } });
    let enough = false, err = '';
    child.stdout.on('data', (piece) => {
      if (enough || each(piece) !== false) return;
      enough = true;
      child.kill();
    });
    child.stderr.on('data', (piece) => { err = (err + piece).slice(-2000); });
    child.on('error', reject);
    child.on('close', (code) => (enough || code === 0 ? resolve() : reject(new Error(`${what} failed: ${err.trim().split('\n').slice(-3).join(' ') || 'it took too long'}`))));
  });
}

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// ---------------------------------------------------------------- project setup (chunk C)

// What the "Add project" checks need to know about a folder.
export async function inspectFolder(dir) {
  const info = { exists: false, isRepo: false, isRoot: false, toplevel: null, hasCommits: false, ignoresWorktrees: false, hasIdentity: false };
  try {
    info.exists = (await fs.stat(dir)).isDirectory();
  } catch {
    return info;
  }
  if (!info.exists) return info;
  info.hasIdentity = (await git(dir, ['config', 'user.email'])).stdout.trim().length > 0;
  const top = await git(dir, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return info;
  info.isRepo = true;
  info.toplevel = path.resolve(top.stdout.trim());
  info.isRoot = samePath(info.toplevel, dir);
  info.hasCommits = (await git(dir, ['rev-parse', '--verify', '-q', 'HEAD'])).code === 0;
  info.ignoresWorktrees = (await git(dir, ['check-ignore', '-q', '.claude/worktrees/probe'])).code === 0;
  return info;
}

export async function initRepo(dir) {
  await gitOk(dir, ['init'], 'git init');
}

// Files that look like secrets. They're kept out of the first commit by adding them to .gitignore.
const SECRET_PATTERNS = [/^\.env$/i, /^\.env\.(?!example$|sample$|template$)/i, /\.pem$/i, /\.key$/i, /^id_(rsa|ed25519|ecdsa)/i, /^credentials.*\.json$/i, /^secrets?\./i, /\.pfx$/i, /\.p12$/i];
export const looksSecret = (file) => SECRET_PATTERNS.some((re) => re.test(path.basename(file)));

// Untracked files git would add (respects .gitignore).
export async function untrackedFiles(dir) {
  const out = await gitOk(dir, ['ls-files', '--others', '--exclude-standard', '-z'], 'Listing files');
  return out.split('\0').filter(Boolean);
}

// Appends lines to .gitignore (creating it if needed), skipping lines already present.
export async function addToGitignore(dir, lines, comment = 'Added by BuildSpace') {
  const file = path.join(dir, '.gitignore');
  let text = '';
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    /* new file */
  }
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const missing = lines.filter((l) => !have.has(l));
  if (!missing.length) return [];
  const prefix = text && !text.endsWith('\n') ? '\n' : '';
  await fs.writeFile(file, `${text}${prefix}${text ? '\n' : ''}# ${comment}\n${missing.join('\n')}\n`, 'utf8');
  return missing;
}

// Preview for the first-commit confirm card.
export async function previewFirstCommit(dir) {
  const files = await untrackedFiles(dir);
  const secrets = files.filter(looksSecret);
  return { files: files.filter((f) => !looksSecret(f)), secrets };
}

// First commit: ignore agent worktrees and secret-looking files, then commit everything else.
export async function firstCommit(dir) {
  const { secrets } = await previewFirstCommit(dir);
  await addToGitignore(dir, [WORKTREES_LINE, ...secrets.map((s) => s.replace(/\\/g, '/'))]);
  await gitOk(dir, ['add', '-A'], 'Staging files');
  await gitOk(dir, ['commit', '--allow-empty', '-m', 'Initial commit'], 'First commit', { hooks: true });
  return { excluded: secrets };
}

// Adds .claude/worktrees/ to .gitignore and commits just that file.
export async function ignoreWorktrees(dir) {
  await addToGitignore(dir, [WORKTREES_LINE], 'Claude Code agent worktrees (BuildSpace)');
  await gitOk(dir, ['add', '--', '.gitignore'], 'Staging .gitignore');
  await gitOk(dir, ['commit', '-m', 'Ignore Claude Code agent worktrees', '--', '.gitignore'], 'Committing .gitignore', { hooks: true });
}

// ---------------------------------------------------------------- finishing worktrees (chunk D)

// porcelain v1 lines: "XY path" (renames: "R  old -> new")
export function parseStatus(out) {
  return out
    .split('\n')
    .filter((l) => l.length > 3)
    .map((l) => {
      const code = l.slice(0, 2);
      const file = l.slice(3).split(' -> ').pop();
      const kind = code.includes('?') ? 'new' : code.includes('D') ? 'deleted' : code.includes('A') ? 'added' : code.includes('R') ? 'renamed' : 'changed';
      return { kind, path: file };
    });
}

// name-status lines: "M\tpath", "R100\told\tnew"
export function parseNameStatus(out) {
  const KIND = { A: 'added', M: 'changed', D: 'deleted', R: 'renamed', C: 'copied', T: 'changed' };
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const parts = l.split('\t');
      return { kind: KIND[parts[0][0]] ?? 'changed', path: parts.at(-1) };
    });
}

// The one guard that matters most: is this folder still a registered worktree of the project,
// and is it its own git root? If not, running git "inside" it would act on your main project
// instead (git walks up to the parent repo) — never do that.
export async function verifyWorktree(projectPath, worktreePath) {
  if (!insideWorktreesDir(projectPath, worktreePath)) return false;
  const list = await git(projectPath, ['worktree', 'list', '--porcelain']);
  const registered = list.stdout
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .some((l) => samePath(l.slice(9).trim(), worktreePath));
  if (!registered) return false;
  const top = await git(worktreePath, ['rev-parse', '--show-toplevel']);
  return top.code === 0 && samePath(top.stdout.trim(), worktreePath);
}

// Only ever touch folders under <project>/.claude/worktrees/<something>.
export function insideWorktreesDir(projectPath, p) {
  const base = path.resolve(projectPath, '.claude', 'worktrees').toLowerCase() + path.sep;
  const target = path.resolve(p).toLowerCase();
  return target.startsWith(base) && target.length > base.length;
}

export class WorktreeGoneError extends Error {
  constructor(p) {
    super(`This agent’s working copy at ${p} is no longer set up as a git worktree (an earlier clean-up was interrupted).`);
    this.code = 'WORKTREE_GONE';
  }
}

// What a finished agent left behind, for the review card.
export async function worktreeReport(projectPath, worktreePath) {
  if (!(await verifyWorktree(projectPath, worktreePath))) throw new WorktreeGoneError(worktreePath);
  const base = (await gitOk(projectPath, ['rev-parse', '--abbrev-ref', 'HEAD'], 'Reading your branch')).trim();
  const branch = (await gitOk(worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD'], 'Reading the agent branch')).trim();
  const uncommitted = parseStatus(await gitOk(worktreePath, ['status', '--porcelain=v1', '-uall'], 'Reading changes'));
  const committed = parseNameStatus(await gitOk(projectPath, ['diff', '--name-status', `${base}...${branch}`], 'Comparing branches'));
  const ahead = Number((await gitOk(projectPath, ['rev-list', '--count', `${base}..${branch}`], 'Counting commits')).trim());
  // Your own uncommitted work (Claude Code's .claude/ folder, where worktrees live, doesn't count).
  const mainDirty = parseStatus(await gitOk(projectPath, ['status', '--porcelain=v1'], 'Reading your folder'))
    .some((f) => !/^\.claude(\/|$)/.test(f.path));
  const midMerge = (await git(projectPath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).code === 0;
  return { base, branch, uncommitted, committed, ahead, mainDirty, midMerge };
}

// Commit leftovers in the worktree, merge into your current branch, then remove the worktree and branch.
// On a conflict the merge is aborted so your folder is exactly as before.
export async function agentReview(dir, report) {
  const tip = (await gitOk(dir, ['rev-parse', 'HEAD'], 'Checking branch')).trim();
  const tree = report.uncommitted.length ? await reviewTree(dir, tip) : null;
  return { tip, tree, version: JSON.stringify([dir, report.base, report.branch, tip, tree]) };
}

export async function mergeWorktree(projectPath, worktreePath, { label, version }) {
  let rep;
  try {
    rep = await worktreeReport(projectPath, worktreePath);
  } catch (err) {
    if (err.code === 'WORKTREE_GONE') return { ok: false, gone: true, error: `${err.message} Use “Remove leftovers” instead.` };
    throw err;
  }
  if (rep.midMerge) return { ok: false, error: 'Your project folder is in the middle of another merge. Finish or abort that first.' };
  if (rep.base === 'HEAD') return { ok: false, error: 'Your project folder isn’t on a branch right now (detached HEAD). Check out a branch first.' };
  const approved = await agentReview(worktreePath, rep);
  if (version !== undefined && version !== approved.version) throw new Error('Work changed. Review again.');
  let tip = approved.tip;
  if (rep.uncommitted.length) {
    await gitOk(worktreePath, ['add', '-A'], 'Staging the agent’s changes');
    tip = await commitReviewed(worktreePath, tip, approved.tree, 'Work from ' + label + ' (BuildSpace)');
  }
  const m = await git(projectPath, ['merge', '--no-ff', '--no-edit', '-m', `Merge ${label} (BuildSpace)`, tip]);
  if (m.code !== 0) {
    const conflicts = (await git(projectPath, ['diff', '--name-only', '--diff-filter=U'])).stdout.split('\n').filter(Boolean);
    if ((await git(projectPath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).code === 0) await git(projectPath, ['merge', '--abort']);
    if (conflicts.length) return { ok: false, conflict: true, files: conflicts, error: `Its changes clash with yours in ${conflicts.length} file(s). Nothing was changed.` };
    return { ok: false, error: `Git couldn’t merge: ${(m.stderr || m.stdout).trim().split('\n').slice(-2).join(' ')}` };
  }
  // The merge is done and safe. Tidying up can fail on Windows if something still has the
  // folder open (OneDrive syncing, the agent shutting down); that must not undo "merged".
  try {
    await removeWorktree(projectPath, worktreePath, rep.branch, { force: false });
    return { ok: true, base: rep.base, branch: rep.branch };
  } catch (err) {
    return { ok: true, base: rep.base, branch: rep.branch, cleanupError: String(err?.message ?? err) };
  }
}

// Throw the agent's work away: remove the worktree (even with changes) and delete its branch.
// Also handles leftovers from an interrupted clean-up (folder exists but git no longer knows it).
export async function discardWorktree(projectPath, worktreePath) {
  if (!insideWorktreesDir(projectPath, worktreePath)) throw new Error('Refusing to delete a folder outside .claude/worktrees.');
  if (await verifyWorktree(projectPath, worktreePath)) {
    const branch = (await git(worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
    await removeWorktree(projectPath, worktreePath, branch, { force: true });
    return { ok: true, branch };
  }
  // Leftover folder: delete it, let git forget it, and drop its branch if it's still around.
  try {
    await rmWithRetry(worktreePath);
  } catch (err) {
    throw new Error(`Its folder is still in use by another program (a terminal or agent open in it, or OneDrive syncing). Close that, then try again. (${err?.code ?? 'still there'})`);
  }
  await forgetWorktree(projectPath, worktreePath);
  const branch = `worktree-${path.basename(worktreePath)}`;
  if ((await git(projectPath, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).code === 0) {
    await gitOk(projectPath, ['branch', '-D', branch], 'Deleting the agent branch');
  }
  return { ok: true, branch, leftover: true };
}

async function removeWorktree(projectPath, worktreePath, branch, { force }) {
  await git(projectPath, ['worktree', 'unlock', worktreePath]); // Claude Code locks its worktrees; ok if not locked
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await git(projectPath, ['worktree', 'remove', ...(force ? ['--force'] : []), worktreePath]);
    if (r.code === 0) {
      lastErr = null;
      break;
    }
    lastErr = (r.stderr || r.stdout).trim();
    if (!/permission denied|in use|resource busy|cannot access/i.test(lastErr)) break;
    await sleep(1500); // Windows/OneDrive: give whoever holds the folder a moment to let go
  }
  if (lastErr) {
    // git may have half-removed it. Everything in it is committed on the branch (merge) or
    // meant to be thrown away (discard), so finishing the delete ourselves loses nothing.
    if (!existsSync(worktreePath) || (await rmWithRetry(worktreePath).then(() => true, () => false))) {
      await forgetWorktree(projectPath, worktreePath);
    } else {
      throw new Error(`Its folder is still in use (often OneDrive syncing, or the agent closing). Try again in a minute. (${lastErr.split('\n')[0]})`);
    }
  }
  if (branch && branch !== 'HEAD') await gitOk(projectPath, ['branch', force ? '-D' : '-d', branch], 'Deleting the agent branch');
}

// Make git forget a worktree whose folder is gone. `git worktree prune` silently skips
// bookkeeping folders that Windows/OneDrive has locked, so also delete it ourselves, with retries.
async function forgetWorktree(projectPath, worktreePath) {
  await git(projectPath, ['worktree', 'prune']);
  const common = (await git(projectPath, ['rev-parse', '--git-common-dir'])).stdout.trim();
  if (!common) return;
  const meta = path.resolve(projectPath, common, 'worktrees', path.basename(worktreePath));
  if (existsSync(meta)) {
    await rmWithRetry(meta).catch(() => {});
    await git(projectPath, ['worktree', 'prune']);
  }
}

async function rmWithRetry(p) {
  await removeFolder(p);
  if (existsSync(p)) throw new Error(`Couldn’t delete ${p}`);
}

// What is left of a folder: `barred` are folders this account may not even look into, `held` says
// whether there is anything else.
async function remains(dir) {
  const barred = [];
  let held = false;
  async function look(at) {
    let list;
    try { list = await fs.readdir(at, { withFileTypes: true }); }
    catch (err) {
      if (err.code === 'EPERM' || err.code === 'EACCES') barred.push(at);
      else if (err.code !== 'ENOENT') held = true;
      return;
    }
    if (!list.length) held = true;
    for (const entry of list) {
      if (entry.isDirectory()) await look(path.join(at, entry.name));
      else held = true;
      if (held) return;
    }
  }
  await look(dir);
  return { barred, held };
}

// Deletes a folder, giving programs that still hold something in it a moment to let go. → the folders
// that stay because this account may not open them, such as a test cache made by Codex's sandbox,
// which runs as another Windows user. Waiting doesn't help there. Throws when anything else stays.
// Never use fs.rm's own maxRetries for this: it starts them again at every level of folders, so one
// barred folder four levels down keeps it busy for an hour.
export async function removeFolder(dir, { wait = 8000, barredWait = 1500 } = {}) {
  const start = Date.now();
  for (;;) {
    const err = await fs.rm(dir, { recursive: true, force: true }).then(() => null, (e) => e);
    if (!err) return [];
    const { barred, held } = await remains(dir), waited = Date.now() - start;
    if (!held && !barred.length) return [];
    if (!held && waited >= barredWait) return barred;
    if (waited >= wait) throw err;
    await sleep(400);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Predict Git's exact bytes and modes (including clean filters and line endings)
// without touching the user's index, object store or post-index-change hook.
export async function reviewTree(dir, tip) {
  const objects = (await gitOk(dir, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'], 'Finding objects')).trim();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'buildspace-index-'));
  try {
    const store = path.join(tmp, 'objects');
    await fs.mkdir(store);
    const env = {
      GIT_INDEX_FILE: path.join(tmp, 'index'),
      GIT_OBJECT_DIRECTORY: store,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
    };
    const run = args => gitOk(dir, args, 'Reviewing edits', { env });
    await run(['read-tree', tip]);
    await run(['add', '-A']);
    return (await run(['write-tree'])).trim();
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

export async function commitReviewed(dir, tip, tree, message, { hooks = false, parents: expected = [tip] } = {}) {
  const read = async args => (await gitOk(dir, args, 'Checking reviewed content')).trim();
  if (await read(['write-tree']) !== tree || await read(['rev-parse', 'HEAD']) !== tip) {
    throw new Error('Content changed while staging. Review again.');
  }
  await gitOk(dir, ['commit', ...(hooks ? [] : ['--no-gpg-sign']), '-m', message], 'Committing reviewed edits', { hooks });
  // A repository hook can restage during commit. Preserve the work for inspection.
  const [id, actual, parents] = (await read(['log', '-1', '--format=%H%n%T%n%P'])).split('\n');
  if (actual !== tree || parents !== expected.join(' ')) throw new Error('Commit changed during Git hooks. Workspace kept. Review again.');
  return id;
}
