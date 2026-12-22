import { briefing, excerpts, reviewPrompt } from './briefing.js';
import { changedTests } from './limits.js';
import { bounds, parsePlan, planPrompt } from './plan.js';
import { timeLeft } from '../../shared/budget.js';
import { allowedProviders } from '../../shared/providers.js';

function check(ok, message = 'Coordination paused. Review current state.') {
  if (!ok) throw new Error(message);
}

// One pass starts only from the user's confirmation. It sends what that pass
// creates, plus messages of the same run that were queued but never sent.
export async function coordinate({ api, managed, project, input, lead, view, changed, create, contexts, running, clock, work, notify }) {
  const id = project.id, began = Date.now();
  const prefs = api.preferences();
  const fresh = input.action === 'plan';
  const asking = fresh || input.action === 'replan';
  let run = input.run;
  const initial = api.snapshot();
  const before = fresh ? null : api.coordination(run);
  const existing = initial.runs.find(r => r.id === run && r.lead === lead?.id && !r.finished);
  check(!running.has(id) && view && !view.disconnected && !view.busy && !lead.manual && lead.kind === 'sun',
    'A connected, available orchestrator is required.');
  check(fresh ? !run : before && existing);
  check(input.action !== 'replan' || (existing.status === 'planning' && ['interrupted', 'proposed'].includes(before.phase)),
    'This plan has already started.');
  const automatic = asking && input.automatic === true && prefs.policy === 'autonomous';
  const limits = fresh ? bounds(input, prefs.policy) : before.limits;
  // Plan only with AIs that are installed here.
  const installed = asking && await managed.installed?.();
  const available = { ...limits, turns: limits.turns - (before?.used ?? 0),
    providers: allowedProviders(limits.providers).filter(p => !installed || installed.includes(p)) };
  check(available.providers.length, 'None of the chosen AIs is installed.');
  if (asking && limits.edits) {
    check(api.tests().mode !== 'unset', 'Save the test commands for this project, or choose that it has none, before agents edit files.');
    await work.ready(id);
  }
  check(!running.has(id), 'Another pass is already running.');
  const epoch = before?.epoch ?? 0;
  const team = initial.agents.filter(a => !a.retired && !a.native && !a.manual && a.id !== lead.id &&
    managed.find(id, a.session_key)?.disconnected === false);
  const usable = team.filter(a => a.parent === lead.id || team.some(p => p.id === a.parent && p.parent === lead.id))
    .map(({ id, kind, parent, name, role, provider, model, session_key }) => ({ id, kind, parent, name, role, provider, model,
      ...(limits.edits ? { canEdit: managed.find(project.id, session_key).capabilities?.workspaceWrites === true } : {}) }));
  const memory = initial.runs.filter(r => r.finished).slice(-3).map(r => ({
    objective: r.objective.slice(0, 500), status: r.status, summary: r.summary?.slice(0, 1000),
  }));
  let c = before;
  const channels = new Set();
  let stopClock, prompt;
  function state() {
    const s = api.current(run);
    c = api.coordination(run);
    check(c?.epoch === epoch && api.preferences().revision === prefs.revision &&
      s.runs.some(r => ['planning', 'running'].includes(r.status)) &&
      s.agents.some(a => a.id === lead.id && a.generation === lead.generation && !a.manual) &&
      managed.find(id, lead.session_key) === view && !view.disconnected);
    check(timeLeft(c) > 0, 'Paused by the safety stop. Choose Keep going to continue.');
    return s;
  }
  function save(phase, patch) {
    api.checkpoint(run, epoch, phase, patch);
    c = api.coordination(run);
    changed(id);
  }
  async function ask(prompt) {
    check(prompt.length <= 32000, 'Context too large for this session.');
    channels.add(view);
    clock.begin(run, lead.id);
    try {
      const result = await view.send(prompt, () => { state(); api.reserveTurn(run, epoch); });
      state();
      check(result.status === 'completed' && result.turnId && result.text?.trim(), 'No completed orchestrator response.');
      return result.text;
    } finally { channels.delete(view); clock.end(run, lead.id); }
  }
  running.add(id);
  try {
    if (asking) {
      const objective = fresh ? input.text : existing.objective;
      check(typeof objective === 'string' && objective.trim() && objective.length <= 6000, 'Invalid objective.');
      const files = fresh || input.paths ? await excerpts(view.cwd, input.paths) : contexts.get(run)?.files ?? [];
      const header = briefing(lead, null, prefs.policy, project.name, { files, memory });
      prompt = planPrompt(header, objective, usable, available, limits.edits ? await work.files(id) : null);
      check(api.preferences().revision === prefs.revision && api.snapshot().agents.some(a =>
        a.id === lead.id && a.generation === lead.generation && !a.retired));
      if (fresh) run = api.startRun({ lead: lead.id, objective }, limits);
      else save('planning', { proposal: null, bindings: {} });
      contexts.set(run, { files });
      c = api.coordination(run);
    }
    state();
    stopClock = clock.onExpire(run, () => {
      try {
        if (api.coordination(run)?.epoch !== epoch) return;
        const snapshot = api.current(run);
        if (snapshot.runs.some(r => r.status === 'running')) api.runState(run, 'paused');
        for (const channel of channels) {
          const owner = snapshot.agents.find(a => a.session_key === channel.key);
          if (channel.busy && owner && !owner.manual) channel.interrupt().catch(() => {});
        }
        changed(id);
      } catch { /* owner closed */ }
    });

    if (asking) {
      changed(id);
      const raw = await ask(prompt);
      save('proposed', { proposal: parsePlan(raw, usable, available) });
      if (!automatic) return;
    }

    if (asking || input.action === 'provision') {
      check(c.phase === 'proposed' && c.proposal && !state().tasks.length);
      const { proposal } = c;
      const bindings = { ...c.bindings };
      const editors = new Set(proposal.tasks.filter(t => t.edits).map(t => t.worker));
      const resolve = key => bindings[key] ?? key;
      const open = a => managed.find(id, a.session_key)?.disconnected === false;
      save('creating');
      // Keep workers opened by an earlier, interrupted attempt. Replace only
      // those whose conversation has ended.
      function drop(agent, agents) {
        for (const child of agents.filter(a => a.parent === agent.id)) drop(child, agents);
        managed.find(id, agent.session_key)?.close();
        api.retire(agent.id);
      }
      for (const worker of proposal.agents) {
        const snapshot = state();
        const bound = snapshot.agents.find(a => a.id === bindings[worker.key]);
        if (bound && open(bound)) continue;
        if (bound) drop(bound, snapshot.agents);
        const parent = worker.parent === 'sun' ? lead.id : resolve(worker.parent);
        const team = state().agents;
        check(team.some(a => a.id === parent && !a.manual));
        check(!team.some(a => a.name.trim().toLowerCase() === worker.name.trim().toLowerCase()),
          'Worker name already exists. Review team.');
        check(c.used < c.limits.turns, 'Paused by the safety stop. Choose Keep going to continue.');
        const member = await create({ name: worker.name, role: worker.role, parent, provider: worker.provider,
          edits: editors.has(worker.key) }, run, state);
        state();
        bindings[worker.key] = member;
        save('creating', { bindings });
      }
      const snapshot = state();
      for (const t of proposal.tasks) {
        const a = snapshot.agents.find(a => a.id === resolve(t.worker) && !a.manual && !a.native);
        check(a && open(a), 'A proposed worker is unavailable.');
        check(!t.edits || managed.find(id, a.session_key).capabilities?.workspaceWrites, a.name + ' cannot edit files.');
      }
      save('ready');
      if (prefs.policy !== 'autonomous') return;
    }
    const objective = state().runs[0].objective;
    check(state().tasks.length && state().runs[0].status === 'running');
    if (input.action !== 'summarize') {
      check(prefs.policy === 'autonomous' && ['ready', 'waiting', 'interrupted'].includes(c.phase));
      save('scheduling');
      await schedule();
    }
    const s = state();
    const edited = new Set(s.work.map(w => w.task));
    const complete = s.tasks.every(t => {
      // Changed files count once they are accepted and combined, not before.
      if (edited.has(t.id)) return t.status === 'completed';
      const last = s.messages.findLast(m => m.task === t.id);
      return t.status === 'completed' || (!t.reconcile && t.status === 'review' && last?.sender === lead.id &&
        !last.recipient && ['summary', 'review-result'].includes(last.type));
    });
    if (!complete || c.used >= c.limits.turns) {
      save('waiting', { reason: c.used >= c.limits.turns ? 'Paused by the safety stop. Choose Keep going to continue.' :
        'Review reports, accept prerequisites or resolve outstanding messages before continuing.' });
      return;
    }
    save('summarizing');
    const chars = Math.floor((edited.size ? 12000 : 25000) / s.tasks.length);
    const author = t => s.agents.find(a => a.id === t.assignee);
    const reports = s.tasks.map(t => ({ worker: author(t)?.name, provider: author(t)?.provider, title: t.title.slice(0, Math.floor(chars / 5)),
      criteria: t.criteria?.slice(0, Math.floor(chars / 5)), evidence: t.summary?.slice(0, Math.floor(chars / 2)) }));
    const header = briefing(lead, null, prefs.policy, project.name);
    const room = 31000 - reviewPrompt(header, objective, reports).length;
    const report = await ask(reviewPrompt(header, objective, reports, edited.size ? await work.overview(id, run, room) : undefined));
    check(report.length <= 32000, 'Summary too long.');
    save('review', { report });
    notify({ project: id, kind: 'finished', key: lead.session_key, title: project.name + ': the team is finished',
      body: edited.size ? 'Review the combined changes, then merge when you are happy.' : 'The orchestrator’s report is ready.' });
  } catch (error) {
    if (run && c) {
      try {
        const latest = api.coordination(run);
        if (latest.epoch === epoch && ['planning', 'creating', 'scheduling', 'summarizing'].includes(latest.phase))
          save(latest.phase === 'creating' ? 'proposed' : 'interrupted',
            { reason: 'Stopped. Inspect activity and pending messages. No automatic retry.' });
      } catch { /* removal or policy change revoked this pass */ }
    }
    throw error;
  } finally {
    stopClock?.();
    running.delete(id);
    changed(id);
  }

  // Each agent holds one turn at a time. A slow turn only holds up work that
  // depends on it: everything else starts as soon as a slot is free.
  async function schedule() {
    const broker = api.communication(run, managed, contexts.get(run), clock, work);
    const start = state();
    const generations = new Map(start.agents.map(a => [a.id, a.generation]));
    const held = new Set(start.tasks.filter(t => t.reconcile || t.finished).map(t => t.id));
    const details = new Map(start.dispatch.map(d => [d.message, d]));
    const authorized = new Set(start.messages.filter(m => {
      const d = details.get(m.id);
      return m.recipient && m.delivery === 'pending' && d?.status === 'queued' && !held.has(m.task) &&
        Object.entries(JSON.parse(d.guards)).every(([agent, generation]) => generations.get(agent) === generation);
    }).map(m => m.id));
    const inflight = new Map();
    const settling = new Map(), decided = new Set();
    let seen = start.events.at(-1)?.seq ?? 0;
    let failure;
    try {
      while (true) {
        const s = state();
        const agents = new Map(s.agents.map(a => [a.id, a]));
        const messages = new Map(s.messages.map(m => [m.id, m]));
        const routed = new Map(s.dispatch.map(d => [d.message, d]));
        const jobs = s.tasks.sort((a, b) => b.priority - a.priority);
        for (const event of s.events) {
          if (event.seq <= seen) continue;
          seen = event.seq;
          if (event.type === 'message-queued' && routed.get(event.message)?.stage === 'notice') authorized.add(event.message);
        }
        const uncharged = [...inflight.values()].filter(j => ['queued', 'reserved'].includes(routed.get(j.message)?.status)).length;
        let slots = failure ? 0 : Math.min(c.limits.concurrency - inflight.size, c.limits.turns - c.used - uncharged);
        const free = agent => {
          const a = agents.get(agent);
          const channel = a && !a.manual && !inflight.has(agent) && managed.find(id, a.session_key);
          return channel && !channel.busy && !channel.disconnected ? channel : null;
        };
        const send = (recipient, make) => {
          const channel = slots > 0 && free(recipient);
          if (!channel) return;
          const message = make();
          slots--;
          authorized.delete(message);
          channels.add(channel);
          const done = broker.deliver(message).then(next => { if (next) authorized.add(next); }, error => {
            const now = api.current(run);
            const task = now.tasks.find(t => t.id === now.messages.find(m => m.id === message)?.task);
            // Cancelling or taking over one assignment never stops the others.
            if (!task || (task.status !== 'cancelled' && !now.agents.some(a => a.id === task.assignee && a.manual))) failure ??= error;
          }).finally(() => { channels.delete(channel); inflight.delete(recipient); changed(id); });
          inflight.set(recipient, { message, done });
        };
        // The orchestrator has reviewed these. Testing the combination takes no turn.
        for (const t of failure ? [] : jobs) {
          const last = s.messages.findLast(m => m.task === t.id);
          if (t.status !== 'review' || t.reconcile || settling.has(t.id) || last?.recipient !== null || last.sender !== lead.id || decided.has(last.id)) continue;
          decided.add(last.id);
          settling.set(t.id, decide(broker, t, last, s).then(next => { if (next) authorized.add(next); }, error => { failure ??= error; })
            .finally(() => { settling.delete(t.id); changed(id); }));
        }
        // Finish what is under way before handing out more work.
        let again = false;
        for (const mid of [...authorized]) {
          const m = messages.get(mid);
          const helper = agents.get(m?.recipient);
          if (broker.optional(mid) && (!helper || helper.manual || managed.find(id, helper.session_key)?.disconnected !== false)) {
            authorized.delete(mid);
            authorized.add(broker.skip(mid));
            again = true;
          } else if (m?.recipient && m.delivery === 'pending' && routed.get(mid)?.status === 'queued' &&
              !jobs.find(t => t.id === m.task)?.reconcile) send(m.recipient, () => mid);
        }
        const done = new Set(jobs.filter(t => t.status === 'completed').map(t => t.id));
        const started = new Set(s.messages.filter(m => m.type === 'delegation-request').map(m => m.task));
        const queued = new Set([...authorized, ...[...inflight.values()].map(j => j.message)]
          .map(mid => messages.get(mid)).filter(Boolean).flatMap(m => [m.recipient, routed.get(m.id)?.destination]));
        for (const t of jobs) {
          const a = agents.get(t.assignee);
          if (t.status !== 'pending' || t.reconcile || started.has(t.id) || !a?.parent || queued.has(a.id) || !free(a.id) ||
              s.dependencies.some(d => d.task === t.id && !done.has(d.prerequisite))) continue;
          const before = slots;
          send(a.parent, () => broker.delegate(t.id));
          if (slots < before) queued.add(a.id);
        }
        if (again) continue;
        if (!inflight.size && !settling.size) break;
        await Promise.race([...[...inflight.values()].map(j => j.done), ...settling.values()]);
      }
    } finally {
      // A stopped pass still waits for turns it already sent.
      await Promise.all([...[...inflight.values()].map(j => j.done), ...settling.values()]);
    }
    if (failure) throw failure;
  }

  // Autonomous mode, once the orchestrator has answered. Approved work that also passes
  // the user's tests is combined and the next task may start. Anything else goes
  // back to its author at most twice, then waits for the user.
  async function decide(broker, t, last, s) {
    const alert = (kind, title, body) => notify({ project: id, kind, key: lead.session_key, title, body });
    const author = s.agents.find(a => a.id === t.assignee);
    let fix;
    if (last.type === 'revision-request') fix = { content: last.content, from: lead.id };
    else if (!['summary', 'review-result'].includes(last.type)) return null;
    else {
      const job = api.work(t.id), needsTests = job?.files.length && api.tests().mode === 'run';
      const tested = needsTests ? await work.tested(id, run, t.id, began) : null;
      state();
      if (tested?.status === 'failed') fix = { type: 'correction', content: 'The tests failed on this work.\n' + tested.output.slice(-4000) };
      else if (tested && tested.status !== 'passed') return alert('needs-you', '“' + t.title + '” needs you', 'Its tests could not finish.'), null;
      else if (job?.exam.length) return alert('needs-you', '“' + t.title + '” needs you', 'It changed files that decide how tests, installs or AI tools behave, so only you can accept it: ' + job.exam.slice(0, 3).join(', ')), null;
      else {
        const rewritten = job ? changedTests(job.files) : [];
        const how = (needsTests ? 'Tests and the orchestrator’s review passed.' : 'The orchestrator’s review passed.' + (job?.files.length ? ' This project has no tests.' : '')) +
          (rewritten.length ? ' It also changed existing tests: ' + rewritten.slice(0, 3).join(', ') + '.' : '');
        const complete = () => { state(); api.pass(run, epoch, t.id, how); };
        const combined = job ? await work.accept(id, run, t.id, complete, true) : (complete(), { ok: true });
        state();
        if (combined.gone) return null;
        if (combined.ok) {
          broker.acknowledge(last.id);
          alert('finished', 'Passed: ' + t.title, how);
          return null;
        }
        if (combined.stopped) return alert('needs-you', '“' + t.title + '” needs you', 'Its tests could not finish on the combined work.'), null;
        fix = { type: 'correction', content: combined.reason };
      }
    }
    const rounds = s.messages.filter(m => m.task === t.id && (m.type === 'correction' || (m.type === 'revision' && m.sender))).length;
    if (rounds >= 2 || c.limits.turns - c.used < 2 || !author || author.manual) {
      alert('needs-you', '“' + t.title + '” needs you', rounds >= 2 ? 'It was sent back twice and still isn’t right.' : 'It needs changes, and nothing is left to send it back with.');
      return null;
    }
    const next = broker.revise(t.id, fix.content, fix);
    broker.acknowledge(last.id);
    return next;
  }
}
