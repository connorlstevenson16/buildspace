import { showModal } from './modal.js';

export function createWorkspaceView({ h, openTerminal, showFiles }) {
  const api = window.buddy;
  const opened = new Set(); // projects whose agents' copies are unfolded
  const note = (title, body) => showModal({ icon: 'i', title, body, actions: [{ label: 'OK' }] });

  async function create(project) {
    const name = h('input', { class: 'workspace-input', maxlength: 60, placeholder: 'e.g. Keyboard shortcuts', 'aria-label': 'Workspace name' });
    const result = showModal({
      icon: '⑂', title: 'New workspace',
      body: [
        'Create a Git branch and a separate folder next to ' + project.name + '. It starts at the current commit. Unsaved and uncommitted changes stay here.',
        h('label', { class: 'workspace-field' }, 'Workspace name', name),
        'A terminal opens in the new folder. Run Claude Code, Codex, Antigravity or any other CLI there.',
      ],
      actions: [
        { label: 'Cancel' },
        { label: 'Create & open', kind: 'primary-sm', busyLabel: 'Creating…', run: () => api.createWorkspace(project.id, name.value) },
      ],
    });
    name.focus();
    const created = await result;
    if (created?.workspace) await openTerminal(project.id, created.workspace);
  }

  async function discard(p, w, report) {
    await showModal({
      icon: '×', color: '#f87171', title: 'Discard “' + w.name + '”?',
      body: [
        'This deletes the workspace folder, its branch and all changes in this copy, including uncommitted and ignored files. This cannot be undone.',
        h('code', {}, w.root), h('p', {}, w.branch),
      ],
      typeToConfirm: w.name,
      actions: [
        { label: 'Cancel' },
        { label: 'Discard workspace', kind: 'danger', needsTyped: true, busyLabel: 'Discarding…',
          run: typed => api.finishWorkspace(p.id, w.id, { action: 'discard', typed, version: report.version }) },
      ],
    });
  }

  async function review(p, w, button) {
    button.disabled = true;
    const original = button.textContent;
    button.textContent = 'Reading…';
    const report = await api.reviewWorkspace(p.id, w.id);
    button.disabled = false;
    button.textContent = original;
    if (!document.getElementById('modal').hidden) return;
    if (!report.ok) return note('Could not review “' + w.name + '”', report.error);
    const { files, preview, busy, blocked, ignored, uncommitted, tests } = report;
    const tested = tests && (tests.stale ? 'Edited since it was last tested.' :
      { passed: 'Your tests passed on exactly this result.', failed: 'Your tests failed on this result.', error: 'Your tests could not finish on this result.' }[tests.status]);
    const actions = [{ label: 'Keep workspace', initialFocus: true }];
    if (!busy) actions.push({ label: 'Discard…', value: 'discard' });
    if (!busy && !blocked) actions.push({
      label: (uncommitted.length ? 'Commit & merge into ' : 'Merge into ') + report.base,
      kind: 'primary-sm', busyLabel: 'Merging…',
      run: () => api.finishWorkspace(p.id, w.id, { action: 'merge', version: report.version }),
    });
    const choice = await showModal({
      wide: true, title: 'Review “' + w.name + '”',
      body: [
        h('p', { class: 'workspace-branch' }, w.branch, '  →  ', report.base),
        files.length ? files.length + (files.length === 1 ? ' changed file' : ' changed files') : 'No file changes.',
        w.team && files.length && (tested || 'Not tested.'),
        tests?.output && h('details', {}, h('summary', {}, 'Test output'), h('pre', { class: 'workspace-diff' }, tests.output)),
        files.length && h('ul', { class: 'files' }, files.map(f =>
          h('li', {}, h('span', { class: 'tag' }, f.kind), f.path))),
        preview && h('pre', { class: 'workspace-diff' }, preview.split('\n').map(line =>
          h('span', { class: line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : '' }, line + '\n'))),
        preview.length >= 64000 && 'Preview shortened. Check the full changes in Files before merging.',
        busy || blocked || (uncommitted.length ? 'Merge commits all listed local edits on the workspace branch first.' : ''),
        w.team ? 'A successful merge removes this workspace and its branch' + (ignored.length ? ', together with its ignored files: ' + ignored.slice(0, 5).join(', ') + (ignored.length > 5 ? ' and ' + (ignored.length - 5) + ' more' : '') : '') + '.' :
          ignored.length ? 'Ignored files are excluded. The workspace will stay on disk after merging.' : 'A successful merge removes this workspace and its branch.',
      ],
      actions,
    });
    if (choice === 'discard') return discard(p, w, report);
    if (choice?.ok) await note('Merged into ' + report.base, choice.cleanupError || 'The workspace and its branch were removed.');
  }

  function section(project) {
    const all = project.workspaces ?? [];
    const workspaces = all.filter(w => w.team !== 'agent'), agents = all.filter(w => w.team === 'agent');
    const line = w => h('div', { class: 'workspace-row' },
      h('div', { class: 'workspace-title', title: w.root }, w.name),
      h('div', { class: 'workspace-base', title: w.branch }, 'From ' + w.base),
      h('div', { class: 'workspace-tools' },
        h('button', { title: 'New terminal in ' + w.name, onclick: () => openTerminal(project.id, w) }, 'Terminal'),
        h('button', { title: 'Browse ' + w.name, onclick: () => showFiles(project.id, w.id) }, 'Files'),
        h('button', { title: 'Review changes in ' + w.name, onclick: e => review(project, w, e.currentTarget) }, 'Review')));
    return h('div', { class: 'workspaces', onclick: e => e.stopPropagation(), onkeydown: e => e.stopPropagation() },
      h('div', { class: 'workspace-head' }, 'Workspaces',
        h('button', { class: 'link', title: 'Create an isolated Git workspace', onclick: () => create(project) }, '＋ New workspace')),
      workspaces.map(line),
      agents.length > 0 && h('details', { class: 'workspace-agents', open: opened.has(project.id) || undefined,
        ontoggle: e => opened[e.currentTarget.open ? 'add' : 'delete'](project.id) },
      h('summary', {}, 'Agents’ copies (' + agents.length + ')'), agents.map(line)));
  }
  return { section, review };
}
