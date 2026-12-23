// How much the orchestrator may do, and what the user decides about their team: the small menu next
// to the project's name, and the cards it opens. Everything here only asks the main process.
import { showModal } from './modal.js';
import { aiText, askText, holdText, joinText, levelText, modeText, providerName } from '../shared/crew-view.js';
import { outline } from '../shared/outline.js';

const TOOLS = ['claude-code', 'codex', 'antigravity'];

export function createTeamMenu({ h, teamOf }) {
  const api = window.buddy;
  const oops = (res, title = 'That didn’t work') => res.ok || showModal({ icon: '!', color: '#fbbf24', title, body: res.error, actions: [{ label: 'OK' }] });

  // What an AI wrote, as labels, numbers and bullets instead of one block. No word is left out.
  function written(text) {
    const box = h('div', { class: 'plan-body' });
    let list = null;
    for (const b of outline(text)) {
      if (b.kind !== 'point') { list = null; box.append(h(b.kind === 'label' ? 'h4' : 'p', {}, b.text)); continue; }
      const tag = b.n ? 'OL' : 'UL';
      if (list?.tagName !== tag) box.append(list = h(tag.toLowerCase(), {}));
      list.append(h('li', { value: b.n }, b.text, b.more.length > 0 && h('ul', {}, b.more.map(m => h('li', {}, m)))));
    }
    return box;
  }

  // A task, folded: its name, who does it and what it waits for. The full text is one click away.
  const taskItem = (t, states) => h('li', { class: 'plan-item' },
    h('details', {},
      h('summary', {},
        h('span', { class: 'plan-name' }, t.name),
        joinText(t) && h('span', { class: 'plan-join' + (joinText(t).known ? ' known' : '') }, joinText(t).text),
        h('span', { class: 'plan-sub' }, [t.agent !== t.name && !joinText(t)?.known && t.agent, aiText(t), !states && levelText(t), states && t.label, states && t.detail, t.after.length > 0 && 'after ' + t.after.join(', ')].filter(Boolean).join(' · '))),
      written(t.body)));
  const planList = (tasks, states = false) => h('ol', { class: 'plan-list' }, tasks.map(t => taskItem(t, states)));

  // What the orchestrator wants to do. Nothing happens until the user picks an answer.
  async function review(projectId, id) {
    const ask = teamOf(projectId)?.asks.find(a => a.id === id) ?? teamOf(projectId)?.asks[0];
    if (!ask) return;
    const text = askText(ask);
    const answer = yes => () => api.decideAsk(projectId, ask.id, yes);
    await showModal({
      icon: '✦', color: '#fbbf24', title: text.title, wide: ask.kind === 'plan' && ask.tasks.length > 1,
      body: [text.body,
        ask.kind === 'plan' && planList(ask.tasks),
        ask.kind === 'switch' && planList([ask.task]),
        ask.kind === 'checks' && h('ul', { class: 'files' }, ask.commands.map(c => h('li', {}, c)))],
      actions: [{ label: 'Decide later' }, { label: 'Say no', run: answer(false) }, { label: text.yes, kind: 'primary-sm', run: answer(true) }],
    });
  }

  async function plan(projectId) {
    const t = teamOf(projectId), { goal, tasks } = t;
    await showModal({
      icon: '✦', color: '#7c9cff', title: goal?.text ?? 'What the team is doing', wide: true,
      body: [goal?.question && h('p', { class: 'clash-note' }, 'It asks: ' + goal.question),
        goal?.report && written(goal.report),
        tasks.length ? planList(tasks, true) : 'Nothing has been handed out yet.'],
      actions: [{ label: 'Close' }],
    });
  }

  // Which AIs it may open by itself, and which commands test the work.
  async function settings(projectId, mode) {
    const t = teamOf(projectId), turningOn = mode === 'autonomous' && t.mode !== mode;
    const boxes = TOOLS.map(tool => {
      const box = h('input', { type: 'checkbox', value: tool });
      box.checked = t.tools.length ? t.tools.includes(tool) : true;
      return box;
    });
    const checks = h('textarea', { class: 'workspace-input plan-checks', rows: 2, placeholder: 'npm test', spellcheck: 'false', 'aria-label': 'Test commands, one per line' });
    checks.value = t.checks.join('\n');
    const most = h('input', { class: 'workspace-input plan-most', type: 'number', min: 1, max: 999, placeholder: 'Automatic', 'aria-label': 'Most agents working at once' });
    most.value = t.most ?? '';
    await showModal({
      icon: '✦', color: '#7c9cff', title: turningOn ? 'Let the orchestrator run the team?' : 'Team settings',
      body: [turningOn && 'It plans, opens agents, hands out work and checks it without asking you. That uses your own subscriptions. Merging, throwing work away and permission questions still need you.',
        h('fieldset', { class: 'plan-tools' }, h('legend', {}, 'It may open these by itself'),
          boxes.map(b => h('label', {}, b, providerName(b.value)))),
        h('label', { class: 'workspace-field' }, 'Test commands (optional, one per line)', checks),
        h('p', { class: 'plan-note' }, 'They run in an agent’s copy each time it reports work, with your account’s access to this computer. Agents can’t change them.'),
        h('label', { class: 'workspace-field' }, 'Most agents working at once (optional)', most)],
      actions: [{ label: 'Cancel' }, { label: turningOn ? 'Turn on Autonomous' : 'Save', kind: 'primary-sm', run: () => api.setTeamMode(projectId, {
        mode: mode ?? t.mode, tools: boxes.filter(b => b.checked).map(b => b.value), checks: checks.value, most: most.value.trim() ? Number(most.value) : null,
      }) }],
    });
  }

  async function stop(projectId) {
    const res = await showModal({
      icon: '■', color: '#f87171', title: 'Stop the team?',
      body: ['Everything that is waiting is cancelled, and the orchestrator can’t open agents or hand out work until you start it again.',
        'Terminals stay open, and no work is thrown away.'],
      actions: [{ label: 'Cancel' }, { label: 'Stop the team', kind: 'danger', run: () => api.holdTeam(projectId, 'stop') }],
    });
    if (res?.working?.length) showModal({ icon: 'i', title: 'Stopped', body: res.working.join(', ') + (res.working.length === 1 ? ' is' : ' are') + ' still finishing what they were doing. Close their terminals if you want that to end now.', actions: [{ label: 'OK' }] });
  }

  async function pickMode(projectId, mode) {
    const t = teamOf(projectId);
    if (mode === t.mode) return;
    if (mode === 'autonomous') return settings(projectId, mode);
    oops(await api.setTeamMode(projectId, { mode, tools: t.tools }));
  }

  function open(button, projectId) {
    const t = teamOf(projectId);
    if (!t) return;
    document.querySelector('.session-menu')?.remove();
    const item = (label, run, { sub, on } = {}) => h('button', {
      role: on === undefined ? 'menuitem' : 'menuitemradio', 'aria-checked': on === undefined ? null : String(on), class: on ? 'on' : null,
      onclick: () => {
        menu.hidePopover();
        run();
      },
    }, label, sub && h('span', { class: 'menu-sub' }, sub));
    const hold = async what => oops(await api.holdTeam(projectId, what));
    const busy = t.goal?.state === 'running' || t.tasks.some(x => !['completed', 'cancelled'].includes(x.state));
    const menu = h('div', { class: 'session-menu team-menu', popover: 'auto', role: 'menu', 'aria-label': 'What the orchestrator may do' },
      t.hold && h('div', { class: 'menu-caption' }, holdText(t)),
      Object.entries(modeText).map(([mode, x]) => item(x.name, () => pickMode(projectId, mode), { sub: x.sub, on: t.mode === mode })),
      h('hr', {}),
      t.asks.length > 0 && item('See what it wants to do…', () => review(projectId)),
      (t.goal || t.tasks.length > 0) && item('Show the plan…', () => plan(projectId)),
      t.hold ? item(t.hold === 'stopped' ? 'Start again' : 'Resume the team', () => hold('resume')) : t.mode !== 'manual' && busy && item('Pause the team', () => hold('pause')),
      t.hold !== 'stopped' && busy && item('Stop the team…', () => stop(projectId)),
      item('Team settings…', () => settings(projectId)));
    document.body.append(menu);
    menu.addEventListener('toggle', () => { if (!menu.matches(':popover-open')) menu.remove(); });
    menu.showPopover();
    const at = button.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(at.left, innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(at.bottom + 6, innerHeight - menu.offsetHeight - 8)) + 'px';
    const buttons = [...menu.querySelectorAll('button')];
    (buttons.find(b => b.classList.contains('on')) ?? buttons[0]).focus();
    menu.onkeydown = e => {
      if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      buttons[(buttons.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus();
    };
  }

  // Watching an agent never takes it over. This does, and gives it back.
  async function control(projectId, member, take) {
    const res = await api.controlAgent(projectId, member.workspace, take);
    return oops(res, take ? 'Couldn’t take control' : 'Couldn’t give it back');
  }
  async function cancelTask(projectId, task) {
    await showModal({
      icon: '■', color: '#f87171', title: 'Cancel “' + task.name + '”?',
      body: 'Its agent is told to stop, and the orchestrator can’t hand out the same task again. Its terminal and its work stay.',
      actions: [{ label: 'Keep it' }, { label: 'Cancel the task', kind: 'danger', run: () => api.cancelTask(projectId, task.id) }],
    });
  }
  return { open, review, plan, control, cancelTask };
}
