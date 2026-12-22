// What the team does in agents' copies: save work, bring accepted work in, compare. Every step stays
// inside a copy. Nothing here can reach the user's own branch or remove anything.
import { bringIn, bulkIn, changesBetween, commitWork, contains, fileAt, forkOf, unsettled, workspaceTip } from './workspaces.js';
import path from 'node:path';
import { git, gitOk, verifyWorktree } from './git.js';
import { changedTests, namedByTests, needsUser, packageRules } from './orchestration/limits.js';

const names = files => files.slice(0, 5).join(', ') + (files.length > 5 ? ' and ' + (files.length - 5) + ' more' : '');

async function clashing(w) {
  const { stdout } = await git(w.root, ['diff', '--name-only', '--diff-filter=U', '-z']);
  return unsettled(w, stdout.split('\0').filter(Boolean));
}

export const copyWork = {
  tip: workspaceTip,
  contains: (w, ancestor, commit) => contains(w.root, ancestor, commit),
  between: changesBetween,
  clashing,
  // Everything in the copy as one commit. Agents never need Git for this.
  async save(project, w, message) {
    const open = await clashing(w);
    if (open.length) throw new Error('These files still hold both sides of a clash: ' + names(open) + '. Solve them first.');
    const { folders, ignore } = await bulkIn(project, w);
    if (folders.length) throw new Error('There are thousands of new files that Git isn’t told to ignore. If they are installed packages or build output, add these lines to .gitignore and try again: ' + (ignore.join(', ') || 'the folder they are in'));
    return commitWork(project, w, message);
  },
  // → the files that clash. They keep both sides, for that copy's own agent to solve.
  async bring(project, w, commit, title) {
    const open = await clashing(w);
    if (open.length) throw new Error('Solve the clash in ' + names(open) + ' first.');
    await commitWork(project, w, 'Unfinished work kept by BuildSpace');
    const clashes = await bringIn(project, w, commit);
    if (clashes?.length) return clashes;
    await commitWork(project, w, 'Bring in ' + title + ' (BuildSpace)');
    return [];
  },
  mainTip: async (project, w) => (await git(project.path, ['rev-parse', '--verify', 'refs/heads/' + w.base])).stdout.trim(),
  // Where a chat with a worktree of its own (.claude/worktrees) stands next to the project's branch.
  // → { branch, base, ahead, unsaved }, or null when it has none
  async standing(project, worktree) {
    const dir = worktree && path.join(project.path, '.claude', 'worktrees', worktree);
    if (!dir || !(await verifyWorktree(project.path, dir))) return null;
    const head = async at => (await gitOk(at, ['rev-parse', '--abbrev-ref', 'HEAD'], 'Reading the branch')).trim();
    const [base, branch] = await Promise.all([head(project.path), head(dir)]);
    const [ahead, changed] = await Promise.all([gitOk(dir, ['rev-list', '--count', 'refs/heads/' + base + '..HEAD'], 'Counting commits'),
      gitOk(dir, ['status', '--porcelain=v1', '-z'], 'Reading changes')]);
    return { branch, base, ahead: Number(ahead.trim()), unsaved: changed.split('\0').filter(Boolean).length };
  },
  // Changes that decide how tests run, what gets installed or what AI tools are told, and rewritten tests.
  async notable(w, from, to, files, commands = []) {
    const packages = [];
    for (const f of files.filter(f => /(^|\/)package\.json$/.test(f.path))) {
      const [was, is] = await Promise.all([from, to].map(at => fileAt(w, at, f.path).then(packageRules)));
      if (was !== is) packages.push(f.path);
    }
    let scripts;
    try { scripts = JSON.parse(await fileAt(w, from, 'package.json')).scripts; } catch { /* no package.json here */ }
    return { rules: needsUser(files, { named: namedByTests(commands, scripts), packages }), tests: changedTests(files) };
  },
  // The same for everything a copy holds, when the user reviews it.
  async notableIn(w, to, commands) {
    const from = await forkOf(w);
    return copyWork.notable(w, from, to, await changesBetween(w, from, to), commands);
  },
};
