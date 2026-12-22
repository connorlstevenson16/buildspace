import { showModal } from './modal.js';

// Reviewing one copy of the project: what changed, then merge or discard.
export function createWorkspaceView({ h, askToSolve }) {
  const api = window.buddy;
  const note = (title, body) => showModal({ icon: 'i', title, body, actions: [{ label: 'OK' }] });

  async function discard(p, w, report) {
    await showModal({
      icon: '×', color: '#f87171', title: 'Discard “' + w.name + '”?',
      body: [
        'This deletes this copy’s folder, its branch and everything changed in it, including uncommitted and ignored files. This cannot be undone.' + (report.closes ? ' It also closes ' + report.closes + '’s terminal.' : ''),
        h('code', {}, w.root), h('p', {}, w.branch),
      ],
      typeToConfirm: w.name,
      actions: [
        { label: 'Cancel' },
        { label: 'Discard copy', kind: 'danger', needsTyped: true, busyLabel: 'Discarding…',
          run: typed => api.finishWorkspace(p.id, w.id, { action: 'discard', typed, version: report.version, closeAgent: !!report.closes }) },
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
    const { files, preview, blocked, ignored, uncommitted, tests, clash, alsoIn, agent, closes, base } = report;
    const busy = closes ? null : agent && !agent.quiet ? agent.name + ' is still working or waiting for an answer. Review again when it’s done.' : report.busy;
    const tested = tests && (tests.stale ? 'Edited since it was last tested.' :
      { passed: 'Your tests passed on exactly this result.', failed: 'Your tests failed on this result.', error: 'Your tests could not finish on this result.' }[tests.status]);
    const actions = [{ label: 'Keep for now', initialFocus: true }];
    if (!busy) actions.push({ label: 'Discard…', value: 'discard' });
    if (clash && agent?.quiet) actions.push({ label: 'Ask ' + agent.name + ' to solve it', kind: 'primary-sm', value: 'solve' });
    if (!busy && !blocked && !clash) actions.push({
      label: !files.length ? 'Remove empty copy' : (closes ? 'Close ' + closes + ' and merge into ' : uncommitted.length ? 'Commit & merge into ' : 'Merge into ') + base,
      kind: 'primary-sm', busyLabel: files.length ? 'Merging…' : 'Removing…',
      run: () => api.finishWorkspace(p.id, w.id, { action: 'merge', version: report.version, closeAgent: !!closes }),
    });
    const list = names => names.slice(0, 5).join(', ') + (names.length > 5 ? ' and ' + (names.length - 5) + ' more' : '');
    const removed = w.team || w.ai ? 'A successful merge removes this copy and its branch' + (ignored.length ? ', together with its ignored files: ' + list(ignored) : '') + '.' :
      ignored.length ? 'Ignored files are excluded. The copy will stay on disk after merging.' : 'A successful merge removes this copy and its branch.';
    const choice = await showModal({
      wide: true, title: 'Review “' + w.name + '”',
      body: [
        h('p', { class: 'workspace-branch' }, w.branch, '  →  ', base),
        clash && h('p', { class: 'clash-note' }, 'This clashes with ' + base + ' in ' + list(clash) + '. ' + base + ' is unchanged. ' +
          (agent ? agent.name + ' can bring ' + base + ' into its copy and solve it there. Then review it again.' : 'Open its agent from the sidebar and ask it to bring in ' + base + ' and solve it. Then review it again.')),
        alsoIn.map(o => h('p', {}, (o.name ?? 'Another copy') + ' changed the same lines in ' + list(o.files) + '. Whichever is merged second has to solve that.')),
        files.length ? files.length + (files.length === 1 ? ' changed file' : ' changed files') : 'Nothing changed in this copy.',
        w.team && files.length && (tested || 'Not tested.'),
        tests?.output && h('details', {}, h('summary', {}, 'Test output'), h('pre', { class: 'workspace-diff' }, tests.output)),
        files.length && h('ul', { class: 'files' }, files.map(f =>
          h('li', {}, h('span', { class: 'tag' }, f.kind), f.path))),
        preview && h('pre', { class: 'workspace-diff' }, preview.split('\n').map(line =>
          h('span', { class: line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : '' }, line + '\n'))),
        preview.length >= 64000 && 'Preview shortened. Check the full changes in Files before merging.',
        !clash && (busy || blocked || (uncommitted.length ? 'Merging first commits all listed edits on this copy’s branch.' : '')),
        !clash && files.length && (closes ? closes + '’s terminal closes first. ' : '') + removed,
      ].flat(),
      actions,
    });
    if (choice === 'discard') return discard(p, w, report);
    if (choice === 'solve') return askToSolve(p.id, w.id);
    if (choice?.ok) await note(files.length ? 'Merged into ' + base : 'Copy removed', choice.cleanupError || (files.length ? 'The copy and its branch were removed.' : 'It had no changes in it.'));
  }

  return { review };
}
