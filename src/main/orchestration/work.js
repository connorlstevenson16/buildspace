import path from 'node:path';
import { git, gitOk, inspectFolder, looksSecret } from '../git.js';
import { createLocks } from '../locks.js';
import { providerName } from '../../shared/providers.js';
import {
  createWorkspace, verifyWorkspace, workspacePresent, workspaceTip, sharedGitState, toolFiles, emptySubmodules, ignoredFiles, localEdits,
  commitWork, keepWork, holdAt, heldAt, letGo, contains, startFrom, bringIn, unsettled, changesBetween, patchBetween, fileAt, forkOf,
  removeUnused, combine, resetTo,
} from '../workspaces.js';
import { changedTests, controlFile, insideRoot, namedByTests, needsUser, packageRules, worthTelling } from './limits.js';
import { parseCommands, runChecks } from './checks.js';

function check(ok, message) {
  if (!ok) throw new Error(message);
}
const short = (s, n) => s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;

// The longest start of `text` that still fits in `room` once written as JSON.
function fit(text, room) {
  let end = Math.min(text.length, Math.max(0, room));
  while (end > 0 && JSON.stringify(text.slice(0, end)).length > room) end = Math.floor(end * 0.85);
  return text.slice(0, end);
}

// Everything that happens to files when a team writes code. Agents only edit.
// BuildSpace checks, saves, tests and combines, and the user merges.
export function createWork({ db, apiFor, locks = createLocks(), notify = () => {}, test = runChecks, busyIn = async () => null }) {
  const baselines = new Map(); // workspace -> its state before the current turn
  const unsaved = new Map(); // workspace -> files its agent wrote that Git ignores
  const testing = new Map(); // workspace -> the last commit known to be good
  const stops = new Map(); // project -> running tests
  const settled = new Set(); // workspaces known to hold nothing unproven
  const projectOf = id => {
    const p = db.listProjects().find(p => p.id === id);
    check(p, 'Project unavailable.');
    return p;
  };
  const spaceOf = (p, id) => {
    const w = p.workspaces.find(w => w.id === id);
    check(w?.team, 'This agent has no workspace of its own.');
    return w;
  };
  const tipOf = async w => testing.get(w.id) ?? (settled.has(w.id) ? null : await heldAt(w)) ?? await workspaceTip(w);
  // The app closed, or something failed, while this workspace was being tested.
  async function settle(id, w) {
    if (testing.has(w.id) || settled.has(w.id)) return;
    const good = await heldAt(w);
    if (!good) { settled.add(w.id); return; }
    const { edits, moved } = await resetTo(w, good);
    await drop(w);
    apiFor(id).note('tests-undone', { detail: w.name + (moved || edits.length ? ' (what was there is kept in Git)' : '') });
  }
  // Tests may only run on a commit that is written down as good.
  async function hold(w, commit) {
    settled.delete(w.id);
    await holdAt(w, commit);
    testing.set(w.id, commit);
  }
  async function drop(w) {
    await letGo(w);
    settled.add(w.id);
  }
  async function release(id, w) {
    try { await locks.run(id, () => drop(w)); } finally { testing.delete(w.id); }
  }
  function freeName(p, wanted) {
    const taken = new Set(p.workspaces.map(w => w.name.toLowerCase()));
    for (let i = 1; ; i++) {
      const name = short(wanted, 54) + (i > 1 ? ' ' + i : '');
      if (!taken.has(name.toLowerCase())) return name;
    }
  }

  // Where accepted work is combined. The user reviews and merges this one.
  async function combined(id, run, create = true) {
    const api = apiFor(id);
    const p = projectOf(id);
    const row = api.workspaces().find(o => o.run === run && o.kind === 'combined' && p.workspaces.some(w => w.id === o.id));
    if (row || !create) {
      const w = row ? spaceOf(p, row.id) : null;
      if (w && create) await settle(id, w);
      return w;
    }
    const objective = api.snapshot().runs.find(r => r.id === run).objective;
    const made = await createWorkspace(db, p, freeName(p, 'Team work: ' + short(objective.replace(/\s+/g, ' ').trim(), 40)),
      { team: space => api.addWorkspace(space, run, 'combined') });
    return spaceOf(projectOf(id), made.id);
  }

  async function stateOf(w) {
    const [git, tools, submodules, ignored] = await Promise.all([sharedGitState(w), toolFiles(w, controlFile), emptySubmodules(w), ignoredFiles(w)]);
    return { git, tools, submodules, ignored };
  }

  // What this turn changed that the approved plan doesn't cover.
  async function problems(p, w, view) {
    const before = baselines.get(w.id);
    let now, edits;
    try { [, now, edits] = await Promise.all([verifyWorkspace(p, w), stateOf(w), localEdits(w)]); }
    catch { return ['its workspace or branch was moved']; }
    const found = [], allowed = new Set(view?.permitted?.() ?? []);
    const own = file => !allowed.has(path.resolve(w.root, file));
    if (before) {
      if (before.git !== now.git) found.push('Git settings, hooks or its branch changed while it worked (by it, or by you)');
      for (const file of new Set([...before.tools.keys(), ...now.tools.keys()])) {
        if (before.tools.get(file) !== now.tools.get(file) && own(file)) found.push('it changed ' + file + ', which can control other tools');
      }
      for (const [file, hash] of now.submodules) if (before.submodules.get(file) !== hash) found.push('it wrote ' + file + ' in a submodule, where BuildSpace can’t save it');
      const written = [...now.ignored].filter(f => !before.ignored.has(f) && worthTelling(f));
      unsaved.set(w.id, [...new Set([...unsaved.get(w.id) ?? [], ...written])]);
    }
    for (const f of edits.filter(f => !f.incoming && own(f.path))) {
      if (controlFile(f.path)) found.push('it changed ' + f.path + ', which can control other tools');
      else if (f.path.endsWith('/')) found.push('it created a separate repository in ' + f.path);
      else if (f.kind !== 'deleted' && !insideRoot(w.root, f.path)) found.push('it linked ' + f.path + ' to a place outside its workspace');
      else if (f.kind !== 'deleted' && looksSecret(f.path)) found.push('it created ' + f.path + ', which looks like it holds secrets');
    }
    return [...new Set(found)];
  }

  // Tests take minutes, so they never hold up the project's other Git work.
  async function runTests(id, run, task, w, commit) { // only while held
    const api = apiFor(id), tests = api.tests();
    if (tests.mode !== 'run') return null;
    const before = await sharedGitState(w);
    const stop = new AbortController();
    if (!stops.has(id)) stops.set(id, new Set());
    stops.get(id).add(stop);
    let result;
    try { result = await test(parseCommands(tests.commands), w.root, tests.minutes, stop.signal); }
    finally { stops.get(id).delete(stop); }
    try {
      const after = await sharedGitState(w);
      const { edits, moved, secrets } = await locks.run(id, () => resetTo(w, commit));
      if (edits.length) result.output += '\nChanged while the tests ran, then put back (a copy is kept in Git): ' + edits.slice(0, 10).join(', ');
      check(!secrets.length, 'The tests left ' + secrets.join(', ') + ' behind, which looks like it holds secrets. Delete it, or have Git ignore it.');
      check(after === before, moved ? 'Something was committed while the tests ran. It is kept in Git, but not part of this work.' : 'The tests changed Git settings or the branch.');
    } catch (error) { result = { ...result, status: 'error', output: result.output + '\n' + error.message }; }
    api.addCheck({ run, task, workspace: w.id, commit, commands: tests.commands, ...result });
    return result;
  }

  // Put this task's own files in the agent's workspace. Whatever another task
  // left there is saved first and comes back with that task.
  async function ready(id, run, t, w) {
    const api = apiFor(id), p = projectOf(id);
    const tip = await tipOf(await combined(id, run));
    const holding = api.workspaces().find(o => o.id === w.id)?.task ?? null;
    const job = api.work(t.id), here = job.workspace === w.id;
    if (!here || holding !== t.id) {
      const from = here ? job.saved ?? tip : tip;
      const left = await startFrom(p, w, from, holding ?? 'before');
      const other = holding && holding !== t.id ? api.work(holding) : null;
      if (other?.workspace === w.id && !other.merged) api.saveWork(holding, { saved: left });
      api.holds(w.id, t.id);
      api.saveWork(t.id, here ? { saved: from } : { workspace: w.id, start: tip, saved: tip, result: null, files: null, exam: null, merged: null, problem: null });
    } else if (job.problem?.kind) {
      const files = await bringIn(p, w, tip);
      if (files) api.saveWork(t.id, { start: tip, problem: { ...job.problem, files } });
    }
  }

  // What the saved commands run at `commit`, so work that rewrites it is noticed.
  async function rulesFor(w, commit, commands) {
    let scripts;
    try { scripts = JSON.parse(await fileAt(w, commit, 'package.json')).scripts; } catch { /* no package.json here */ }
    return namedByTests(parseCommands(commands), scripts);
  }

  const work = {
    locks,
    combining: id => locks.busy('combine:' + id),
    testing: workspace => testing.has(workspace),
    settle,
    // After a restart, before anyone can build on something unproven.
    async recover() {
      for (const p of db.listProjects()) {
        for (const w of p.workspaces.filter(w => w.team && workspacePresent(p, w))) await locks.run(p.id, () => settle(p.id, w)).catch(() => {});
      }
    },
    // Before asking the orchestrator for a plan that edits files.
    async ready(id) {
      const info = await inspectFolder(projectOf(id).path);
      check(info.isRepo && info.isRoot && info.hasCommits, 'Agents can only edit a project that is a Git repository with at least one commit.');
      check((await git(projectOf(id).path, ['symbolic-ref', '-q', 'HEAD'])).code === 0, 'This project isn’t on a branch. Switch to one first, so the team’s work has somewhere to go.');
      check(info.hasIdentity, 'Set your Git name and email first, so saved work can carry them.');
    },
    async files(id) {
      const list = (await gitOk(projectOf(id).path, ['ls-files', '-z'], 'Listing files')).split('\0').filter(f => f && !looksSecret(f));
      return { shown: list.slice(0, 400), total: list.length };
    },
    open: (id, run, name) => locks.run(id, async () => {
      const api = apiFor(id), start = run && await tipOf(await combined(id, run));
      const p = projectOf(id);
      const made = await createWorkspace(db, p, freeName(p, 'Agent: ' + name.trim()), { start, team: space => api.addWorkspace(space, run, 'agent') });
      return spaceOf(projectOf(id), made.id);
    }),
    // The agent never started, so its workspace holds nothing yet.
    drop: (id, w) => locks.run(id, async () => {
      await removeUnused(db, projectOf(id), w, await workspaceTip(w)).catch(() => {});
    }),

    // Before each turn of an agent that can edit. `t` only when it will.
    before: (id, run, t, agent) => locks.run(id, async () => {
      const w = spaceOf(projectOf(id), agent.workspace);
      check(!testing.has(w.id), 'Tests are still running in this workspace.');
      await settle(id, w);
      if (t) await ready(id, run, t, w);
      baselines.set(w.id, await stateOf(w));
    }),

    // After each of those turns, whatever its outcome.
    inspect: (id, agent, view) => locks.run(id, async () => {
      const p = projectOf(id), w = spaceOf(p, agent.workspace);
      const found = await problems(p, w, view);
      baselines.delete(w.id);
      if (!found.length) return;
      const reason = 'BuildSpace paused ' + agent.name + ': ' + found.slice(0, 5).join('; ') + '.';
      const api = apiFor(id);
      if (!api.snapshot().agents.find(a => a.id === agent.id)?.manual) api.control(agent.id, true, reason);
      api.note('outside-limits', { agent: agent.id, detail: reason });
      notify({ project: id, kind: 'failed', key: agent.session_key, title: agent.name + ' was paused', body: reason });
      throw new Error(reason);
    }),

    // Save finished work as one commit and test exactly that commit.
    async finish(id, run, t, agent) {
      const api = apiFor(id);
      const saved = await locks.run(id, async () => {
        const p = projectOf(id), w = spaceOf(p, agent.workspace), job = api.work(t.id);
        const open = await unsettled(w, job.problem?.files ?? []);
        if (open.length) return { open };
        const commit = await commitWork(p, w, t.title + '\n\nBy ' + agent.name + ' (' + providerName(agent.provider) + ') in BuildSpace');
        await keepWork(w, t.id, commit);
        const files = await changesBetween(w, job.start, commit), packages = [];
        for (const f of files.filter(f => /(^|\/)package\.json$/.test(f.path))) {
          const [was, is] = await Promise.all([job.start, commit].map(at => fileAt(w, at, f.path).then(packageRules)));
          if (was !== is && (f.kind !== 'added' || f.path === 'package.json')) packages.push(f.path);
        }
        const exam = needsUser(files, { named: await rulesFor(w, job.start, api.tests().commands), packages });
        // Named, so nobody takes a passing test for proof that these are saved.
        const present = await ignoredFiles(w);
        const ignored = [...new Set([...job.files.filter(f => f.kind === 'ignored').map(f => f.path), ...unsaved.get(w.id) ?? []])].filter(f => present.has(f));
        unsaved.delete(w.id);
        files.push(...ignored.slice(0, 50).map(path => ({ path, kind: 'ignored' })));
        api.saveWork(t.id, { saved: commit, result: commit, files, exam, merged: null, problem: null });
        if (files.length) await hold(w, commit);
        return { w, commit, changed: files.length > 0 };
      });
      if (saved.open) return 'These files still contain conflict markers: ' + saved.open.join(', ');
      if (!saved.changed) return null;
      try { await runTests(id, run, t.id, saved.w, saved.commit); }
      finally { await release(id, saved.w); }
      return null;
    },

    // The result for this task's work with today's test commands. Runs them
    // again if they changed, or if they could not finish before `since`.
    async tested(id, run, taskId, since = 0) {
      const api = apiFor(id), job = api.work(taskId);
      if (!job?.result || !job.files.length || api.tests().mode !== 'run') return null;
      const known = api.checkFor(job.result);
      if (known && !(known.status === 'error' && known.created < since)) return known;
      const w = await locks.run(id, async () => {
        const p = projectOf(id), w = p.workspaces.find(w => w.id === job.workspace);
        if (!w || testing.has(w.id) || baselines.has(w.id) || !workspacePresent(p, w)) return null;
        await settle(id, w);
        // Its agent moved on. The combined result is tested instead.
        if (await workspaceTip(w) !== job.result || (await localEdits(w)).length) return null;
        await hold(w, job.result);
        return w;
      });
      if (!w) return null;
      try { await runTests(id, run, taskId, w, job.result); }
      finally { await release(id, w); }
      return api.checkFor(job.result);
    },

    // What reviewers see: BuildSpace's own record, not the author's claims.
    async evidence(id, taskId, room) {
      const api = apiFor(id), job = api.work(taskId);
      if (!job?.result) return undefined;
      const p = projectOf(id), w = p.workspaces.find(w => w.id === job.workspace);
      const tests = api.checkFor(job.result);
      const shown = {
        changedFiles: job.files.slice(0, 60), moreFiles: Math.max(0, job.files.length - 60) || undefined,
        onlyTheUserCanAccept: job.exam.length ? job.exam.slice(0, 20) : undefined,
        existingTestsRewritten: changedTests(job.files).length ? changedTests(job.files).slice(0, 20) : undefined,
        ignoredFiles: job.files.some(f => f.kind === 'ignored') ? 'Files marked ignored match .gitignore. They are not saved and will be missing from the result.' : undefined,
        tests: tests ? { status: tests.status, output: fit(tests.output.slice(-2500), 3000) } : job.files.length ? 'not run' : 'nothing changed',
      };
      const patch = w && workspacePresent(p, w) && !job.files.some(f => f.kind !== 'ignored' && looksSecret(f.path)) ? await patchBetween(w, job.start, job.result) : '';
      const diff = fit(patch, room - JSON.stringify(shown).length - 100);
      return { ...shown, diff, diffShortened: diff.length < patch.length || undefined };
    },

    // The whole team's result so far, for the orchestrator's final report.
    async overview(id, run, room) {
      const api = apiFor(id), w = await combined(id, run, false);
      if (!w || !workspacePresent(projectOf(id), w)) return undefined;
      const tip = await tipOf(w), fork = await forkOf(w), tests = api.checkFor(tip);
      const files = await changesBetween(w, fork, tip);
      const shown = { workspace: w.name, changedFiles: files.slice(0, 100), moreFiles: Math.max(0, files.length - 100) || undefined,
        tests: tests ? { status: tests.status, output: fit(tests.output.slice(-1500), 2000) } : 'not run' };
      const patch = files.some(f => looksSecret(f.path)) ? '' : await patchBetween(w, fork, tip);
      const diff = fit(patch, room - JSON.stringify(shown).length - 100);
      return { ...shown, diff, diffShortened: diff.length < patch.length || undefined };
    },

    // Combine one accepted task. The result is only kept if it merges cleanly
    // and, joined with the rest, still passes the user's tests. `complete` marks
    // the task done in the same step, so neither can happen without the other.
    // The user may add work whose own tests failed. `strict` never does.
    accept: (id, run, taskId, complete, strict = false) => locks.run('combine:' + id, async () => {
      const api = apiFor(id), job = api.work(taskId);
      if (!job) { complete(); return { ok: true }; }
      check(job.result, 'This task has no saved work yet.');
      const now = () => api.snapshot().tasks.find(t => t.id === taskId), t = now();
      const fail = (kind, reason, files = []) => {
        api.saveWork(taskId, { problem: { kind, reason: reason.slice(0, 4000), files } });
        api.note('combine-' + kind, { run, task: taskId, agent: t.assignee, detail: reason.slice(0, 500) });
        return { ok: false, reason };
      };
      const { c, merged } = await locks.run(id, async () => {
        const p = projectOf(id), c = await combined(id, run), before = await workspaceTip(c);
        if (job.merged && await contains(c.root, job.result, before)) return { c };
        await hold(c, before);
        try { return { c, merged: await combine(p, c, job.result, t.title) }; }
        catch (error) {
          testing.delete(c.id);
          if (await workspaceTip(c).catch(() => null) === before) await drop(c);
          throw error;
        }
      });
      if (!merged) { complete(); return { ok: true }; }
      let kept = false;
      try {
        if (merged.conflicts) return fail('conflict', 'This work clashes with work already accepted, in: ' + merged.conflicts.join(', '), merged.conflicts);
        // Always tested here, even when the files match the agent's copy: only
        // this one is free of ignored files that agent may have left around.
        const alone = api.checkFor(job.result);
        const joined = api.checkFor(merged.head) ?? (job.files.length ? await runTests(id, run, taskId, c, merged.head) : null);
        if (joined && joined.status !== 'passed' && (strict || !alone || alone.status === 'passed')) {
          if (joined.status === 'error') return { ok: false, stopped: true, reason: 'The tests could not finish on the combined work.\n' + joined.output.slice(-1500) };
          const ignored = job.files.filter(f => f.kind === 'ignored').map(f => f.path);
          return fail('tests', (alone?.status === 'passed' ? 'The tests pass in the agent’s own workspace but fail on the combined work.' : 'The tests fail on the combined work.') +
            (ignored.length ? ' Git ignores these files, so they are missing from it: ' + ignored.slice(0, 10).join(', ') + '.' : '') + '\n' + joined.output.slice(-3000));
        }
        await locks.run(id, () => drop(c));
        // Cancelled, reassigned or taken over while the tests ran.
        const still = now();
        if (still?.status !== 'review' || still.reconcile || api.work(taskId).result !== job.result) {
          return { ok: false, gone: true, reason: 'This task changed while its tests ran, so its work was not added.' };
        }
        api.saveWork(taskId, { merged: merged.head, problem: null });
        try { complete(); } catch (error) { api.saveWork(taskId, { merged: null }); throw error; }
        kept = true;
        return { ok: true };
      } finally {
        try {
          if (!kept) await locks.run(id, async () => {
            if (merged.head) await resetTo(c, merged.before, merged.head);
            await drop(c);
          });
        } finally { testing.delete(c.id); }
      }
    }),

    // Stop running tests: one project's, or all of them when the app closes.
    stopTests(id = null) {
      for (const [project, set] of stops) if (id === null || project === id) for (const stop of set) stop.abort();
    },

    // Remove agents' copies that hold nothing beyond what was combined or
    // merged. Anything with work of its own stays.
    tidy: id => locks.run(id, async () => {
      const api = apiFor(id);
      let removed = 0;
      for (const w of projectOf(id).workspaces.filter(w => w.team === 'agent')) {
        const p = projectOf(id);
        if (!workspacePresent(p, w) || testing.has(w.id) || await busyIn(p, w)) continue;
        await settle(id, w);
        // Its agent wrote files here that exist nowhere else. The user decides.
        const ignored = await ignoredFiles(w);
        if (api.snapshot().work.some(j => j.workspace === w.id && j.files.some(f => f.kind === 'ignored' && ignored.has(f.path)))) continue;
        const places = [await gitOk(p.path, ['rev-parse', 'HEAD'], 'Reading the project').then(s => s.trim())];
        for (const o of api.workspaces().filter(o => o.kind === 'combined')) {
          const c = p.workspaces.find(w => w.id === o.id);
          if (c && workspacePresent(p, c)) places.push(await tipOf(c));
        }
        for (const place of places) if (await removeUnused(db, p, w, place).catch(() => false)) { removed++; break; }
      }
      return removed;
    }),
  };
  return work;
}
