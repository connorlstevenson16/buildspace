import { showModal } from './modal.js';

const SHOWN = 300; // files in a list; a longer one says how many are left out

// Reviewing one copy of the project: what changed, then merge or discard.
export function createWorkspaceView({ h, askToSolve }) {
  const api = window.buddy;
  const note = (title, body) => showModal({ icon: 'i', title, body, actions: [{ label: 'OK' }] });

  // Folders that Windows or macOS won't let this account open, so BuildSpace couldn't delete them.
  const stays = left => [
    'The copy and its branch are gone from BuildSpace and Git. Only this stays on your disk, because your account isn’t allowed to open it:',
    h('ul', { class: 'files' }, left.map(f => h('li', {}, f))),
    'It’s usually a test cache made by an AI that runs as a separate user. It does no harm. Deleting it needs administrator rights.'];

  async function discard(p, w, report) {
    const done = await showModal({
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
    if (done?.left) await note('Copy discarded', stays(done.left));
  }

  // A copy that a crash, or a folder that wouldn't go away, left in pieces. Nothing here was lost yet.
  async function mend(p, w, wrong) {
    const { kind, files = [], edited = [], base } = wrong;
    if (kind === 'gone') return wrong.left ? note('Copy removed', stays(wrong.left)) : note(wrong.was === 'creating' ? 'Copy cleared away' : 'Copy removed', wrong.was === 'creating' ?
      'BuildSpace stopped while it was still making “' + w.name + '”, before anyone worked in it. Use New agent to make it again.' : 'BuildSpace had stopped halfway through removing “' + w.name + '”. The rest is gone now too.');
    const go = (label, action, more) => ({ label, kind: 'primary-sm', busyLabel: 'Working…', run: typed => api.repairWorkspace(p.id, w.id, { action, typed }), ...more });
    const list = names => h('ul', { class: 'files' }, names.slice(0, 200).map(f => h('li', {}, f)));
    const say = {
      merging: { title: 'The merge of “' + w.name + '” stopped halfway', body: edited.length ? [
        'BuildSpace was cut off while merging it, so your project folder holds only part of its work. These files don’t match the merge or what you had before, so they may hold edits of yours:', list(edited),
        'Copy anything you want to keep out of them. Then undo the changes in those files with Git, or ask your orchestrator to, and review again. The agent’s own copy still has all of its work.'] : [
        'BuildSpace was cut off while merging it, so your project folder holds only part of its work. Undoing puts these files back to how ' + base + ' was. The agent’s own copy keeps all of its work, so you can merge it again afterwards.', list(files)],
      actions: edited.length ? [] : [go('Undo the half merge', 'undo-merge')] },
      missing: { title: 'The folder of “' + w.name + '” is missing', body: [h('p', {}, h('code', {}, wrong.root)), wrong.saved ?
        'Everything that was committed is still on its branch, so BuildSpace can make the folder again. Edits that were never committed went with the folder.' : wrong.branch ? 'Its branch has nothing that isn’t in ' + base + ' already.' : 'Its branch is gone too, so there is nothing left to bring back.',
        wrong.saved && 'Removing it from the list keeps the branch in Git: ' + wrong.branchName],
      actions: [go('Remove from the list', 'forget', wrong.saved ? { kind: 'btn' } : {}), wrong.saved && go('Bring it back', 'restore')] },
      unlinked: { title: '“' + w.name + '” isn’t connected to the project anymore', body: ['Git no longer recognises this folder as a copy of ' + p.name + ', so BuildSpace won’t touch it:', h('p', {}, h('code', {}, wrong.root)),
        'Removing it from the list leaves the folder and its branch where they are.'], actions: [go('Remove from the list', 'forget')] },
    }[kind] ?? { title: '“' + w.name + '” is only partly ' + (kind === 'creating' ? 'made' : 'removed'), body: [
      'BuildSpace was cut off while ' + (kind === 'creating' ? 'making' : 'removing') + ' it. ' + (wrong.moved ? 'Its branch has commits from after that.' : 'These files in it aren’t saved anywhere else:'), files.length > 0 && list(files),
      'Putting it back together keeps them and restores the files that are missing. Then you can review it like any other copy.'],
    typeToConfirm: wrong.moved ? undefined : w.name,
    actions: [!wrong.moved && go('Discard copy', 'remove', { kind: 'danger', needsTyped: true, busyLabel: 'Discarding…' }), go('Put it back together', 'restore')] };
    const done = await showModal({ icon: '!', color: '#ffb86b', title: say.title, body: say.body.filter(Boolean), typeToConfirm: say.typeToConfirm, typeLabel: 'To discard it instead, type “' + w.name + '”',
      actions: [{ label: 'Keep for now', initialFocus: true }, ...say.actions.filter(Boolean)] });
    if (done?.left) await note('Copy removed', stays(done.left));
  }

  // Thousands of new files: say so before reading them, and before they end up in the project.
  async function askAboutBulk(p, w, button, { total, folders, ignore }) {
    const names = ignore.join(', ');
    const choice = await showModal({
      icon: '!', color: '#ffb86b', title: '“' + w.name + '” has ' + total.toLocaleString() + ' new files',
      body: [
        'Git isn’t told to ignore these, so merging would add every one of them to ' + p.name + ':',
        h('ul', { class: 'files' }, folders.map(f => h('li', {}, (f.path || 'Other folders') + ' · ' + f.count.toLocaleString() + ' files'))),
        names ? 'Installed packages don’t belong in a project, because anyone can install them again. Ignoring adds ' + names + ' to this copy’s .gitignore file.' :
          'If they don’t belong in the project, ask its agent to add them to .gitignore. Then review it again.',
        'Reviewing everything can take a minute.',
      ],
      actions: [{ label: 'Keep for now', initialFocus: true }, { label: 'Review everything', value: 'all' },
        ignore.length > 0 && { label: 'Ignore ' + (ignore.length === 1 ? names : 'these packages'), kind: 'primary-sm', busyLabel: 'Ignoring…', run: () => api.ignoreInWorkspace(p.id, w.id) }].filter(Boolean),
    });
    if (choice === 'all') return review(p, w, button, { everything: true });
    if (choice?.ok) return review(p, w, button);
  }

  async function review(p, w, button, options) {
    button.disabled = true;
    const original = button.textContent;
    button.textContent = 'Reading…';
    const report = await api.reviewWorkspace(p.id, w.id, options);
    button.disabled = false;
    button.textContent = original;
    if (!document.getElementById('modal').hidden) return;
    if (!report.ok) return note('Could not review “' + w.name + '”', report.error);
    if (report.wrong) return mend(p, w, report.wrong);
    if (report.bulk) return askAboutBulk(p, w, button, report.bulk);
    const { files, preview, blocked, ignored, uncommitted, tests, steers, clash, alsoIn, agent, closes, base } = report;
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
        files.length ? files.length.toLocaleString() + (files.length === 1 ? ' changed file' : ' changed files') : 'Nothing changed in this copy.',
        (w.team || tests) && files.length && (tested || 'Not tested.'),
        steers?.rules.length > 0 && h('p', { class: 'clash-note' }, 'Look closely at ' + list(steers.rules) + '. ' + (steers.rules.length === 1 ? 'It decides' : 'They decide') + ' how tests run, what gets installed or what AI tools are told.'),
        steers?.tests.length > 0 && h('p', {}, 'Existing tests were rewritten: ' + list(steers.tests) + '.'),
        tests?.output && h('details', {}, h('summary', {}, 'Test output'), h('pre', { class: 'workspace-diff' }, tests.output)),
        files.length && h('ul', { class: 'files' }, files.slice(0, SHOWN).map(f =>
          h('li', {}, h('span', { class: 'tag' }, f.kind), f.path)), files.length > SHOWN && h('li', {}, 'and ' + (files.length - SHOWN).toLocaleString() + ' more')),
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
    if (choice?.ok) await note(files.length ? 'Merged into ' + base : 'Copy removed', choice.left ? stays(choice.left) : choice.cleanupError || (files.length ? 'The copy and its branch were removed.' : 'It had no changes in it.'));
  }

  return { review };
}
