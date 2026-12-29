// The team's objective, its tasks and who may do what next. AIs propose through `buildspace`
// commands, and this decides. A task moves only along the steps in crew-rules.js.
import { active, checkPlan, digest, flat, modeName, modes, NAME, needsClick, over, quote, sameArea, shareOut, stateName, states } from './crew-rules.js';
import { LEAD } from './crew-mail.js';
import { STARTING_MS } from './resources.js';
import { providerName } from '../shared/providers.js';

const TYPING_MS = 30_000; // the user wrote in that terminal, so it isn't closed under their hands
const ATTEMPTS = 3; // starts per task, before the user has to look
const ROUNDS = 4; // times one task may be sent back
const TESTS = 2; // failing test runs the agent solves alone before its lead hears about it
const ANSWER_MS = 90_000; // AI programs give a command about two minutes
const QUIET_MS = 45_000; // its turn ended and it said nothing about its task
const STALL_MS = 15 * 60_000;
const IDLE_MS = 60_000; // the whole team is quiet with work left
const NUDGES = 3;
const SLOW_MS = 3 * 60_000; // opened with a task, and still nothing has started
const LETTER = 5000; // what fits in one message. AI programs cut off longer ones
const OPEN = 300; // unfinished tasks at once. More looks like a loop, not a plan
const LONG_MS = 3 * 3_600_000; // of real work, before the user is asked whether to go on
const need = (ok, text) => { if (!ok) throw new Error(text); };
const clip = (s, n) => !s ? '' : s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
const fold = s => (s ?? '').trim().toLowerCase();
const list = names => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);
const plain = f => f.replace(/[\x00-\x1f\x7f-\x9f]/g, '?');
const fileNames = files => files.length ? files.slice(0, 12).map(f => f.kind + ' ' + plain(f.path)).join(', ') + (files.length > 12 ? ' and ' + (files.length - 12) + ' more' : '') : 'no files';

// land(project id, copy id, commit): puts that commit into the user's own branch. → { base, commit } or { base, clash: [files] }
// crew: { team, lead, sessionOf, launch, continueIn, closeTerm, openLead, changed }. git: see crew-copies.js.
export function createWork({ store, mail, projects, crew, copy, git, checks, resources, locked = (_id, fn) => fn(), land = async () => { throw new Error('Merging isn’t possible here.'); }, installed = async () => null, models = null, alert = () => {}, now = Date.now, log = () => {} }) {
  let here = null; // the AIs on this computer, or null when that isn't known
  const look = async () => { here = await installed().catch(() => null); await models?.look(here ?? undefined); };
  const pumping = new Map(), again = new Set(), reminded = new Map(), testing = new Map(), fails = new Map(), lastPump = new Map(), watch = new Map(), accepting = new Set(), merging = new Set();
  const started = new Map(), oldProblem = new Map(); // task -> when it was handed out, and the error its agent had before that
  const projectOf = id => projects().find(p => p.id === id) ?? null;
  const rules = id => store.rules(id);
  const going = id => { const r = rules(id); return r.mode !== 'manual' && !r.hold; };
  const isHeld = (id, workspace) => !!workspace && store.held(id).some(h => h.workspace === workspace);
  const memberAt = (id, address) => crew.team(id).find(m => m.address === address) ?? null;
  const nameAt = (id, address) => address === LEAD ? 'the orchestrator' : memberAt(id, address)?.name ?? projectOf(id)?.workspaces.find(w => w.id === address)?.name ?? 'a closed agent';
  // Everyone but Antigravity can be told something at any time. Antigravity only while its `buildspace wait` runs.
  const hears = m => m.tool !== 'antigravity' || mail.listening(m);
  const isOpen = (id, address) => { const m = memberAt(id, address); return !!m && !m.ended; };
  const kidsOf = t => t.workspace ? store.tasks(t.project).filter(o => o.owner === t.workspace && !over(o.state)) : [];
  const fits = text => need(text.length <= LETTER, 'That is too long for one message (' + text.length + ' characters, at most ' + LETTER + '). Put the details in a file in the project, or split it up.');
  const deliver = id => mail.deliver(id).catch(error => log(error.message));
  const current = (id, address) => store.tasks(id).filter(t => t.workspace === address && active(t.state)).at(-1) ?? null;

  function move(t, state, patch = {}) {
    if (t.state !== state) need(states[t.state].includes(state), t.name + ' is ' + stateName[t.state].toLowerCase() + ', so that isn’t possible now.');
    store.setTask(t.id, { ...patch, state, ...(over(state) && { finished: now() }) });
    store.log(t.project, 'task ' + state, { task: t.id, who: t.agent, detail: patch.detail ?? null });
    Object.assign(t, patch, { state });
    crew.changed(t.project);
    return t;
  }
  // Up one level. An agent that is gone can't judge its subagents, so the orchestrator does.
  const boss = t => t.owner !== LEAD && !memberAt(t.project, t.owner) ? LEAD : t.owner;
  const tellBoss = (t, kind, body, wake = true) => mail.post(t.project, { task: t.id, from: t.workspace ?? 'app', to: boss(t), kind, body, wake });
  const tellAgent = (t, kind, body, wake = true) => t.workspace && mail.post(t.project, { task: t.id, from: t.owner, to: t.workspace, kind, body, wake });

  // ---- Finding what a command is about ----
  function mine(m, name, what = 'task') {
    need(name, 'Say which ' + what + '. "buildspace team" lists them.');
    const all = store.tasks(m.project).filter(t => t.owner === m.address || m.address === LEAD);
    // An agent that got more to do is meant with what it does now, not with its first task of the same name.
    const found = (what === 'agent' ? all.filter(t => fold(t.agent) === fold(name) && !over(t.state)).at(-1) : null) ?? all.filter(t => fold(t.name) === fold(name)).at(-1) ?? all.filter(t => fold(t.agent) === fold(name) && !over(t.state)).at(-1) ?? all.filter(t => fold(t.agent) === fold(name)).at(-1);
    need(found, 'There is no ' + what + ' called ' + clip(plain(name), 60) + ' that you handed out. "buildspace team" lists them.');
    return found;
  }
  const notHeld = t => need(!isHeld(t.project, t.workspace), 'The user took control of ' + t.agent + '. You can’t direct it until they give it back.');

  // The orchestrator tells the user something itself, so its reply isn't announced a second time.
  const spoke = m => { if (m?.news) m.news.told = true; };

  // ---- Agents that can go on with something new ----
  // Everyone with a copy who works for `m`, open or closed. They keep their conversation, so they know their part.
  function known(m) {
    const id = m.project, tasks = store.tasks(id);
    return (projectOf(id)?.workspaces ?? []).filter(w => w.ai && !w.team).map(w => {
      const past = store.inCopy(id, w.id), last = store.lastTaskIn(id, w.id);
      if (!past || (last ? last.owner !== m.address : m.address !== LEAD || past.kind !== 'agent')) return null;
      const open = tasks.filter(t => t.workspace === w.id && active(t.state)).at(-1);
      return { name: w.name, tool: past.tool, workspace: w.id, open, did: store.tasksIn(id, w.id).map(t => t.name), at: last?.updated ?? past.created };
    }).filter(Boolean).sort((a, b) => b.at - a.at);
  }
  const agentsText = m => known(m).slice(0, 20).map(a => '- ' + a.name + ' (' + providerName(a.tool) + '), ' + (isHeld(m.project, a.workspace) ? 'under the user’s control' : a.open ? 'busy with ' + a.open.name : isOpen(m.project, a.workspace) ? 'free' : 'closed, and opens again with the same conversation') +
    (a.did.length ? '. Did: ' + a.did.join(', ') : '')).join('\n');
  // Someone who already knows what a new agent would have to learn again.
  function knows(m, tasks, who, name) {
    const near = n => sameArea(n, who) || sameArea(n, name), agent = known(m).find(a => [a.name, ...a.did].some(near));
    if (agent) return { name: agent.name, tool: agent.tool, busy: agent.open?.name };
    // In a plan that hasn't opened anyone yet.
    const t = tasks.find(t => t.owner === m.address && !t.workspace && !over(t.state) && fold(t.name) !== fold(name) && [t.agent, t.name].some(near));
    return t && { name: t.agent, tool: t.tool, busy: t.name };
  }

  // ---- Which AI ----
  // The AIs a new agent can run on, the one whose turn it is first. Empty when BuildSpace can't tell.
  function fair(m, { skip, not = [] } = {}) {
    const id = m.project, r = rules(id), seen = new Set(skip ? [fold(skip)] : []), recent = [];
    for (const t of store.tasks(id).filter(t => t.state !== 'cancelled').reverse()) {
      if (seen.has(fold(t.agent)) || recent.length === 6) continue;
      seen.add(fold(t.agent)); recent.push(t.tool);
    }
    const out = crew.team(id).filter(o => crew.sessionOf(o)?.problem?.limit).map(o => o.tool);
    const allowed = (here ?? []).filter(tool => !not.includes(tool) && (r.mode !== 'autonomous' || r.tools.includes(tool)));
    const able = allowed.filter(tool => !out.includes(tool));
    return shareOut({ usable: able.length ? able : allowed, recent, own: m.tool });
  }
  function choiceText(m) {
    const all = fair(m);
    if (models && all.length > 1) return list(all.map(a => providerName(a.tool))) + ' can be used here, and the user wants all of them used, not mostly your own kind. When models of several AIs fit a task equally well, take the AI that got fewer. The latest agents: ' +
      all.map(a => a.count + ' ' + providerName(a.tool)).join(', ') + '. That you know your own kind best is no reason. Work is best checked by another AI than the one that built it.';
    if (!here) return 'Claude Code, Codex and Antigravity are equals. Name one with --with, and mix them.';
    if (all.length < 2) return all.length ? 'New agents run on ' + providerName(all[0].tool) + ', the only AI that can be used here right now.' : 'No AI that you may open is installed here.';
    return list(all.map(a => providerName(a.tool))) + ' can be used here. They are equals, and the user wants all of them used, not mostly your own kind. So leave out --with: BuildSpace picks for each new agent and shares the work out. The latest agents: ' +
      all.map(a => a.count + ' ' + providerName(a.tool)).join(', ') + '. Add --with <claude|codex|antigravity> --why "<reason>" only when the user asked for that AI or the task really needs it. That you know your own kind best is no reason. Work is best checked by another AI than the one that built it.';
  }

  // ---- Which model ----
  const aiName = t => providerName(t.tool) + (t.model && models ? ', ' + models.name(t.tool, t.model) : '');
  const choicesOf = tools => tools.map(tool => [tool, models.choices(tool)]).filter(([, c]) => c.length)
    .map(([tool, c]) => '- ' + providerName(tool) + ': ' + c.map(x => x.ids.join(', ') + (x.note ? ' (' + x.note.replace(/\.$/, '') + ')' : '')).join('; ')).join('\n');
  const modelText = m => models && '**You choose the model for each new agent**, with --model. It also decides which AI it is. Think about what the task really takes, not how long it is:\n' + choicesOf(fair(m).map(a => a.tool)) +
    '\nThere is no usual model and none to avoid. Judge every task by itself, also within one plan: how much has to be worked out rather than just done, what a mistake would cost and how soon someone would notice it, and how much has to be kept in mind at once. Then take the model that is good enough for that with some room to spare:\n' +
    '- Only reading, finding or summarising: a small, fast model.\n- Clear, contained building, fixing and testing: a fast everyday model.\n' +
    '- Large features, refactors, changes across many parts, most bugs, and checking other agents’ work: a strong model.\n' +
    '- Bugs a strong model couldn’t solve, design decisions everything else rests on, and work where a mistake costs a lot and is easy to miss, such as security, money or data that could get lost: the strongest models of any AI. That a task is long, or sounds important, isn’t enough.\n' +
    'When in doubt between two, take the better one of those two, not the strongest there is: work that has to be done twice costs more, but the strongest models use up the user’s limits fastest. ' +
    'If every task in a plan ends up on the same model, look at each once more. Say with --why what in this task decided it, in a few words. The user sees the model and the reason before they agree. ' +
    'An agent that goes on keeps its model. If the new task needs a better one, add --model with one of the same AI. If its AI has none that is good enough, open someone new with --new and say so.';

  // ---- Making a plan ----
  function addTask(m, { name = '', with: tool, task: body = '', after = '', agent, new: why = '', why: reason = '', model = '' }, toolOf) {
    const id = m.project, project = projectOf(id), all = store.tasks(id);
    let chosen = toolOf(tool);
    need(!tool || chosen, 'There is no AI called that. Choose claude, codex or antigravity, or leave out --with.');
    let who = (agent || name).trim();
    need(NAME.test(name), 'Give it a name of up to 40 letters, numbers, spaces or dashes.');
    need(NAME.test(who), 'An agent’s name can have up to 40 letters, numbers, spaces or dashes.');
    need(body, 'Say what it should do: --task "..."');
    let named = null;
    if (model && models) {
      named = models.find(model, chosen);
      need(named, 'There is no model called ' + clip(plain(model), 60) + (chosen ? ' in ' + providerName(chosen) : '') + '. Choose one of these:\n' + choicesOf(chosen ? [chosen] : here ?? []));
      chosen ??= named.tool;
    }
    need(!['orchestrator', 'lead', 'user', 'app'].includes(fold(who)), 'Pick another name for that agent.');
    // Named like an agent it already has, so that agent is meant, with something new to do.
    const mate = known(m).find(a => fold(a.name) === fold(who));
    if (mate) {
      who = mate.name;
      const taken = new Set(all.filter(t => !['cancelled', 'proposed'].includes(t.state)).map(t => fold(t.name))), sum = digest(body);
      need(!all.some(t => t.digest === sum && fold(t.agent) === fold(who) && !over(t.state) && t.state !== 'proposed'), 'Exactly this task already exists.');
      if (fold(name) === fold(who)) for (let n = 2; taken.has(fold(name)); n++) name = who.slice(0, 35) + ' ' + n;
    }
    const same = all.find(t => fold(t.name) === fold(name) && !['cancelled', 'proposed'].includes(t.state));
    need(!same, 'There is already a task called ' + name + '.');
    // The same agent again: it keeps its copy, its conversation and its AI.
    const before = all.filter(t => fold(t.agent) === fold(who) && t.state !== 'cancelled' && fold(t.name) !== fold(name)).at(-1), w = project?.workspaces.find(w => fold(w.name) === fold(who));
    need(!before || before.owner === m.address, who + ' works for someone else. Pick another name.');
    need(before || !w || store.lastTaskIn(id, w.id)?.owner === m.address || (w.ai && !store.inCopy(id, w.id)) || (mate && (m.byUser || rules(id).mode === 'approval')), who + ' is already open or has its own work. Pick another name. If the user wants ' + who + ' to do this, use "buildspace tell".');
    const kept = before?.tool ?? (w && store.inCopy(id, w.id)?.tool);
    const other = !before && !w && !why && knows(m, all, who, name);
    need(!other, other && other.name + ' (' + providerName(other.tool) + ') already knows this part of the project. Let it go on, in the same terminal and conversation: add --agent "' + other.name + '" and leave out --with.' +
      (other.busy ? ' It is on “' + other.busy + '” now, and this waits its turn.' : '') + ' Only if it really has to be someone new, for example because the user wants it at the same time, say why: --new "<reason>".');
    const sum = digest(body), ended = store.ended(id, sum);
    let picked = false;
    if (!kept) {
      const order = fair(m, { skip: who, not: ended.filter(e => e.how === 'refused' && e.model === (named?.id ?? null)).map(e => e.tool) }), [first] = order, mine = order.find(a => a.tool === chosen);
      // An AI that didn't list its models starts with the user's usual one there.
      need(!models || named || (chosen && !models.choices(chosen).length) || !choicesOf(chosen ? [chosen] : here ?? []), 'Say which model does this: --model <model>. Think about what the task really takes. When in doubt, the better one:\n' + (models ? choicesOf(chosen ? [chosen] : order.map(a => a.tool)) : ''));
      if (!chosen && first) { chosen = first.tool; picked = order.length > 1; }
      need(!here || !chosen || here.includes(chosen), providerName(chosen) + ' isn’t installed here. Leave out --with, and BuildSpace picks one that is.');
      need(chosen !== m.tool || reason || !mine || mine.count <= first.count, mine && 'You picked your own kind of AI again. Of the latest agents, ' + order.map(a => a.count + ' ran on ' + providerName(a.tool)).join(', ') +
        '. The user wants all of them used. ' + (models ? 'Choose a model of another AI that is as good for this.' : 'Leave out --with, and BuildSpace picks.') + ' If the user asked for ' + providerName(chosen) + ' or the task really needs it, say so: --why "<reason>". They see it.');
    }
    const on = chosen ?? kept, use = named?.id ?? (kept ? (before ?? (w && store.lastTaskIn(id, w.id)))?.model : null) ?? null;
    need(chosen || kept, 'Say which AI: --with claude, codex or antigravity.');
    need(!chosen || !kept || chosen === kept, who + ' already runs on ' + providerName(kept) + '. Leave out --with, or pick another agent.');
    // What the user ended stays ended, under any name and with any agent.
    need(!ended.some(e => e.how === 'user'), 'The user cancelled exactly this task. Ask them what they want instead.');
    need(!ended.some(e => e.how === 'refused' && e.tool === on && e.model === use), 'The user already said no to exactly this task. Ask them what they want instead.');
    need(!all.some(t => t.digest === sum && fold(t.agent) === fold(who) && !over(t.state) && fold(t.name) !== fold(name)), 'Exactly this task already exists.');
    need(all.filter(t => !over(t.state)).length < OPEN, 'There are already ' + OPEN + ' unfinished tasks. Finish or cancel some first.');
    const old = all.find(t => fold(t.name) === fold(name) && t.state === 'proposed' && t.owner === m.address);
    if (old) store.dropTask(old.id);
    const goal = m.address === LEAD ? store.goal(id)?.id ?? null : current(id, m.address)?.goal ?? null;
    // Until the plan is complete it waits for names, because those tasks may not exist yet.
    const waits = after.split(',').map(s => s.trim()).filter(Boolean);
    return { made: store.addTask({ project: id, goal, owner: m.address, name, agent: who, tool: on, body, digest: sum, after: waits, model: use }), waits, name, picked, on: aiName({ tool: on, model: use }),
      fresh: !before && !w && [why, reason && (tool || named) && (named?.name ?? providerName(chosen)) + ' because: ' + reason].filter(Boolean).join('. ') };
  }

  // What the user is asked to agree to, so a no is recognised when the same comes back.
  const planDigest = (id, order, byName) => digest(store.goal(id)?.text ?? '', ...order.map(o => { const t = byName.get(fold(o.task.name)); return [t.name, t.agent, t.tool, t.model, t.body, o.task.after]; }).map(x => JSON.stringify(x)));

  // Puts the waits in place, then asks the user or starts, whichever the mode says.
  function propose(m, fresh, toolSet = rules(m.project)) {
    const id = m.project, known = store.tasks(id).filter(t => !fresh.some(f => f.id === t.id));
    const order = checkPlan(fresh.map(t => ({ name: t.name, agent: t.agent, after: t.after })), known);
    const byName = new Map(fresh.map(t => [fold(t.name), t]));
    const sum = planDigest(id, order, byName);
    need(!store.lastDenied(id, sum), 'The user already said no to exactly this. Ask them what to change.');
    for (const { task, waits } of order) {
      const t = byName.get(fold(task.name));
      store.setTask(t.id, { after: [...waits.known, ...waits.fresh.map(n => byName.get(fold(n)).id)] });
    }
    const ready = fresh.map(t => store.task(t.id));
    // Something they said no to before never starts again without their own yes.
    if (!needsClick({ mode: toolSet.mode, tools: toolSet.tools, wanted: ready.map(t => t.tool) }) && !ready.some(t => store.ended(id, t.digest).length)) {
      approve(ready, 'mode');
      return { asked: false, ready };
    }
    for (const t of ready) move(t, 'approval');
    store.addAsk({ project: id, kind: 'plan', sender: m.address, body: { tasks: ready.map(t => t.id) }, digest: sum });
    crew.changed(id);
    if (m.address === LEAD) spoke(m);
    alert(id, { kind: 'needs-you', title: ready.length === 1 ? m.name + (joins(id, ready)[0].join === 'new' ? ' wants to open ' + ready[0].agent : ' has more work for ' + ready[0].agent) : m.name + ' has a plan for you', body: ready.map(t => t.name + ' (' + aiName(t) + ')').join(', '), still: () => ready.some(t => store.task(t.id)?.state === 'approval') });
    return { asked: true, ready };
  }
  // For the card: who would be new, and who goes on in the terminal they already have.
  function joins(id, tasks) {
    const seen = new Set();
    return tasks.map(t => {
      const w = projectOf(id)?.workspaces.find(w => fold(w.name) === fold(t.agent)), old = !!w && !!store.inCopy(id, w.id), again = seen.has(fold(t.agent));
      seen.add(fold(t.agent));
      const busy = old && store.tasks(id).find(o => o.workspace === w.id && o.id !== t.id && active(o.state));
      return { join: old ? 'known' : again ? 'same' : 'new', busy: busy ? busy.name : null, why: old || again ? null : t.fresh };
    });
  }
  function approve(tasks, by) {
    for (const t of tasks) move(t, t.after.length ? 'dependency' : 'ready', { approved: by });
    const goal = store.goal(tasks[0].project);
    if (goal?.state === 'planning' && tasks.some(t => t.goal === goal.id)) store.setGoal(goal.id, { state: 'running', question: null });
    pump(tasks[0].project);
  }
  // Looked at again right before anything starts, because the user may have changed the mode or the AIs since.
  const authorized = t => { const { mode, tools } = rules(t.project); return t.approved === 'user' || !needsClick({ mode, tools, wanted: [t.tool] }); };
  function authorize(id) {
    const queued = store.tasks(id).filter(t => ['dependency', 'ready'].includes(t.state) && !authorized(t));
    if (!queued.length) return;
    for (const t of queued) move(t, 'approval', { detail: null });
    store.addAsk({ project: id, kind: 'plan', sender: LEAD, body: { tasks: queued.map(t => t.id) }, digest: digest('queued', ...queued.map(t => String(t.id))) });
    crew.changed(id);
    alert(id, { kind: 'needs-you', title: 'Go on with ' + (queued.length === 1 ? queued[0].name : queued.length + ' tasks') + '?', body: queued.map(t => t.name + ' (' + aiName(t) + ')').join(', '), still: () => queued.some(t => store.task(t.id)?.state === 'approval') });
  }
  // The question about it is gone. The orchestrator's own stays in its plan, waiting for names again.
  function unask(t) {
    if (t.owner === LEAD) move(t, 'proposed', { after: namesOf(t) });
    else move(t, 'cancelled', { ended_by: 'expired', detail: 'Never started' });
    return t.state;
  }
  const namesOf = t => t.after.map(x => store.task(x)?.name ?? 'a task that is gone');
  // Anything still waiting for a click stops counting once what it describes has changed. A new plan only
  // changes the orchestrator's own. Whoever asked hears about it, so nobody waits for an answer forever.
  function expireAsks(id, why, { plan = false } = {}) {
    for (const a of store.asks(id)) {
      if ((plan && (a.kind !== 'plan' || a.sender !== LEAD)) || !store.decide(a.id, 'expired')) continue;
      if (a.kind === 'plan') for (const t of a.body.tasks.map(store.task)) {
        if (t?.state !== 'approval') continue;
        if (unask(t) === 'proposed') continue;
        if (why !== 'stopped') tellBoss(t, 'control', '## “' + t.name + '” was not started\nThe user didn’t answer before the ' + why + '. If you still need it, start it again.');
      } else if (a.sender !== LEAD && why !== 'stopped') mail.post(id, { from: 'app', to: a.sender, kind: 'control', wake: true, body: '## Your request to the user is no longer open\nThey didn’t answer before the ' + why + '. Ask again if you still need it.' });
      store.log(id, 'ask expired', { who: a.sender, detail: why });
    }
  }

  // A task that was cancelled can't be agreed to anymore. A question about it would stay first in line, with
  // no answer that works, and hide the newer plan. What is left of that plan is asked again as a new question,
  // without what can't start anymore because it waits for the cancelled one.
  function settleAsks(id) {
    const back = new Set(), asked = store.asks(id).filter(a => a.kind === 'plan').flatMap(a => a.body.tasks);
    const lost = x => back.has(x) || (store.task(x)?.state ?? 'cancelled') === 'cancelled';
    for (let t; (t = asked.map(store.task).find(t => t?.state === 'approval' && t.after.some(lost)));) {
      const gone = namesOf({ after: t.after.filter(lost) });
      back.add(t.id);
      const kept = unask(t) === 'proposed';
      tellBoss(t, 'control', '## The user isn’t asked about “' + t.name + '” anymore\nIt waits for ' + list(gone) + ', which won’t happen now. ' + (kept ? 'It is still in your plan. ' : '') + 'If you still need it, add it again with something else to wait for, or with nothing.' + (kept ? ' If not, cancel it.' : ''));
    }
    for (const a of store.asks(id)) {
      if (a.kind !== 'plan') continue;
      const left = a.body.tasks.filter(x => store.task(x)?.state === 'approval');
      if (left.length === a.body.tasks.length || !store.decide(a.id, 'expired')) continue;
      store.log(id, 'ask expired', { who: a.sender, detail: 'task cancelled' });
      if (left.length) store.addAsk({ project: id, kind: 'plan', sender: a.sender, body: { tasks: left }, digest: leftDigest(id, left.map(store.task)) });
      crew.changed(id);
    }
  }

  // The same as if exactly these had been proposed.
  function leftDigest(id, tasks) {
    const known = tasks.flatMap(t => t.after).map(store.task).filter(b => !tasks.some(t => t.id === b.id));
    return planDigest(id, checkPlan(tasks.map(t => ({ name: t.name, agent: t.agent, after: namesOf(t) })), known), new Map(tasks.map(t => [fold(t.name), t])));
  }

  // ---- Handing out work ----
  // One at a time per project, so two never race for the same name, copy or room.
  function pump(id) {
    if (pumping.has(id)) { again.add(id); return pumping.get(id); }
    const job = (async () => {
      do {
        again.delete(id);
        lastPump.set(id, now());
        await round(id);
      } while (again.has(id));
    })().catch(error => log('handing out work failed: ' + error.stack)).finally(() => { pumping.delete(id); deliver(id); });
    pumping.set(id, job);
    return job;
  }
  async function round(id) {
    if (!going(id)) return;
    authorize(id);
    for (const t of store.tasks(id).filter(t => t.state === 'dependency')) {
      const before = t.after.map(store.task), lost = before.find(b => !b || ['cancelled', 'failed'].includes(b.state));
      if (lost !== undefined) {
        move(t, 'blocked', { detail: (lost?.name ?? 'An earlier task') + ' didn’t get done' });
        tellBoss(t, 'dependency', '## ' + t.name + ' is blocked\nIt waits for ' + (lost?.name ?? 'an earlier task') + ', which was ' + (lost?.state === 'failed' ? 'not finished' : 'cancelled') + '. ' + (lost?.state === 'failed' ? 'Try that one again, then run "buildspace retry ' + t.name + '".' : 'Add a new task that does it, then run "buildspace retry ' + t.name + ' --after \\"<the new task>\\"".') + ' Or cancel this one too.');
      } else if (before.every(b => b.state === 'completed')) move(t, 'ready');
    }
    for (const t of store.tasks(id).filter(t => t.state === 'ready')) {
      if (!going(id)) return;
      try { await assign(t); }
      catch (error) {
        const fresh = store.task(t.id);
        if (fresh.state !== 'ready' && !(fresh.state === 'assigned' && !isOpen(id, fresh.workspace))) { log('handing out ' + t.id + ' failed late: ' + error.stack); continue; }
        move(fresh, 'failed', { detail: clip(error.message, 200) });
        tellBoss(fresh, 'failure', '## ' + t.name + ' could not start\n' + clip(error.message, 600));
      }
    }
  }
  function later(t, detail) {
    if (store.task(t.id).detail !== detail) { store.setTask(t.id, { detail }); crew.changed(t.project); }
  }
  // Is there room for one more agent at work? Someone who was just given a task counts from that moment.
  function room(id, project, opens) {
    const at = new Set(store.tasks(id).filter(o => ['assigned', 'working', 'revision'].includes(o.state)).map(o => o.workspace)), team = crew.team(id);
    for (const m of team) if (m.address && m.address !== LEAD && crew.sessionOf(m)?.appState === 'working') at.add(m.address);
    return resources.full({ root: project.path, running: at.size, starting: team.filter(m => now() - m.opened < STARTING_MS).length, most: rules(id).most, opens });
  }
  async function assign(t) {
    const id = t.project, project = projectOf(id);
    if (!project) return;
    let w = t.workspace ? project.workspaces.find(w => w.id === t.workspace) : project.workspaces.find(w => fold(w.name) === fold(t.agent));
    need(!t.workspace || w, 'Its copy of the project is gone.');
    need(!w?.step, 'Its copy isn’t whole. The user has to click Review on its row.');
    if (w && isHeld(id, w.id)) return later(t, 'You have control of ' + t.agent);
    if (w && store.tasks(id).some(o => o.id !== t.id && o.workspace === w.id && active(o.state))) return later(t, 'Waiting for ' + t.agent + ' to finish its other task');
    const there = w && memberAt(id, w.id);
    // The orchestrator chose another model for this, so its conversation goes on in a new terminal.
    const better = there && !there.ended && there.tool === t.tool && !!t.model && t.model !== there.model;
    const free = there && !there.ended && there.tool === t.tool && !better;
    // It is still answering someone, and its files are about to change.
    const s = there && crew.sessionOf(there);
    if ((better || (free && t.attempts === 0)) && (s?.appState === 'working' || (better && (s?.waitingFor || there.turn || there.asking || now() - (there.typedAt ?? -Infinity) < TYPING_MS)))) return later(t, 'Waiting for ' + t.agent + ' to finish its turn');
    const parent = memberAt(id, boss(t));
    if (!parent) return later(t, 'Waiting for the orchestrator’s terminal');
    const full = await room(id, project, !free);
    if (full) return later(t, full.text);
    if (!free && resources.tooFast(store.countSince(id, 'opened', now() - 3_600_000))) return hold(id, 'paused', 'many agents were opened in a short time');
    const from = t.owner === LEAD ? null : t.owner, goesOn = !!w && t.attempts === 0 && t.owner === LEAD && !!store.inCopy(id, w.id);
    if (!w) {
      later(t, 'Making its copy');
      w = await copy(project, t.agent, from);
      store.setTask(t.id, { workspace: w.id });
    } else if (!t.workspace) store.setTask(t.id, { workspace: w.id });
    // Finished work of others isn't in this copy by itself.
    const left = [];
    let clash = null, stale = null;
    // It worked here before, so the project may have moved on since. It starts from the latest version.
    if (goesOn) try {
      const main = await git.mainTip(project, w);
      if (!await git.contains(w, main, await git.tip(w))) {
        const files = await locked(id, () => git.bring(project, w, main, w.base));
        if (files.length) clash = { name: w.base, files };
      }
    } catch (error) {
      log('bringing ' + w.base + ' to ' + w.name + ': ' + error.message);
      stale = 'BuildSpace couldn’t bring the latest ' + w.base + ' into this copy: ' + clip(error.message, 400) + '\nSort that out first, then run "buildspace sync".';
    }
    for (const before of t.after.map(store.task)) {
      if (!before?.result || before.workspace === w.id) continue;
      if (clash) { left.push(before.name); continue; }
      const files = await locked(id, () => git.bring(project, w, before.result, before.name));
      if (files.length) clash = { name: before.name, files };
    }
    const tip = await git.tip(w), fresh = store.task(t.id), base = fresh.base ?? tip; // tried again: everything since the first start is still its work
    // Things may have changed while Git was busy.
    if (fresh.state !== 'ready' || !going(id) || isHeld(id, w.id) || !memberAt(id, boss(t)) || !authorized(fresh)) return;
    const detail = clash ? 'Solving a clash with ' + clash.name : null;
    move(fresh, 'assigned', { workspace: w.id, base, attempts: fresh.attempts + 1, detail });
    reminded.delete(t.id);
    fails.delete(t.id);
    started.set(t.id, now());
    const extra = !clash ? stale : 'BuildSpace brought in ' + (clash.name === w.base ? 'the latest ' : 'the finished work of ') + clash.name + '. It clashes with this copy in ' + fileNames(clash.files.map(path => ({ kind: '', path }))) +
      '. Those files hold both sides, marked by Git. Solve that first.' + (left.length ? ' Then run "buildspace sync" to get the work of ' + list(left) + '.' : '');
    if (extra) store.setTask(t.id, { review: [extra, fresh.review].filter(Boolean).join('\n\n') });
    if (free) tellAgent(fresh, 'assignment', letter(store.task(t.id)));
    else {
      if (there) await crew.closeTerm(there);
      if (memberAt(id, w.id)) return; // the user opened it again meanwhile
      const continued = crew.continueIn(project, w, { task: store.task(t.id), parent });
      if (continued && active(store.task(t.id).state)) tellAgent(fresh, 'assignment', letter(store.task(t.id)));
      store.log(id, 'opened', { task: t.id, who: t.agent });
    }
  }
  const taskText = t => ['# Your task\n' + t.body, fold(t.name) !== fold(t.agent) && 'It is called “' + t.name + '”.', t.review && '# First\n' + t.review,
    t.attempts > 1 && 'You may have started this before. Look at what is already in this copy and go on from there.',
    t.after.length > 0 && 'This builds on ' + list(t.after.map(x => store.task(x)?.name).filter(Boolean)) + '. That finished work is already in your copy.'].filter(Boolean).join('\n\n');

  // The brief always has the whole text.
  const letter = t => { const s = taskText(t); return s.length <= LETTER ? s : s.slice(0, 3000).trimEnd() + '…\n\nThat is only the beginning. Run "buildspace brief" to read all of it.'; };

  // ---- An agent about its own work ----
  const own = m => { const t = current(m.project, m.address); need(t, 'You have no open task from the team. Talk to the user here instead.'); return t; };
  async function runTests(t, w, commit) {
    const { checks: commands, minutes } = rules(t.project), stop = new AbortController();
    testing.set(t.id, stop);
    later(t, 'Running the tests');
    try {
      const result = await checks(commands, w.root, minutes, stop.signal);
      return { ...result, output: result.output.slice(-3000), commit, at: now() };
    } finally {
      testing.delete(t.id);
      later(t, null);
    }
  }
  async function done(m, report) {
    let t = own(m);
    const id = m.project, project = projectOf(id), w = project?.workspaces.find(w => w.id === m.address);
    need(report, 'Say what you did: buildspace done --report "what changed, what you checked, what is still open"');
    need(w, 'Your copy of the project is gone.');
    need(!testing.has(t.id), 'The tests are still running. You will hear when they are done.');
    const kids = kidsOf(t).filter(o => o.state !== 'failed');
    need(!kids.length, 'You handed out work that isn’t finished: ' + list(kids.map(k => k.name)) + '. Wait for it and accept it, or cancel it.');
    const commit = await locked(id, () => git.save(project, w, t.name + ' (BuildSpace)'));
    const files = await git.between(w, t.base, commit), tests = rules(id).checks.length > 0 && files.length > 0;
    // Things may have changed while Git was busy.
    t = store.task(t.id);
    need(active(t.state), 'This task changed meanwhile. Run "buildspace updates".');
    need(!accepting.has(t.id), 'Your earlier report is being accepted right now. Try again in a moment.');
    need(!testing.has(t.id), 'The tests are still running. You will hear when they are done.');
    if (t.state === 'review' && t.result === commit && (!tests || t.checked)) return 'You already reported this. Nothing changed since.';
    // From here on the earlier report no longer counts, so nobody can accept something that wasn't tested.
    if (t.state === 'review') move(t, 'working', { detail: null });
    store.setTask(t.id, { report: clip(report, 3000), result: commit, checked: null });
    if (!tests) return submit(store.task(t.id), w, files);
    const job = runTests(t, w, commit).then(async result => {
      const fresh = store.task(t.id);
      if (!active(fresh.state) || fresh.result !== commit) return { text: 'This task changed meanwhile. Run "buildspace updates".' };
      store.setTask(t.id, { checked: result });
      const failed = fails.get(t.id) ?? 0;
      if (result.status === 'passed' || failed >= TESTS) return { text: await submit(store.task(t.id), w, files) };
      fails.set(t.id, failed + 1);
      return { bad: true, text: 'Your work is saved, but the project’s tests fail:\n\n' + result.output.slice(-2500) + '\n\nFix that and run "buildspace done" again. If the tests themselves are wrong or something is missing, say so with "buildspace blocked".' };
    });
    return answerOrMail(m, t, job, 'tests');
  }
  // AI programs stop a command that takes too long, so a slow answer follows as a message.
  async function answerOrMail(m, t, job, kind) {
    let late = false, timer;
    const slow = new Promise(r => { timer = setTimeout(() => { late = true; r(null); }, ANSWER_MS); timer.unref?.(); });
    const first = await Promise.race([job, slow]);
    clearTimeout(timer);
    if (!late) { if (first.bad) throw new Error(first.text); return first.text; }
    job.then(r => { if (r.bad || kind === 'check') mail.post(t.project, { task: t.id, from: 'app', to: m.address, kind: 'tests', body: '## Test results for ' + t.name + '\n' + quote(clip(r.text, 4500)), wake: true }); return mail.deliver(t.project); })
      .catch(error => log('tests for ' + t.id + ': ' + error.message));
    return 'The tests are still running. You can end your turn. You will hear if they fail.';
  }
  async function submit(t, w, files) {
    const { rules: touched, tests } = await git.notable(w, t.base, t.result, files, rules(t.project).checks), checked = t.checked;
    const fresh = store.task(t.id);
    if (!active(fresh.state) || fresh.result !== t.result) return 'This task changed meanwhile. Run "buildspace updates".';
    move(t, 'review', { detail: checked && checked.status !== 'passed' ? 'Its tests fail' : null, review: null });
    for (const o of store.mail(t.project, boss(t))) if (o.kind === 'report' && o.task === t.id) store.setMail(o.id, { state: 'dropped' }); // only the newest counts
    tellBoss(t, 'report', ['## ' + t.agent + ' reports on “' + t.name + '”', quote(t.report),
      'Changed: ' + fileNames(files) + '. Saved as ' + t.result.slice(0, 10) + '.',
      checked ? 'The project’s tests ' + (checked.status === 'passed' ? 'pass' : 'FAIL') + ' on exactly this version.' + (checked.status === 'passed' ? '' : '\n' + quote(checked.output.slice(-1200))) : rules(t.project).checks.length ? null : 'No test command is set for this project, so BuildSpace ran none.',
      touched.length > 0 && 'It changed how tests run, what gets installed or what AI tools are told: ' + list(touched.slice(0, 6).map(plain)) + '. Read those changes yourself and mention them to the user.',
      tests.length > 0 && 'It rewrote existing tests: ' + list(tests.slice(0, 6).map(plain)) + '. Check they still test what they should.',
      'Read it with "buildspace changes ' + t.agent + '". Then "buildspace accept ' + t.name + '" or "buildspace revise ' + t.name + ' --task \\"what to change\\"".'].filter(Boolean).join('\n'));
    pump(t.project);
    return 'Reported to ' + nameAt(t.project, boss(t)) + '. You can end your turn. You will hear if something needs changing.';
  }

  // ---- Whoever handed it out, about the result ----
  async function accept(m, name, report) {
    const t = mine(m, name), id = m.project, project = projectOf(id), w = project?.workspaces.find(w => w.id === t.workspace);
    need(t.state === 'review', t.name + ' is ' + stateName[t.state].toLowerCase() + '. Only reported work can be accepted.');
    notHeld(t);
    need(t.owner === m.address || !isOpen(id, t.owner), t.agent + ' works for ' + nameAt(id, t.owner) + ', who judges this and needs it in its own copy. Use "buildspace tell".');
    need(!testing.has(t.id), 'The tests are still running on this version.');
    need(!accepting.has(t.id), t.name + ' is already being accepted.');
    need(t.checked?.status === 'passed' || !t.checked, 'The project’s tests fail on this version, so it can’t be accepted. Ask for a fix with "buildspace revise". If the test command itself is wrong, tell the user.');
    need(w, 'Its copy of the project is gone.');
    let note = '';
    accepting.add(t.id);
    try {
      // What was reported and tested has to be what is there now.
      const tip = await locked(id, () => git.save(project, w, t.name + ' (BuildSpace)'));
      need(tip === t.result, t.agent + ' changed more after it reported. Ask it to report again: buildspace revise ' + t.name + ' --task "Report your latest changes"');
      if (rules(id).checks.length && t.checked?.commit !== t.result) need(!(await git.between(w, t.base, t.result)).length, 'The project’s tests haven’t run on this version yet. Ask for that: buildspace revise ' + t.name + ' --task "Report again, so the tests run"');
      // A subagent's work belongs in its agent's copy, also when that agent is closed.
      const up = t.owner !== LEAD && store.tasks(id).filter(o => o.workspace === t.owner && !over(o.state)).at(-1), into = up && project.workspaces.find(o => o.id === t.owner);
      if (into) {
        const files = await locked(id, () => git.bring(project, into, t.result, t.name)), where = m.address === t.owner ? 'your copy' : 'the copy of ' + up.agent;
        const clash = files.length > 0 && 'it clashes in ' + list(files.slice(0, 5).map(plain)) + '. Those files hold both sides.';
        note = ' Its work is in ' + where + ' now' + (clash ? ', but ' + clash + (m.address === t.owner ? ' Solve them.' : ' ' + up.agent + ' has to solve that first.') : '.');
        if (clash && m.address !== t.owner) store.setTask(up.id, { review: 'BuildSpace brought in the finished work of ' + t.name + ', and ' + clash + ' Solve that first.' });
      }
      const fresh = store.task(t.id);
      need(fresh.state === 'review' && fresh.result === t.result, t.name + ' changed meanwhile. Look at it again.');
      move(fresh, 'completed', { review: clip(report, 1000) || null, detail: null });
    } finally { accepting.delete(t.id); }
    // The user already asked for it, so it goes in now. Whatever goes wrong there, the work stays accepted.
    if (store.task(t.id).merge) note += ' ' + await orMail(m, landWork(id, w, t.result).catch(error => 'The user asked to merge it, but that didn’t work: ' + error.message), 'Merging it takes a while. You will hear how it went.', 'Merging ' + w.name);
    const next = store.tasks(id).filter(o => o.state === 'dependency' && o.after.includes(t.id));
    pump(id);
    const open = store.tasks(id).filter(o => o.goal === t.goal && !over(o.state));
    return t.name + ' is accepted.' + note + (next.length ? ' ' + list(next.map(o => o.name)) + ' waited for it and can go on.' : '') +
      (!open.length && m.address === LEAD && t.goal ? ' Everything is done. Check that it works together, then run "buildspace finish --report \\"...\\"".' : '');
  }
  function revise(m, name, text) {
    const t = mine(m, name);
    need(text, 'Say what should change: --task "..."');
    need(t.state === 'review', t.name + ' is ' + stateName[t.state].toLowerCase() + '. Only reported work can be sent back.' + (active(t.state) ? ' Use "buildspace tell".' : ''));
    notHeld(t);
    if (t.rounds + 1 > ROUNDS) {
      later(t, 'Sent back ' + ROUNDS + ' times. Have a look');
      alert(m.project, { kind: 'needs-you', title: t.agent + ' needs a look', body: t.name + ' was sent back ' + ROUNDS + ' times.' });
      throw new Error(t.name + ' was already sent back ' + ROUNDS + ' times. The user has been asked to look at it. Until then, accept it as it is or cancel it.');
    }
    fits(text);
    move(t, 'revision', { rounds: t.rounds + 1, detail: null });
    reminded.delete(t.id);
    fails.delete(t.id);
    if (isOpen(m.project, t.workspace)) tellAgent(t, 'revision', '# ' + t.name + ': please change something\n' + quote(text) + '\n\nWhen it’s done, run "buildspace done" again.');
    else move(t, 'ready', { review: 'You reported this before, and it was sent back. Please change:\n' + quote(text) }); // it opens again with that
    pump(m.project);
    return t.agent + (isOpen(m.project, t.workspace) ? ' gets your changes.' + reach(t) : ' is opened again with your changes.');
  }
  const reach = t => { const o = memberAt(t.project, t.workspace); return !o ? ' It isn’t open, so it gets them when it is opened again.' : hears(o) ? '' : ' It isn’t waiting for news right now, so it sees them when it next runs a buildspace command.'; };

  // It stopped with an error before. That one doesn't stop it a second time, only a new one does.
  function forgive(t) {
    const o = memberAt(t.project, t.workspace), problem = o && crew.sessionOf(o)?.problem;
    if (problem) oldProblem.set(t.id, o.forgiven = problem.id);
  }
  function answer(m, name, text) {
    const t = mine(m, name, 'agent');
    need(text, 'Write your answer: --task "..."');
    fits(text);
    // A late answer may still reach an agent at work. One at a permission question waits for the user, never for another AI.
    need(['clarification', 'blocked', 'working', 'revision'].includes(t.state), t.agent + ' isn’t waiting for an answer' + (t.state === 'user' ? ' from you: only the user can answer what its terminal asks.' : '.'));
    notHeld(t);
    need(isOpen(m.project, t.workspace), t.agent + ' isn’t open. This opens it with your answer: buildspace retry ' + t.name + ' --task "..."');
    forgive(t);
    if (['clarification', 'blocked'].includes(t.state)) move(t, 'working', { detail: null });
    reminded.delete(t.id);
    tellAgent(t, 'answer', '# Answer about ' + t.name + '\n' + quote(text));
    return t.agent + ' gets your answer.' + reach(t);
  }
  function tell(m, name, text) {
    need(text, 'Write your message: --task "..."');
    // The user speaks through the orchestrator, so this reaches every agent, also one without a task.
    const idle = m.byUser && m.address === LEAD && copyOf(m.project, name);
    if (idle && !openIn(m.project, idle).length) {
      fits(text);
      const made = follow(m.project, idle, text);
      return idle.name + ' gets this as a task called “' + made.name + '”. You hear when it reports.' + reach(made);
    }
    const t = mine(m, name, 'agent');
    // Not opened yet: it reads this together with its task.
    if (['dependency', 'ready'].includes(t.state)) {
      notHeld(t);
      fits(text);
      need(t.body.length + text.length < 4 * LETTER, 'That task is long enough. Cancel it and write a new one.');
      store.setTask(t.id, { body: t.body + '\n\nAdded before it started:\n' + quote(text) });
      crew.changed(m.project);
      return t.agent + ' hasn’t started “' + t.name + '” yet. This is now part of the task.';
    }
    need(active(t.state), t.agent + ' has no open task. Give it one with "buildspace start <name> --agent ' + t.agent + ' --task \\"...\\"".');
    notHeld(t);
    fits(text);
    tellAgent(t, 'message', '# Message about ' + t.name + '\n' + quote(text));
    return t.agent + ' gets your message.' + reach(t);
  }
  // ---- What the user told the orchestrator to do ----
  // An agent's own copy, by the agent's name.
  const copyOf = (id, name) => projectOf(id)?.workspaces.find(w => fold(w.name) === fold(name) && w.ai && !w.team) ?? null;
  const openIn = (id, w) => store.tasks(id).filter(t => (t.workspace === w.id || fold(t.agent) === fold(w.name)) && !over(t.state));
  const forLead = (id, w) => {
    const last = store.lastTaskIn(id, w.id);
    need(!last || last.owner === LEAD, w.name + ' works for ' + nameAt(id, last?.owner) + ', and its work ends up in that copy. Name that agent instead.');
    return last;
  };
  // A new task for an agent that has none, in the copy it already has. Nobody new is opened for it.
  function follow(id, w, body, more = {}) {
    const last = forLead(id, w), tool = store.inCopy(id, w.id)?.tool;
    need(tool, 'No AI has worked in the copy of ' + w.name + ' yet.');
    need(!w.step, 'Its copy isn’t whole. The user has to click Review on its row.');
    need(!isHeld(id, w.id), 'The user took control of ' + w.name + '. You can’t direct it until they give it back.');
    const taken = new Set(store.tasks(id).map(t => fold(t.name)));
    let name = w.name;
    for (let n = 2; taken.has(fold(name)); n++) name = w.name.slice(0, 35) + ' ' + n;
    const t = store.task(store.addTask({ project: id, goal: null, owner: LEAD, name, agent: w.name, tool, body, digest: digest(body), after: [], model: last?.model }));
    // One the user opened themselves never heard how a task is reported.
    move(t, 'ready', { approved: 'user', workspace: w.id, ...(!last && { review: 'Run "buildspace brief" once. It says how to report this.' }), ...more });
    pump(id);
    return t;
  }
  async function merge(m, name) {
    const id = m.project;
    need(name, 'Say whose work: buildspace merge <agent>');
    const w = copyOf(id, name), named = store.tasks(id).filter(t => t.owner === LEAD && !over(t.state));
    if (w) forLead(id, w);
    const t = (w ? openIn(id, w) : named.filter(t => fold(t.agent) === fold(name) || fold(t.name) === fold(name))).at(-1);
    if (t) {
      store.setTask(t.id, { merge: 1 });
      store.log(id, 'merge asked', { task: t.id, who: t.agent });
      crew.changed(id);
      return t.state === 'review' ? t.agent + ' reported “' + t.name + '”, and nobody accepted it yet. Read it with "buildspace changes ' + t.agent + '", then run "buildspace accept ' + t.name + '". BuildSpace merges it right after that.' :
        'Noted. “' + t.name + '” is ' + stateName[t.state].toLowerCase() + '. BuildSpace merges it by itself as soon as it is reported and you accept it. Tell the user that.';
    }
    const done = store.tasks(id).filter(t => t.owner === LEAD && fold(t.name) === fold(name) && t.workspace).at(-1);
    const from = w ?? projectOf(id)?.workspaces.find(o => o.id === done?.workspace);
    need(from, 'There is no agent called ' + clip(plain(name), 60) + ' with a copy of its own. "buildspace team" lists them.');
    // Whatever is in the copy goes in, so nobody may be in the middle of changing it.
    const there = memberAt(id, from.id), s = there && !there.ended && crew.sessionOf(there);
    need(!s || !(s.appState === 'working' || s.waitingFor || there.turn || there.asking), from.name + ' is in the middle of something. Try again when it’s done, or tell it what to finish first.');
    return orMail(m, landWork(id, from), 'The tests run on it first. You will hear how it went. Tell the user, and end your turn.', 'Merging ' + from.name);
  }
  function keep(m, name) {
    need(name, 'Say whose work: buildspace keep <agent>');
    const waiting = store.tasks(m.project).filter(t => t.owner === LEAD && !over(t.state) && t.merge && [t.agent, t.name].some(n => fold(n) === fold(name)));
    need(waiting.length, 'Nothing of ' + clip(plain(name), 60) + ' was going to be merged.');
    for (const t of waiting) { store.setTask(t.id, { merge: 0 }); store.log(m.project, 'merge withdrawn', { task: t.id, who: t.agent }); }
    crew.changed(m.project);
    return waiting[0].agent + ' goes on, and its work isn’t merged until the user asks for it again.';
  }
  // One saved version of a copy into the user's branch. It has to pass the project's tests like any other work.
  async function landWork(id, w, commit = null) {
    const project = projectOf(id);
    need(!merging.has(w.id), w.name + ' is already being merged.');
    merging.add(w.id);
    try {
      commit ??= await locked(id, () => git.save(project, w, w.name + ' (BuildSpace)'));
      if (await git.contains(w, commit, await git.mainTip(project, w))) return 'Everything ' + w.name + ' saved is already in ' + w.base + '.';
      const { checks: commands, minutes } = rules(id), last = store.lastTaskIn(id, w.id);
      if (commands.length && !(last?.checked?.status === 'passed' && last.checked.commit === commit)) {
        const key = 'merge ' + w.id, stop = new AbortController();
        testing.set(key, stop);
        try {
          const result = await checks(commands, w.root, minutes, stop.signal);
          need(result.status === 'passed', 'The project’s tests fail on this version, so nothing was merged:\n' + quote(result.output.slice(-1500)) + '\nTell the user. They can still merge it with Review if they want it anyway.');
        } finally { testing.delete(key); }
      }
      const { base, commit: made, clash } = await land(id, w.id, commit);
      if (clash) {
        const where = ' ' + list(clash.slice(0, 8).map(plain)) + (clash.length > 8 ? ' and other files' : '');
        const text = w.name + ' clashes with ' + base + ' in' + where + ', so nothing was merged.';
        if (!going(id) || isHeld(id, w.id)) return text + ' It has to bring ' + base + ' into its own copy and solve that first.';
        follow(id, w, 'The user wants your work merged into ' + base + ', but it clashes there in' + where + '. If ' + base + ' isn’t in your copy yet, run "buildspace sync". Solve the clash so both sides still do what they were meant to, and ask if they made opposite choices. Then check that everything still works and report it.', { merge: 1 });
        return text + ' ' + w.name + ' is solving that in its own copy now. Once you accept that, BuildSpace merges it.';
      }
      const steers = await git.notableIn(w, commit, commands).then(n => n.rules, () => []);
      store.log(id, 'merged', { who: w.name, detail: made });
      crew.changed(id);
      spoke(crew.lead(id));
      alert(id, { kind: 'finished', news: true, title: w.name + ' is merged into ' + base, body: 'You asked your orchestrator for this. Nothing was pushed.' });
      return w.name + ' is merged into ' + base + ' (' + made.slice(0, 10) + '). Nothing was pushed. Its copy and terminal stay as they are, and the user can remove them with Review.' +
        (steers.length ? ' Tell the user that it changed how tests run, what gets installed or what AI tools are told: ' + list(steers.slice(0, 6).map(plain)) + '.' : '') +
        ' Copies that still have open work need the new ' + base + ' before they are merged. "buildspace changes" shows whether any of them clash now.';
    } finally { merging.delete(w.id); }
  }
  // → its answer, or `wait` when that takes longer than a command may. Then the answer follows as a message.
  async function orMail(m, job, wait, title) {
    let late = false, timer;
    const slow = new Promise(r => { timer = setTimeout(() => { late = true; r(null); }, ANSWER_MS); timer.unref?.(); });
    try {
      const text = await Promise.race([job, slow]);
      if (!late) return text;
    } finally { clearTimeout(timer); }
    job.catch(error => {
      spoke(m);
      alert(m.project, { kind: 'needs-you', news: true, title: title + ' didn’t work', body: clip(flat(error.message), 250) });
      return 'That didn’t work: ' + error.message;
    })
      .then(text => { mail.post(m.project, { from: 'app', to: m.address, kind: 'merge', wake: true, body: '## ' + title + '\n' + clip(text, 4500) }); return mail.deliver(m.project); })
      .catch(error => log('merging: ' + error.message));
    return wait;
  }

  function cancel(m, name, by = null) {
    const t = by ? name : mine(m, name);
    need(!over(t.state), t.name + ' is already ' + stateName[t.state].toLowerCase() + '.');
    if (!by) notHeld(t);
    const running = active(t.state), user = by === 'user';
    for (const state of ['waiting', 'handed']) for (const o of store.mail(t.project, t.workspace ?? '-', state)) if (o.task === t.id) store.setMail(o.id, { state: 'dropped' });
    // Nobody would be left to use what its subagents are doing.
    for (const kid of kidsOf(t)) cancel(null, kid, 'parent');
    move(t, 'cancelled', { ended_by: by ?? 'lead', detail: user ? 'You cancelled it' : by ? 'Its agent’s task was cancelled' : null });
    testing.get(t.id)?.abort();
    if (running && !isHeld(t.project, t.workspace)) tellAgent(t, 'cancelled', '# ' + t.name + ' was cancelled' + (user ? ' by the user' : '') + '\nStop working on it. Leave the files as they are.');
    if (user) tellBoss(t, 'control', '## The user cancelled “' + t.name + '”\nDon’t hand it out again. What was done so far is still in the copy of ' + t.agent + '.', false);
    if (by !== 'parent') settleAsks(t.project); // once, when its subagents' tasks are cancelled too
    pump(t.project);
    return t.name + ' is cancelled. Nothing was deleted.';
  }
  // Another set of tasks to wait for, by name.
  function waitFor(t, after) {
    const all = store.tasks(t.project), ids = after.split(',').map(s => s.trim()).filter(Boolean).map(name => {
      const o = all.filter(o => fold(o.name) === fold(name) && o.state !== 'cancelled').at(-1);
      need(o, 'There is no open or finished task called ' + clip(plain(name), 60) + '.');
      return o.id;
    });
    const seen = new Set(), walk = x => { need(x !== t.id, 'Those tasks would wait for each other in a circle.'); if (!seen.has(x)) { seen.add(x); for (const y of store.task(x)?.after ?? []) if (typeof y === 'number') walk(y); } };
    ids.forEach(walk);
    store.setTask(t.id, { after: ids });
  }
  function retry(m, name, tool, text = '', after, model = '') {
    let t = mine(m, name);
    const id = m.project;
    need(['failed', 'blocked'].includes(t.state), t.name + ' is ' + stateName[t.state].toLowerCase() + ', so there is nothing to try again.');
    notHeld(t);
    need(t.attempts < ATTEMPTS, t.name + ' was already tried ' + ATTEMPTS + ' times. Ask the user what to do: buildspace ask "..."');
    const there = memberAt(id, t.workspace), row = there && crew.sessionOf(there);
    need(!there || there.ended || row?.appState !== 'working', t.agent + ' is still working.');
    fits(text);
    if (after !== undefined) waitFor(t, after);
    if (text) store.setTask(t.id, { review: 'About what stopped you:\n' + quote(text) });
    t = store.task(t.id);
    const gone = t.after.map(store.task).filter(b => !b || b.state === 'cancelled');
    need(!gone.length, t.name + ' waits for ' + list(gone.map(b => b?.name ?? 'a task that is gone')) + ', which was cancelled. Say what it should wait for instead: buildspace retry ' + t.name + ' --after "...", or --after "" for nothing.');
    forgive(t);
    const named = model && models ? models.find(model, tool) : null;
    need(!model || !models || named, 'There is no model called ' + clip(plain(model), 60) + '. Choose one of these:\n' + (models ? choicesOf(tool ? [tool] : here ?? []) : ''));
    tool ??= named?.tool;
    need(!named || tool !== t.tool || named.id === t.model, 'It stays on its model when it is tried again on the same AI. For another model, cancel this and give ' + t.agent + ' a new task with --model.');
    if (tool && tool !== t.tool) {
      need(!models || named || !models.choices(tool).length, 'Say which model takes over: --model <model>\n' + (models ? choicesOf([tool]) : ''));
      const { mode, tools } = rules(id);
      if (needsClick({ mode, tools, wanted: [tool] })) {
        const sum = digest('switch', String(t.id), tool, named?.id ?? '');
        need(!store.lastDenied(id, sum), 'The user already said no to that.');
        need(!store.asks(id).some(a => a.digest === sum), 'The user hasn’t answered that yet.');
        store.addAsk({ project: id, kind: 'switch', sender: m.address, body: { task: t.id, tool, model: named?.id ?? null }, digest: sum });
        crew.changed(id);
        alert(id, { kind: 'needs-you', title: 'Switch ' + t.agent + ' to ' + providerName(tool) + '?', body: t.name + ': ' + (t.detail ?? ''), still: () => store.asks(id).some(a => a.digest === sum) });
        return 'The user has to agree before another AI sees this work. You will hear what they say.';
      }
      switchTool(t, tool, named?.id ?? null, 'mode');
      return t.agent + ' continues on ' + providerName(tool) + ', in the same copy.';
    }
    move(t, t.after.some(x => store.task(x)?.state !== 'completed') ? 'dependency' : 'ready', { detail: null });
    if (!authorized(t)) { authorize(id); return 'The user has to agree first. They see it next to your name in the sidebar. ' + t.agent + ' goes on by itself once they do.'; }
    pump(id);
    return t.name + ' is tried again.';
  }
  function switchTool(t, tool, model, approved) {
    const why = 'Another AI (' + providerName(t.tool) + ') started this and couldn’t go on. What it did is in this copy. Look at that first, then continue.';
    move(t, t.after.some(x => store.task(x)?.state !== 'completed') ? 'dependency' : 'ready', { tool, model, approved, detail: null, review: [why, t.review].filter(Boolean).join('\n\n') });
    store.log(t.project, 'switched', { task: t.id, who: t.agent, detail: t.tool + ' to ' + tool });
    pump(t.project);
  }

  function finish(m, report) {
    const id = m.project, goal = store.goal(id);
    need(goal?.state === 'running', 'There is no objective running.');
    need(report, 'Write the final report for the user: buildspace finish --report "..."');
    const open = store.tasks(id).filter(t => t.goal === goal.id && !over(t.state));
    need(!open.length, 'Not everything is finished: ' + open.map(t => t.name + ' (' + stateName[t.state].toLowerCase() + ')').join(', ') + '. Finish or cancel these first.');
    store.setGoal(goal.id, { state: 'finished', report: clip(report, 6000), question: null, finished: now() });
    store.log(id, 'finished', { detail: clip(goal.text, 200) });
    crew.changed(id);
    spoke(m);
    alert(id, { kind: 'finished', title: 'Your team finished', body: clip(report, 250) });
    return mergeOrder(id, goal.id).then(order => 'The objective is finished, and the user is told. ' + (order.length ?
      'Nothing is merged yet. Ask the user whether to merge it. When they say yes, run "buildspace merge <name>" for each, in this order: ' + order.map((o, i) => (i + 1) + '. ' + o.name + (o.holds.length ? ' (already holds ' + list(o.holds) + ')' : '')).join('; ') + '.' : 'No copy has anything to merge.'));
  }
  // Copies whose work isn't part of another one, each after what it builds on.
  async function mergeOrder(id, goal) {
    const project = projectOf(id), last = new Map();
    for (const t of store.tasksOf(goal)) if (t.state === 'completed' && t.result) last.set(t.workspace, t);
    const items = [...last.values()].map(t => ({ t, w: project.workspaces.find(w => w.id === t.workspace) })).filter(x => x.w);
    const holds = new Map(items.map(x => [x, []])), inside = new Set();
    for (const a of items) for (const b of items) {
      if (a === b || !await git.contains(a.w, b.t.result, a.t.result).catch(() => false)) continue;
      if (b.t.result === a.t.result && a.t.id < b.t.id) continue;
      holds.get(a).push(b.t.agent);
      inside.add(b);
    }
    const top = [];
    for (const x of items.filter(x => !inside.has(x))) {
      const merged = await git.contains(x.w, x.t.result, await git.mainTip(project, x.w)).catch(() => false);
      if (!merged) top.push({ workspace: x.w.id, name: x.t.agent, holds: holds.get(x) });
    }
    return top;
  }

  // An instruction that was never read is taken back, and its task returns to where it was.
  function takeBack(id, to = null) {
    const rows = mail.dropInstructions(id, to), back = { assignment: 'ready', revision: 'review', answer: 'clarification' };
    for (const r of rows) {
      const t = r.task && back[r.kind] && store.task(r.task);
      if (t && states[t.state].includes(back[r.kind])) move(t, back[r.kind]);
    }
    return rows;
  }

  // ---- Safeguards that don't depend on any AI ----
  // A plan the orchestrator was still writing. Once the user has it to approve, it's their turn.
  const unproposed = id => store.goal(id)?.state === 'planning' && !store.asks(id).length && store.tasks(id).some(t => t.state === 'proposed');
  function hold(id, kind, reason = null, by = 'app') {
    store.setRules(id, { hold: kind, reason });
    store.log(id, kind, { who: by, detail: reason });
    if (by === 'app' && reason) alert(id, { kind: 'needs-you', title: 'Your team is paused', body: 'Because ' + reason + '.' });
    crew.changed(id);
  }

  // Its turn ended. → text that keeps it going, or '' to let it stop.
  function turnEnded(m, req) {
    if (!m.address || !going(m.project) || isHeld(m.project, m.address)) return '';
    const news = mail.waiting(m).filter(r => r.wake);
    if (news.length) { mail.expect(m, news); return mail.take(m, req); }
    const t = m.address !== LEAD && current(m.project, m.address);
    if (!t || !['assigned', 'working', 'revision'].includes(t.state) || testing.has(t.id) || reminded.get(t.id) || waitsForOthers(t)) return '';
    reminded.set(t.id, 1);
    return reminder(t);
  }
  // Its subagents that can't go on until it does something. Waiting for the others is fine.
  const waitForIt = t => kidsOf(t).filter(o => ['review', 'clarification', 'blocked', 'failed'].includes(o.state));
  const reminder = t => 'This is BuildSpace. You stopped, but “' + t.name + '” isn’t reported yet. ' + (waitForIt(t).length ? 'These wait for you: ' + list(waitForIt(t).map(o => o.name + ' (' + stateName[o.state].toLowerCase() + ')')) + '. Read them with "buildspace changes", then use accept, revise, answer, retry or cancel. ' : '') + 'If it’s finished, run: buildspace done --report "...". If you need a decision, run: buildspace ask "...". If you can’t go on, run: buildspace blocked "...". Otherwise continue.';
  const waitsForOthers = t => kidsOf(t).length > waitForIt(t).length;

  // After every poll. Compares what tasks say with what the sessions really do.
  function observe(id) {
    const r = rules(id), tasks = store.tasks(id), goal = store.goal(id), t0 = now(), seen = watch.get(id) ?? {};
    let busy = false;
    for (const m of crew.team(id)) {
      if (!m.address) continue;
      const s = crew.sessionOf(m), working = s?.appState === 'working', asks = !!s?.waitingFor || !!m.asking;
      busy ||= working;
      if (s && !working) m.rested = true;
      // A new turn after it stopped to ask: someone helped it. Its own hook says so exactly, where there is one.
      const helped = working && (m.hooked ? m.newTurn : m.rested);
      if (m.address === LEAD && goal?.question && working && m.rested && m.typedAt > (m.askedAt ?? 0)) { store.setGoal(goal.id, { question: null }); goal.question = null; crew.changed(id); }
      const t = m.address === LEAD ? null : tasks.filter(t => t.workspace === m.address && active(t.state)).at(-1);
      m.forgiven = t && t.state !== 'blocked' ? oldProblem.get(t.id) ?? null : null;
      if (!t) { if (working) m.rested = false; continue; }
      // An error from before it got this task says nothing about this task.
      if (s?.problem && t.state === 'assigned' && s.activeAt < (started.get(t.id) ?? 0)) oldProblem.set(t.id, m.forgiven = s.problem.id);
      const problem = s?.problem && s.problem.id !== m.forgiven ? s.problem : null;
      if (t.state === 'assigned' && !working && !asks && !problem && r.mode !== 'manual' && !r.hold && m.slow !== t.id && t0 - (started.get(t.id) ?? t0) > SLOW_MS) {
        m.slow = t.id;
        later(t, 'Hasn’t started. Look at its terminal');
        tellBoss(t, 'progress', '## ' + t.agent + ' hasn’t started yet\nIts terminal may be asking the user something, such as whether to trust its new folder. They are told.', false);
        alert(id, { kind: 'needs-you', title: t.agent + ' hasn’t started', body: 'Its terminal may be asking you something.' });
      }
      if (asks && ['assigned', 'working', 'revision'].includes(t.state)) {
        move(t, 'user', { detail: s?.waitingFor === 'your answer' ? 'Has a question in its terminal' : 'Asks for permission in its terminal' });
        tellBoss(t, 'permission', '## ' + t.agent + ' waits for the user\nIts AI asks for something only the user can allow, in its own terminal. Others can go on.', false);
      } else if (!asks && t.state === 'user') move(t, 'working', { detail: null });
      else if (working && ['assigned', 'revision'].includes(t.state)) move(t, 'working', t.state === 'assigned' && t.detail && m.slow !== t.id ? {} : { detail: null });
      else if (helped && ['blocked', 'clarification'].includes(t.state)) move(t, 'working', { detail: null }); // someone helped it in its terminal
      if (working) m.rested = false;
      if (problem && !['blocked', 'review', 'failed'].includes(t.state)) {
        move(t, 'blocked', { detail: problem.limit ? 'Out of quota' : 'Stopped with an error' });
        tellBoss(t, 'failure', '## ' + t.agent + ' stopped\n' + providerName(t.tool) + (problem.limit ? ' ran out of quota: ' : ' stopped with an error: ') + clip(flat(problem.text), 300) +
          '\nIts work so far is kept. "buildspace retry ' + t.name + '" tries again, and adding --with <other AI> lets another AI take over in the same copy.');
      }
      if (working && s.activeAt && t0 - s.activeAt > STALL_MS && m.stalled !== t.id) {
        m.stalled = t.id;
        later(t, 'No sign of life for 15 minutes');
        tellBoss(t, 'failure', '## ' + t.agent + ' may be stuck\nThere has been no sign of life for 15 minutes. The user can look at its terminal.');
      } else if (working && s.activeAt && t0 - s.activeAt < 60_000 && m.stalled) { m.stalled = null; later(t, null); }
      // Stopped without a word. That is never counted as finished.
      const quiet = s && !working && !asks && !problem && !m.turn && ['working', 'revision'].includes(t.state) && !testing.has(t.id) && !waitsForOthers(t) &&
        !mail.waiting(m).length && !store.mail(id, m.address, 'handed').length;
      if (!quiet) m.quietAt = null;
      else if (r.mode !== 'manual' && !r.hold && !isHeld(id, m.address) && t0 - (m.quietAt ??= t0) > QUIET_MS) {
        m.quietAt = null;
        if (!reminded.get(t.id) && hears(m)) {
          reminded.set(t.id, 1);
          mail.post(id, { task: t.id, from: 'app', to: m.address, kind: 'message', body: reminder(t), wake: true });
        } else {
          move(t, 'blocked', { detail: 'Stopped without reporting' });
          tellBoss(t, 'failure', '## ' + t.agent + ' stopped without reporting on “' + t.name + '”\nThat doesn’t mean it is finished. Its last words:\n' + quote(clip(s.lastText, 800)) + '\nLook at "buildspace changes ' + t.agent + '" and answer it with "buildspace answer ' + t.agent + ' --task \\"...\\"".');
        }
      }
    }
    // Everyone is quiet, but the objective isn't finished: remind the orchestrator, a few times at most.
    const lead = crew.lead(id), leadRow = lead && crew.sessionOf(lead);
    if (goal?.state === 'running' && r.mode !== 'manual' && !r.hold) {
      if (busy) store.setGoal(goal.id, { spent: goal.spent + Math.min(t0 - (seen.at ?? t0), 30_000) });
      if (goal.spent > LONG_MS) { store.setGoal(goal.id, { spent: 0 }); hold(id, 'paused', 'the team has worked for three hours'); }
      const stuck = !busy && lead && leadRow && mail.idle(lead) && !goal.question && !store.asks(id).length && !testing.size && !pumping.has(id) && !mail.waiting(lead).length &&
        !tasks.some(t => ['assigned', 'user', 'ready'].includes(t.state) || (['working', 'revision'].includes(t.state) && memberAt(id, t.workspace)));
      if (!stuck) seen.quiet = null;
      else if (t0 - (seen.quiet ??= t0) > IDLE_MS) {
        seen.quiet = null;
        const now = JSON.stringify(tasks.map(t => [t.id, t.state]));
        seen.nudges = seen.state === now ? (seen.nudges ?? 0) + 1 : 1;
        seen.state = now;
        if (seen.nudges > NUDGES) {
          store.setGoal(goal.id, { question: 'The orchestrator stopped before the objective was finished.' });
          alert(id, { kind: 'needs-you', title: 'Your team stopped', body: 'The orchestrator stopped before the objective was finished.' });
          crew.changed(id);
        } else mail.post(id, { from: 'app', to: LEAD, kind: 'message', wake: true, body: '## Nobody is working, and the objective isn’t finished\n' + overview(id) + '\nContinue with what is left. If everything is done, run "buildspace finish". If you need the user, run: buildspace ask "...".' });
      }
    }
    watch.set(id, { ...seen, at: t0 });
    if (tasks.some(t => ['ready', 'dependency'].includes(t.state)) && t0 - (lastPump.get(id) ?? 0) > 5_000) pump(id);
    else deliver(id);
  }
  // A terminal closed, or its AI crashed.
  function left(m, why) {
    const t = m.address && m.address !== LEAD && current(m.project, m.address);
    if (!t || !['assigned', 'working', 'clarification', 'user', 'revision'].includes(t.state)) return;
    m.leftTask = t.id;
    move(t, 'blocked', { detail: why });
    tellBoss(t, 'failure', '## ' + t.agent + ' is gone\n' + why + ' before “' + t.name + '” was finished. Its work so far is kept. "buildspace retry ' + t.name + '" opens it again.');
  }

  // The same conversation is there again in the same terminal, so its task goes on.
  function back(m) {
    const t = m.leftTask && current(m.project, m.address);
    if (t?.id === m.leftTask && t.state === 'blocked') {
      move(t, 'working', { detail: null });
      tellBoss(t, 'progress', '## ' + t.agent + ' is there after all\nBuildSpace had lost sight of it. It goes on with “' + t.name + '”, so there is nothing to try again.', false);
    }
    m.leftTask = null;
  }

  function copyFinished(id, workspace, merged) {
    const last = store.lastTaskIn(id, workspace);
    if (last && over(last.state) && crew.lead(id)) mail.post(id, { task: last.id, from: 'user', to: LEAD, kind: 'control', wake: false, body: '## The user ' + (merged ? 'merged' : 'discarded') + ' the copy of ' + last.agent });
    for (const t of store.tasks(id).filter(t => t.workspace === workspace && !over(t.state))) {
      if (merged && t.state === 'review') move(t, 'completed', { detail: 'You merged it' });
      else move(t, 'cancelled', { ended_by: 'user', detail: merged ? 'You merged its copy' : 'You discarded its copy' });
      tellBoss(t, 'control', '## The user ' + (merged ? 'merged' : 'discarded') + ' the copy of ' + t.agent + '\n“' + t.name + '” is ' + stateName[t.state].toLowerCase() + '.', false);
    }
    settleAsks(id);
    store.release(id, workspace);
    pump(id);
  }

  // The user opened it again themselves, so it can go on with what it had.
  function reopened(m) {
    const t = current(m.project, m.address);
    if (t && t.state !== 'review' && !store.mail(m.project, m.address).length) mail.post(m.project, { task: t.id, from: 'app', to: m.address, kind: 'resume', wake: true, body: carryOn(t) });
  }
  const carryOn = t => '# You were opened again\nYour task “' + t.name + '” isn’t reported yet. Look at what you already have in this copy, then continue. Don’t start over.\n\n' + t.body;

  function overview(id) {
    const tasks = store.tasks(id);
    return tasks.map(t => '- ' + t.name + (t.agent !== t.name ? ' (' + t.agent + ')' : '') + ': ' + stateName[t.state].toLowerCase() + (t.detail ? '. ' + flat(t.detail) : '') +
      (t.state === 'dependency' ? ' (' + list(t.after.map(x => store.task(x)).filter(b => b && b.state !== 'completed').map(b => b.name)) + ')' : '') + (isHeld(id, t.workspace) ? '. The user has control of it' : '') + (t.merge && !over(t.state) ? '. The user wants it merged once you accept it' : '') +
      (t.state === 'completed' && t.result ? '. Its work is saved as ' + t.result.slice(0, 10) : '')).join('\n');
  }

  // ---- The user's own clicks. Only the window calls these. ----
  const user = {
    setMode(id, { mode, tools = [], checks: commands, minutes, most }) {
      need(modes.includes(mode), 'Choose Manual, Approval-based or Autonomous.');
      const before = rules(id);
      store.setRules(id, { mode, tools: mode === 'autonomous' ? tools : before.tools, ...(commands && { checks: commands }), ...(minutes && { minutes }), ...(most !== undefined && { most }) });
      if (mode === before.mode) { pump(id); crew.changed(id); return; }
      store.log(id, 'mode', { who: 'user', detail: mode });
      expireAsks(id, 'mode changed');
      // Nothing that was queued under the old mode happens by itself under the new one.
      if (mode === 'manual') takeBack(id);
      if (mode !== 'manual') authorize(id);
      if (store.goal(id) || store.tasks(id).length) mail.post(id, { from: 'user', to: LEAD, kind: 'control', wake: mode === 'autonomous', body: '## The user set this project to ' + modeName[mode] + '\n' +
        (mode === 'manual' ? 'From now on only they hand out work and open agents. Everyone who is working goes on.' : mode === 'approval' ? 'New agents and tasks need their OK first.' : 'You may hand out work yourself. Anything that was waiting for their OK has to be started again with "buildspace go".') });
      pump(id);
      crew.changed(id);
    },
    decide(id, askId, yes) {
      const a = store.ask(askId);
      need(a?.project === id && a.state === 'pending', 'That was already answered or is out of date.');
      if (a.kind === 'plan') {
        const tasks = a.body.tasks.map(store.task);
        if (!tasks.every(t => t?.state === 'approval')) { settleAsks(id); throw new Error('This plan is out of date. Close this and open the newest one next to the orchestrator’s name.'); }
        store.decide(askId, yes ? 'approved' : 'denied');
        if (yes) approve(tasks, 'user');
        else for (const t of tasks) {
          move(t, 'cancelled', { ended_by: tasks.length === 1 ? 'refused' : 'declined', detail: 'You said no' });
          if (t.owner !== a.sender) tellBoss(t, 'control', '## The user said no to “' + t.name + '”\nGo on without it, or ask them what they want instead.');
        }
        mail.post(id, { from: 'user', to: a.sender, kind: 'decision', wake: false, body: yes ? '## The user approved: ' + list(tasks.map(t => t.name)) + '\nBuildSpace opens them. You hear when they report.' : '## The user said no to: ' + list(tasks.map(t => t.name)) + '\nDon’t ask for the same again. Ask them what they want instead.' });
      } else if (a.kind === 'switch') {
        const t = store.task(a.body.task);
        if (!['failed', 'blocked'].includes(t.state)) { store.decide(askId, 'expired'); crew.changed(id); throw new Error('That is out of date. ' + t.agent + ' is ' + stateName[t.state].toLowerCase() + ' now.'); }
        store.decide(askId, yes ? 'approved' : 'denied');
        if (yes) switchTool(t, a.body.tool, a.body.model ?? null, 'user');
        else mail.post(id, { from: 'user', to: a.sender, kind: 'decision', wake: true, body: '## The user said no to ' + providerName(a.body.tool) + ' for “' + t.name + '”' });
      } else {
        store.decide(askId, yes ? 'approved' : 'denied');
        if (yes) store.setRules(id, { checks: a.body.commands });
        mail.post(id, { from: 'user', to: a.sender, kind: 'decision', wake: true, body: yes ? '## The user agreed: these tests now run on finished work\n' + a.body.commands.join('\n') : '## The user said no to those test commands' });
      }
      store.log(id, yes ? 'approved' : 'denied', { who: 'user', detail: a.kind });
      crew.changed(id);
    },
    pause: id => hold(id, 'paused', null, 'user'),
    stop(id) {
      hold(id, 'stopped', null, 'user');
      expireAsks(id, 'stopped');
      for (const stop of store.tasks(id).map(t => testing.get(t.id))) stop?.abort();
      const starting = m => !crew.sessionOf(m) && current(id, m.address)?.state === 'assigned';
      const working = crew.team(id).filter(m => m.address !== LEAD && !m.ended && (crew.sessionOf(m)?.appState === 'working' || starting(m))).map(m => m.name);
      for (const t of store.tasks(id)) if (!over(t.state)) move(t, 'cancelled', { ended_by: 'stop', detail: 'You stopped the team' });
      mail.dropInstructions(id);
      const goal = store.goal(id);
      if (goal) store.setGoal(goal.id, { state: 'stopped', finished: now(), question: null });
      mail.post(id, { from: 'user', to: LEAD, kind: 'control', wake: false, body: '## The user stopped the team\nNothing is handed out anymore. All work so far is kept. Wait for what they want next.' });
      crew.changed(id);
      return { working };
    },
    async resume(id) {
      const r = rules(id), goal = store.goal(id), project = projectOf(id);
      store.setRules(id, { hold: null, reason: null });
      store.log(id, 'resumed', { who: 'user' });
      crew.changed(id);
      if (r.mode === 'manual' || (!goal && !store.tasks(id).some(t => !over(t.state)))) return;
      // Orders that no longer make sense are dropped before anyone hears them.
      for (const o of store.allMail(id, 'waiting')) if (o.task && ['assignment', 'revision', 'answer', 'message', 'tests'].includes(o.kind) && over(store.task(o.task).state)) store.setMail(o.id, { state: 'dropped' });
      if (!crew.lead(id)) try { crew.openLead(id); } catch (error) { log('reopening the orchestrator: ' + error.message); }
      for (const t of store.tasks(id)) {
        if (isHeld(id, t.workspace) || !t.workspace) { if (t.state === 'assigned') move(t, 'ready'); continue; }
        const open = memberAt(id, t.workspace), broken = ['assigned', 'working', 'clarification', 'user', 'revision'].includes(t.state);
        if (!broken || (open && !open.ended)) continue;
        const w = project.workspaces.find(w => w.id === t.workspace);
        if (!w || w.step) { move(t, 'blocked', { detail: 'Its copy needs a look. Click Review' }); continue; }
        if (open) await crew.closeTerm(open);
        // Without room it waits in line like anyone else.
        const full = await room(id, project, true);
        if (full) { move(t, 'ready', { detail: full.text }); continue; }
        // The same conversation goes on. Without one, it starts over in the copy it had.
        const continued = crew.continueIn(project, w, { task: t, parent: t.owner === LEAD ? crew.lead(id) : memberAt(id, t.owner) });
        if (t.state === 'user') move(t, 'working', { detail: null });
        reminded.delete(t.id);
        started.set(t.id, now());
        if (continued) tellAgent(t, 'resume', carryOn(t));
      }
      if (goal?.state === 'running') mail.post(id, { from: 'user', to: LEAD, kind: 'control', wake: true, body: '## The user resumed the team\nWhere things are:\n' + overview(id) + '\nOnly act if something needs you.' });
      else if (unproposed(id)) mail.post(id, { from: 'user', to: LEAD, kind: 'control', wake: true, body: '## The user resumed the team\nYour plan was never started. So far it has:\n' + overview(id) + '\nIf something is missing, add it. Then run "buildspace go".' });
      pump(id);
    },
    async takeControl(id, workspace) {
      const project = projectOf(id), w = project?.workspaces.find(w => w.id === workspace), t = current(id, workspace);
      need(w, 'That agent is gone.');
      store.hold(id, workspace, await git.tip(w).catch(() => null));
      const dropped = takeBack(id, workspace);
      const m = memberAt(id, workspace);
      if (m) mail.release(m);
      store.log(id, 'taken over', { task: t?.id, who: w.name });
      mail.post(id, { task: t?.id, from: 'user', to: t ? boss(t) : LEAD, kind: 'control', wake: false, body: '## The user took control of ' + w.name + '\nDon’t send it anything and don’t give its work to someone else. ' + (dropped.length ? 'Your last instructions to it were not delivered. ' : '') + 'Everyone else goes on.' });
      crew.changed(id);
    },
    async returnControl(id, workspace) {
      const project = projectOf(id), w = project?.workspaces.find(w => w.id === workspace), h = store.held(id).find(h => h.workspace === workspace);
      need(h, 'You don’t have control of that agent.');
      const m = memberAt(id, workspace), t = current(id, workspace), s = m && crew.sessionOf(m);
      const tip = w && await git.tip(w).catch(() => null), files = w && h.at && tip ? await git.between(w, h.at, tip).catch(() => []) : [];
      store.release(id, workspace);
      reminded.delete(t?.id);
      store.log(id, 'given back', { task: t?.id, who: w?.name });
      mail.post(id, { task: t?.id, from: 'user', to: t ? boss(t) : LEAD, kind: 'control', wake: !!t, body: '## The user gave ' + (w?.name ?? 'an agent') + ' back\n' +
        (files.length ? 'Saved while they had control: ' + fileNames(files) + '. ' : 'No new saved work while they had control. ') + (s?.lastText ? 'Its last words:\n' + quote(clip(s.lastText, 500)) + '\n' : '') +
        (t ? '“' + t.name + '” is ' + stateName[t.state].toLowerCase() + '. ' : '') + 'What the user told it still counts, also where it differs from your task. Read "buildspace changes ' + (w?.name ?? '') + '" before you send anything new.' });
      if (t && m && t.state !== 'review') mail.post(id, { task: t.id, from: 'app', to: workspace, kind: 'resume', wake: s?.appState !== 'working', body: '# The user gave you back to the team\nWhat they told you still counts, also where it differs from your task. If “' + t.name + '” is finished, run "buildspace done". Otherwise continue.' });
      pump(id);
      crew.changed(id);
    },
    cancel(id, taskId) {
      const t = store.task(taskId);
      need(t?.project === id, 'Unknown task.');
      return cancel(null, t, 'user');
    },
  };

  return {
    user, observe, left, back, reopened, copyFinished, turnEnded, current, overview, mergeOrder, pump,
    held: isHeld, agentsText, choiceText, modelText, look,
    taskText,
    // → text for the AI. m is who BuildSpace knows it is.
    async handle(m, command, args, toolOf) {
      const id = m.project, goal = store.goal(id), text = args.task || args.report || '';
      switch (command) {
        case 'plan': {
          need(args.name || args.task, 'Say what the objective is: buildspace plan "..."');
          const words = clip(args.task || args.name, 4000);
          if (goal) { need(goal.state === 'planning', 'The current objective isn’t finished: ' + clip(goal.text, 200) + '. Finish it first, or add tasks to it.'); expireAsks(id, 'plan changed', { plan: true }); store.setGoal(goal.id, { text: words }); }
          else store.addGoal(id, words);
          crew.changed(id);
          return 'Noted. Now add the tasks, one command each:\nbuildspace task <name> --model <model> --why "<a few words>" --task "everything it needs to know" [--after "<task>, <task>"]\n' + (models ? 'Choose the model that fits each task. ' : 'BuildSpace picks an AI for each new agent. ') + 'Then run "buildspace go".';
        }
        case 'task': {
          need(goal, 'Say what the objective is first: buildspace plan "..."');
          await look();
          expireAsks(id, 'plan changed', { plan: true });
          const { made, waits, name, picked, on, fresh } = addTask(m, args, toolOf);
          if (fresh) store.setTask(made, { fresh: clip(flat(fresh), 300) });
          crew.changed(id);
          return name + ' is in the plan' + (picked || models ? ', on ' + on : '') + (waits.length ? ', after ' + list(waits) : '') + '. Add more, or run "buildspace go".';
        }
        case 'go': {
          const fresh = store.tasks(id).filter(t => t.state === 'proposed' && t.owner === m.address);
          const { asked, ready } = propose(m, fresh);
          return asked ? 'The user sees the plan now and has to agree. Tell them it’s waiting next to your name in the sidebar, and end your turn. The agents open by themselves once they agree.' :
            'Started: ' + list(ready.map(t => t.name)) + '. Each opens as soon as what it waits for is done and there is room. End your turn. BuildSpace tells you when someone reports.';
        }
        case 'start': {
          await look();
          const { made, fresh } = addTask(m, args, toolOf);
          if (fresh) store.setTask(made, { fresh: clip(flat(fresh), 300) });
          const goesOn = joins(id, [store.task(made)])[0].join !== 'new', { agent } = store.task(made);
          let asked;
          try { ({ asked } = propose(m, [store.task(made)])); }
          catch (error) { store.dropTask(made); throw error; }
          if (asked) return 'The user has to agree first. They see it next to your name in the sidebar. ' + agent + (goesOn ? ' goes on with it in the same terminal' : ' (' + aiName(store.task(made)) + ') opens by itself') + ' once they do. Tell them, and end your turn.';
          await pump(id);
          need(memberAt(id, m.address), 'This terminal closed while the copy was made.');
          const t = store.task(made);
          if (t.state === 'failed') { move(t, 'cancelled'); throw new Error(t.detail); }
          if (goesOn && active(t.state)) return t.agent + ' goes on with “' + t.name + '” in the terminal and conversation it already had. You hear when it reports.' + reach(t);
          return active(t.state) ? t.agent + ' (' + aiName(t) + ') is open in its own terminal. The user may have to answer a question there first, such as whether to trust its new folder. Then it starts by itself, and you hear when it reports.' :
            t.name + ' waits: ' + (t.detail ?? stateName[t.state].toLowerCase()) + '. It starts by itself.';
        }
        case 'checks': {
          const commands = text.split(/\r?\n|&&/).map(s => s.trim()).filter(Boolean);
          need(commands.length && commands.every(c => c.length <= 300) && commands.length <= 8, 'Say which commands: buildspace checks --task "npm test"');
          const sum = digest('checks', ...commands);
          need(!store.lastDenied(id, sum), 'The user already said no to these.');
          if (JSON.stringify(rules(id).checks) === JSON.stringify(commands)) return 'Those tests already run on finished work.';
          if (!store.asks(id).some(a => a.digest === sum)) store.addAsk({ project: id, kind: 'checks', sender: m.address, body: { commands }, digest: sum });
          crew.changed(id);
          alert(id, { kind: 'needs-you', title: 'Use these tests?', body: commands.join(', ') });
          return 'Only the user can set what runs. They were asked.';
        }
        case 'finish': return finish(m, text || args.name);
        case 'accept': return accept(m, args.name, args.report || args.task);
        case 'revise': return revise(m, args.name, text);
        case 'answer': return answer(m, args.name, text);
        case 'tell': return tell(m, args.name, text);
        case 'merge': return merge(m, args.name || args.task);
        case 'keep': return keep(m, args.name || args.task);
        case 'cancel': return cancel(m, args.name);
        case 'retry': return retry(m, args.name, args.with ? toolOf(args.with) ?? need(false, 'Say which AI: claude, codex or antigravity.') : null, text, args.after, args.model);
        case 'done': return done(m, args.report || args.task || args.name);
        case 'ask': {
          const words = args.task || args.report || args.name;
          need(words, 'What do you want to know? buildspace ask "..."');
          if (m.address === LEAD) {
            if (goal) store.setGoal(goal.id, { question: clip(words, 1000) });
            m.askedAt = now();
            m.rested = m.newTurn = false;
            crew.changed(id);
            spoke(m);
            alert(id, { kind: 'needs-you', title: 'Your orchestrator has a question', body: clip(words, 250), still: () => !!store.goal(id)?.question });
            return 'The user is told. End your turn with the question, so they can answer it here.';
          }
          const t = own(m);
          fits(words);
          move(t, 'clarification', { detail: clip(flat(words), 160) });
          m.rested = m.newTurn = false;
          tellBoss(t, 'question', '## ' + t.agent + ' asks about “' + t.name + '”\n' + quote(words) + '\nAnswer with: buildspace answer ' + t.agent + ' --task "...". If only the user can decide it, ask them.');
          deliver(id);
          return nameAt(id, boss(t)) + ' gets your question. Work on something else in your task that doesn’t depend on it, or end your turn. The answer reaches you by itself.';
        }
        case 'blocked': {
          const t = own(m), words = args.task || args.report || args.name;
          need(words, 'Say what stops you: buildspace blocked "..."');
          fits(words);
          move(t, 'blocked', { detail: clip(flat(words), 160) });
          m.rested = m.newTurn = false;
          tellBoss(t, 'blocker', '## ' + t.agent + ' can’t go on with “' + t.name + '”\n' + quote(words) + '\nHelp with: buildspace answer ' + t.agent + ' --task "...".');
          deliver(id);
          return nameAt(id, boss(t)) + ' is told. End your turn.';
        }
        case 'note': {
          const words = args.task || args.report || args.name, t = m.address === LEAD ? null : own(m);
          need(words, 'Say how it’s going: buildspace note "..."');
          if (!t) { store.log(id, 'note', { who: m.name, detail: words }); return 'Noted.'; }
          for (const o of store.mail(id, boss(t))) if (o.kind === 'progress' && o.task === t.id) store.setMail(o.id, { state: 'dropped' });
          fits(words);
          if (t.state === 'working') later(t, clip(flat(words), 120));
          tellBoss(t, 'progress', '## ' + t.agent + ': progress on “' + t.name + '”\n' + quote(words), false);
          return 'Noted. Continue.';
        }
        case 'check': {
          const t = own(m), w = projectOf(id).workspaces.find(w => w.id === m.address);
          need(rules(id).checks.length, 'No test command is set for this project. Run the tests yourself if it has any.');
          need(!testing.has(t.id), 'The tests are already running.');
          return answerOrMail(m, t, runTests(t, w, null).then(r => ({ text: (r.status === 'passed' ? 'The tests pass.' : 'The tests fail.') + '\n\n' + r.output.slice(-2500) })), 'check');
        }
        case 'sync': {
          const t = current(id, m.address), project = projectOf(id), w = project.workspaces.find(w => w.id === m.address);
          const sources = [[await git.mainTip(project, w), w.base], ...(t?.after ?? []).map(store.task).filter(b => b?.result && b.state === 'completed').map(b => [b.result, b.name])];
          for (const [commit, name] of sources) {
            const files = await locked(id, () => git.bring(project, w, commit, name));
            if (files.length) return 'Brought in ' + name + ', but it clashes in ' + list(files.slice(0, 8).map(plain)) + '. Those files hold both sides, marked by Git. Solve them so both still do what they were meant to, then run "buildspace sync" again.';
          }
          return 'Your copy has the latest ' + list(sources.map(s => s[1])) + '. Run the tests again.';
        }
      }
    },
    // The app is closing. Tests would otherwise go on without anyone to stop them.
    shutdown() { for (const stop of testing.values()) stop.abort(); },
    // After a start: nothing goes on by itself until the user says so.
    recover() {
      for (const p of projects()) {
        mail.recover(p.id);
        settleAsks(p.id);
        const r = rules(p.id);
        if (r.mode !== 'manual' && !r.hold && (unproposed(p.id) || store.tasks(p.id).some(t => ['dependency', 'ready', 'review'].includes(t.state) || active(t.state)))) {
          store.setRules(p.id, { hold: 'paused', reason: 'BuildSpace was restarted' });
          store.log(p.id, 'paused', { who: 'app', detail: 'restarted' });
        }
      }
    },
    // For the window.
    view(id) {
      const r = rules(id), goal = store.goal(id), last = goal ?? store.lastGoal(id), tasks = goal ? store.tasks(id) : [...(last ? store.tasksOf(last.id) : []), ...store.tasks(id).filter(t => !t.goal)];
      const small = t => ({ id: t.id, name: t.name, agent: t.agent, tool: t.tool, model: models ? models.name(t.tool, t.model) : t.model, owner: t.owner, workspace: t.workspace, state: t.state, label: stateName[t.state], detail: t.detail, after: t.after.map(x => typeof x === 'string' ? x : store.task(x)?.name).filter(Boolean),
        tests: t.checked?.status ?? null, body: t.body });
      return { mode: r.mode, hold: r.hold, reason: r.reason, tools: r.tools, checks: r.checks, minutes: r.minutes, most: r.most,
        goal: last && { id: last.id, text: last.text, state: last.state, question: last.question, report: last.report },
        tasks: tasks.map(small), held: store.held(id).map(h => h.workspace),
        asks: store.asks(id).map(a => ({ id: a.id, kind: a.kind, from: nameAt(id, a.sender), ...(a.kind === 'plan' ? { tasks: joins(id, a.body.tasks.map(store.task)).map((j, i) => ({ ...small(store.task(a.body.tasks[i])), ...j })) } : a.kind === 'switch' ? { task: small(store.task(a.body.task)), tool: a.body.tool, model: models?.name(a.body.tool, a.body.model) ?? null } : { commands: a.body.commands }) })) };
    },
  };
}
