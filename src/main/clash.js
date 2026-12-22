// Would the copies of a project clash if they were merged? Git test-merges them in a
// temporary object folder: no file, branch, index or repository object is touched.
// Unsaved and uncommitted work counts too, since that is where agents spend their time.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, gitOk, looksSecret } from './git.js';
import { workspacePresent } from './workspaces.js';

const MAX_COPIES = 24;
const identity = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap(k => [['GIT_' + k + '_NAME', 'BuildSpace'], ['GIT_' + k + '_EMAIL', 'buildspace@localhost']]));
const kinds = { A: 'added', D: 'deleted' };
const diffArgs = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];

async function scratch(project, fn) {
  const objects = (await gitOk(project.path, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'], 'Finding objects')).trim();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'buildspace-compare-'));
  try {
    await fs.mkdir(path.join(tmp, 'objects'));
    const env = { ...identity, GIT_OPTIONAL_LOCKS: '0', GIT_OBJECT_DIRECTORY: path.join(tmp, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
    return await fn((dir, args, more) => gitOk(dir, args, 'Comparing copies', { env: { ...env, ...more }, timeout: 30_000 }), tmp, env);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// A throwaway commit of the folder exactly as it is now.
async function asIs(run, tmp, dir, name) {
  const tip = (await run(dir, ['rev-parse', '--verify', 'HEAD'])).trim();
  if (!await run(dir, ['status', '--porcelain=v1', '-z', '-uall'])) return tip;
  const index = path.join(tmp, name + '-index');
  await fs.copyFile((await run(dir, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).trim(), index);
  // Bringing in another branch counts once every clash in it is marked as solved.
  const solved = !(await run(dir, ['ls-files', '-u', '-z']));
  const joining = solved ? (await run(dir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).catch(() => '')).trim() : '';
  await run(dir, ['add', '-A'], { GIT_INDEX_FILE: index });
  const tree = (await run(dir, ['write-tree'], { GIT_INDEX_FILE: index })).trim();
  return (await run(dir, ['commit-tree', tree, '-p', tip, ...(joining ? ['-p', joining] : []), '-m', 'As it is now'])).trim();
}

async function changed(run, dir, from, to) {
  const parts = (await run(dir, ['diff-tree', '-r', '-z', '--name-status', '--no-renames', from, to])).split('\0');
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) files.push({ path: parts[i + 1], kind: kinds[parts[i]] ?? 'changed' });
  return files;
}

// → { base, copies: { [id]: { files, behind, clashes: [{ with: id | null, files }], shared: [{ with, files }] } } }
// `with: null` is the project itself. `shared` files were changed on both sides but merge cleanly.
export function survey(project) {
  return scratch(project, async (run, tmp, env) => {
    const base = (await run(project.path, ['symbolic-ref', '--short', 'HEAD'])).trim();
    const main = await asIs(run, tmp, project.path, 'main');
    const mainTip = (await run(project.path, ['rev-parse', 'HEAD'])).trim();
    const found = [];
    for (const w of project.workspaces.filter(w => !w.step && workspacePresent(project, w)).slice(0, MAX_COPIES)) {
      try {
        const commit = await asIs(run, tmp, w.root, w.id);
        const fork = (await run(project.path, ['merge-base', main, commit])).trim().split('\n')[0];
        const [files, theirs] = await Promise.all([changed(run, project.path, fork, commit), changed(run, project.path, fork, main)]);
        const behind = (await git(project.path, ['merge-base', '--is-ancestor', mainTip, commit], { env })).code === 1;
        found.push({ id: w.id, commit, files, theirs, out: { files, behind, clashes: [], shared: [] } });
      } catch { /* mid-operation or unreadable: say nothing about it this time */ }
    }
    async function compare(a, b, ours, theirs, tell) {
      const names = new Set(theirs.map(f => f.path));
      const both = ours.map(f => f.path).filter(f => names.has(f));
      if (!both.length) return;
      const r = await git(project.path, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', a, b], { env, timeout: 30_000 });
      if (r.code > 1) return;
      const clash = r.code === 1 ? [...new Set(r.stdout.split('\0').slice(1).filter(Boolean))] : [];
      const rest = both.filter(f => !clash.includes(f));
      if (clash.length) tell('clashes', clash);
      if (rest.length) tell('shared', rest);
    }
    for (const [i, a] of found.entries()) {
      await compare(main, a.commit, a.files, a.theirs, (list, files) => a.out[list].push({ with: null, files }));
      for (const b of found.slice(i + 1)) {
        await compare(a.commit, b.commit, a.files, b.files, (list, files) => {
          a.out[list].push({ with: b.id, files });
          b.out[list].push({ with: a.id, files });
        });
      }
    }
    return { base, copies: Object.fromEntries(found.map(f => [f.id, f.out])) };
  });
}

// What one copy changed, as text for the orchestrator. Files that look secret are named, never shown.
export function changesIn(project, w, limit = 60_000) {
  if (w.step || !workspacePresent(project, w)) throw new Error('That copy is missing or unfinished. The user can sort it out with Review on its row.');
  return scratch(project, async (run, tmp) => {
    const main = (await run(project.path, ['rev-parse', '--verify', 'HEAD'])).trim();
    const commit = await asIs(run, tmp, w.root, w.id);
    const fork = (await run(project.path, ['merge-base', main, commit])).trim().split('\n')[0];
    const files = await changed(run, project.path, fork, commit);
    const hidden = files.map(f => f.path).filter(looksSecret);
    const patch = files.length > hidden.length ? await run(project.path, ['diff', ...diffArgs, fork, commit, '--', '.', ...hidden.map(f => ':(exclude,literal)' + f)]) : '';
    return { files, hidden, patch: patch.slice(0, limit), cut: patch.length > limit };
  });
}

// Keeps the latest answer per project. `poll` is called after every look at the sessions, and
// checks again when someone finished a turn, a copy came or went, or work has gone on a while.
export function createCopyWatch({ project, look = survey, changed: tell = () => {}, now = Date.now, gap = 15_000, working = 60_000, open = 180_000, log = () => {} }) {
  const all = new Map();
  const of = id => all.get(id) ?? all.set(id, { latest: null, at: -Infinity, took: 0, stamp: null, due: false, busy: null }).get(id);
  function fresh(id) {
    const s = of(id);
    // One already running may have started before the latest edit, so wait for it and look again.
    if (s.busy) return s.next ??= s.busy.catch(() => {}).then(() => { s.next = null; return fresh(id); });
    const p = project(id), started = now();
    s.due = false;
    s.busy = Promise.resolve(p?.workspaces?.length ? look(p) : { base: null, copies: {} }).then(result => {
      const news = JSON.stringify(result) !== JSON.stringify(s.latest);
      s.latest = result;
      if (news) tell(id, result);
      return result;
    }).finally(() => { s.at = now(); s.took = s.at - started; s.busy = null; });
    return s.busy;
  }
  return {
    latest: id => all.get(id)?.latest ?? null,
    fresh,
    poll(projects) {
      for (const id of [...all.keys()]) if (!projects.some(p => p.id === id)) all.delete(id);
      for (const p of projects) {
        const s = of(p.id);
        const stamp = JSON.stringify([p.workspaces?.map(w => w.id), p.sessions.map(x => [x.key, x.completion, x.appState === 'working'])]);
        if (stamp !== s.stamp) { s.stamp = stamp; s.due = true; }
        const since = now() - s.at;
        // Now and then while someone is open too, for edits you make yourself.
        if (p.sessions.some(x => (x.appState === 'working' && since > working) || (x.alive && since > open))) s.due = true;
        if (!p.workspaces?.length && !Object.keys(s.latest?.copies ?? {}).length) continue;
        // A large project that takes long to compare is compared less often.
        if (s.due && !s.busy && since > Math.max(gap, s.took * 10)) fresh(p.id).catch(error => log('comparing copies failed: ' + (error?.message ?? error)));
      }
    },
  };
}
