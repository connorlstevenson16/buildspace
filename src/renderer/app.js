import { closedLead, crewGalaxy, crewKind, crewOrder, askText, memberLine, modeLabel, taskOf } from '../shared/crew-view.js';
import { showChats, showHistory } from './history-view.js';
import { createWorkspaceView } from './workspace-view.js';
import { closeChatLines, closeWarning, draftLine, replyMode, stopMode } from '../shared/session-operations.js';
import { attentionLine, providerName, sessionStatus, sessionLine, terminalAction } from '../shared/session-labels.js';
import { createTeamMenu } from './team-menu.js';
import { createGraph } from './graph.js';
import { createTerminalView } from './terminal-view.js';
import { showModal } from './modal.js';
import { addProjectFlow } from './add-project.js';
import { finishFlow } from './finish.js';
import { matchShortcut, SHORTCUTS, IS_MAC, keyText } from './shortcuts.js';
import { createFilesView } from './files-view.js';
import { makeResizable } from './resizer.js';
import { isTuckedAway, visibleProjects } from '../shared/visibility.js';
import { openSettings } from './settings.js';

const $ = (id) => document.getElementById(id);
const FINISHED = new Set(['done', 'failed', 'stopped']);

let snapshot = { projects: [], error: null };
let view = { mode: 'home', projectId: null };
let selectedKey = null;
let showFinished = false; // stopped + reviewed agents are tucked away unless this is on
let settings = null;

const graph = createGraph($('graph'), {
  onClickProject: (p) => openProject(p.id),
  onClickSession: (s) => visit(s),
  onHover: showTooltip,
  onSessionMenu: (e, s) => s.capabilities && sessionMenu(e, s),
});
// Drag handles: the sidebar, and the file tree inside the Files sheet. Widths are remembered.
makeResizable({
  handle: $('sidebar-resizer'), min: 220, max: 520, initial: 292, storageKey: 'ui.sidebarWidth', label: 'Resize the sidebar',
  apply: (px) => document.querySelector('.app').style.setProperty('--sidebar-w', `${px}px`),
  getLeft: () => $('sidebar').getBoundingClientRect().left,
});
makeResizable({
  handle: $('files-resizer'), min: 160, max: 640, initial: 270, storageKey: 'ui.filesTreeWidth', label: 'Resize the file list',
  apply: (px) => $('files-sheet').style.setProperty('--tree-w', `${px}px`),
  getLeft: () => $('files-tree').getBoundingClientRect().left,
});

// Files sheet: shares the space with the terminal sheet, so opening one hides the other.
const filesView = createFilesView(window.buddy, {
  onOpen: () => {
    hideSheet();
    if (selectedKey) select(null);
  },
});
const termView = createTerminalView($('term-body'), window.buddy, { isAppShortcut: (e) => isAppShortcut(e) });
// Open terminal tabs: { id, kind: 'shell'|'session'|'codex'|'antigravity'|'trust', shortId?, key?, name, projectId, ended? }
// 'session' = a Claude background agent (by shortId); 'codex'/'antigravity' = a resumed session (by key).
const isResumedTab = (t) => t?.kind === 'codex' || t?.kind === 'antigravity';
let tabs = [];
let activeTab = null;
let sheetOpen = false;
let inShell = {}; // plain-terminal tab id -> { key, name, activity, tool: 'claude'|'codex'|'antigravity' } of the session running in it
const hostTab = (s) => tabs.find((t) => t.kind === 'shell' && inShell[t.id]?.key === s.key) ?? null;
const openReplies = new Set(); // agents whose full last reply is expanded in the panel

// ---------- tiny DOM helper (textContent only: transcript text is never parsed as HTML) ----------
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') for (const [sk, sv] of Object.entries(v)) el.style.setProperty(sk, sv); // CSSOM: CSP-safe
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(3)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const svg = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...kids);
  return el;
};
// replaceChildren() would print `false`/arrays as text, so always go through this.
const setChildren = (el, ...kids) => el.replaceChildren(...kids.flat(3).filter((k) => k instanceof Node));
const pill = (s) => h('span', { class: `pill ${s.appState}` }, sessionStatus(s));
const mini = (state, title) => h('span', { class: `mini ${state}`, title });

// ---------- The team: the orchestrator and agents, each in a terminal of its own ----------
const crews = new Map(); // project id -> { members: its open team terminals, past: the last orchestrator chat } (from crew.js)
const crewOf = (projectId) => crews.get(projectId)?.members ?? [];
// Uses the full project: a session can still be running while the list hides it as finished.
const closedLeadOf = (projectId) => closedLead(snapshot.projects.find((p) => p.id === projectId), crewOf(projectId), crews.get(projectId)?.past);
const asked = new Set();
async function loadCrew(projectId) {
  if (asked.has(projectId)) return;
  asked.add(projectId);
  const now = await window.buddy.crewList(projectId);
  if (crews.has(projectId)) return; // something newer came in meanwhile
  crews.set(projectId, now);
  render();
}
const memberOf = (t) => crewOf(t.projectId).find((m) => m.term === t.id) ?? null;
const teamOf = (projectId) => crews.get(projectId)?.team ?? null;
window.buddy.onCrewChanged((now) => {
  crews.set(now.projectId, now);
  render();
});
// Messages that were just handed from one AI to another. The galaxy draws each one once.
const signals = [];
window.buddy.onCrewSignal(({ projectId, from, to }) => {
  const start = performance.now();
  for (let i = signals.length; i--;) if (start - signals[i].start > 1300) signals.splice(i, 1);
  if (projectId === view.projectId && signals.length < 40) signals.push({ from, to, start });
});
// News from an orchestrator while you look at something else in the app. One per project, the newest.
window.buddy.onCrewNews(({ projectId, title, body, key }) => {
  const close = () => note.remove();
  const note = h('div', { class: 'news-note', role: 'status', 'data-project': projectId },
    h('div', { class: 'news-text' }, h('b', {}, title + ' · ' + (snapshot.projects.find((p) => p.id === projectId)?.name ?? '')), h('span', {}, body)),
    h('button', { class: 'copy-btn', onclick: () => { close(); if (key) focusSession(key); else openLeadTab(projectId); } }, 'Open'),
    h('button', { class: 'tt-close', title: 'Dismiss', 'aria-label': 'Dismiss', onclick: close }, '✕'));
  $('news').querySelector('[data-project="' + projectId + '"]')?.remove();
  $('news').append(note);
});
function openLeadTab(projectId) {
  const lead = tabs.find((t) => t.projectId === projectId && !t.ended && memberOf(t)?.kind === 'orchestrator');
  if (!lead) return false;
  activateTab(lead.id);
  showSheet();
  return true;
}
let reported = null;
// Which terminal is on screen, so BuildSpace knows what you have already seen.
function reportViewing() {
  const now = sheetOpen ? activeTab : null;
  if (now === reported) return;
  window.buddy.viewing(reported = now);
  const t = now != null && activeTabInfo();
  if (t && memberOf(t)?.kind === 'orchestrator') $('news').querySelector('[data-project="' + t.projectId + '"]')?.remove();
}
const teamMenu = createTeamMenu({ h, teamOf });
$('team-mode').onclick = (e) => currentProject() && teamMenu.open(e.currentTarget, currentProject().id);
$('term-ask-open').onclick = () => activeTabInfo() && teamMenu.review(activeTabInfo().projectId);
$('term-control').onclick = () => {
  const t = activeTabInfo(), m = t && memberOf(t);
  if (m) teamMenu.control(t.projectId, m, !teamOf(t.projectId).held.includes(m.workspace));
};
window.buddy.onCrewOpened((info) => {
  openTab({ kind: 'shell', name: info.name, projectId: info.projectId, workspace: info.workspace ?? undefined }, info.termId, {
    onExit: () => removeTab(info.termId),
    background: info.kind !== 'orchestrator', // a new agent never takes the screen away from your chat
  });
});
// How each copy of a project is doing: { base, copies: { id: { files, clashes, tool } } } (from clash.js)
const copiesNow = new Map();
window.buddy.onCopiesChanged(({ projectId, base, copies }) => {
  copiesNow.set(projectId, { base, copies });
  render();
});
const cannot = (title, body) => showModal({ icon: '!', color: '#fbbf24', title, body, actions: [{ label: 'OK', kind: 'btn' }] });
function goToTab(id) {
  activateTab(id);
  showSheet();
}
const installedTools = async (projectId) => {
  const { installed, past } = await window.buddy.crewTools(projectId).catch(() => ({}));
  return { past, choices: ['claude-code', 'codex', 'antigravity'].filter((t) => !installed || installed.includes(t)) };
};
async function newAgentFor(projectId) {
  if (currentProject()?.id !== projectId) openProject(projectId);
  const { choices } = await installedTools(projectId);
  const name = h('input', { class: 'workspace-input', maxlength: 40, placeholder: 'e.g. Matchups', 'aria-label': 'Name' });
  const opened = showModal({
    icon: '✦', color: '#7c9cff', title: 'New agent',
    body: choices.length ? ['An AI in its own terminal, with its own copy and branch of the project, so it can’t overwrite anyone else’s work. The copy starts from your last commit.',
      h('label', { class: 'workspace-field' }, 'Name (optional)', name), 'Which AI?']
      : 'Install Claude Code, Codex or Antigravity first. Ordinary terminals work without them.',
    actions: [{ label: 'Cancel', kind: 'btn', value: null }, ...choices.map((t) => ({
      label: providerName(t), kind: 'primary-sm', busyLabel: 'Opening…', run: () => window.buddy.openAgent(projectId, name.value, t),
    }))],
  });
  if (choices.length) name.focus();
  const res = await opened;
  if (res?.termId != null) goToTab(res.termId);
}
// Back to the agent that worked in this copy, or a plain terminal there if nobody did.
// A copy a crash cut off, or whose folder is gone. Review says what happened and offers a way on.
const brokenCopy = (p, w) => w.step ? { creating: 'Not fully made', merging: 'Merge not finished', removing: 'Not fully removed' }[w.step.at] : copiesNow.get(p.id)?.copies[w.id]?.missing ? 'Folder missing' : null;
async function reopenCopy(p, w, button) {
  if (brokenCopy(p, w)) return workspaceView.review(p, w, button);
  if (!copiesNow.get(p.id)?.copies[w.id]?.tool) return newTerminalFor(p.id, w);
  const res = await window.buddy.reopenAgent(p.id, w.id);
  if (!res.ok) return cannot('Couldn’t reopen “' + w.name + '”', res.error);
  goToTab(res.termId);
}
// Puts the request in the agent's terminal. You read it and press Enter.
async function askToSolve(projectId, copyId) {
  const res = await window.buddy.askToSolve(projectId, copyId);
  if (!res.ok) return cannot('Couldn’t ask yet', res.error);
  goToTab(res.termId);
}
async function openLead(projectId) {
  const now = crewOf(projectId).find((m) => m.kind === 'orchestrator');
  if (now) return goToTab(now.term);
  const [{ past, choices }, listed] = await Promise.all([installedTools(projectId), window.buddy.leadChats(projectId).catch(() => null)]);
  const chats = (listed?.chats ?? []).filter((c) => choices.includes(c.tool));
  let finish;
  const goOn = past && choices.includes(past);
  const tool = await showModal({
    icon: '✦', color: '#7c9cff', title: 'Start the orchestrator',
    onReady: (f) => { finish = f; },
    body: choices.length
      ? [goOn ? 'Go back to your last conversation, or start a new one with any of them.'
        : 'It opens in its own terminal. Tell it what you want to do. If it needs help it can open agents, and it asks you first.',
        chats.length > 0 && h('button', { class: 'link', onclick: () => finish('chat') }, 'Use a chat you already have…')]
      : 'Install Claude Code, Codex or Antigravity first. Ordinary terminals work without them.',
    actions: [{ label: 'Cancel', kind: 'btn', value: null }, ...choices.map((t) => ({ label: goOn ? 'New ' + providerName(t) : providerName(t), kind: goOn ? 'btn' : 'primary-sm', value: t })),
      ...(goOn ? [{ label: 'Continue in ' + providerName(past), kind: 'primary-sm', value: 'continue' }] : [])],
  });
  if (!tool) return;
  if (tool === 'chat') return pickChat(projectId, chats);
  const res = await window.buddy.openLead(projectId, tool === 'continue' ? null : tool);
  if (!res.ok) cannot('Couldn’t start the orchestrator', res.error);
}
// The project's main chat may exist already. It keeps everything it knows.
async function pickChat(projectId, chats) {
  const key = await showChats(h, chats);
  if (key) makeLead(projectId, key);
}
async function makeLead(projectId, key) {
  const about = await window.buddy.aboutChat(projectId, key);
  if (!about.ok) return cannot('This chat can’t be the orchestrator right now', about.error);
  const { chat, own, replaces } = about;
  const res = await showModal({
    icon: '✦', color: '#7c9cff', title: 'Make “' + chat.name + '” the orchestrator?',
    body: [(chat.open ? 'BuildSpace closes this chat and opens' : 'BuildSpace opens') + ' the same conversation again as the project’s orchestrator. It remembers everything, and its files stay as they are. Reading its new role takes one AI reply.',
      !chat.open && chat.tool !== 'claude-code' && 'If it’s still open in a window outside BuildSpace, close it there first.',
      own?.ahead > 0 && 'It works on its own branch, ' + own.branch + '. ' + own.ahead + (own.ahead === 1 ? ' commit there isn’t' : ' commits there aren’t') + ' in ' + own.base + ' yet. New agents start from ' + own.base + ', so they won’t have that work until it’s merged.',
      own?.unsaved > 0 && (own.unsaved === 1 ? 'One changed file there isn’t' : own.unsaved + ' changed files there aren’t') + ' committed. ' + (own.unsaved === 1 ? 'It stays' : 'They stay') + ' where ' + (own.unsaved === 1 ? 'it is.' : 'they are.'),
      replaces && 'The orchestrator you have open now is closed. Its conversation is kept.'],
    actions: [{ label: 'Cancel', kind: 'btn', value: null },
      { label: 'Make orchestrator', kind: 'primary-sm', busyLabel: 'Opening…', run: () => window.buddy.useChat(projectId, key) }],
  });
  if (res?.termId != null) goToTab(res.termId);
}
// One click back to the last conversation. If its AI is gone, it asks which one to use instead.
async function continueLead(projectId) {
  const { past, choices } = await installedTools(projectId);
  if (!past || !choices.includes(past)) return openLead(projectId);
  const res = await window.buddy.openLead(projectId, null);
  if (!res.ok) return cannot('Couldn’t continue the orchestrator', res.error);
  if (res.existing) goToTab(res.termId);
}
$('lead-open').onclick = () => currentProject() && openLead(currentProject().id);
// Clicking someone in the galaxy goes to their terminal. Without one, it shows their details.
function visit(s) {
  if (!s) return select(null);
  if (s.closedLead) return continueLead(currentProject().id);
  if (s.term != null) return goToTab(s.term);
  return openSessionTab(s) ? openAgent(s) : select(s.key);
}

// ---------- navigation ----------
// Leaving a project drops its open files, so unsaved edits are asked about first.
function leavingWithUnsaved(next) {
  if (!filesView.hasUnsaved()) return false;
  filesView.confirmLeave().then((ok) => ok && next());
  return true;
}
function openProject(id) {
  if (view.projectId !== id && leavingWithUnsaved(() => openProject(id))) return;
  view = { mode: 'project', projectId: id };
  window.buddy.setLastProject(id);
  selectedKey = null;
  graph.setSelected(null);
  render();
}
function goHome() {
  if (view.mode !== 'home' && leavingWithUnsaved(goHome)) return;
  if (sheetOpen) hideSheet(); // the overview shows the galaxy, not a terminal (tabs keep running)
  view = { mode: 'home', projectId: null };
  window.buddy.setLastProject(null);
  selectedKey = null;
  graph.setSelected(null);
  render();
}
// The project's name at the top: put away whatever covers its galaxy and show all of it.
// Terminals keep running, and open files and unsaved edits stay as they are.
function showGalaxy() {
  if (sheetOpen) hideSheet();
  filesView.hide();
  select(null);
  graph.resetCamera();
}
$('crumb-project').onclick = showGalaxy;
function select(key) {
  const target = key && findSession(key);
  if (target && target.p.id !== view.projectId) {
    if (leavingWithUnsaved(() => select(key))) return;
    openProject(target.p.id);
  }
  selectedKey = key;
  graph.setSelected(key);
  render();
}

const currentProject = () => snapshot.projects.find((p) => p.id === view.projectId) ?? null;
function findSession(key) {
  for (const p of snapshot.projects) for (const s of p.sessions) if (s.key === key) return { s, p };
  return null;
}

// ---------- rendering ----------
function render() {
  if (view.mode === 'project' && !currentProject()) view = { mode: 'home', projectId: null };
  const project = currentProject();

  const vis = visibleProjects(snapshot.projects, showFinished);
  const vproject = vis.find((p) => p.id === view.projectId) ?? null;
  const pastLead = closedLeadOf(project?.id);
  const team = teamOf(project?.id);
  const scene = crewGalaxy(vproject, crewOf(vproject?.id), pastLead, team, signals);
  graph.setView(view.mode === 'home' ? { mode: 'home', projects: vis } : { mode: 'project', project: scene });

  // project name label (top left), only inside a project
  $('crumbs').hidden = !project;
  $('crumb-project').textContent = project?.name ?? '';
  $('lead-open').textContent = crewOf(project?.id).some((m) => m.kind === 'orchestrator') ? 'Orchestrator' : pastLead ? 'Reopen orchestrator' : 'Start orchestrator';

  $('team-mode').hidden = !team;
  $('team-mode').textContent = (team?.asks.length ? 'Needs your OK' : modeLabel(team)) + ' ▾';
  $('team-mode').classList.toggle('needs', !!team && (team.asks.length > 0 || !!team.hold));

  renderSidebar(project, vis);
  renderNotices();
  renderEmpty(project, vproject);
  if (scene?.sun) $('empty').hidden = true;
  renderPanel();
  renderTabs();
  $('new-term').hidden = !project;
  $('new-agent').hidden = !project;
  $('files-btn').hidden = !project;
  filesView.setProject(project?.id ?? null);
}

// ---------- New terminal: a plain shell (PowerShell, or your Mac's shell) in the project folder ----------
// You type claude, codex, or anything else yourself. It lives only as long as its tab (or the app).
let opening = false;
const shellCounter = new Map(); // project id -> how many terminals it has had (for "Terminal 3")
const workspaceView = createWorkspaceView({ h, askToSolve });
async function newTerminalFor(projectId, workspace = null) {
  if (opening) return; // a double-click opens one, not two
  if (currentProject()?.id !== projectId) openProject(projectId);
  if (selectedKey) select(null);
  opening = true;
  $('new-term').disabled = true;
  try {
    const res = await window.buddy.openShell(projectId, workspace?.id);
    if (!res.ok) {
      showModal({ icon: '!', color: '#fbbf24', title: 'Couldn’t open a terminal', body: res.error, actions: [{ label: 'OK', kind: 'btn' }] });
      return;
    }
    const n = (shellCounter.get(projectId) ?? 0) + 1;
    shellCounter.set(projectId, n);
    openTab({ kind: 'shell', name: workspace ? workspace.name + ' · ' + n : `Terminal ${n}`, projectId, workspace }, res.termId, {
      onExit: () => removeTab(res.termId), // you typed `exit`: the tab goes away
    });
  } finally {
    opening = false;
    $('new-term').disabled = false;
  }
}

// ---------- Terminal tabs ----------
function openTab(info, termId, { onExit, background = false } = {}) {
  let t = tabs.find((x) => x.id === termId);
  if (!t) {
    t = { ...info, id: termId, ended: false };
    tabs.push(t);
  }
  termView.open(termId, {
    background,
    onExit: (code, meta) => {
      t.ended = true;
      if (meta?.closedByApp) removeTab(termId); // stopped, finished or popped out from elsewhere
      onExit?.(code, meta);
      renderTabs();
    },
  });
  if (!background) {
    activateTab(termId);
    showSheet();
  }
  render(); // plain terminals are listed in the sidebar too
}
function activateTab(id) {
  if (!tabs.some((t) => t.id === id)) return;
  activeTab = id;
  termView.show(id);
  renderTabs();
  document.querySelector('#term-tabs .term-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  followTab();
}
// The sidebar follows the terminal on screen: switching to a tab from another project opens
// that project too (asking first if this one has unsaved edits in Files).
function followTab() {
  const pid = activeTabInfo()?.projectId;
  if (pid != null && pid !== view.projectId && snapshot.projects.some((p) => p.id === pid)) openProject(pid);
}
function showSheet() {
  if (!tabs.length) return;
  sheetOpen = true;
  filesView.hide();
  if (selectedKey) select(null);
  followTab();
  $('term-sheet').classList.add('open');
  renderTabs();
  requestAnimationFrame(() => {
    termView.refit();
    termView.focus();
  });
}
function hideSheet() {
  sheetOpen = false;
  $('term-sheet').classList.remove('open');
  renderTabs();
}
async function closeTab(id) {
  const t = tabs.find((x) => x.id === id);
  if (!t) return;
  const shown = tabSession(t), member = memberOf(t);
  // A chat in the background goes on without its tab, so say which of the two is meant.
  if (t.kind === 'session' && !t.ended && shown?.capabilities.close) return closeChat(shown, t);
  if ((t.kind === 'shell' || isResumedTab(t)) && !t.ended) {
    const hosted = inShell[t.id];
    const ok = await showModal({
      icon: '✕',
      color: '#f87171',
      title: `Close “${tabSession(t)?.name ?? t.name}”?`,
      body: closeWarning({
        resumed: isResumedTab(t),
        resumedTool: isResumedTab(t) ? t.kind : null,
        codex: hosted?.tool === 'codex',
        antigravity: hosted?.tool === 'antigravity',
        background: hosted?.background,
      }),
      actions: [
        { label: 'Cancel', kind: 'btn', value: null },
        ...(sheetOpen && activeTab === id ? [{ label: 'Hide instead', kind: 'btn', value: 'hide' }] : []),
        { label: 'Close tab', kind: 'danger', value: 'close' },
      ],
    });
    if (ok === 'hide') return hideSheet();
    if (ok !== 'close') return;
  }
  removeTab(id);
  await window.buddy.closeTerminal(id);
  // Codex and Antigravity would stay in the list for hours. A team's agent keeps its own row.
  if (shown && !shown.shortId && !member && (isResumedTab(t) || shown.tool !== 'claude-code')) await window.buddy.closeChat(shown.key);
}
// Close a chat: end it if it still runs, and take it off the list. `tab`: its ✕ was clicked.
async function closeChat(s, tab = openSessionTab(s)) {
  const done = await showModal({
    icon: '✕', color: '#f87171', title: `Close “${s.name}”?`, body: closeChatLines(s),
    actions: [
      { label: 'Cancel', kind: 'btn', value: null },
      tab && s.alive && { label: 'Only close the tab', kind: 'btn', value: 'tab' },
      { label: 'Close chat', kind: 'danger', busyLabel: 'Closing…', run: () => window.buddy.closeChat(s.key) },
    ].filter(Boolean),
  });
  if (!done) return;
  if (tab && tabs.some((t) => t.id === tab.id)) {
    removeTab(tab.id);
    await window.buddy.closeTerminal(tab.id);
  }
  if (done !== 'tab' && selectedKey === s.key) select(null);
}
function removeTab(id) {
  termView.close(id);
  tabs = tabs.filter((t) => t.id !== id);
  if (activeTab === id) {
    activeTab = tabs.at(-1)?.id ?? null;
    if (activeTab != null) termView.show(activeTab);
  }
  if (!tabs.length) hideSheet();
  else if (sheetOpen) followTab(); // the tab now showing may belong to another project
  render();
}
// Tabs grouped by project, in the sidebar's project order (tabs keep their own order inside a set).
// Tabs whose project is gone from the list come last.
function tabGroups() {
  const groups = snapshot.projects
    .map((p) => ({ project: p, tabs: tabs.filter((t) => t.projectId === p.id) }))
    .filter((g) => g.tabs.length);
  const rest = tabs.filter((t) => !snapshot.projects.some((p) => p.id === t.projectId));
  if (rest.length) groups.push({ project: null, tabs: rest });
  return groups;
}
const tabsInOrder = () => tabGroups().flatMap((g) => g.tabs);
const activeTabInfo = () => tabs.find((t) => t.id === activeTab) ?? null;
function tabSession(t) {
  if (t?.kind === 'shell') return hostedSession(t);
  if (isResumedTab(t)) return findSession(t.key)?.s ?? null;
  if (t?.kind !== 'session') return null;
  for (const p of snapshot.projects) for (const s of p.sessions) if (s.shortId === t.shortId) return s;
  return null;
}
function renderTabs() {
  // Switch buttons between the two sheets: Files needs an open project, Terminals needs a tab.
  $('term-files').hidden = !currentProject();
  $('files-terms').hidden = !tabs.length;
  const tabEl = (t) => {
    const s = tabSession(t);
    const state = t.ended ? 'stopped' : s?.appState ?? (t.kind === 'shell' ? 'shell' : t.kind === 'trust' ? 'needs-you' : 'unknown');
    return h('div', {
      class: `term-tab${t.id === activeTab ? ' active' : ''}${t.ended ? ' ended' : ''}`,
      title: t.ended ? 'This view has closed' : s ? s.name + ' · ' + sessionLine(s) : t.name,
      onclick: () => activateTab(t.id),
    },
      mini(state),
      s && h('span', { class: 'tt-provider' }, providerName(s.tool)),
      h('span', { class: 'tt-name' }, s?.name ?? t.name),
      h('button', {
        class: 'tt-close',
        title: t.kind === 'trust' ? 'Cancel' : t.kind === 'shell' ? 'Close this terminal (asks first)'
          : t.kind === 'antigravity' ? 'Close this Antigravity view'
          : t.kind === 'codex' ? 'Close this Codex view' : 'Close this chat or only its tab (asks first)',
        'aria-label': `Close tab ${s?.name ?? t.name}`,
        onclick: (e) => {
          e.stopPropagation();
          closeTab(t.id);
        },
      }, '✕'));
  };
  // One set of tabs per project: a small project name above, a line between sets.
  setChildren($('term-tabs'), tabGroups().map((g) =>
    h('div', { class: 'tab-group', role: 'group', 'aria-label': g.project?.name ?? 'Other', style: g.project?.color ? { '--card-color': g.project.color } : null },
      h('div', { class: 'tab-group-name', title: g.project?.path ?? null },
        h('span', { class: 'tab-group-dot' }), g.project?.name ?? 'Other'),
      h('div', { class: 'tab-group-tabs' }, g.tabs.map(tabEl)))));
  const t = activeTabInfo();
  const s = tabSession(t);
  $('term-sub').textContent = !t ? '' : t.kind === 'trust' ? 'Just choose “Yes, I trust this folder”. Your agent starts by itself after'
    : t.ended ? 'This view has closed. Close the tab or reopen the session.'
    : s ? [sessionLine(s), s.worktree ? 'Worktree ' + s.worktree : t.kind === 'shell' ? t.name : s.kind === 'background' ? 'Background session' : 'Resumed session'].join(' · ')
    : t.workspace ? 'Workspace · ' + t.workspace.name + ' · ' + t.workspace.root
    : t.kind === 'shell' ? [IS_MAC ? 'Terminal' : 'PowerShell', snapshot.projects.find((p) => p.id === t.projectId)?.path].join(' · ')
    : 'Waiting for session details…';
  // Two AIs in one folder can overwrite each other. The orchestrator belongs there, so the other one is told.
  const mine = t?.kind === 'shell' && !t.ended && !t.workspace && memberOf(t)?.kind !== 'orchestrator' && inShell[t.id];
  const other = mine && snapshot.projects.find((p) => p.id === t.projectId)?.sessions.find((o) => o.alive && !o.worktree && o.key !== mine.key);
  $('term-shared').hidden = !other;
  if (other) $('term-shared-text').textContent = '⚠ ' + other.name + ' works in this folder too. They can overwrite each other’s changes.';
  // Who directs this agent. Watching it changes nothing.
  const member = t?.kind === 'shell' && !t.ended && memberOf(t), team = member && teamOf(t.projectId);
  const held = !!team && team.held.includes(member.workspace);
  $('term-control').hidden = !team || !member.workspace || (!held && !crewOf(t.projectId).some((m) => m.kind === 'orchestrator') && !taskOf(team, member));
  $('term-control').textContent = held ? 'Return to orchestrator' : 'Take control';
  $('term-control').title = held ? 'The orchestrator hears what changed and can give it work again' : 'Only you direct this agent until you give it back. It keeps running.';
  const ask = team && member.kind === 'orchestrator' && team.asks[0];
  $('term-ask').hidden = !ask;
  if (ask) $('term-ask-text').textContent = askText(ask).line + '. Nothing starts until you answer.';
  $('term-popout').hidden = t?.kind !== 'session' || t.ended || !s?.capabilities.attach;
  $('term-bg').hidden = !(t?.kind === 'shell' && !t.ended && inShell[t.id]?.background && !memberOf(t)); // it would leave the team
  $('term-reopen').hidden = !(t?.ended && s && reopens(s));
  $('term-end').hidden = t?.kind !== 'session' || t.ended || !s?.capabilities.stop;
  $('term-chip').hidden = sheetOpen || !tabs.length;
  $('term-chip-count').textContent = String(tabs.length);
  reportViewing();
  markCurrentAgent();
}
// The claude running in this plain terminal becomes a background agent (same conversation),
// so it keeps going after you close BuildSpace. Its tab takes the terminal's place, and the
// terminal (by then an empty prompt) closes, so it reads as one tab carrying on.
async function moveToBackground(t, expectedKey) {
  const c = t && inShell[t.id];
  if (!c?.background || c.key !== expectedKey) return;
  const busy = c.activity === 'busy';
  const res = await showModal({
    icon: '↧',
    color: '#7c9cff',
    title: 'Keep it running after you close BuildSpace?',
    body: [
      'Right now this Claude Code session ends when you close its tab or BuildSpace. This restarts it with the same conversation as a background agent, which keeps going after you close BuildSpace. It carries on in this same tab, and still asks before changing anything. The terminal underneath closes, so anything else you left running in it stops.',
      busy ? ' It’s in the middle of something right now: that step is interrupted, so tell it to carry on afterwards.' : '',
    ].join(''),
    actions: [
      { label: 'Cancel', kind: 'btn', value: null },
      { label: 'Keep it running', kind: 'primary-sm', busyLabel: 'Switching…', run: () => window.buddy.moveToBackground(t.id, c.key) },
    ],
  });
  if (!res?.ok) return;
  delete inShell[t.id];
  const at = tabs.findIndex((x) => x.id === t.id);
  openTab({ kind: 'session', shortId: res.shortId, name: res.name, projectId: t.projectId }, res.termId);
  // Swap: the agent's tab goes where the terminal was, and the terminal goes away (no confirm
  // card: the card above already said so, and the claude in it has ended).
  if (at >= 0 && tabs.some((x) => x.id === t.id)) {
    termView.close(t.id);
    const agentTab = tabs.find((x) => x.id === res.termId);
    tabs = tabs.filter((x) => x.id !== t.id && x.id !== res.termId);
    if (agentTab) tabs.splice(Math.min(at, tabs.length), 0, agentTab);
    render();
  }
}
async function popOutActive() {
  const s = tabSession(activeTabInfo());
  if (!s) return;
  await window.buddy.popOut(s.key); // main closes this tab; the exit event removes it here
}
const openingSessions = new Set();
async function openTerminalFor(key, history = null) {
  if (openingSessions.has(key)) return;
  openingSessions.add(key);
  try {
    await openSessionView(key, history);
  } finally {
    openingSessions.delete(key);
  }
}

async function openSessionView(key, history) {
  const found = findSession(key) ?? (history && {
    s: { ...history, capabilities: { resume: true } }, p: { id: history.projectId },
  });
  if (!found) return;
  const res = history ? await window.buddy.resumeHistory(key, history.projectId) : await window.buddy.openTerminal(key);
  if (!res.ok) {
    const stuck = res.gone && found.s.capabilities.close;
    await showModal({
      icon: '!', color: '#fbbf24', title: 'Couldn’t open its terminal', body: stuck ? [res.error, 'You can take the chat off the list. The conversation is kept in Session history.'] : res.error,
      actions: [stuck && { label: 'Take it off the list', kind: 'btn', busyLabel: 'Closing…', run: () => window.buddy.closeChat(key) }, { label: 'OK', kind: 'btn', value: null }].filter(Boolean),
    });
    return;
  }
  if (tabs.some((t) => t.id === res.termId)) {
    activateTab(res.termId);
    showSheet();
  } else if (found.s.capabilities.resume) {
    openTab({ kind: found.s.tool === 'antigravity' ? 'antigravity' : 'codex', key: found.s.key, name: found.s.name, projectId: found.p.id }, res.termId);
  } else {
    openTab({ kind: 'session', shortId: found.s.shortId, name: found.s.name, projectId: found.p.id }, res.termId);
  }
}

// ---------- Keyboard shortcuts (see shortcuts.js) ----------
function isAppShortcut(e) {
  return matchShortcut(e) != null;
}
function runShortcut(a) {
  if (a === 'new-terminal') {
    if (!currentProject()) {
      if (snapshot.projects.length !== 1) return;
      openProject(snapshot.projects[0].id);
    }
    newTerminalFor(currentProject().id);
  } else if (a === 'home') {
    hideSheet();
    goHome();
  } else if (a === 'toggle-files') {
    if (currentProject()) filesView.toggle(currentProject().id);
  } else if (a === 'toggle-terminals') {
    sheetOpen ? hideSheet() : showSheet();
  } else if (a === 'next-tab' || a === 'prev-tab') {
    if (!tabs.length) return;
    const order = tabsInOrder(); // the order they show in, set by set
    const i = order.findIndex((t) => t.id === activeTab);
    const next = order[(i + (a === 'next-tab' ? 1 : -1) + order.length) % order.length];
    activateTab(next.id);
    showSheet();
  } else if (a?.project) {
    const p = snapshot.projects[a.project - 1];
    if (p) {
      hideSheet();
      openProject(p.id);
    }
  }
}
function showShortcuts() {
  const ul = h('ul', { class: 'files shortcuts' },
    SHORTCUTS.map((sc) => h('li', {}, h('span', { class: 'tag kbd' }, sc.keys), h('span', {}, sc.what))));
  showModal({ icon: '⌨', color: '#7c9cff', title: 'Keyboard shortcuts', body: [ul], actions: [{ label: 'Got it', kind: 'btn' }] });
}

// ---------- Sidebar agent rows: click = its terminal, ✎ = rename, ⓘ = details ----------
let renaming = null; // session key whose name is being edited in the sidebar

// Clicking an agent jumps to its terminal, like the tabs above the terminal. A Codex or Antigravity
// session whose terminal was closed opens again in a new tab (`codex resume` / `agy --resume`). Agents
// without one (started in their own window) and stopped ones (attaching would wake them up) show details instead.
const reopens = (s) => s.capabilities.resume || s.capabilities.attach;
function openAgent(s) {
  const tab = openSessionTab(s);
  if (tab) {
    activateTab(tab.id);
    showSheet();
  } else if (reopens(s)) {
    return openTerminalFor(s.key);
  } else {
    hideSheet();
    select(s.key);
  }
}
function openSessionTab(s) {
  return hostTab(s) ?? tabs.find(t => !t.ended && t.kind !== 'shell' && tabSession(t)?.key === s.key);
}

function sessionMenu(e, s) {
  e.preventDefault();
  e.stopPropagation();
  document.querySelector('.session-menu')?.remove();
  const item = (label, action) => h('button', {
    role: 'menuitem',
    onclick: () => {
      menu.hidePopover();
      const current = findSession(s.key)?.s;
      if (current) action(current);
    },
  }, label);
  const open = openSessionTab(s);
  const menu = h('div', { class: 'session-menu', popover: 'auto', role: 'menu', 'aria-label': s.name },
    h('div', { class: 'menu-caption' }, sessionLine(s)),
    (open || reopens(s)) && item(terminalAction(s, open), openAgent),
    item('Show details', current => { hideSheet(); select(current.key); }),
    open?.kind === 'shell' && s.capabilities.background && !memberOf(open) &&
      item('Keep running after I close', current => moveToBackground(open, current.key)),
    !s.capabilities.stop && stopMode(s, open || reopens(s)) && item('Stop in terminal…', requestStop),
    !s.workspaceId && !memberOf(open ?? {}) && item('Make orchestrator…', current => makeLead(findSession(current.key).p.id, current.key)),
    ...teamItems(open, item),
    item('Rename session', current => { renaming = current.key; render(); }),
    s.capabilities.review && item(s.reviewed ? 'Mark unreviewed' : 'Mark reviewed',
      current => window.buddy.setReviewed(current.key, !s.reviewed, s.completion)),
    open?.kind === 'shell' ? item('Close terminal…', () => closeTab(open.id)) : s.capabilities.close && item('Close chat…', current => closeChat(current)));
  document.body.append(menu);
  menu.addEventListener('toggle', () => { if (!menu.matches(':popover-open')) menu.remove(); });
  menu.showPopover();
  const bounds = e.currentTarget.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(e.clientX || bounds.left, innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(e.clientY || bounds.bottom, innerHeight - menu.offsetHeight - 8)) + 'px';
  const buttons = [...menu.querySelectorAll('button')];
  buttons[0].focus();
  menu.onkeydown = event => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const i = buttons.indexOf(document.activeElement);
    buttons[(i + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus();
  };
}

// An agent's own entries: who directs it, and the task it is on.
function teamItems(tab, item) {
  const m = tab?.kind === 'shell' && memberOf(tab), team = m && teamOf(tab.projectId);
  if (!team || !m.workspace) return [];
  const held = team.held.includes(m.workspace), task = taskOf(team, m);
  return [item(held ? 'Return to orchestrator' : 'Take control', () => teamMenu.control(tab.projectId, m, !held)),
    task && item('Cancel its task…', () => teamMenu.cancelTask(tab.projectId, task))];
}

const tabShortId = () => (sheetOpen ? activeTabInfo()?.shortId ?? null : null);
const tabKey = () => (sheetOpen ? activeTabInfo()?.key ?? null : null);

function agentRow(s, host = null) {
  const editing = renaming === s.key;
  const line = host && memberLine(teamOf(host.projectId), memberOf(host), s);
  const tab = host ?? openSessionTab(s);
  const onScreen = sheetOpen && tab?.id === activeTab;
  const goesToTerminal = tab || reopens(s);
  return h('div', {
    class: `agent-row${host ? ' shell-row depth-' + crewDepth(host) : ''}${s.key === selectedKey ? ' selected' : ''}${onScreen ? ' current' : ''}`,
    oncontextmenu: editing ? null : (e) => sessionMenu(e, s),
    'data-tab': host?.id,
    'data-short': s.shortId ?? '',
    'data-key': s.key,
    role: 'button',
    tabindex: editing ? null : '0',
    title: [s.name, sessionLine(s), host?.name, !tab && s.activeAt && timeAgo(s.activeAt),
      tab ? 'Go to terminal' : s.capabilities.resume ? 'Resume in a new tab' : goesToTerminal ? 'Open terminal' : 'Show details'].filter(Boolean).join(' · '),
    onclick: (e) => {
      e.stopPropagation();
      if (!editing) openAgent(s);
    },
    onkeydown: (e) => {
      if (e.key === 'Enter' && e.target === e.currentTarget) openAgent(s);
    },
  },
    mini(line?.you ? 'needs-you' : s.appState),
    editing
      ? renameInput({
          name: s.name,
          placeholder: s.ownName ?? 'Name',
          hint: s.ownName && s.ownName !== s.name ? `Clear it to go back to “${s.ownName}”` : 'Enter to save, Esc to cancel',
          save: (value) => window.buddy.renameSession(s.key, value),
        })
      : h('span', { class: 'agent-name' }, s.name,
          canMerge(s) && h('span', { class: 'merge-chip', title: 'Ready to review and merge, or clean up' },
            mergeChipText(s))),
    !editing && h('span', { class: 'agent-tools' },
      h('button', {
        class: 'agent-tool',
        title: 'Rename',
        'aria-label': `Rename ${s.name}`,
        onclick: (e) => {
          e.stopPropagation();
          renaming = s.key;
          render();
        },
      }, '✎'),
      h('button', {
        class: 'agent-tool',
        title: 'Details',
        'aria-label': `Details for ${s.name}`,
        onclick: (e) => {
          e.stopPropagation();
          hideSheet();
          select(s.key);
        },
      }, 'ⓘ'),
      host ? closeShellButton(host, s.name) : s.capabilities.close && h('button', {
        class: 'agent-tool',
        title: 'Close this chat (asks first)',
        'aria-label': 'Close ' + s.name,
        onclick: (e) => {
          e.stopPropagation();
          closeChat(s);
        },
      }, '✕')),
    h('span', { class: 'agent-sum' }, [host && crewKind[memberOf(host)?.kind], line?.text || sessionLine(s)].filter(Boolean).join(' · ')),
    host && askLine(host),
    host && whereLine(host));
}

// What the orchestrator wants the user to decide, right under it.
function askLine(t) {
  const m = memberOf(t), ask = teamOf(t.projectId)?.asks[0];
  return m?.kind === 'orchestrator' && ask && h('span', { class: 'copy-line clash' }, h('span', { class: 'copy-text' }, 'Nothing starts until you answer'),
    h('button', { class: 'copy-btn', onclick: (e) => {
      e.stopPropagation();
      teamMenu.review(t.projectId, ask.id);
    } }, 'See it'));
}

function closeShellButton(t, name) {
  return h('button', {
    class: 'agent-tool',
    title: 'Close this terminal (asks first)',
    'aria-label': 'Close ' + name,
    onclick: (e) => {
      e.stopPropagation();
      closeTab(t.id);
    },
  }, '✕');
}

// A plain terminal you opened in this project: click to switch to it, ✎ to rename, ✕ to close.
// When Claude Code, Codex or Antigravity runs inside it, that session is shown here (its dot, title and status)
// instead of on a row of its own, since they are the same thing.
const hostedSession = (t) => {
  const key = inShell[t.id]?.key;
  return key ? findSession(key)?.s ?? null : null;
};
function shellRow(t) {
  const key = `tab:${t.id}`;
  const editing = renaming === key;
  const s = hostedSession(t);
  if (s && !editing) return agentRow(s, t);
  return h('div', {
    class: 'agent-row shell-row depth-' + crewDepth(t),
    'data-tab': String(t.id),
    role: 'button',
    tabindex: editing ? null : '0',
    title: 'Switch to this terminal',
    onclick: (e) => {
      e.stopPropagation();
      if (editing) return;
      activateTab(t.id);
      showSheet();
    },
    onkeydown: (e) => {
      if (e.key === 'Enter' && e.target === e.currentTarget) {
        activateTab(t.id);
        showSheet();
      }
    },
  },
    mini(memberOf(t)?.ended ? 'stopped' : memberOf(t)?.waiting ? 'needs-you' : 'shell'),
    editing
      ? renameInput({
          name: t.name,
          placeholder: 'Terminal',
          hint: 'Enter to save, Esc to cancel',
          save: (value) => {
            const clean = value.replace(/\s+/g, ' ').trim().slice(0, 60);
            if (clean) t.name = clean;
          },
        })
      : h('span', { class: 'agent-name' }, t.name),
    !editing && h('span', { class: 'agent-tools' },
      h('button', {
        class: 'agent-tool',
        title: 'Rename',
        'aria-label': `Rename ${t.name}`,
        onclick: (e) => {
          e.stopPropagation();
          renaming = key;
          render();
        },
      }, '✎'),
      closeShellButton(t, t.name)),
    h('span', { class: 'agent-sum' }, memberOf(t) ? crewKind[memberOf(t).kind] + ' · ' + (memberOf(t).ended ? providerName(memberOf(t).tool) + ' closed' : memberOf(t).waiting ? 'Check its terminal' : providerName(memberOf(t).tool)) : inShell[t.id] ? providerName(inShell[t.id].tool) + ' · Status unknown' : 'Terminal'),
    whereLine(t));
}

// The inline name box used by agent and terminal rows. Enter or clicking away saves, Esc cancels.
function renameInput({ name, placeholder, hint, save }) {
  let done = false;
  const finish = async (keep) => {
    if (done) return;
    done = true;
    const value = input.value;
    renaming = null;
    if (keep && value.trim() !== name) await save(value);
    render();
  };
  const input = h('input', {
    class: 'agent-rename',
    maxlength: '60',
    'aria-label': `New name for ${name}`,
    placeholder,
    title: hint,
    onclick: (e) => e.stopPropagation(),
    onkeydown: (e) => {
      e.stopPropagation(); // keep Esc/Enter away from the app's own shortcuts
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    },
    onblur: () => input.isConnected && finish(true),
  });
  input.value = name;
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
  return input;
}

// Marks the row whose terminal is showing, without rebuilding the sidebar.
function markCurrentAgent() {
  const sid = tabShortId();
  const key = tabKey();
  const tid = sheetOpen && activeTab != null ? String(activeTab) : null;
  for (const row of document.querySelectorAll('.agent-row')) {
    const on = row.dataset.tab ? row.dataset.tab === tid : (Boolean(sid) && row.dataset.short === sid) || (Boolean(key) && row.dataset.key === key);
    row.classList.toggle('current', on);
  }
}

// The team first, in order, then your own terminals.
const shellsOf = (projectId) => {
  const order = crewOrder(crewOf(projectId)).map((m) => m.term);
  const place = (t) => (order.includes(t.id) ? order.indexOf(t.id) : order.length);
  return tabs.filter((t) => t.kind === 'shell' && t.projectId === projectId).sort((a, b) => place(a) - place(b));
};
const crewDepth = (t) => crewOrder(crewOf(t.projectId)).find((m) => m.term === t.id)?.depth ?? 0;

// The line under a name that says where it works, how much changed and whether that would clash.
function copyLine(p, id) {
  const w = p.workspaces?.find((x) => x.id === id);
  if (!w) return null;
  const now = copiesNow.get(p.id), c = now?.copies[id], broken = brokenCopy(p, w);
  const clash = c?.clashes.find((x) => x.with === null) ?? c?.clashes[0];
  const other = clash && (clash.with === null ? now.base : p.workspaces.find((x) => x.id === clash.with)?.name ?? 'another copy');
  const stop = (fn) => (e) => {
    e.stopPropagation();
    fn(e.currentTarget);
  };
  const bulk = c?.aside ?? [], more = bulk.reduce((n, a) => n + a.count, 0).toLocaleString();
  return h('span', { class: 'copy-line' + (clash || broken ? ' clash' : '') },
    h('span', { class: 'copy-text', title: clash ? 'The same lines were changed in ' + clash.files.join(', ')
      : bulk.length ? 'New files that Git isn’t told to ignore: ' + bulk.map((a) => (a.path || 'other folders') + ' (' + a.count.toLocaleString() + ')').join(', ') : w.branch + ' · ' + w.root },
      broken ? broken
        : clash ? 'Clashes with ' + other
        : bulk.length ? (c.files ? c.files + (c.files === 1 ? ' file, ' : ' files, ') : '') + more + ' more not ignored'
        : c?.files ? 'Own branch · ' + c.files + (c.files === 1 ? ' file' : ' files') : c?.files === 0 ? 'Own branch · no changes' : 'Own branch'),
    clash?.with === null && crewOf(p.id).some((m) => m.workspace === id) &&
      h('button', { class: 'copy-btn', title: 'Puts a request in its terminal for you to send', onclick: stop(() => askToSolve(p.id, id)) }, 'Solve'),
    endedButton(p, id),
    h('button', { class: 'copy-btn', title: 'See the changes in ' + w.name + ', then merge them', onclick: stop((b) => workspaceView.review(p, w, b)) }, 'Review'));
}
const mainLine = (p, t) => h('span', { class: 'copy-line' }, h('span', { class: 'copy-text' }, tabSession(t)?.worktree ? 'Own copy' : 'Main folder'), memberOf(t)?.kind === 'orchestrator' && endedButton(p));
const whereLine = (t) => {
  const p = snapshot.projects.find((x) => x.id === t.projectId);
  return !p ? null : t.workspace ? copyLine(p, t.workspace.id) : mainLine(p, t);
};
// Copies whose terminal is closed stay listed, so unmerged work is never out of sight.
const closedCopies = (p) => (p.workspaces ?? []).filter((w) => !tabs.some((t) => t.kind === 'shell' && t.projectId === p.id && t.workspace?.id === w.id));
// Its AI was closed or crashed, but its terminal is still open.
async function continueEnded(p, m) {
  const ok = await showModal({
    icon: '↻', color: '#7c9cff', title: 'Continue “' + m.name + '”?',
    body: providerName(m.tool) + ' isn’t running in this terminal anymore. This closes the terminal and opens it again with the same conversation. Anything else running in it stops.' + (m.workspace ? ' The files in its copy stay as they are.' : ''),
    actions: [{ label: 'Cancel', value: false }, { label: 'Continue', kind: 'primary-sm', value: true }],
  });
  if (!ok) return;
  const res = m.kind === 'orchestrator' ? await window.buddy.openLead(p.id, null) : await window.buddy.reopenAgent(p.id, m.workspace);
  if (!res.ok) return cannot('Couldn’t continue “' + m.name + '”', res.error);
  goToTab(res.termId);
}
const endedButton = (p, id) => {
  const m = crewOf(p.id).find((x) => x.ended && (id ? x.workspace === id : x.kind === 'orchestrator'));
  return m && h('button', { class: 'copy-btn', title: 'Go back to its conversation', onclick: (e) => {
    e.stopPropagation();
    continueEnded(p, m);
  } }, 'Continue');
};
// The orchestrator's row stays while it is closed, like an agent's.
function closedLeadRow(p, past) {
  const go = (e) => {
    e.stopPropagation();
    continueLead(p.id);
  };
  return h('div', {
    class: 'agent-row shell-row closed-row', role: 'button', tabindex: '0', title: 'Go back to this conversation',
    onclick: go,
    onkeydown: (e) => e.key === 'Enter' && e.target === e.currentTarget && go(e),
  },
    mini('stopped'),
    h('span', { class: 'agent-name' }, 'Orchestrator'),
    h('span', { class: 'agent-sum' }, providerName(past.tool) + ' · Closed'),
    h('span', { class: 'copy-line' }, h('span', { class: 'copy-text' }, 'Main folder'),
      h('button', { class: 'copy-btn', title: 'Go back to this conversation', onclick: go }, 'Continue')));
}
function closedRow(p, w) {
  const tool = copiesNow.get(p.id)?.copies[w.id]?.tool;
  const broken = brokenCopy(p, w);
  const go = (e) => reopenCopy(p, w, e.currentTarget.querySelector('.copy-line .copy-btn:last-child'));
  return h('div', {
    class: 'agent-row shell-row closed-row', role: 'button', tabindex: '0',
    title: broken ? 'See what happened to this copy' : tool ? 'Reopen its terminal and carry on' : 'Open a terminal in this copy',
    onclick: (e) => {
      e.stopPropagation();
      go(e);
    },
    onkeydown: (e) => e.key === 'Enter' && e.target === e.currentTarget && go(e),
  },
    mini('stopped'),
    h('span', { class: 'agent-name' }, w.name),
    h('span', { class: 'agent-tools' }, h('button', {
      class: 'agent-tool', title: 'Browse its files', 'aria-label': 'Browse files of ' + w.name,
      onclick: (e) => {
        e.stopPropagation();
        filesView.show(p.id, w.id);
      },
    }, '▦')),
    h('span', { class: 'agent-sum' }, tool ? providerName(tool) + ' · Closed' : 'No terminal open'),
    copyLine(p, w.id));
}

function renderSidebar(project, vis) {
  // Don't rebuild under your fingers while you're typing a new name (live updates resume after).
  const editor = document.querySelector('.agent-rename');
  if (renaming && editor && document.activeElement === editor) return;
  if (renaming && !(renaming.startsWith('tab:') ? tabs.some((t) => `tab:${t.id}` === renaming) : findSession(renaming))) renaming = null;
  $('toggle-finished').textContent = showFinished ? 'Hide finished' : 'Show finished';
  const all = snapshot.projects.flatMap((p) => p.sessions);
  const working = all.filter((s) => s.appState === 'working').length;
  $('overview-line').textContent = snapshot.projects.length
    ? [`${snapshot.projects.length} project${snapshot.projects.length === 1 ? '' : 's'}`, working && `${working} working`, attentionLine(all)]
        .filter(Boolean).join(' · ')
    : 'No projects yet';
  $('nav-overview').classList.toggle('active', !project);

  setChildren($('project-cards'),
    ...vis.map((p) => {
      const active = project?.id === p.id;
      const past = active ? closedLeadOf(p.id) : null;
      const other = active ? p.sessions.filter(s => !hostTab(s) && s.key !== past?.session) : [];
      const here = other.filter(openSessionTab);
      const recent = other.filter(s => !openSessionTab(s));
      return h('div', {
        class: `card${active ? ' active' : ''}`,
        style: { '--card-color': p.color },
        tabindex: '0',
        role: 'button',
        title: p.path,
        onclick: () => (active ? null : openProject(p.id)),
        onkeydown: (e) => e.key === 'Enter' && e.target === e.currentTarget && openProject(p.id),
      },
        h('div', { class: 'card-head' },
          h('span', { class: 'card-dot' }),
          h('span', { class: 'card-name' }, p.name)),
        h('div', { class: `card-line${p.counts['needs-you'] ? ' needs' : ''}` }, p.countLine,
          p.hiddenCount > 0 && h('span', { class: 'hidden-note' }, ` · ${p.hiddenCount} hidden `,
            h('button', {
              class: 'link',
              onclick: (e) => {
                e.stopPropagation();
                showFinished = true;
                render();
              },
            }, 'Show'))),
        !active && p.sessions.length > 0 &&
          h('div', { class: 'card-dots' }, p.sessions.slice(0, 14).map((s) => mini(s.appState, `${s.name} · ${sessionLine(s)}`))),
        active && (past || p.sessions.length > 0 || shellsOf(p.id).length > 0 || closedCopies(p).length > 0) &&
          h('div', { class: 'agents' }, past && closedLeadRow(p, past), shellsOf(p.id).map((t) => shellRow(t)),
            here.map(s => agentRow(s)),
            closedCopies(p).map((w) => closedRow(p, w)),
            recent.length > 0 && h('div', { class: 'other-chats', title: 'Chats found for this project without a matching open tab in BuildSpace' }, 'Other chats in this folder'),
            recent.map(s => agentRow(s))),
        active && h('div', { class: 'new-rows' },
          h('button', {
            class: 'new-row',
            onclick: (e) => {
              e.stopPropagation();
              newAgentFor(p.id);
            },
          }, '＋ New agent'),
          h('button', {
            class: 'new-row small',
            title: 'An ordinary terminal in the main folder',
            onclick: (e) => {
              e.stopPropagation();
              newTerminalFor(p.id);
            },
          }, '＋ Terminal')),
        !active && h('button', {
          class: 'card-add',
          title: `New agent in ${p.name}`,
          'aria-label': `New agent in ${p.name}`,
          onclick: (e) => {
            e.stopPropagation();
            newAgentFor(p.id);
          },
        }, '＋'),
        h('button', {
          class: 'remove',
          title: 'Remove from BuildSpace (the folder is not touched)',
          'aria-label': `Remove ${p.name}`,
          onclick: (e) => {
            e.stopPropagation();
            if (confirm(`Remove “${p.name}” from BuildSpace?\n\nThe folder and its files are not touched.`)) window.buddy.removeProject(p.id).catch(error => showModal({ title: 'Project still open', body: error.message, actions: [{ label: 'OK' }] }));
          },
        }, '✕'));
    }),
  );
}

function renderNotices() {
  const box = $('notices');
  box.replaceChildren();
  if (setupItems().length && !setupInCentre()) box.append(setupCard());
  if (snapshot.error) box.append(h('div', { class: 'notice error' }, snapshot.error));
}

// ---- First-run checks: what's missing and the command that fixes it (from src/main/preflight.js) ----
// Git missing is an error (it's needed). Claude Code notes are optional ("warn") and can be hidden;
// a hidden note comes back only if it changes (e.g. a different version).
let setup = { items: [] };
let setupChecking = false;
const HIDDEN_SETUP_KEY = 'setup.hidden';
const setupKey = (i) => `${i.id}:${i.title}`;
function hiddenSetup() {
  try {
    const v = JSON.parse(localStorage.getItem(HIDDEN_SETUP_KEY) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}
const setupItems = () => {
  const hidden = hiddenSetup();
  return setup.items.filter((i) => i.level === 'error' || !hidden.has(setupKey(i)));
};
const setupErrors = () => setupItems().some((i) => i.level === 'error');
// On a fresh install (home, no projects yet) a blocking problem takes the welcome card's place.
const setupInCentre = () => setupErrors() && view.mode === 'home' && !snapshot.projects.length;
function setupCard() {
  const copyBtn = (cmd) => {
    const b = h('button', { class: 'setup-copy', title: 'Copy', 'aria-label': `Copy: ${cmd}` }, 'Copy');
    b.addEventListener('click', () => {
      navigator.clipboard.writeText(cmd).then(() => {
        b.textContent = 'Copied';
        setTimeout(() => (b.textContent = 'Copy'), 1500);
      }, () => {});
    });
    return b;
  };
  const items = setupItems();
  const errors = setupErrors();
  return h('section', { class: 'setup-card', 'aria-label': 'Setup check' },
    h('h2', {}, errors ? 'Almost ready: finish setting up' : 'Heads up'),
    items.map((i) => h('div', { class: `setup-item ${i.level}` },
      h('h3', {}, h('span', { class: 'setup-dot', 'aria-hidden': 'true' }), i.title),
      h('p', {}, i.text),
      i.commands.map((cmd) => h('div', { class: 'setup-cmd' }, h('code', {}, cmd), copyBtn(cmd))),
      i.after && h('p', { class: 'setup-after' }, i.after))),
    h('div', { class: 'setup-actions' },
      !errors && h('button', {
        class: 'btn',
        title: 'Hide this note. It comes back only if something changes.',
        onclick: () => {
          const hidden = hiddenSetup();
          for (const i of items) hidden.add(setupKey(i));
          localStorage.setItem(HIDDEN_SETUP_KEY, JSON.stringify([...hidden]));
          render();
        },
      }, 'Hide'),
      h('button', {
        class: 'btn',
        disabled: setupChecking,
        onclick: async () => {
          setupChecking = true;
          render();
          try {
            setup = await window.buddy.recheckSetup();
          } finally {
            setupChecking = false;
            render();
          }
        },
      }, setupChecking ? 'Checking…' : 'Check again')));
}
window.buddy.onSetup((s) => {
  setup = s;
  render();
});
window.buddy.getSetup().then((s) => {
  setup = s;
  render();
});

function renderEmpty(project, vproject) {
  const empty = $('empty');
  empty.replaceChildren();
  let card = null;
  if (setupInCentre()) {
    card = setupCard();
  } else if (view.mode === 'home' && !snapshot.projects.length) {
    card = h('div', { class: 'empty-card' },
      emptyArt(),
      h('h2', {}, 'Add your first project'),
      h('p', {}, 'Pick a project folder to open terminals in it and browse its files. Run any CLI there. Claude Code, Codex and Antigravity sessions appear in the constellation.'),
      h('button', { class: 'primary', onclick: addProject }, '＋ Add project'));
  } else if (vproject && !vproject.sessions.length && vproject.hiddenCount > 0) {
    card = h('div', { class: 'empty-card' },
      emptyArt(),
      h('h2', {}, 'All caught up'),
      h('p', {}, `Its ${vproject.hiddenCount} finished session${vproject.hiddenCount === 1 ? ' is' : 's are'} tucked away.`),
      h('div', { class: 'empty-actions' },
        h('button', { class: 'btn', onclick: () => { showFinished = true; render(); } }, 'Show finished'),
        h('button', { class: 'primary', onclick: () => newTerminalFor(vproject.id) }, '＋ New terminal')));
  } else if (project && !project.sessions.length) {
    card = h('div', { class: 'empty-card' },
      emptyArt(),
      h('h2', {}, 'No sessions here yet'),
      h('p', {}, 'Start the orchestrator to plan with an AI in a terminal, or open an ordinary terminal and run any CLI.'),
      h('div', { class: 'empty-actions' },
        h('button', { class: 'btn', onclick: () => newTerminalFor(project.id) }, '＋ New terminal'),
        h('button', { class: 'primary', onclick: () => openLead(project.id) }, 'Start orchestrator')));
  }
  empty.hidden = !card;
  if (card) empty.append(card);
}

function emptyArt() {
  return svg('svg', { class: 'empty-art', viewBox: '0 0 84 84', 'aria-hidden': 'true' },
    svg('circle', { class: 'o', cx: 42, cy: 42, r: 30 }),
    svg('circle', { class: 'c', cx: 42, cy: 42, r: 11 }),
    svg('circle', { class: 'g', cx: 69, cy: 30, r: 5 }),
    svg('circle', { class: 'a', cx: 18, cy: 60, r: 4 }));
}

function renderPanel() {
  const panel = $('panel');
  const found = selectedKey && findSession(selectedKey);
  panel.classList.toggle('open', Boolean(found));
  graph.setRightInset(found ? panel.offsetWidth + 16 : 0);
  if (!found) return;
  const { s } = found;
  const finished = FINISHED.has(s.rawState) || s.appState === 'done';
  const steps = s.steps.slice(-15);
  const waitingLive = s.appState === 'needs-you' && s.rawState !== 'done';
  const permission = s.waitingFor === 'permission prompt';
  const open = openSessionTab(s);
  const canOpen = Boolean(open) || reopens(s);
  const reply = replyMode(s, canOpen);
  const stop = stopMode(s, canOpen);

  // Keep what you're typing (and the caret) across live re-renders.
  const active = document.activeElement;
  const hadFocus = active?.id === 'reply-text';
  const caret = hadFocus ? [active.selectionStart, active.selectionEnd] : null;
  const meta = [
    providerName(s.tool),
    s.kind === 'background' ? 'Background session' : 'Terminal session',
    s.worktree && (s.workspaceId ? 'Workspace ' : 'Worktree ') + s.worktree,
    s.startedAt && `started ${timeAgo(s.startedAt)}`,
  ].filter(Boolean).join(' · ');

  setChildren($('panel-body'),
    h('div', { class: 'p-eyebrow' }, pill(s)),
    h('h2', { class: 'p-title' }, s.name),
    h('div', { class: 'p-meta' }, meta),

    h('div', { class: `p-hero ${s.appState}` },
      h('div', { class: 'label' }, finished ? 'What happened' : 'Right now'),
      h('div', { class: 'now' }, permission ? 'Review the request in the terminal.'
        : s.appState === 'working' && steps.at(-1)?.pending ? stepText(steps.at(-1), s)
        : s.summary)),

    canMerge(s) && mergeCallout(s),

    waitingLive && !canOpen && h('div', { class: 'p-note' }, 'It’s waiting on you in its own terminal window.'),

    h('div', { class: 'p-actions' },
      canOpen && h('button', {
        class: permission ? 'btn warn' : 'btn',
        title: s.capabilities.resume && !open ? (s.tool === 'antigravity' ? 'Open a new tab with agy --resume' : 'Open a new tab with codex resume') : null,
        onclick: () => openAgent(s),
      }, terminalAction(s, open)),
      s.capabilities.review &&
        h('button', { class: 'btn', onclick: () => window.buddy.setReviewed(s.key, !s.reviewed, s.completion) },
          s.reviewed ? 'Mark unreviewed' : '✓ Mark reviewed'),
      s.worktree && h('button', { class: 'btn', title: 'See files in this working copy', onclick: () => filesView.show(found.p.id, s.workspaceId ?? s.key) }, 'Browse its files'),
      open?.kind === 'shell' && s.capabilities.background && !memberOf(open) && h('button', {
        class: 'btn', onclick: () => moveToBackground(open, s.key),
      }, 'Keep running after I close'),
      s.workspaceId && h('button', { class: 'btn', onclick: e => {
        const w = found.p.workspaces.find(w => w.id === s.workspaceId);
        if (w) workspaceView.review(found.p, w, e.currentTarget);
      } }, 'Review workspace'),
      stop && h('button', { class: 'btn', onclick: () => requestStop(s) }, stop === 'stop' ? 'Stop' : 'Stop in terminal…')),

    s.lastText && lastReply(s),
    reply && replyBox(s, reply),

    s.prompt && h('div', { class: 'p-section' }, h('h3', {}, 'Task'), h('div', { class: 'p-task' }, s.prompt)),

    steps.length > 0 && h('div', { class: 'p-section' },
      h('h3', {}, s.steps.length > steps.length ? `Steps · last ${steps.length}` : 'Steps'),
      h('ol', { class: `timeline ${s.appState}` }, steps.map((st, i) =>
        h('li', { class: [st.failed && 'failed', i === steps.length - 1 && 'latest'].filter(Boolean).join(' ') },
          stepText(st, s))))),

    s.subagents.length > 0 && h('div', { class: 'p-section' },
      h('h3', {}, 'Helpers'),
      h('div', { class: 'helpers' }, s.subagents.map((a) =>
        h('div', { class: 'helper' }, mini(a.finished ? 'done' : 'working'), a.description)))),
  );

  if (hadFocus && $('reply-text')) {
    $('reply-text').focus();
    $('reply-text').setSelectionRange(...caret);
  }
}

function stepText(st, s) {
  if (st.failed) return `${st.text} — failed`;
  if (st.pending && s.waitingFor === 'permission prompt') return `${st.text} — waiting for your OK`;
  if (st.pending && s.appState === 'working') return `${st.text} …`;
  return st.text;
}

// ---------- Quick reply ----------
const drafts = new Map(); // session key -> unsent text
let replyStatus = null; // { key, text, error }

const sending = new Set();
function replyBox(s, mode) {
  const manual = mode === 'copy';
  const busy = sending.has(s.key);
  const status = replyStatus?.key === s.key ? replyStatus : null;
  const send = async () => {
    const text = draftLine($('reply-text').value);
    if (!text || sending.has(s.key)) return;
    sending.add(s.key);
    replyStatus = { key: s.key, text: manual ? 'Copying…' : 'Sending…' };
    renderPanel();
    try {
      if (manual) {
        await navigator.clipboard.writeText(text);
        replyStatus = { key: s.key, text: 'Copied. Paste at the message prompt.' };
        const current = findSession(s.key)?.s;
        if (selectedKey === s.key && current && replyMode(current, openSessionTab(current) || reopens(current)) === 'copy') await openAgent(current);
      } else {
        const res = await window.buddy.reply(s.key, text);
        if (!res.ok) throw new Error(res.error);
        drafts.delete(s.key);
        replyStatus = { key: s.key, text: 'Sent ✓' };
      }
    } catch (err) {
      replyStatus = { key: s.key, text: err.message, error: true };
    } finally {
      sending.delete(s.key);
      if (selectedKey === s.key) renderPanel();
    }
  };
  return h('div', { class: 'p-section reply' },
    h('h3', {}, s.rawState === 'done' ? 'Ask for more' : 'Reply'),
    h('textarea', {
      id: 'reply-text', maxlength: '4000', disabled: busy,
      placeholder: s.rawState === 'done' ? 'e.g. Now add a test for it' : 'Type your answer…',
      oninput: (e) => {
        drafts.set(s.key, e.target.value);
        replyStatus = null;
        const feedback = $('panel-body').querySelector('.reply-status');
        if (feedback) feedback.textContent = '';
      },
      onkeydown: (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
      },
    }, drafts.get(s.key) ?? ''),
    manual && h('span', { class: 'reply-hint' }, 'Copies one line. Check the terminal prompt, then paste and send it yourself.'),
    h('div', { class: 'reply-row' },
      status
        ? h('span', { class: `reply-status${status.error ? ' error' : ''}` }, status.text)
        : h('span', { class: 'reply-hint' }, keyText(manual ? 'Ctrl+Enter to copy' : 'Ctrl+Enter to send')),
      h('button', { class: 'btn primary-sm', disabled: busy, onclick: send }, manual ? 'Copy & open terminal' : 'Send')));
}

// ---------- Merge: make finished agents obvious ----------
function mergeChipText(s) {
  const n = s.changedFiles ?? mergeInfo.get(s.key)?.count;
  if (n === 0) return 'Clean up';
  return n > 0 ? `Merge · +${n}` : 'Merge';
}

// Background agents that finished and still have a working copy (worktree) to merge or clean up.
const canMerge = (s) => {
  if (!s.capabilities.inspectChanges) {
    mergeInfo.delete(s.key); // it's working again: re-check its changes next time it finishes
    return false;
  }
  return !mergeInfo.get(s.key)?.error;
};
const mergeInfo = new Map(); // session key -> { count, base } | 'loading' | { error }

function mergeCallout(s) {
  const info = mergeInfo.get(s.key);
  if (!info) {
    mergeInfo.set(s.key, 'loading');
    window.buddy.finishInspect(s.key).then((rep) => {
      const files = new Set([...(rep.committed ?? []), ...(rep.uncommitted ?? [])].map((f) => f.path));
      mergeInfo.set(s.key, rep.ok ? { count: files.size, base: rep.base, leftover: rep.leftover, shared: rep.shared } : { error: rep.error });
      render(); // updates the panel card and the sidebar chip
    });
  }
  const ready = info && info !== 'loading' && !info.error;
  const line = !ready
    ? info?.error ?? 'Checking what it changed…'
    : info.shared
      ? `“${info.shared}” is running in its folder, so that stays. You can take this one off the list.`
    : info.leftover
      ? 'An earlier clean-up was interrupted. Tidy up its leftover folder.'
      : info.count
      ? `It changed ${info.count === 1 ? '1 file. Review it' : `${info.count} files. Review them`}, then merge into ${info.base} — or discard.`
      : 'It didn’t change any files. Clean up to remove its working copy.';
  return h('div', { class: 'merge-callout' },
    h('div', { class: 'mc-text' },
      h('div', { class: 'mc-title' },
        ready && !info.count ? `${s.rawState === 'stopped' ? 'Stopped' : 'Finished'} — nothing to merge` : 'Ready to merge'),
      h('div', { class: 'mc-sub' }, line)),
    h('button', { class: 'btn merge-btn', onclick: () => finishSession(s) }, ready && !info.count ? 'Clean up' : 'Review & merge'));
}

async function finishSession(s) {
  mergeInfo.delete(s.key);
  const result = await finishFlow(s);
  if (result) select(null); // it's gone from the list once Claude Code forgets it
}

async function requestStop(s) {
  if (s.capabilities.stop) return stopSession(s);
  const go = await showModal({
    icon: '■', title: 'How to stop work in ' + providerName(s.tool),
    body: 'Use the stop or interrupt control in the terminal. Opening the terminal does not send a command. Closing the tab may leave work running.',
    actions: [{ label: 'Cancel', value: null }, { label: 'Go to terminal', value: true }],
  });
  const current = findSession(s.key)?.s;
  if (go && current) openAgent(current);
}

async function stopSession(s) {
  return showModal({
    icon: '■',
    color: '#f87171',
    title: `Stop “${s.name}”?`,
    body: s.worktree
      ? 'This stops the background agent and closes its terminal. Its worktree stays available for review.'
      : 'This stops the background agent and closes its terminal. Changes in the project folder stay on disk.',
    actions: [
      { label: 'Cancel', kind: 'btn', value: null },
      { label: 'Stop it', kind: 'danger', busyLabel: 'Stopping…', run: () => window.buddy.stop(s.key) },
    ],
  });
}

// ---------- tooltip ----------
function showTooltip(hit, x, y) {
  const tip = $('tooltip');
  if (!hit) {
    tip.hidden = true;
    return;
  }
  let title, body;
  if (hit.kind === 'project') [title, body] = [hit.data.name, hit.data.countLine];
  else if (hit.kind === 'session') [title, body] = [hit.data.name, hit.data.teamLine ?? sessionLine(hit.data)];
  else if (hit.data.term != null) [title, body] = [hit.data.name, hit.data.teamLine ?? sessionLine(hit.data)];
  else [title, body] = [`Helper of ${hit.parent?.name ?? 'agent'}`, `${hit.data.description} · ${hit.data.finished ? 'finished' : 'working'}`];
  tip.replaceChildren(h('b', {}, title), body);
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = `${Math.min(x + 16, innerWidth - r.width - 10)}px`;
  tip.style.top = `${Math.min(y + 16, innerHeight - r.height - 10)}px`;
}

// The agent's most recent message, as plain text (never HTML: it's untrusted). Long ones fold.
const REPLY_CLIP = 600;
function lastReply(s) {
  const text = plainReply(s.lastText);
  const open = openReplies.has(s.key);
  const long = text.length > REPLY_CLIP;
  const at = s.lastTextAt ? Date.parse(s.lastTextAt) : NaN;
  return h('div', { class: 'p-reply' },
    h('div', { class: 'head' },
      h('span', { class: 'label' }, 'Last reply'),
      Number.isFinite(at) && h('span', { class: 'when' }, timeAgo(at))),
    h('div', { class: `text${open ? ' open' : ''}` }, long && !open ? text.slice(0, REPLY_CLIP).trimEnd() + '…' : text),
    long && h('button', {
      class: 'btn more',
      onclick: () => {
        if (open) openReplies.delete(s.key);
        else openReplies.add(s.key);
        renderPanel();
      },
    }, open ? 'Show less' : 'Show all'));
}
// Light clean-up of Markdown so it reads well as plain text.
function plainReply(md) {
  return String(md ?? '')
    .replace(/^```[^\n]*$/gm, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function timeAgo(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const hrs = Math.round(m / 60);
  return hrs < 24 ? `${hrs} h ago` : `${Math.round(hrs / 24)} d ago`;
}

async function addProject() {
  const p = await addProjectFlow();
  if (p) openProject(p.id);
}

// ---------- wiring ----------
function historyTab(row) {
  const current = findSession(row.key);
  return current ? openSessionTab(current.s) : tabs.find(t => isResumedTab(t) && t.key === row.key && !t.ended);
}
function visitHistory(row, kind) {
  const found = findSession(row.key);
  if (!snapshot.projects.some(p => p.id === row.projectId) || (found && found.p.id !== row.projectId) ||
      (kind === 'open' && !found && !historyTab(row) && !row.resumable) || (!found && kind === 'details')) {
    return showModal({ title: 'Session no longer listed', body: 'Open history again to refresh the list.', actions: [{ label: 'OK' }] });
  }
  if (view.projectId !== row.projectId && leavingWithUnsaved(() => visitHistory(row, kind))) return;
  if (view.projectId !== row.projectId) openProject(row.projectId);
  if (kind === 'details' || kind === 'project') {
    hideSheet();
    filesView.hide();
    if (kind === 'project') return select(null);
    if (isTuckedAway(found.s) && !found.s.closed) showFinished = true;
    select(row.key);
  } else if (found) return found.s.capabilities.reopen && !openSessionTab(found.s) ? openTerminalFor(row.key) : openAgent(found.s);
  else if (historyTab(row)) {
    activateTab(historyTab(row).id);
    showSheet();
  } else openTerminalFor(row.key, row);
}
$('nav-history').addEventListener('click', async () => {
  const choice = await showHistory(h, snapshot.projects, row => {
    const s = findSession(row.key)?.s;
    if (historyTab(row)) return 'Go to terminal';
    if (s && (reopens(s) || s.capabilities.reopen)) return terminalAction(s, false);
    return row.resumable ? 'Resume session' : null;
  });
  if (choice) visitHistory(choice.row, choice.kind);
  else $('nav-history').focus();
});
$('nav-overview').addEventListener('click', goHome);
$('add-project').addEventListener('click', addProject);
$('panel-close').addEventListener('click', () => select(null));
$('new-agent').addEventListener('click', () => currentProject() && newAgentFor(currentProject().id));
$('term-shared-agent').addEventListener('click', () => activeTabInfo() && newAgentFor(activeTabInfo().projectId));
$('new-term').addEventListener('click', () => currentProject() && newTerminalFor(currentProject().id));
// Closing the window ends plain terminals, so ask first (agents started earlier keep running).
window.buddy.onCloseRequested(async ({ managed = 0, shells = 0, resumed = 0, claudes = 0, codexes = 0, antigravities = 0, unsaved = 0 }) => {
  if (unsaved > 0) unsaved = await filesView.saveAll();
  if (!unsaved && !managed && !shells && !resumed) return window.buddy.confirmClose(); // only edits were in the way
  const lost = unsaved > 0 ? `Your unsaved changes in ${unsaved === 1 ? 'one file' : `${unsaved} files`} couldn’t be saved and will be lost. To keep them, cancel and look at the file in Files.` : '';
  const independent = codexes > 0 || antigravities > 0;
  const ok = await showModal({
    icon: '✕',
    color: '#f87171',
    title: 'Close BuildSpace?',
    body: [managed ? 'Managed conversations will close. In-flight work may stop. Task and message history will remain.' : '', shells === 0 ? '' : claudes > 0
      ? `Claude Code is running in ${claudes === 1 ? 'one of your terminals' : `${claudes} of your terminals`}. Closing ends ${claudes === 1 ? 'it' : 'them'}. To keep ${claudes === 1 ? 'it' : 'them'} going, cancel and use “Keep running after I close” above the terminal first. Background agents keep running either way.`
      : `${shells === 1 ? 'Your open terminal closes' : `Your ${shells} open terminals close`}, and anything still running in ${shells === 1 ? 'it' : 'them'} stops${independent ? ', unless it runs independently' : ''}. Background Claude agents keep running.`,
    codexes > 0 ? 'Closing disconnects Codex. Work may stop unless its background service is running. Reopen a listed session from the sidebar.' : '',
    antigravities > 0 ? 'Closing disconnects Antigravity. Work may stop unless its local server continues running. Reopen a listed session from the sidebar.' : '',
    lost],
    actions: [
      { label: 'Cancel', kind: 'btn', value: null },
      { label: 'Close BuildSpace', kind: 'danger', value: true },
    ],
  });
  if (ok) window.buddy.confirmClose();
});
$('term-close').addEventListener('click', hideSheet);
$('shortcuts-help').addEventListener('click', showShortcuts);
$('open-settings').addEventListener('click', () =>
  openSettings({
    onChange: (key, value) => {
      if (settings) settings[key] = value;
      if (key === 'lists.showFinished') {
        showFinished = value;
        render();
      }
    },
  }));
$('toggle-finished').addEventListener('click', () => {
  showFinished = !showFinished;
  render();
});
window.buddy.getSettings().then((r) => {
  settings = r.settings;
  showFinished = settings['lists.showFinished'];
  render();
});
addEventListener('keydown', (e) => {
  const action = matchShortcut(e);
  if (!action || !$('modal').hidden) return;
  e.preventDefault();
  e.stopPropagation();
  runShortcut(action);
}, true);
$('term-chip').addEventListener('click', showSheet);
$('term-files').addEventListener('click', () => {
  const t = activeTabInfo();
  if (currentProject() && t?.projectId === currentProject().id) {
    filesView.show(t.projectId, t.workspace?.id ?? tabSession(t)?.workspaceId ?? 'project');
  }
});
$('files-terms').addEventListener('click', showSheet);
$('files-btn').addEventListener('click', () => currentProject() && filesView.toggle(currentProject().id));
$('term-popout').addEventListener('click', popOutActive);
if (IS_MAC) {
  $('term-popout').title = 'Open this session in a Terminal window';
  // The tooltips written into index.html name Ctrl keys.
  for (const el of document.querySelectorAll('[title*="Ctrl+"]')) el.title = keyText(el.title);
}
$('term-bg').addEventListener('click', () => moveToBackground(activeTabInfo(), inShell[activeTab]?.key));
$('term-reopen').addEventListener('click', async () => {
  const old = activeTabInfo();
  const s = tabSession(old);
  if (!old?.ended || !s || !reopens(s)) return;
  await openAgent(s);
  if (openSessionTab(s)) removeTab(old.id);
});
window.buddy.onShellSessions((map) => {
  inShell = map ?? {};
  render();
});
window.buddy.onTermEvicted(({ id }) => removeTab(id));
// End session: actually stop the agent (Close only hides the terminal).
$('term-end').addEventListener('click', async () => {
  const s = tabSession(activeTabInfo());
  if (!s) return;
  const stopped = await stopSession(s);
  if (stopped) {
    hideSheet();
    select(s.key); // show its panel, where "Review & merge" now appears
  }
});
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.querySelector('.session-menu:popover-open')) return;
  if (e.target.closest?.('#term-sheet')) return; // Esc belongs to Claude Code inside the terminal
  if (filesView.isOpen()) {
    if (!filesView.editorWantsEscape()) filesView.hide();
    return;
  }
  if (selectedKey) return select(null);
  if (view.mode === 'project') goHome();
});

// Clicking a desktop alert brings you straight to that agent.
window.buddy.onFocusSession((key) => focusSession(key));
function focusSession(key) {
  const found = findSession(key);
  if (!found) return;
  // An orchestrator's news is in its chat.
  if (crewOf(found.p.id).some((m) => m.kind === 'orchestrator' && m.session === key) && openLeadTab(found.p.id)) return;
  hideSheet();
  filesView.hide();
  select(key);
}

window.buddy.onSnapshot((snap) => {
  snapshot = snap;
  for (const p of snap.projects) loadCrew(p.id);
  render();
  maybeRestore();
});
// Reopen the project you had open last time, as soon as the project list has loaded.
let restoreProject;
function maybeRestore() {
  if (restoreProject == null || !snapshot.projects.length) return;
  const id = restoreProject;
  restoreProject = null;
  if (snapshot.projects.some((p) => p.id === id)) openProject(id);
}
window.buddy.getLastProject().then((id) => {
  restoreProject = id;
  maybeRestore();
});
window.buddy.getSnapshot().then((snap) => {
  if (snap && !snapshot.projects.length) {
    snapshot = snap;
    for (const p of snap.projects) loadCrew(p.id);
  }
  render();
  maybeRestore();
});
render();
