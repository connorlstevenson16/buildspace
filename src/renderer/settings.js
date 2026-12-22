// The settings card. Every change saves immediately (the main process validates it).
import { showModal } from './modal.js';

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}

// onChange(key, value) lets the app react right away (e.g. the "show finished" default).
export async function openSettings({ onChange = () => {} } = {}) {
  const { settings, dataFolder, loginItem } = await window.buddy.getSettings();
  const status = el('p', { class: 'set-status', 'aria-live': 'polite' });

  async function save(key, value) {
    const res = await window.buddy.setSetting(key, value);
    if (!res.ok) {
      status.textContent = res.error;
      status.classList.add('error');
      return false;
    }
    settings[key] = value;
    status.classList.remove('error');
    status.textContent = 'Saved ✓';
    setTimeout(() => status.textContent === 'Saved ✓' && (status.textContent = ''), 1500);
    onChange(key, value);
    return true;
  }

  function toggle(key, label, hint) {
    const input = el('input', { type: 'checkbox', role: 'switch' });
    input.checked = Boolean(settings[key]);
    input.addEventListener('change', async () => {
      if (!(await save(key, input.checked))) input.checked = !input.checked;
      syncDisabled();
    });
    return el('label', { class: 'set-row' },
      el('span', { class: 'set-text' }, el('span', { class: 'set-label' }, label), hint && el('span', { class: 'set-hint' }, hint)),
      el('span', { class: 'switch' }, input, el('span', { class: 'knob', 'aria-hidden': 'true' })));
  }

  // Windows' own "start at sign-in" setting (only for the installed app).
  function loginToggle() {
    const input = el('input', { type: 'checkbox', role: 'switch' });
    input.checked = Boolean(loginItem?.enabled);
    input.disabled = !loginItem?.available;
    input.addEventListener('change', async () => {
      const res = await window.buddy.setOpenAtLogin(input.checked);
      if (!res.ok) {
        input.checked = !input.checked;
        status.textContent = res.error;
        status.classList.add('error');
        return;
      }
      input.checked = res.enabled;
      status.classList.remove('error');
      status.textContent = 'Saved ✓';
    });
    return el('label', { class: `set-row${loginItem?.available ? '' : ' disabled'}` },
      el('span', { class: 'set-text' },
        el('span', { class: 'set-label' }, window.buddy.platform === 'darwin' ? 'Open when I log in to my Mac' : 'Open when I sign in to Windows'),
        el('span', { class: 'set-hint' }, loginItem?.available
          ? 'So alerts work without opening it yourself'
          : 'Install the app (npm run install-app) to use this')),
      el('span', { class: 'switch' }, input, el('span', { class: 'knob', 'aria-hidden': 'true' })));
  }

  const whenOptions = [
    ['background', 'When I’m not looking', 'Only while BuildSpace is in the background'],
    ['always', 'Always', 'Even while the app is in front'],
    ['off', 'Off', 'No desktop alerts at all'],
  ];
  const seg = el('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'When to show alerts' });
  const segButtons = whenOptions.map(([value, label, title]) =>
    el('button', {
      type: 'button', role: 'radio', title,
      class: settings['alerts.when'] === value ? 'on' : '',
      'aria-checked': String(settings['alerts.when'] === value),
      onclick: async () => {
        if (await save('alerts.when', value)) {
          for (const b of segButtons) {
            const on = b.dataset.value === value;
            b.classList.toggle('on', on);
            b.setAttribute('aria-checked', String(on));
          }
          syncDisabled();
        }
      },
    }, label));
  segButtons.forEach((b, i) => (b.dataset.value = whenOptions[i][0]));
  seg.append(...segButtons);

  const kindToggles = [
    toggle('alerts.needsYou', 'When a session needs me', 'Waiting on a question or permission'),
    toggle('alerts.finished', 'When a session finishes'),
    toggle('alerts.failed', 'When a session fails'),
    toggle('alerts.sound', 'Play a sound'),
  ];
  // While a team works, most turns that end only matter to its orchestrator.
  const teamChoice = el('select', { 'aria-label': 'While a team works' },
    ...[['important', 'Orchestrator and important events'], ['lead', 'Orchestrator only'], ['all', 'Everything'], ['quiet', 'Nothing, I’ll look myself']]
      .map(([value, label]) => el('option', { value }, label)));
  teamChoice.value = settings['alerts.team'];
  teamChoice.onchange = async () => { if (!await save('alerts.team', teamChoice.value)) teamChoice.value = settings['alerts.team']; };
  const teamRow = el('div', { class: 'set-row static' },
    el('span', { class: 'set-text' }, el('span', { class: 'set-label' }, 'While a team works'), el('span', { class: 'set-hint' }, 'Permission questions always show in the list')), teamChoice);
  function syncDisabled() {
    const off = settings['alerts.when'] === 'off';
    teamRow.classList.toggle('disabled', off);
    teamChoice.disabled = off;
    for (const row of kindToggles) {
      row.classList.toggle('disabled', off);
      row.querySelector('input').disabled = off;
    }
  }
  syncDisabled();

  const body = el('div', { class: 'settings' },
    el('section', { class: 'col-a' },
      el('h3', {}, 'Desktop alerts'),
      seg,
      ...kindToggles, teamRow),
    el('div', { class: 'col-b' },
    el('section', {},
      el('h3', {}, 'Startup'),
      loginToggle()),
    el('section', {},
      el('h3', {}, 'Lists'),
      toggle('lists.showFinished', 'Show finished sessions by default', 'Stopped sessions, and finished ones you’ve reviewed')),
    el('section', {},
      el('h3', {}, 'Your data'),
      el('div', { class: 'set-row static' },
        el('span', { class: 'set-text' },
          el('span', { class: 'set-label' }, 'Projects and settings are stored on this PC'),
          el('code', { class: 'set-path' }, dataFolder)),
        el('button', { type: 'button', class: 'btn', onclick: () => window.buddy.openDataFolder() }, 'Open folder')))),
    status);

  await showModal({ icon: '⚙', color: '#7c9cff', title: 'Settings', body: [body], wide: true, actions: [{ label: 'Done', kind: 'btn' }] });
}
