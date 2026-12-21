// The "Finish…" review card for a completed agent: see what it changed, then merge, discard, or keep.
import { showModal } from './modal.js';

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
function p(...parts) {
  const e = el('p');
  for (const x of parts) e.append(x instanceof Node ? x : document.createTextNode(x));
  return e;
}
const code = (t) => el('code', t);

function changesList(rep) {
  const seen = new Map();
  for (const f of rep.committed) seen.set(f.path, f.kind);
  for (const f of rep.uncommitted) if (!seen.has(f.path)) seen.set(f.path, f.kind === 'new' ? 'added' : f.kind);
  const ul = el('ul', null, 'files');
  const items = [...seen];
  for (const [file, kind] of items.slice(0, 40)) {
    const li = el('li');
    li.append(el('span', kind, 'tag'), el('span', file));
    ul.append(li);
  }
  if (items.length > 40) ul.append(el('li', `…and ${items.length - 40} more`));
  return { ul, count: items.length };
}

// An earlier clean-up was interrupted: git no longer tracks the folder, so merging isn't possible
// (and must not be attempted). Offer to remove what's left.
async function leftoverFlow(s, rep) {
  const res = await showModal({
    icon: '⌫',
    color: '#fbbf24',
    title: `Tidy up “${s.name}”`,
    body: [
      p('An earlier clean-up of this agent was interrupted, so git no longer treats its folder as a working copy. There’s nothing left to merge from it.'),
      p('Removing the leftovers deletes ', code(rep.worktree), ' and its branch. If you changed anything in that folder by hand, copy it out first.'),
    ],
    actions: [
      { label: 'Not now', kind: 'btn', value: null },
      { label: 'Remove leftovers', kind: 'primary-sm', busyLabel: 'Removing…', run: () => window.buddy.finishDiscard(s.key) },
    ],
  });
  return res ? 'discarded' : null;
}

// Another agent is running in this one's folder, so nothing on disk may be touched. All that can
// be done for this one is to take it off the list.
async function sharedFlow(s, rep) {
  const res = await showModal({
    icon: '⌫',
    color: '#fbbf24',
    title: `Remove “${s.name}” from the list?`,
    body: [
      p('Another agent, “', rep.shared, '”, is still running in this one’s folder ', code(rep.worktree), ', so the folder is left alone.'),
      p('This only takes “', s.name, '” off the list. Nothing is deleted, and its conversation is kept.'),
    ],
    actions: [
      { label: 'Not now', kind: 'btn', value: null },
      { label: 'Remove from list', kind: 'primary-sm', busyLabel: 'Removing…', run: () => window.buddy.finishForget(s.key) },
    ],
  });
  return res ? 'discarded' : null;
}

// Returns 'merged' | 'discarded' | null
export async function finishFlow(s) {
  const rep = await window.buddy.finishInspect(s.key, true);
  if (!rep.ok) {
    await showModal({ icon: '!', color: '#f87171', title: 'Can’t finish this agent', body: rep.error, actions: [{ label: 'OK', kind: 'btn' }] });
    return null;
  }

  if (rep.shared) return sharedFlow(s, rep);
  if (rep.leftover) return leftoverFlow(s, rep);

  const { ul, count } = changesList(rep);
  const body = [];
  if (count) {
    body.push(p(`It changed ${count} file${count === 1 ? '' : 's'} on its own branch `, code(rep.branch), ':'), ul);
  } else {
    body.push(p('It didn’t change any files. Finishing just tidies up its worktree and branch.'));
  }
  body.push(p('Merge adds these changes to your branch ', code(rep.base), '. If they clash with your own edits, nothing is changed and you’ll be told which files.'));
  if (rep.uncommitted.length) body.push(p('Some of its changes aren’t committed yet — they’ll be committed on its branch first, as “Work from ', s.name, '”.'));
  if (rep.mainDirty) body.push(p('Note: your project folder has uncommitted changes of its own. That’s fine unless the agent touched the same files.'));

  const choice = await showModal({
    icon: '⇣',
    color: '#4ade80',
    title: `Finish “${s.name}”`,
    body,
    actions: [
      { label: 'Keep for now', kind: 'btn', value: null },
      { label: 'Discard…', kind: 'btn', value: 'discard' },
      {
        label: count ? `Merge into ${rep.base}` : 'Clean up',
        kind: 'primary-sm',
        busyLabel: 'Merging…',
        run: async () => {
          const r = await window.buddy.finishMerge(s.key, rep.version);
          if (r.ok && r.cleanupError) return { ok: true, done: 'merged-not-cleaned', note: r.cleanupError };
          if (r.ok) return { ok: true, done: 'merged' };
          if (r.conflict) {
            return { ok: false, error: `Its changes clash with yours in: ${r.files.join(', ')}. Nothing was changed. Open its terminal and ask it to update its work, or merge by hand.` };
          }
          return r;
        },
      },
    ],
  });
  if (choice?.done === 'merged') return 'merged';
  if (choice?.done === 'merged-not-cleaned') {
    await showModal({
      icon: '✓',
      color: '#4ade80',
      title: 'Merged — tidy-up still pending',
      body: [
        p('Its changes are now on ', code(rep.base), '. Nothing more is needed for your code.'),
        p('Windows wouldn’t let the app delete its working-copy folder yet — something still has it open (often OneDrive syncing, or the agent finishing up). Click “Review & merge” on it again in a minute to tidy up.'),
      ],
      actions: [{ label: 'OK', kind: 'btn' }],
    });
    return 'merged';
  }
  if (choice !== 'discard') return null;

  const sure = await showModal({
    icon: '✕',
    color: '#f87171',
    title: `Discard “${s.name}”?`,
    body: [
      p(count ? `This deletes its worktree and branch, including ${count} changed file${count === 1 ? '' : 's'}. ` : 'This deletes its worktree and branch. ', 'Your own branch isn’t touched. This can’t be undone.'),
      p('Its conversation is kept, so you can still read what it did.'),
    ],
    typeToConfirm: s.name,
    typeLabel: `Type “${s.name}” to confirm`,
    actions: [
      { label: 'Cancel', kind: 'btn', value: null },
      { label: 'Discard it', kind: 'danger', needsTyped: true, busyLabel: 'Discarding…', run: () => window.buddy.finishDiscard(s.key) },
    ],
  });
  return sure ? 'discarded' : null;
}
