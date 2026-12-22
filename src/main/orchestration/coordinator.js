import { briefing, excerpts, reviewPrompt } from './briefing.js';
import { bounds, parsePlan, planPrompt } from './plan.js';

function check(ok, message = 'Coordination paused. Review current state.') {
  if (!ok) throw new Error(message);
}

// Only messages created in the current authorized pass can be sent automatically.
// Pre-existing pending messages remain available for individual inspection.
export async function coordinate({ api, managed, project, input, lead, view, changed, create, contexts, running }) {
  const id = project.id;
  const prefs = api.preferences();
  const fresh = input.action === 'plan';
  let run = input.run;
  const initial = api.snapshot();
  const before = fresh ? null : api.coordination(run);
  check(!running.has(id) && view && !view.disconnected && !view.busy && !lead.manual && lead.kind === 'sun',
    'A connected, available Sun is required.');
  check(fresh ? !run : before && initial.runs.some(r => r.id === run && r.lead === lead.id && !r.finished));
  const limits = fresh ? bounds(input, prefs.policy) : before.limits;
  const epoch = before?.epoch ?? 0;
  const team = initial.agents.filter(a => !a.retired && !a.native && !a.manual && a.id !== lead.id &&
    managed.find(id, a.session_key)?.disconnected === false);
  const usable = team.filter(a => a.parent === lead.id || team.some(p => p.id === a.parent && p.parent === lead.id))
    .map(({ id, kind, parent, name, role, provider, model }) => ({ id, kind, parent, name, role, provider, model }));
  const memory = initial.runs.filter(r => r.finished).slice(-3).map(r => ({
    objective: r.objective.slice(0, 500), status: r.status, summary: r.summary?.slice(0, 1000),
  }));
  let c = before;
  const channels = new Set();
  let timer, prompt;
  function state() {
    const s = api.snapshot();
    c = api.coordination(run);
    check(c?.epoch === epoch && api.preferences().revision === prefs.revision &&
      s.runs.some(r => r.id === run && ['planning', 'running'].includes(r.status)) &&
      s.agents.some(a => a.id === lead.id && a.generation === lead.generation && !a.manual && !a.retired) &&
      managed.find(id, lead.session_key) === view && !view.disconnected);
    check(Date.now() < c.deadline, 'Execution time expired.');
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
    try {
      const result = await view.send(prompt, () => { state(); api.reserveTurn(run, epoch); });
      state();
      check(result.status === 'completed' && result.turnId && result.text?.trim(), 'No completed Sun response.');
      return result.text;
    } finally { channels.delete(view); }
  }
  running.add(id);
  try {
    if (fresh) {
      check(typeof input.text === 'string' && input.text.trim() && input.text.length <= 6000, 'Invalid objective.');
      const files = await excerpts(view.cwd, input.paths);
      const header = briefing(lead, null, prefs.policy, project.name, { files, memory });
      prompt = planPrompt(header, input.text, usable, limits);
      check(api.preferences().revision === prefs.revision && api.snapshot().agents.some(a =>
        a.id === lead.id && a.generation === lead.generation && !a.retired));
      run = api.startRun({ lead: lead.id, objective: input.text }, limits);
      contexts.set(run, { files });
      c = api.coordination(run);
    }
    state();
    timer = setTimeout(() => {
      try {
        const snapshot = api.snapshot();
        if (api.coordination(run)?.epoch !== epoch) return;
        if (snapshot.runs.some(r => r.id === run && r.status === 'running')) api.runState(run, 'paused');
        for (const channel of channels) {
          const owner = snapshot.agents.find(a => a.session_key === channel.key);
          if (channel.busy && owner && !owner.manual) channel.interrupt().catch(() => {});
        }
        changed(id);
      } catch { /* owner closed */ }
    }, Math.max(1, c.deadline - Date.now()));

    if (fresh) {
      changed(id);
      const raw = await ask(prompt);
      save('proposed', { proposal: parsePlan(raw, usable, limits) });
      if (!limits.automatic) return;
    }

    if (fresh || input.action === 'provision') {
      check(c.phase === 'proposed' && !state().tasks.some(t => t.run === run));
      const { proposal } = c;
      const bindings = { ...c.bindings };
      const resolve = key => bindings[key] ?? key;
      save('creating');
      for (const worker of proposal.agents) {
        const snapshot = state();
        const parent = worker.parent === 'sun' ? lead.id : resolve(worker.parent);
        check(snapshot.agents.some(a => a.id === parent && !a.retired && !a.manual));
        check(!snapshot.agents.some(a => !a.retired && a.name.trim().toLowerCase() === worker.name.trim().toLowerCase()),
          'Worker name already exists. Review team.');
        check(c.used < limits.turns, 'Turn budget exhausted.');
        const member = await create({ name: worker.name, role: worker.role, parent, provider: worker.provider }, run, state);
        state();
        bindings[worker.key] = member;
        save('creating', { bindings });
      }
      const snapshot = state();
      for (const t of proposal.tasks) {
        const a = snapshot.agents.find(a => a.id === resolve(t.worker) && !a.retired && !a.manual && !a.native);
        check(a && managed.find(id, a.session_key)?.disconnected === false, 'A proposed worker is unavailable.');
      }
      save('ready');
      if (prefs.policy !== 'autonomous') return;
    }
    const objective = state().runs.find(r => r.id === run).objective;
    const tasks = s => s.tasks.filter(t => t.run === run);
    check(tasks(state()).length && state().runs.some(r => r.id === run && r.status === 'running'));
    if (input.action !== 'summarize') {
      check(prefs.policy === 'autonomous' && ['ready', 'waiting', 'interrupted'].includes(c.phase));
      save('scheduling');
      const broker = api.communication(run, managed, contexts.get(run));
      const authorized = new Set();
      let noticeSeq = initial.events.at(-1)?.seq ?? 0;
      while (true) {
        const s = state();
        const jobs = tasks(s).sort((a, b) => b.priority - a.priority);
        const agents = new Map(s.agents.map(a => [a.id, a]));
        const messages = new Map(s.messages.map(m => [m.id, m]));
        const routed = new Map(s.dispatch.map(d => [d.message, d]));
        const done = new Set(jobs.filter(t => t.status === 'completed').map(t => t.id));
        const started = new Set(s.messages.filter(m => m.type === 'delegation-request').map(m => m.task));
        for (const event of s.events) {
          if (event.seq <= noticeSeq) continue;
          noticeSeq = event.seq;
          if (event.run === run && event.type === 'message-queued' && routed.get(event.message)?.stage === 'notice')
            authorized.add(event.message);
        }
        const batch = new Map();
        const room = () => batch.size < Math.min(limits.concurrency, c.limits.turns - c.used);
        function add(recipient, make) {
          const a = agents.get(recipient);
          const channel = a && managed.find(id, a.session_key);
          if (!room() || !channel || a.manual || channel.busy || channel.disconnected || batch.has(recipient)) return;
          batch.set(recipient, { channel, message: make() });
        }
        // Prepare a batch before starting workers so one shared lead can
        // feed independent sessions without sharing a provider channel.
        const ready = [...authorized].filter(mid => routed.get(mid)?.stage === 'work');
        const eligible = jobs.filter(t => {
          const a = agents.get(t.assignee);
          const parent = agents.get(a?.parent);
          return t.status === 'pending' && !t.reconcile && !started.has(t.id) && a && parent &&
            !a.manual && !parent.manual && !s.dependencies.some(d => d.task === t.id && !done.has(d.prerequisite)) &&
            managed.find(id, a.session_key)?.disconnected === false &&
            managed.find(id, parent.session_key)?.busy === false;
        });
        const preparing = ready.length > 0 && ready.length < limits.concurrency && eligible.length > 0;
        for (const mid of authorized) {
          if (preparing && routed.get(mid)?.stage === 'work') continue;
          const m = messages.get(mid), d = routed.get(mid);
          if (m?.recipient && m.delivery === 'pending' && d?.status === 'queued' &&
              !jobs.find(t => t.id === m.task)?.reconcile) add(m.recipient, () => mid);
        }
        for (const t of eligible) {
          if (!room() || ready.length >= limits.concurrency) break;
          add(agents.get(t.assignee).parent, () => broker.delegate(t.id));
        }
        if (!batch.size) break;
        const results = await Promise.allSettled([...batch.values()].map(async ({ channel, message }) => {
          authorized.delete(message);
          channels.add(channel);
          try {
            const next = await broker.deliver(message);
            if (next) authorized.add(next);
          } finally { channels.delete(channel); changed(id); }
        }));
        const current = state();
        const attempts = [...batch.values()];
        const failed = results.find((r, i) => {
          if (r.status !== 'rejected') return false;
          const old = messages.get(attempts[i].message) ?? current.messages.find(m => m.id === attempts[i].message);
          // A user cancellation or takeover revokes only this assignment.
          return !current.tasks.some(t => t.id === old?.task && (t.status === 'cancelled' ||
            current.agents.some(a => a.id === t.assignee && a.manual)));
        });
        if (failed) throw failed.reason;
      }
    }
    const s = state();
    const all = tasks(s);
    const complete = all.every(t => {
      const last = s.messages.findLast(m => m.task === t.id);
      return !t.reconcile && ['review', 'completed'].includes(t.status) && last?.sender === lead.id &&
        !last.recipient && ['summary', 'review-result'].includes(last.type);
    });
    if (!complete || c.used >= limits.turns) {
      save('waiting', { reason: c.used >= limits.turns ? 'Turn budget exhausted.' :
        'Review reports, accept prerequisites or resolve outstanding messages before continuing.' });
      return;
    }
    save('summarizing');
    const chars = Math.floor(25000 / all.length);
    const reports = all.map(t => ({ title: t.title.slice(0, Math.floor(chars / 5)),
      criteria: t.criteria?.slice(0, Math.floor(chars / 5)), evidence: t.summary?.slice(0, Math.floor(chars / 2)) }));
    const report = await ask(reviewPrompt(briefing(lead, null, prefs.policy, project.name), objective, reports));
    check(report.length <= 32000, 'Summary too long.');
    save('review', { report });
  } catch (error) {
    if (run && c) {
      try {
        const latest = api.coordination(run);
        if (latest.epoch === epoch && ['planning', 'creating', 'scheduling', 'summarizing'].includes(latest.phase))
          save('interrupted', { reason: 'Stopped. Inspect activity and pending messages. No automatic retry.' });
      } catch { /* removal or policy change revoked this pass */ }
    }
    throw error;
  } finally {
    clearTimeout(timer);
    running.delete(id);
    changed(id);
  }
}
