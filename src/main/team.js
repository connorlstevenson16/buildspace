import { coordinate } from './orchestration/coordinator.js';
import { briefing, advicePrompt } from './orchestration/briefing.js';
import { createClock } from './orchestration/clock.js';
import { createWork } from './orchestration/work.js';
import { timeLeft } from '../shared/budget.js';
import { allowedProviders } from '../shared/providers.js';
import { randomUUID } from 'node:crypto';

function requireState(ok, message = 'Project changed. Refresh and try again.') {
  if (!ok) throw new Error(message);
}

export function createTeamController({ db, managed, monitor, changed, locks, notify = () => {}, test, busyIn }) {
  const starting = new Set();
  const running = new Set();
  const contexts = new Map();
  const apiFor = id => db.orchestration(id, monitor);
  const work = createWork({ db, apiFor, locks, notify, test, busyIn });
  const clocks = new Map();
  function clockFor(id) {
    if (!clocks.has(id)) clocks.set(id, createClock({
      load: run => { try { return apiFor(id).coordination(run); } catch { return null; } },
      save: (run, times) => { try { apiFor(id).clock(run, times); } catch { /* project removed */ } },
    }));
    return clocks.get(id);
  }
  const read = (id, selected) => {
    const api = apiFor(id);
    const data = api.snapshot();
    for (const agent of data.agents) {
      if (agent.retired || agent.native) continue;
      const view = managed.find(id, agent.session_key);
      agent.connected = !!view && !view.disconnected;
      if (!agent.connected) continue;
      agent.busy = view.busy;
      agent.model = view.model ?? agent.model;
      agent.canEdit = view.capabilities?.workspaceWrites === true;
      agent.requests = view.pending();
      if (selected === agent.id) agent.conversation = view.snapshot().events;
    }
    const coordination = api.coordination(data.runs.find(r => !r.finished)?.id);
    return { ...data, ...api.preferences(), coordination, coordinating: running.has(id), starting: starting.has(id) };
  };

  async function act(id, input, guard) {
    const api = apiFor(id);
    const prefs = api.preferences();
    const data = api.snapshot();
    const team = data.agents.filter(a => !a.retired);
    const run = data.runs.find(r => !r.finished);
    const agent = team.find(a => a.id === input.agent);
    const view = agent && !agent.native && managed.find(id, agent.session_key);
    const enabled = prefs.policy !== 'manual';
    requireState(input.revision === prefs.revision && input.run === (run?.id ?? null));
    const confirmed = () => requireState(input.confirmed === true, 'User confirmation required.');
    const connected = () => requireState(view && !view.disconnected, 'This conversation is disconnected.');
    const take = reason => {
      connected();
      if (!agent.manual) api.control(agent.id, true, reason);
    };
    if (input.action === 'pauseAll' || input.action === 'stopAll') {
      const stop = input.action === 'stopAll';
      if (stop) confirmed();
      const interruptions = [];
      for (const project of db.listProjects()) {
        const owner = apiFor(project.id);
        if (owner.mode() !== 'orchestrated') continue;
        const snapshot = owner.snapshot();
        const current = snapshot.runs.find(r => !r.finished);
        if (!current) continue;
        if (!stop && current.status !== 'running') {
          if (current.status === 'planning' && running.has(project.id) && owner.coordination(current.id)) {
            owner.suspendPlanning(current.id);
            changed(project.id);
          }
          continue;
        }
        owner.runState(current.id, stop ? 'cancelled' : 'paused');
        if (stop) contexts.delete(current.id);
        if (stop) work.stopTests(project.id);
        if (stop) for (const member of snapshot.agents) {
          if (member.manual || member.retired || member.native) continue;
          const channel = managed.find(project.id, member.session_key);
          if (channel?.busy) interruptions.push(channel.interrupt().then(() => owner.userEvent(member.id, 'interrupt')));
        }
        changed(project.id);
      }
      const results = await Promise.allSettled(interruptions);
      requireState(results.every(r => r.status === 'fulfilled'), 'Runs cancelled. Check sessions that could not be interrupted.');
      return;
    }
    switch (input.action) {
      case 'mode': return api.changePolicy(input.policy, input.revision, input.confirmed);
      case 'notifications': return api.notifications(input.value);
      case 'tests': confirmed(); return api.setTests(input);
      case 'take': return api.control(input.agent, true);
      case 'release': return api.control(input.agent, false, input.text);
      case 'send':
        confirmed();
        take('Direct user message');
        api.userEvent(agent.id, 'direct');
        // Your own instructions to an agent that edits get the same check after.
        const guarded = view.capabilities?.workspaceWrites;
        let sent = false;
        if (guarded) await work.before(id, null, null, agent);
        try { await view.sendDirect(input.text, () => {
          const current = api.snapshot().agents.find(a => a.id === agent.id);
          requireState(current?.manual && !current.retired &&
            current.generation === agent.generation + (agent.manual ? 0 : 1));
          sent = true;
        }); } finally { if (guarded && sent) await work.inspect(id, agent, view); }
        return;
      case 'interrupt':
        confirmed();
        take('User interruption');
        await view.interrupt();
        api.userEvent(agent.id, 'interrupt');
        return;
      case 'decision': {
        connected();
        confirmed();
        const request = view.pending().find(r => r.request === input.request);
        requireState(request && typeof input.allowed === 'boolean' && (!input.allowed || request.canAccept),
          'Approval unavailable.');
        await view.decide(request.request, input.allowed);
        return;
      }
      case 'close':
        confirmed();
        requireState(view && !view.busy, 'Interrupt this turn first.');
        view.close();
        api.userEvent(agent.id, 'closed');
        return;
    }
    requireState(enabled, 'Enable orchestration first.');
    const cycle = api.coordination(run?.id);
    if (input.action === 'extend') {
      confirmed();
      api.extend(run?.id, input);
      clockFor(id).refresh(run.id);
      return;
    }
    if (['plan', 'replan', 'provision', 'schedule', 'summarize'].includes(input.action)) {
      confirmed();
      const lead = team.find(a => a.id === (run?.lead ?? input.agent));
      return coordinate({ api, managed, project: db.listProjects().find(p => p.id === id), input, lead,
        view: lead && managed.find(id, lead.session_key), changed, running, contexts, clock: clockFor(id), work, notify,
        create: (worker, runId, validate) => act(id, { ...worker, run: runId, action: 'create',
          confirmed: true, revision: prefs.revision }, validate),
      });
    }
    if (input.action === 'advise') {
      confirmed();
      const request = data.requests.find(r => r.id === input.request && r.status === 'pending');
      const lead = team.find(a => a.kind === 'sun');
      const channel = lead && managed.find(id, lead.session_key);
      requireState(request && request.agent !== lead?.id, 'This request is no longer open.');
      requireState(channel && !channel.disconnected && !channel.busy && !lead.manual, 'The orchestrator is busy or unavailable. Decide yourself or try again shortly.');
      const asker = team.find(a => a.id === request.agent);
      const task = data.tasks.find(t => t.id === request.task);
      const { text, status } = await channel.send(advicePrompt(briefing(lead, null, prefs.policy, db.listProjects().find(p => p.id === id).name),
        { agent: asker?.name, role: asker?.role, task: task && { title: task.title, instructions: task.instructions }, action: request.action, ...request.detail }), () => {
        const now = api.snapshot();
        requireState(now.requests.some(r => r.id === request.id && r.status === 'pending') && now.agents.some(a =>
          a.id === lead.id && a.generation === lead.generation && !a.manual), 'This request is no longer open.');
        if (cycle && ['planning', 'running'].includes(run.status)) api.reserveTurn(run.id, api.coordination(run.id).epoch);
      });
      requireState(status === 'completed' && text, 'The orchestrator gave no advice.');
      api.advised(request.id, text);
      return;
    }
    if (running.has(id) && !guard) requireState(['cancel','pause','priority','cancelTask','ack','advise'].includes(input.action),
      'Wait for this pass to finish, or pause it.');
    if (cycle && !guard && run.status === 'planning') requireState(input.action === 'cancel', 'Approve the proposed plan, ask for a new one or cancel.');
    if (cycle && ['assign', 'replace'].includes(input.action)) requireState(
      allowedProviders(cycle.limits.providers).includes(agent?.provider), 'Provider outside the approved plan.');
    switch (input.action) {
      case 'create': {
        confirmed();
        requireState(!starting.has(id), 'Already opening a session.');
        const parent = team.find(a => a.id === input.parent);
        const kind = !input.parent ? 'sun' : parent?.kind === 'sun' ? 'planet' : 'moon';
        requireState(kind === 'sun' ? !team.length : parent && !parent.native && !parent.manual &&
          managed.find(id, parent.session_key)?.disconnected === false && (kind !== 'moon' || parent.kind === 'planet'), 'Choose an available parent.');
        requireState([input.name, input.role].every(s => typeof s === 'string' && s.trim() && s.length <= 120),
          'Enter a name and role.');
        requireState(input.edits !== true || kind !== 'sun', 'The orchestrator plans and reviews. The agents below it edit.');
        starting.add(id);
        changed(id);
        let chat, space;
        try {
          if (input.edits === true) {
            await work.ready(id);
            space = await work.open(id, run?.id ?? null, input.name);
          }
          chat = await managed.open({ provider: input.provider, projectId: id, workspaceId: space?.id ?? input.workspace ?? null, access: space ? 'write' : 'read' });
          await monitor.poll();
          guard?.();
          requireState(api.preferences().revision === prefs.revision);
          if (parent) requireState(api.snapshot().agents.some(a => a.id === parent.id && !a.retired &&
            !a.manual && a.generation === parent.generation));
          const key = api.enroll({ kind, parent: parent?.id ?? null, sessionKey: chat.key,
            name: input.name, role: input.role, model: chat.model });
          if (space) api.claimWorkspace(space.id, key);
          chat.observe(e => {
            const current = api.snapshot().runs.find(r => !r.finished)?.id;
            if (current) clockFor(id).waiting(current, key, chat.pending().length > 0);
            if (e.type === 'permission') api.requested(key, e);
            if (e.type === 'decision') api.settled(key, e.request, e.allowed ? 'allowed' : 'denied');
            if (e.type === 'resolved') api.settled(key, e.request, 'expired');
            if (['result', 'error', 'disconnected'].includes(e.type)) api.settled(key, null, 'expired');
            if (e.type === 'error') api.userEvent(key, e.type);
            changed(id);
          });
          return key;
        } catch (error) {
          chat?.close();
          if (space) await work.drop(id, space);
          throw error;
        } finally { starting.delete(id); }
      }
      case 'retire':
        confirmed();
        requireState(!starting.has(id) && !team.some(a => managed.find(id, a.session_key)?.busy), 'Finish active turns first.');
        api.retireTeam();
        for (const a of team) managed.find(id, a.session_key)?.close();
        // Give closed sessions a moment to let go of their folders.
        await new Promise(resolve => setTimeout(resolve, 500));
        await work.tidy(id);
        return;
      case 'objective': {
        confirmed();
        connected();
        requireState(agent.kind === 'sun' && !run && !agent.manual && !view.busy);
        requireState(typeof input.text === 'string' && input.text.trim() && input.text.length < 31500, 'Invalid objective.');
        const key = api.startRun({ lead: agent.id, objective: input.text });
        // A planning conversation is advisory. No model output is executable.
        await view.send(briefing(agent, null, prefs.policy, db.listProjects().find(p => p.id === id).name) + '\nPropose a read-only plan for this objective. Do not perform the work or use tools.\n' + input.text,
          () => {
            const current = api.snapshot();
            requireState(api.preferences().revision === prefs.revision &&
              current.runs.some(r => r.id === key && r.status === 'planning') &&
              current.agents.some(a => a.id === agent.id && a.generation === agent.generation));
          });
        return;
      }
    }
    requireState(run, 'No active run.');
    const user = api.user(run.id);
    const task = data.tasks.find(t => t.id === input.task && t.run === run.id);
    switch (input.action) {
      case 'task':
        requireState(agent?.parent && !agent.native && view && !view.disconnected, 'Choose a connected worker.');
        requireState(input.edits !== true || view.capabilities?.workspaceWrites, 'This agent cannot edit files. Choose one with its own workspace.');
        return user.addTask({ id: randomUUID(), title: input.title, instructions: input.text,
          criteria: input.criteria || null, description: input.description || null, assignee: input.agent,
          dependencies: input.dependencies ?? [], edits: input.edits === true });
      case 'assign':
        requireState(agent?.parent && !agent.native && view && !view.disconnected && !task?.reconcile);
        requireState(!data.work.some(w => w.task === task?.id) || view.capabilities?.workspaceWrites, 'This agent cannot edit files. Choose one with its own workspace.');
        return user.assign(input.task, input.agent);
      case 'priority': return user.priority(input.task, input.priority);
      case 'cancelTask': confirmed(); return user.transition(input.task, 'cancelled');
      case 'accept': {
        confirmed();
        requireState(task && task.status === 'review' && !task.reconcile, 'Reconcile before accepting.');
        // The test commands may have changed since this work was tested.
        const job = data.work.find(w => w.task === task.id), known = api.checkFor(job?.result);
        const tested = job && await work.tested(id, run.id, task.id);
        requireState(known || !tested || tested.status === 'passed', 'The tests ran again and did not pass. Read the output, or accept again to add this work anyway.');
        // Only accepted work joins the team's result.
        const combined = await work.accept(id, run.id, task.id, () => user.transition(input.task, 'completed', input.text));
        requireState(combined.ok, combined.reason);
        return;
      }
      case 'reconcile': return api.reconcile(run.id, input.task, input.text);
      case 'pause': return api.runState(run.id, 'paused');
      case 'cancel': confirmed(); contexts.delete(run.id); work.stopTests(id); return api.runState(run.id, 'cancelled');
      case 'finish': confirmed(); api.runState(run.id, 'completed', input.text); contexts.delete(run.id); return;
      case 'resume': confirmed(); return api.runState(run.id, 'running', input.text);
      case 'ack': return api.communication(run.id, managed).acknowledge(input.message);
    }
    confirmed();
    if (cycle) requireState(cycle.used < cycle.limits.turns && timeLeft(cycle) > 0, 'Paused by the safety stop. Choose Keep going to continue.');
    const broker = api.communication(run.id, managed, contexts.get(run.id), clockFor(id), work);
    let message;
    switch (input.action) {
      case 'delegate':
        requireState(task);
        message = broker.delegate(task.id);
        break;
      case 'replace': message = broker.reassign(input.task, input.agent); break;
      case 'revise': message = broker.revise(input.task, input.text); break;
      case 'follow': message = broker.followUp(input.message, input.text); break;
      case 'discuss': message = broker.discuss({ id: randomUUID(), from: input.agent, to: input.to, topic: input.text }); break;
      case 'deliver': message = input.message; break;
      default: throw new Error('Unknown action.');
    }
    changed(id);
    const turns = prefs.policy === 'autonomous' ? 4 : 1;
    await broker.relay(message, cycle ? Math.min(turns, cycle.limits.turns - cycle.used) : turns);
  }

  return {
    read, work, busy: id => running.has(id),
    async act(id, input) {
      try { return await act(id, input); }
      finally { changed(id); }
    },
  };
}
