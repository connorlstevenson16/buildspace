// Would the copies of a project clash if they were merged? Git test-merges them in a
// temporary object folder: no file, branch, index or repository object is touched.
// Unsaved and uncommitted work counts too, since that is where agents spend their time.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { git, gitOk, gitStream, looksSecret } from './git.js';
import { setAside } from './bulk.js';
import { workspacePresent } from './workspaces.js';

const MAX_COPIES = 24;
const AT_ONCE = Math.max(2, Math.min(4, Math.floor(os.availableParallelism() / 2))); // Git commands side by side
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

// Lets a few run at a time; the rest wait their turn.
export function limiter(most) {
  let running = 0;
  const waiting = [];
  return async fn => {
    if (running >= most) await new Promise(resolve => waiting.push(resolve)); // is handed the place of one that finished
    else running++;
    try { return await fn(); } finally { if (waiting.length) waiting.shift()(); else running--; }
  };
}

// A throwaway commit of the folder exactly as it is now. The same work always gives the same commit,
// so comparisons already made can be recognised. → { commit, aside }: new files by the thousand are left out.
async function asIs(run, tmp, dir, name) {
  const dated = async rev => (await run(dir, ['rev-list', '--timestamp', '--no-walk', rev])).trim().split(' ');
  const [time, tip] = await dated('HEAD');
  const state = await run(dir, ['status', '--porcelain=v1', '-z', '-uall']);
  if (!state) return { commit: tip, aside: [] };
  const { keep, aside } = setAside(state.split('\0').filter(l => l.startsWith('?? ')).map(l => l.slice(3)));
  const index = path.join(tmp, name + '-index');
  await fs.copyFile((await run(dir, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).trim(), index);
  // Bringing in another branch counts once every clash in it is marked as solved.
  const solved = !(await run(dir, ['ls-files', '-u', '-z']));
  const [joinTime, joining] = solved ? await dated('MERGE_HEAD').catch(() => []) : [];
  if (!aside.length) await run(dir, ['add', '-A'], { GIT_INDEX_FILE: index });
  else {
    await run(dir, ['add', '-u'], { GIT_INDEX_FILE: index });
    const names = path.join(tmp, name + '-new');
    await fs.writeFile(names, keep.join('\0'));
    if (keep.length) await run(dir, ['add', '--pathspec-from-file=' + names, '--pathspec-file-nul'], { GIT_INDEX_FILE: index, GIT_LITERAL_PATHSPECS: '1' });
  }
  const tree = (await run(dir, ['write-tree'], { GIT_INDEX_FILE: index })).trim();
  const when = Math.max(+time, +(joinTime ?? 0)) + ' +0000'; // never older than what it is based on
  const commit = (await run(dir, ['commit-tree', tree, '-p', tip, ...(joining ? ['-p', joining] : []), '-m', 'As it is now'], { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when })).trim();
  return { commit, aside };
}

// Like Promise.all, but waits for all of them even if one fails: the temporary folder goes after this.
async function settled(jobs) {
  const all = await Promise.allSettled(jobs);
  const bad = all.find(r => r.status === 'rejected');
  if (bad) throw bad.reason;
  return all.map(r => r.value);
}

async function changed(run, dir, from, to) {
  const parts = (await run(dir, ['diff-tree', '-r', '-z', '--name-status', '--no-renames', from, to])).split('\0');
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) files.push({ path: parts[i + 1], kind: kinds[parts[i]] ?? 'changed' });
  return files;
}

// → { base, copies: { [id]: { files, aside, behind, clashes: [{ with: id | null, files }], shared: [{ with, files }] } } }
// `aside` are folders with thousands of new files, which aren't compared (see bulk.js).
// `with: null` is the project itself. `shared` files were changed on both sides but merge cleanly.
// `known` keeps answers about fixed commits from one look to the next, so only new work is compared.
export function survey(project, known = new Map()) {
  return scratch(project, async (run, tmp, env) => {
    const base = (await run(project.path, ['symbolic-ref', '--short', 'HEAD'])).trim();
    const turn = limiter(AT_ONCE), asked = new Map();
    // The key names whole commits only, and what is true of those never changes. No answer isn't kept.
    function once(key, ask) {
      if (!asked.has(key)) {
        asked.set(key, known.has(key) ? Promise.resolve(known.get(key)) : ask().then(answer => {
          if (answer !== undefined) known.set(key, answer);
          return answer;
        }));
      }
      return asked.get(key);
    }
    const files = (from, to) => once('files ' + from + ' ' + to, () => changed(run, project.path, from, to));
    // Mid-operation or unreadable copies: say nothing about them this time.
    const copies = project.workspaces.filter(w => !w.step && workspacePresent(project, w)).slice(0, MAX_COPIES);
    const [{ commit: main }, mainTip, ...commits] = await settled([
      turn(() => asIs(run, tmp, project.path, 'main')),
      run(project.path, ['rev-parse', 'HEAD']).then(tip => tip.trim()),
      ...copies.map(w => turn(() => asIs(run, tmp, w.root, w.id)).catch(() => null)),
    ]);
    const found = (await settled(copies.map((w, i) => commits[i] && turn(async () => {
      const { commit, aside } = commits[i];
      const fork = await once('fork ' + main + ' ' + commit, async () => (await run(project.path, ['merge-base', main, commit])).trim().split('\n')[0]);
      const [ours, theirs] = await settled([files(fork, commit), files(fork, main)]);
      const behind = await once('behind ' + mainTip + ' ' + commit, async () => (await git(project.path, ['merge-base', '--is-ancestor', mainTip, commit], { env })).code === 1);
      return { id: w.id, commit, files: ours, theirs, out: { files: ours, aside, behind, clashes: [], shared: [] } };
    }).catch(() => null)))).filter(Boolean);
    async function compare(a, b, ours, theirs, tell) {
      const names = new Set(theirs.map(f => f.path));
      const both = ours.map(f => f.path).filter(f => names.has(f));
      if (!both.length) return;
      const clash = await once('merge ' + a + ' ' + b, () => turn(async () => {
        const r = await git(project.path, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', a, b], { env, timeout: 30_000 });
        return r.code > 1 ? undefined : r.code === 1 ? [...new Set(r.stdout.split('\0').slice(1).filter(Boolean))] : [];
      }));
      if (!clash) return;
      const rest = both.filter(f => !clash.includes(f));
      if (clash.length) tell('clashes', clash);
      if (rest.length) tell('shared', rest);
    }
    await settled(found.flatMap((a, i) => [
      compare(main, a.commit, a.files, a.theirs, (list, files) => a.out[list].push({ with: null, files })),
      ...found.slice(i + 1).map(b => compare(a.commit, b.commit, a.files, b.files, (list, files) => {
        a.out[list].push({ with: b.id, files });
        b.out[list].push({ with: a.id, files });
      })),
    ]));
    // They finish in any order. The same clashes have to read the same every time.
    const place = new Map(found.map((f, i) => [f.id, i]));
    for (const f of found) for (const list of ['clashes', 'shared']) f.out[list].sort((x, y) => (place.get(x.with) ?? -1) - (place.get(y.with) ?? -1));
    for (const key of [...known.keys()]) if (!asked.has(key)) known.delete(key);
    return { base, copies: Object.fromEntries(found.map(f => [f.id, f.out])) };
  });
}

// What one copy changed, as text for the orchestrator. Files that look secret are named, never shown.
export function changesIn(project, w, limit = 60_000) {
  if (w.step || !workspacePresent(project, w)) throw new Error('That copy is missing or unfinished. The user can sort it out with Review on its row.');
  return scratch(project, async (run, tmp, env) => {
    const main = (await run(project.path, ['rev-parse', '--verify', 'HEAD'])).trim();
    const { commit, aside } = await asIs(run, tmp, w.root, w.id);
    const fork = (await run(project.path, ['merge-base', main, commit])).trim().split('\n')[0];
    const files = await changed(run, project.path, fork, commit);
    const hidden = files.map(f => f.path).filter(looksSecret);
    let patch = '';
    const text = new StringDecoder('utf8');
    if (files.length > hidden.length) {
      await gitStream(project.path, ['diff', ...diffArgs, fork, commit, '--', '.', ...hidden.map(f => ':(exclude,literal)' + f)], 'Comparing copies',
        piece => { patch += text.write(piece); return patch.length <= limit; }, { env, timeout: 30_000 });
    }
    return { files, hidden, aside, patch: patch.slice(0, limit), cut: patch.length > limit };
  });
}

// Keeps the latest answer per project. `poll` is called after every look at the sessions, and
// checks again when someone finished a turn, a copy came or went, or work has gone on a while.
export function createCopyWatch({ project, look = survey, changed: tell = () => {}, now = Date.now, gap = 15_000, working = 60_000, open = 180_000, log = () => {} }) {
  const all = new Map();
  const of = id => all.get(id) ?? all.set(id, { latest: null, at: -Infinity, took: 0, stamp: null, due: false, busy: null, known: new Map() }).get(id);
  function fresh(id) {
    const s = of(id);
    // One already running may have started before the latest edit, so wait for it and look again.
    if (s.busy) return s.next ??= s.busy.catch(() => {}).then(() => { s.next = null; return fresh(id); });
    const p = project(id), started = now();
    s.due = false;
    s.busy = Promise.resolve(p?.workspaces?.length ? look(p, s.known) : { base: null, copies: {} }).then(result => {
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
