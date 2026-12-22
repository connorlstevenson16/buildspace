import { showModal } from './modal.js';
import { agentState, galaxy, feed, inbox, requestTitle, requestStatus, workStatus, pausedReason } from '../shared/team-view.js';
import { timeLeft } from '../shared/budget.js';
import { teamProviders, providerMixes, providerName as label, reviewedBy } from '../shared/providers.js';

const $ = id => document.getElementById(id);
const title = a => a ? a.name + ' · ' + label(a.provider) : 'You';

export function createTeamView({ h, render, enter, browse, navigate, review }) {
  const bridge = window.buddy;
  const panel = $('team-panel'), mode = $('team-mode'), alert = $('team-alert');
  const cache = new Map(), pending = new Map(), pulses = new Map(), timers = new Map();
  let independent = false;
  let project, projects = [], page = 'Team', selected, focus, failure, filters = {};
  const data = () => cache.get(project?.id);
  const active = () => data()?.runs.find(r => !r.finished);
  const team = () => data()?.agents.filter(a => !a.retired) ?? [];
  const agent = id => data()?.agents.find(a => a.id === id);
  const sun = () => team().find(a => a.kind === 'sun');
  const manual = () => data()?.policy === 'manual';
  const button = (name, onclick, cls = '') => h('button', { class: 'btn ' + cls, onclick }, name);
  const row = (...kids) => h('div', { class: 'team-row' }, kids);
  const note = text => h('p', {}, text);
  const section = text => h('h3', {}, text);
  const block = text => h('div', { class: 'team-text' }, text);
  const select = (options, value) => {
    const el = h('select', {}, options.map(([v, name]) => h('option', { value: v }, name)));
    if (value != null) el.value = value;
    return el;
  };
  const choices = list => list.map(a => [a.id, title(a)]);
  const status = a => agentState(a, active(), data().tasks, data().dependencies);

  async function refresh(id) {
    const p = projects.find(p => p.id === id);
    if (!p) return;
    const token = {};
    pending.set(id, token);
    try {
      const fresh = await bridge.teamRead(id, project?.id === id && !panel.hidden ? selected : null);
      if (pending.get(id) !== token || !projects.some(q => q.id === id && p.path === q.path)) return;
      const previous = cache.get(id);
      if (previous && JSON.stringify(previous) === JSON.stringify(fresh)) return;
      const seq = previous?.events.at(-1)?.seq;
      if (seq && project?.id === id) {
        const now = performance.now();
        const list = (pulses.get(id) ?? []).filter(x => now - x.start < 1300);
        for (const e of fresh.events) {
          if (e.seq > seq && e.type === 'delivery-sent' && e.actor && e.agent)
            list.push({ from: e.actor, to: e.agent, start: now });
        }
        pulses.set(id, list);
      }
      cache.set(id, fresh);
      render();
      draw();
    } catch (e) {
      if (id === project?.id) { failure = e.message; draw(); }
    }
  }
  function schedule(id) {
    if (timers.has(id)) return;
    timers.set(id, setTimeout(() => { timers.delete(id); refresh(id); }, 90));
  }
  bridge.onTeamChanged(schedule);

  function hide() {
    panel.hidden = true;
    selected = focus = null;
    panel.replaceChildren();
  }
  function open(tab = 'Team', id = null, event = null) {
    enter();
    page = tab;
    selected = id;
    focus = event;
    panel.hidden = false;
    panel.scrollTop = 0;
    draw();
    render();
    if (id) schedule(project.id);
  }
  function inspect(id) { open('Agent', id); }
  function currentRequest() {
    return { revision: data()?.revision, run: active()?.id ?? null };
  }
  async function act(action, args, confirmTitle, explanation, fields = {}, danger = false, prepare = null) {
    const id = project.id, request = currentRequest();
    if (!$('modal').hidden) return;
    if (confirmTitle) {
      const ok = await showModal({
        title: confirmTitle, body: [h('p', { class: 'team-explain' }, explanation), ...Object.entries(fields).map(([key, [caption, el]]) =>
          h('label', { class: 'team-field' }, caption, el))],
        actions: [{ label: 'Back', value: false, initialFocus: true },
          { label: danger ? confirmTitle.replace('?', '') : 'Confirm', value: true, kind: danger ? 'danger' : 'primary-sm' }],
      });
      if (!ok || id !== project?.id) return;
      for (const [key, [, el]] of Object.entries(fields)) {
        if (['automatic', 'edits'].includes(key)) args[key] = el.value === 'yes';
        else if (['turns','minutes','concurrency','priority'].includes(key)) args[key] = el.valueAsNumber;
        else if (key === 'workspace') args[key] = el.value || null;
        else args[key] = el.multiple ? Array.from(el.selectedOptions, o => o.value) : el.value.trim();
      }
      args.confirmed = true;
    }
    failure = null;
    draw();
    try {
      await prepare?.(id, args, request);
      const result = bridge.teamAct(id, { ...args, action, ...request });
      schedule(id);
      if (action === 'plan') open('Tasks');
      const key = await result;
      if (id !== project?.id) return;
      await refresh(id);

      if (id === project?.id && action === 'create' && !panel.hidden) inspect(key);
    } catch (error) {
      if (id === project?.id) { failure = error.message; if (panel.hidden) open(); else draw(); }
    }
  }
  const text = (caption, value = '') => [caption, h('textarea', { rows: 3 }, value)];
  const field = (caption, value = '') => [caption, h('input', { value })];
  const turns = () => data().policy === 'autonomous' ? 'Up to four provider turns for this exchange.' : 'One provider turn. Review the next message before sending it.';
  const exchange = (caption, action, args, fields) => button(caption, () =>
    act(action, args, caption + '?', turns() + ' Uses included subscription quota.', fields));

  mode.onchange = () => {
    const policy = mode.value;
    mode.value = data().policy;
    const more = policy === 'autonomous';
    const explain = more ? 'Agents hand work to each other within the budget you set. Work that passes your tests and the Sun’s review moves on, and you get an alert. Merging into your branch always waits for you.' :
      policy === 'manual' ? 'Suspend delegation. Existing sessions stay open.' : 'Review every handoff before it goes to a provider.';
    act('mode', { policy }, more || active() ? 'Change project mode?' : null,
      explain + ' Switching pauses a running plan. Already sent turns may finish. Check their results before resuming.');
  };
  $('team-open').onclick = () => panel.hidden ? open() : (hide(), render());
  function create(parent) {
    const kind = !parent ? 'Sun' : parent.kind === 'sun' ? 'planet' : 'moon';
    const spaces = [['', 'Project folder'], ...(project.workspaces ?? []).map(w => [w.id, w.name])];
    act('create', { parent: parent?.id }, 'Add ' + kind + '?',
      'Open a new conversation with your local subscription login. No prompt is sent yet.', {
        provider: ['Provider', select(teamProviders)],
        name: field('Name', kind === 'Sun' ? 'Sun' : ''),
        role: field('Role', kind === 'Sun' ? 'Lead reviewer' : ''),
        ...(parent ? { edits: ['Files', select([['no', 'Reads only'], ['yes', 'Edits freely in its own copy of the project']])] } : {}),
        workspace: [parent ? 'Working directory, when it only reads' : 'Working directory', select(spaces)],
      });
  }
  function roster() {
    const lead = sun();
    const prefs = select([['sun', 'Sun only'], ['important', 'Sun and important events'],
      ['all', 'All agent alerts'], ['inspect', 'Manual inspection']], data().notifications);
    prefs.onchange = () => act('notifications', { value: prefs.value });
    return [
      section('Project mode'),
      [...cache.values()].some(d => d.policy !== 'manual' && d.runs.some(r => !r.finished)) &&
        row(button('Pause all runs', () => act('pauseAll', {})),
          button('Stop all runs', () => act('stopAll', {}, 'Stop all runs?',
            'Cancel all enabled project runs and interrupt their managed turns. Manual projects, manual takeovers and ordinary terminals stay open.', {}, true))),
      note(manual() ? 'Manage terminals yourself. Switch modes above to start a team.' :
        turns() + ' Choose New objective to let the Sun propose a team and plan.'),
      data().starting && note('Opening conversation…'),
      !manual() && !lead && !data().starting && button('Add Sun', () => create(), 'primary-sm'),
      lead && button(independent ? 'Show team orbits' : 'Show all sessions', () => {
        independent = !independent;
        render();
        draw();
      }),
      lead && section('Conversations'),
      team().map(a => button(a.kind + '  ·  ' + title(a) + '  /  ' + status(a), () => inspect(a.id), 'team-item ' + a.kind)),
      !manual() && lead && !data().starting && row(lead.connected && !lead.manual && button('Add planet', () => create(lead)),
        !active() && button('Retire team', () => act('retire', {}, 'Retire team?',
          'Close all idle managed conversations and keep their task and message history. Agents’ copies of the project are removed, with any packages installed in them, but only when everything in them is already combined or merged. The rest stays under Workspaces. Release manual control first.', {}, true))),
      !manual() && [section('Tests'), note({ unset: 'No test commands saved yet. Agents need them before they edit, or your word that there are none.',
        none: 'You said this project has no tests.', run: 'Run by BuildSpace after each agent’s work, up to ' + data().tests.minutes + ' minutes.' }[data().tests.mode]),
      data().tests.mode === 'run' && block(data().tests.commands),
      button(data().tests.mode === 'unset' ? 'Save test commands' : 'Change test commands', () => act('tests', {}, 'Save test commands?', testsNote,
        testFields(), false, asTests))],
      data().events.length > 0 && h('label', { class: 'team-field' }, 'Desktop notifications', prefs),
      data().events.length > 0 && note('Global alert settings still apply. Approvals and failures stay visible in BuildSpace.'),
      lead && note('Managed conversations close when BuildSpace exits. History remains available.'),
    ];
  }

  const testsNote = 'BuildSpace runs exactly these commands, without asking, in each agent’s copy and in the combined result. They run code the agents wrote, with your account’s access. Each copy starts fresh, so include the install step. Agents cannot change this list.';
  const testFields = () => ({
    commands: ['Test commands, one per line. Leave empty if this project has no tests.', h('textarea', { rows: 3, placeholder: 'npm ci\nnpm test' }, data().tests.commands)],
    limit: ['Stop them after this many minutes', h('input', { type: 'number', min: 1, max: 120, value: data().tests.minutes })],
  });
  const asTests = (id, args) => {
    args.minutes = Number(args.limit);
    args.mode = args.commands ? 'run' : 'none';
  };
  // Your decision on one exact action. The Sun can only add advice.
  function request(r) {
    const a = agent(r.agent), d = r.detail, waiting = r.status === 'pending', lead = sun();
    const exact = [d.command, d.paths?.length && !d.paths.every(p => d.command?.includes(p)) && d.paths.join('\n')].filter(Boolean).join('\n') || r.action;
    const args = { agent: r.agent, request: r.id };
    return h('article', { class: 'team-card' + (waiting ? ' approval' : ''), 'data-ref': r.id }, h('strong', {}, requestTitle(r, data().agents)),
      note([requestStatus[r.status], new Date(r.decided ?? r.created).toLocaleString()].join(' · ')),
      block(exact), d.cwd && note('In ' + d.cwd), d.reason && note('Its reason: ' + d.reason),
      d.detail && d.detail !== '{}' && h('details', {}, h('summary', {}, 'Full request · ' + r.id.slice(0, 6)), block(d.detail)),
      r.advice && h('details', { open: true }, h('summary', {}, 'The Sun\u2019s advice · ' + r.id.slice(0, 6)), block(r.advice)),
      waiting && row(button('Deny', () => act('decision', { ...args, allowed: false, confirmed: true })),
        r.can_accept === 1 && button('Allow once', () => act('decision', { ...args, allowed: true }, 'Allow this once?',
          [(a?.name ?? 'This agent') + ' will do exactly this:', exact, d.cwd].filter(Boolean).join('\n'), {}, true)),
        !manual() && !r.advice && lead && lead.id !== r.agent && lead.connected && !lead.busy && !lead.manual &&
          button('Ask the Sun', () => act('advise', args, 'Ask the Sun for advice?', 'Uses one subscription turn. The Sun can explain and recommend. Only you decide.')),
        a && page !== 'Agent' && button('Open agent', () => inspect(a.id))),
      waiting && r.can_accept !== 1 && note('This can only be denied. Take control of the agent if you want it done.'));
  }
  function requests() {
    const { waiting, past } = inbox(data());
    const others = projects.filter(p => p.id !== project.id && inbox(cache.get(p.id)).waiting.length);
    return [section('Waiting for you'), waiting.length ? waiting.map(request) : note('Nothing is waiting. When an agent needs more than its plan allows, it appears here and that agent waits.'),
      others.map(p => button(p.name + ' · ' + inbox(cache.get(p.id)).waiting.length + ' waiting', () => navigate(p.id, () => open('Requests')), 'team-item')),
      past.length > 0 && [section('Earlier'), past.map(request)]];
  }

  function conversation(a) {
    if (!a) return [note('Select an agent in Team.')];
    const args = { agent: a.id };
    const siblings = team().filter(b => b.id !== a.id && b.connected && !b.manual &&
      (b.parent === a.id || a.parent === b.id || a.kind === 'planet' && b.parent === a.parent));
    const parent = agent(a.parent);
    const session = project.sessions.find(s => s.key === a.session_key);
    return [
      section(a.kind + ' · ' + status(a)), h('strong', {}, title(a)), note([a.role, a.model].filter(Boolean).join(' · ')),
      parent && button('Parent · ' + parent.name, () => inspect(parent.id)),
      inbox(data(), a.kind === 'sun' ? null : a.id).waiting.map(request),
      block(a.cwd), button('Files & Git changes', () => browse(a.workspace)),
      a.canEdit && note('Edits freely in its own copy of the project. Anything else asks you.'),
      pausedReason(a, data().events) && h('p', { role: 'alert' }, pausedReason(a, data().events)),
      !a.connected && note('No live channel. Saved activity only.'),
      !a.retired && !a.native && row(a.manual ?
        button('Release control', () => act('release', args, 'Return control?', 'Reconcile affected tasks separately.', { text: text('Intervention summary') })) :
        a.connected && button('Take control', () => act('take', args)),
      a.connected && !a.busy && button('Message', () => act('send', args, 'Send direct message?',
        'Uses one subscription turn and takes manual control. Automated instructions will pause for this agent.', { text: text('Your instruction') }), 'primary-sm'),
      a.connected && a.busy && button('Interrupt', () => act('interrupt', args, 'Interrupt turn?', 'Take control and request interruption.', {}, true)),
      a.connected && !a.busy && button('Close session', () => act('close', args, 'Close session?',
        'Ends this conversation. Managed sessions cannot reconnect yet.', {}, true))),
      !manual() && !a.retired && !a.manual && a.connected && row(
        a.kind === 'planet' && button('Add moon', () => create(a)),
        a.kind === 'sun' && !active() && !a.busy && objective(a),
        active()?.status === 'running' && siblings.length > 0 && exchange('Discuss', 'discuss', args, {
          to: ['Teammate', select(choices(siblings))], text: text('Topic'),
        })),
      team().filter(b => b.parent === a.id).map(b => button(b.kind + ' · ' + b.name, () => inspect(b.id), 'team-item')),
      session?.subagents?.map(sub => h('details', {}, h('summary', {}, 'Native helper · ' + sub.description),
        block(JSON.stringify(sub, null, 2)))),
      data().tasks.filter(t => t.assignee === a.id).map(t => button(t.title + ' · ' + t.status,
        () => open('Tasks', null, { task: t.id }), 'team-item')),
      section('Conversation'),
      a.conversation?.length ? a.conversation.slice().reverse().map(e => h('details', { open: e.type === 'result' || undefined },
        h('summary', {}, e.type + ' · ' + new Date(e.at).toLocaleTimeString()),
        block(e.text || e.error || JSON.stringify(e.item ?? e, null, 2)))) : note('No live transcript available.'),
      section('Message history'), messages(data().messages.filter(m => m.sender === a.id || m.recipient === a.id)),
    ];
  }

  function objective(a) {
    const budget = (name, value, max) => [name, h('input', { type: 'number', min: 1, max, value })];
    return row(button('New objective', () => act('plan', { agent: a.id }, 'Give the team an objective?',
      'Uses subscription turns. The Sun receives your objective, recent summaries, the project’s file names and the excerpts you choose. Agents that edit each get their own copy of the project. ' + testsNote + ' Nothing reaches your branch until you merge it.', {
        text: text('Objective'),
        edits: ['Files', select([['yes', 'Agents may edit, each in its own copy'], ['no', 'Read and report only']])],
        ...testFields(),
        paths: text('Optional relative paths, one per line. First 3,500 characters each.'),
        providers: ['AIs the Sun can use', select(providerMixes())],
        turns: budget('Total turns including planning and review', 20, 500),
        minutes: budget('Minutes of agent work', 30, 240),
        concurrency: budget('Simultaneous scheduled turns', 2, 16),
        ...(data().policy === 'autonomous' ? { automatic: ['New agents and execution', select([
          ['no','Ask me to approve the plan first'], ['yes','Authorize this plan to create agents and run automatically'],
        ])] } : {}),
      }, false, async (id, args, request) => {
        if (!args.edits) return;
        const tests = { ...args };
        asTests(id, tests);
        await bridge.teamAct(id, { action: 'tests', mode: tests.mode, commands: tests.commands, minutes: tests.minutes, confirmed: true, ...request });
      }), 'primary-sm'), button('Plan manually', () => act('objective', { agent: a.id }, 'Ask the Sun for a plan?',
      'Send one subscription prompt. Use the response to define and approve tasks yourself.', { text: text('Objective') })));
  }
  function coordination(r, c) {
    const plan = c.proposal;
    const minutes = Math.ceil(timeLeft(c) / 60000), idle = !manual() && !data().coordinating;
    const canRun = idle && c.used < c.limits.turns && minutes > 0;
    const autonomous = data().policy === 'autonomous';
    const budget = (c.limits.turns - c.used) + ' turns and ' + minutes + ' minutes of agent work left';
    const name = key => agent(c.bindings[key] ?? key)?.name ??
      plan?.agents.find(a => a.key === key)?.name ?? (key === 'sun' ? 'Sun' : key);
    return [
      section('Coordination \u00b7 ' + c.phase), note(budget + ' \u00b7 ' + c.limits.concurrency + ' parallel. Time stops while agents wait for you.'),
      !manual() && button('Add budget', () => act('extend', {}, 'Add to this budget?', 'More turns use more of your included subscription quota.', {
        turns: ['More turns', h('input', { type: 'number', min: 0, max: 500, value: 10 })],
        minutes: ['More minutes', h('input', { type: 'number', min: 0, max: 240, value: 15 })],
      })),
      c.reason && note(c.reason), c.report && block(c.report),
      c.phase === 'proposed' && plan && [
        section('Proposed team and tasks'),
        plan.agents.map(a => block([a.name, label(a.provider), a.role, 'Reports to ' + name(a.parent)].join(' \u00b7 '))),
        plan.tasks.map(t => h('article', { class: 'team-card' }, h('strong', {}, t.title),
          note(name(t.worker) + ' · ' + (t.edits ? 'Edits files in its own copy' : 'Reads only')), block(t.instructions), block(t.criteria),
          t.dependsOn.length > 0 && note('Requires ' + t.dependsOn.map(k => plan.tasks.find(x => x.key === k).title).join(', ')))),
        canRun && button(Object.keys(c.bindings).length ? 'Finish creating team' : autonomous ? 'Approve and run' : 'Approve and create team', () =>
          act('provision', {}, 'Approve this plan?', 'Open up to ' + plan.agents.length + ' managed conversations. Workers already open are kept. ' +
            (plan.tasks.some(t => t.edits) ? 'Agents with editing tasks change files freely in their own copies, and your test commands run there. ' : '') +
            (autonomous ? 'Start eligible tasks. ' + budget : 'Review each handoff separately.')), 'primary-sm'),
      ],
      canRun && r.status === 'planning' && ['proposed','interrupted'].includes(c.phase) &&
        button(c.phase === 'proposed' ? 'Ask for a different plan' : 'Ask the Sun again', () => act('replan', {}, 'Ask for a new plan?',
          'Keeps this objective and its open agents. Uses one Sun turn. ' + budget + '.')),
      canRun && r.status === 'running' && ['waiting','ready','interrupted'].includes(c.phase) &&
        button(autonomous ? 'Continue schedule' : 'Request final review', () => act(autonomous ? 'schedule' : 'summarize', {},
          'Continue this plan?', autonomous ? budget : 'One Sun turn once reports are ready.')),
    ];
  }
  function plan(r) {
    const workers = team().filter(a => a.parent && a.connected && !a.manual);
    const tasks = data().tasks.filter(t => t.run === r.id).sort((a, b) => b.priority - a.priority);
    const deps = select(tasks.map(t => [t.id, t.title]));
    deps.multiple = true;
    const running = !manual() && r.status === 'running';
    const c = data().coordination;
    const offline = !manual() && r.status === 'paused' && c?.phase === 'review';
    const planning = !c && !manual() && r.status === 'planning';
    return [
      section('Objective · ' + r.status), block(r.objective), r.plan && block(r.plan),
      c && coordination(r, c),
      combined(r),
      button('Open Sun conversation', () => inspect(r.lead)),
      planning && !workers.length && note('Add a planet before assigning work.'),
      !manual() && row(
        planning && workers.length > 0 && button('Add task', () => act('task', {}, 'Add task?', 'Only the worker receives the private description.', {
          title: field('Title'), agent: ['Assign to', select(choices(workers))], text: text('Instructions'),
          description: text('Worker description'), criteria: field('Acceptance criteria'),
          edits: ['Files', select([['no', 'Reads only'], ['yes', 'Edits files. The worker needs its own copy']])],
          ...(tasks.length ? { dependencies: ['Prerequisites', deps] } : {}),
        })),
        planning && tasks.length > 0 && button('Approve plan', () => act('resume', {}, 'Approve plan?',
          'Each exchange starts with your click.', { text: text('Plan', tasks.map(t => t.title).join('\n')) }), 'primary-sm'),
        running && button('Pause', () => act('pause', {})),
        sun()?.connected && ['paused', 'blocked'].includes(r.status) && button('Resume', () => act('resume', {}, 'Resume plan?', 'Review outstanding messages before explicitly continuing an exchange.')),
        (running || offline) && tasks.length > 0 && tasks.every(t => t.status === 'completed') && button('Finish', () =>
          act('finish', {}, 'Finish run?', 'Save your review.', { text: text('Final summary', c?.report ?? '') })),
        button('Cancel run', () => act('cancel', {}, 'Cancel run?', 'Cancel outstanding tasks and stop further delivery. Interrupt already running turns separately.', {}, true))),
      tasks.map(t => taskCard(t, running, workers, offline)), section('Exchange history'),
      messages(data().messages.filter(m => m.run === r.id)),
    ];
  }
  // Everything accepted so far, tested together. Only you merge it.
  function combined(r) {
    const space = data().spaces.find(s => s.run === r.id && s.kind === 'combined' && project.workspaces?.some(w => w.id === s.id));
    const jobs = data().work.filter(w => w.run === r.id), done = jobs.filter(w => w.merged).length;
    if (!space || !jobs.length) return null;
    const w = project.workspaces.find(w => w.id === space.id);
    return h('article', { class: 'team-card' }, h('strong', {}, 'The team’s result'),
      note(done + ' of ' + jobs.length + (jobs.length === 1 ? ' editing task' : ' editing tasks') + ' added. Your own branch is unchanged until you merge.'),
      row(done > 0 && button('Review and merge', e => review(project, w, e.currentTarget), 'primary-sm'), button('Files', () => browse(w.id))));
  }
  function taskCard(t, running, workers, offline = false) {
    const work = workStatus(t, data()), job = work?.job;
    if (job) workers = workers.filter(a => a.canEdit);
    const last = data().messages.findLast(m => m.task === t.id);
    const lost = ['failed', 'uncertain'].includes(data().dispatch.find(d => d.message === last?.id)?.status);
    const replacements = workers.filter(a => lost || a.id !== t.assignee);
    const a = agent(t.assignee), args = { task: t.id };
    const dependencies = data().dependencies.filter(d => d.task === t.id)
      .map(d => data().tasks.find(p => p.id === d.prerequisite));
    const delegated = data().messages.some(m => m.task === t.id && m.type === 'delegation-request');
    return h('article', { class: 'team-card', 'data-ref': t.id },
      h('strong', {}, t.title), note([t.status, title(a), reviewedBy(t, data())].filter(Boolean).join(' · ')),
      work && note(work.line),
      job?.exam.length > 0 && note('Changes files that decide how tests, installs or AI tools behave: ' + job.exam.join(', ') + '. Only you can accept this.'),
      job?.files.length > 0 && h('details', {}, h('summary', {}, 'Changed files · ' + t.title), block(job.files.map(f => (f.kind === 'ignored' ? 'not saved (Git ignores it)' : f.kind) + '  ' + f.path).join('\n'))),
      work?.tests && h('details', {}, h('summary', {}, 'Test output · ' + t.title), block(work.tests.output)),
      job?.problem && block(job.problem.reason),
      dependencies.map(p => note('Requires ' + p.title + ' · ' + p.status)),
      [t.instructions, t.description, t.criteria, t.summary].filter(Boolean).map(block),
      row(a && button('Inspect', () => inspect(a.id)),
        job?.workspace && project.workspaces?.some(w => w.id === job.workspace) && button('Files', () => browse(job.workspace)),
        !manual() && !t.finished && button('Priority ' + t.priority, () => act('priority', args, 'Change priority?',
          'Higher values appear first.', { priority: ['Priority', h('input', { type: 'number', step: 1, value: t.priority })] })),
        running && t.status === 'review' && !t.reconcile && a?.connected &&
          data().messages.findLast(m => m.task === t.id)?.recipient === null &&
          exchange('Request revision', 'revise', args, { text: text('Revision instructions', job?.problem ? 'Fix this: ' + job.problem.reason.slice(0, 3000) :
            work?.tests?.status === 'failed' ? 'The tests fail:\n' + work.tests.output.slice(-3000) : '') }),
        !manual() && t.reconcile === 1 && !a?.manual && button('Reconcile', () => act('reconcile', args,
          'Reconcile task?', 'Check the current work first. No instructions will replay.', { text: text('Reconciliation notes') })),
        running && !t.reconcile && t.status === 'pending' && !delegated && dependencies.every(p => p.status === 'completed') &&
          exchange('Delegate', 'delegate', args),
        !manual() && workers.length > 0 && !delegated && t.status === 'pending' && button('Reassign', () => act('assign', args,
          'Reassign task?', t.title, { agent: ['Worker', select(choices(workers), t.assignee)] })),
        running && !t.reconcile && (t.status === 'blocked' || lost && t.status === 'pending') && replacements.length > 0 &&
          (lost || last?.recipient === null) &&
          exchange(lost ? 'Try again' : 'Replace worker', 'replace', args, { agent: ['Worker', select(choices(replacements), lost ? t.assignee : undefined)] }),
        (running || offline) && t.status === 'review' && !t.reconcile && button('Accept result', () => act('accept', args,
          'Accept result?', !job ? 'Mark this task complete.' : (work.tests?.status === 'failed' ? 'The tests failed on this work. ' : '') +
            'Adds this work to the team’s result and tests them together, which can take a few minutes. Your own branch does not change.')),
        !manual() && !t.finished && button('Cancel task', () => act('cancelTask', args, 'Cancel task?', t.title, {}, true))));
  }
  function messages(list) {
    const dispatch = new Map(data().dispatch.map(d => [d.message, d]));
    return list.slice().reverse().map(m => {
      const d = dispatch.get(m.id), args = { message: m.id };
      const enabled = !manual() && active()?.id === m.run && active().status === 'running';
      const queued = enabled && d?.status === 'queued' && m.delivery === 'pending';
      return h('article', { class: 'team-card', 'data-ref': m.id },
        h('strong', {}, m.type + ' · ' + (m.delivery === 'pending' ? d?.status : m.delivery) ),
        note((agent(m.sender)?.name ?? (m.type === 'correction' ? 'BuildSpace' : 'You')) + ' → ' + (agent(m.recipient)?.name ?? 'You')),
        block(m.content),
        queued && (d.stage === 'inbox' ? button('Mark read', () => act('ack', args)) : exchange('Continue', 'deliver', args)),
        enabled && m.task && d?.stage === 'report' && d.status === 'acknowledged' &&
          ['progress', 'question', 'blocker'].includes(m.type) && data().messages.findLast(item => item.task === m.task)?.type === 'summary' &&
          exchange('Follow up', 'follow', args, { text: text('Your response') }));
    });
  }
  function activity() {
    const records = projects.filter(p => cache.has(p.id)).map(p => ({ id: p.id, name: p.name, data: cache.get(p.id) }));
    const all = key => records.flatMap(r => r.data[key]);
    const options = {
      project: records.map(p => [String(p.id), p.name]), run: all('runs').map(r => [r.id, r.objective.slice(0, 45)]),
      agent: choices(all('agents')), task: all('tasks').map(t => [t.id, t.title]),
      provider: [...new Set(all('agents').map(a => a.provider))].map(p => [p, label(p)]),
      type: ['Errors', 'Approvals', ...new Set(all('events').map(e => e.type))].map(v => [v, v]),
    };
    return [section('All projects'), row(Object.entries(options).map(([key, values]) => {
      const el = select([['', 'Any ' + key], ...values], filters[key]);
      el.setAttribute('aria-label', 'Filter by ' + key);
      el.onchange = () => { filters[key] = el.value; draw(); };
      return el;
    })), feed(records, filters).map(e => button(new Date(e.created).toLocaleString() + ' · ' + e.project + '\n' +
      [e.name, e.type, e.detail].filter(Boolean).join(' · ').slice(0, 170), () =>
      navigate(e.projectId, () => open(e.task || e.message ? 'Tasks' : e.agent ? 'Agent' : 'Team', e.agent, e)), 'team-item'))];
  }
  function draw() {
    const d = data();
    mode.disabled = !d;
    mode.value = d?.policy ?? 'manual';
    const alerts = [];
    for (const p of projects) for (const a of cache.get(p.id)?.agents ?? []) {
      if (!a.retired && (a.status === 'failed' || pausedReason(a, cache.get(p.id).events))) alerts.push([p.id, a]);
    }
    const asking = projects.flatMap(p => inbox(cache.get(p.id)).waiting.map(r => [p, r]));
    alert.hidden = !alerts.length && !asking.length;
    if (asking.length) {
      const [p, r] = asking.find(([p]) => p.id === project?.id) ?? asking[0];
      alert.textContent = asking.length > 1 ? asking.length + ' permission requests' : requestTitle(r, cache.get(p.id).agents);
      alert.onclick = () => navigate(p.id, () => open('Requests', null, { request: r.id }));
    } else if (alerts.length) {
      const [pid, a] = alerts[0];
      alert.textContent = (a.status === 'failed' ? 'Failed · ' : 'Paused · ') + a.name;
      alert.onclick = () => navigate(pid, () => inspect(a.id));
    }
    if (panel.hidden) return;
    const pos = panel.scrollTop;
    const r = active();
    const content = !d ? [note('Reading team…')] : page === 'Agent' ? conversation(agent(selected)) :
      page === 'Activity' ? activity() : page === 'Requests' ? requests() : page === 'Tasks' ? [
        ...(r ? plan(r) : [sun()?.connected && !manual() ? objective(sun()) : note('Connect a Sun to submit an objective.')]),
        d.runs.filter(run => run.finished).reverse().map(run => h('details', { open: focus?.run === run.id || undefined },
          h('summary', {}, run.status + ' · ' + run.objective), block(run.plan), block(run.summary), combined(run),
          d.tasks.filter(t => t.run === run.id).map(t => taskCard(t, false, [])),
          messages(d.messages.filter(m => m.run === run.id))))] : roster();
    const expanded = new Set([...panel.querySelectorAll('details[open]')].map(d => d.firstChild.textContent));
    panel.replaceChildren(h('div', { class: 'team-tabs' }, ['Team', 'Tasks', 'Requests', 'Activity'].map(tab =>
      button(tab === 'Requests' && inbox(d).waiting.length ? 'Requests (' + inbox(d).waiting.length + ')' : tab, () => open(tab), page === tab || page === 'Agent' && tab === 'Team' ? 'current' : '')),
      button('Hide', () => { hide(); render(); })),
    ...[failure && h('p', { role: 'alert' }, failure),
      page !== 'Requests' && page !== 'Agent' && inbox(d).waiting.map(request), ...content].flat(5).filter(n => n instanceof Node));
    for (const el of panel.querySelectorAll('details')) if (expanded.has(el.firstChild.textContent)) el.open = true;
    panel.scrollTop = pos;
    if (focus) {
      const id = focus.request ?? focus.message ?? focus.task;
      const el = [...panel.querySelectorAll('[data-ref]')].find(n => n.dataset.ref === id);
      if (el) { el.classList.add('target'); el.scrollIntoView({ block: 'center' }); }
      focus = null;
    }
  }
  return {
    sync(list, p) {
      projects = list;
      if (project?.id !== p?.id || project?.path !== p?.path) {
        hide();
        failure = null;
        independent = false;
        project = p;
        draw();
        if (p) schedule(p.id);
      }
      project = p;
      for (const id of cache.keys()) if (!list.some(q => q.id === id)) cache.delete(id);
      for (const q of list) if (!cache.has(q.id) && !pending.has(q.id)) schedule(q.id);
    },
    updated() { for (const p of projects) if (cache.get(p.id)?.agents.length) schedule(p.id); },
    galaxy: visible => project && !independent && sun() ? galaxy(project, data(), pulses.get(project.id)) : visible,
    inspect, hide, visible: () => !panel.hidden, inset: () => panel.hidden ? 0 : panel.offsetWidth + 16,
    byKey: key => team().find(a => a.session_key === key),
  };
}
