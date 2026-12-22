import { showModal } from './modal.js';
import { historyRows, filterHistory } from '../shared/history.js';
import { providerName } from '../shared/providers.js';

export async function showHistory(h, projects, actionFor) {
  const search = h('input', { type: 'search', placeholder: 'Search names, projects, workspaces or IDs', 'aria-label': 'Search sessions' });
  const project = h('select', { 'aria-label': 'Project' }, h('option', { value: '' }, 'All projects'),
    projects.map(p => h('option', { value: p.id }, p.name)));
  const tool = h('select', { 'aria-label': 'Provider' }, h('option', { value: '' }, 'All tools'),
    h('option', { value: 'claude-code' }, 'Claude Code'),
    h('option', { value: 'codex' }, 'Codex'),
    h('option', { value: 'antigravity' }, 'Antigravity'));
  const list = h('div', { class: 'history-list' });
  const count = h('div', { class: 'history-count', 'aria-live': 'polite' });
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  let rows = historyRows(projects, []);
  let message = 'Loading older sessions…';
  let close;
  function render() {
    const matches = filterHistory(rows, search.value, project.value, tool.value);
    count.textContent = matches.length + (matches.length === 1 ? ' session' : ' sessions') + (message ? ' · ' + message : '');
    list.replaceChildren();
    list.scrollTop = 0;
    if (!matches.length && !message) {
      list.append(h('p', {}, rows.length ? 'No matches. Try another search or filter.' : 'Sessions will appear here when you use Claude Code, Codex or Antigravity in a project.'));
    }
    let i = 0;
    function more() {
      for (const row of matches.slice(i, i + 50)) {
        const when = new Date(row.time);
        const action = actionFor(row);
        const button = (label, kind) => h('button', { class: 'btn', onclick: () => close({ row, kind }) }, label);
        list.append(h('div', { class: 'history-row' },
          h('div', { class: 'history-info' },
            h('strong', { title: row.key }, row.name),
            h('span', {}, [row.project, row.worktree, row.provider, row.status].filter(Boolean).join(' · ')),
            h('small', {}, row.time && Number.isFinite(+when) ? date.format(when) : 'Date unavailable')),
          row.current && button('Details', 'details'),
          action ? button(action, 'open') : !row.current && button('Open project', 'project')));
      }
      i += 50;
      if (matches.length > i) list.append(h('button', { class: 'link', onclick: e => { e.currentTarget.remove(); more(); } }, 'Show more'));
    }
    more();
  }
  for (const field of [search, project, tool]) field.addEventListener('input', render);
  const choice = showModal({
    wide: true, title: 'Session history',
    body: [h('div', { class: 'history-fields' }, search, project, tool), count, list],
    actions: [{ label: 'Close' }], onReady: finish => { close = finish; search.focus(); },
  });
  render();
  window.buddy.sessionHistory().then(past => {
    if (!list.isConnected) return;
    rows = historyRows(projects, past);
    message = '';
    render();
  }).catch(() => {
    message = 'Could not load older sessions.';
    render();
  });
  return choice;
}

// The chats of one project that could become its orchestrator. → the chosen key, or null
export function showChats(h, chats) {
  const search = h('input', { type: 'search', class: 'workspace-input', placeholder: 'Search chats', 'aria-label': 'Search chats' });
  const list = h('div', { class: 'history-list' });
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  let close;
  function render() {
    const words = search.value.trim().toLowerCase(), found = chats.filter(c => (c.name + ' ' + (c.worktree ?? '')).toLowerCase().includes(words));
    list.replaceChildren(...found.slice(0, 60).map(c => h('div', { class: 'history-row' },
      h('div', { class: 'history-info' },
        h('strong', { title: c.key }, c.name),
        h('span', {}, [providerName(c.tool), c.worktree && c.worktree !== c.name && c.worktree, c.open ? 'Open' : 'Closed'].filter(Boolean).join(' · ')),
        h('small', {}, c.cannot ?? (c.at ? date.format(new Date(c.at)) : 'Date unavailable'))),
      h('button', { class: 'btn', disabled: c.cannot ? '' : null, onclick: () => close(c.key) }, 'Choose'))));
    if (!found.length) list.append(h('p', {}, 'No matches.'));
    if (found.length > 60) list.append(h('p', {}, 'Search to see the other ' + (found.length - 60) + '.'));
  }
  search.addEventListener('input', render);
  render();
  return showModal({
    wide: true, title: 'Which chat should be the orchestrator?', body: ['It keeps everything it knows about the project.', h('div', { class: 'chat-search' }, search), list],
    actions: [{ label: 'Cancel', kind: 'btn', value: null }], onReady: finish => { close = finish; search.focus(); },
  });
}
