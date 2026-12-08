// "Add project": pick a folder, then walk through only the git checks it needs, each as a
// confirm card. Nothing in your folder changes unless you click the action on a card.
import { showModal } from './modal.js';

const api = () => window.buddy;

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
function code(text) {
  return el('code', text);
}
function p(...parts) {
  const e = el('p');
  for (const x of parts) e.append(x instanceof Node ? x : document.createTextNode(x));
  return e;
}
function fileList(files, tag, max = 12) {
  const ul = el('ul', null, 'files');
  for (const f of files.slice(0, max)) {
    const li = el('li');
    li.append(el('span', tag, 'tag'), el('span', f));
    ul.append(li);
  }
  if (files.length > max) ul.append(el('li', `…and ${files.length - max} more`));
  return ul;
}

// Returns the saved project, or null if you cancelled.
export async function addProjectFlow() {
  let pick = await api().pickProject();
  if (!pick) return null;

  if (pick.gitMissing) {
    await showModal({
      icon: '!',
      color: '#f87171',
      title: 'Git isn’t installed',
      body: [p('BuildSpace needs Git to add a project. The setup card shows how to install it; then add the project again.')],
      actions: [{ label: 'OK', kind: 'btn' }],
    });
    return null;
  }

  if (!pick.info.exists) {
    await showModal({ icon: '!', color: '#f87171', title: 'Folder not found', body: 'That folder doesn’t exist anymore.', actions: [{ label: 'OK', kind: 'btn' }] });
    return null;
  }

  // Inside a bigger repo: agents work from the repo's top folder.
  if (pick.info.isRepo && !pick.info.isRoot) {
    const top = pick.info.toplevel;
    const choice = await showModal({
      icon: '↑',
      color: '#7c9cff',
      title: 'This folder is inside a bigger project',
      body: [p('It’s part of the git project at ', code(top), '. Agents work from the top of a git project, so that’s the folder to add.')],
      actions: [{ label: 'Cancel', kind: 'btn' }, { label: 'Use the top folder', kind: 'primary-sm', value: 'top' }],
    });
    if (choice !== 'top') return null;
    pick = await api().inspectProject(top);
    if (!pick) return null;
  }
  const dir = pick.dir;
  let gitReady = pick.info.isRepo && pick.info.hasCommits;

  // Not a git project yet.
  if (!pick.info.isRepo) {
    const res = await showModal({
      icon: '⎇',
      color: '#7c9cff',
      title: `Set up git in “${pick.name}”?`,
      body: [
        p('Agents each work in their own copy of the project (a git ', el('em', 'worktree'), '), so the folder needs to be a git project. This only creates a hidden ', code('.git'), ' folder — your files aren’t changed.'),
        p('Without it you can still watch sessions here, but “New terminal” won’t work.'),
      ],
      actions: [
        { label: 'Cancel', kind: 'btn', value: 'cancel' },
        { label: 'Skip', kind: 'btn', value: 'skip' },
        { label: 'Set up git', kind: 'primary-sm', busyLabel: 'Setting up…', run: () => api().setupProject(dir, 'init') },
      ],
    });
    if (res === 'cancel' || res === null) return null;
    if (res === 'skip') return api().saveProject(dir);
    pick = await api().inspectProject(dir);
  }

  // A repo with no commits yet: worktrees need one.
  if (pick.info.isRepo && !pick.info.hasCommits) {
    if (!pick.info.hasIdentity) {
      await showModal({
        icon: '!',
        color: '#fbbf24',
        title: 'Git needs your name first',
        body: [
          p('Git hasn’t been told who you are, so it can’t make a commit. Run these once in a terminal (they only change your own git settings), then add the project again:'),
          p(code('git config --global user.name "Your Name"')),
          p(code('git config --global user.email "you@example.com"')),
        ],
        actions: [{ label: 'OK', kind: 'btn' }],
      });
      return api().saveProject(dir);
    }
    const prev = await api().previewFirstCommit(dir);
    const body = [p('Agents start from your latest commit, and this project doesn’t have one yet. This saves the current files as the first commit (on your computer only).')];
    if (prev?.files.length) body.push(p(`${prev.files.length} file${prev.files.length === 1 ? '' : 's'} will be included:`), fileList(prev.files, 'add'));
    else body.push(p('The folder is empty, so this makes an empty starting commit.'));
    if (prev?.secrets.length) {
      body.push(p('These look like secrets, so they’ll be kept out of git (added to ', code('.gitignore'), '):'), fileList(prev.secrets, 'kept out'));
    }
    const res = await showModal({
      icon: '✓',
      color: '#4ade80',
      title: 'Make a first commit?',
      body,
      actions: [
        { label: 'Skip', kind: 'btn', value: 'skip' },
        { label: 'Make first commit', kind: 'primary-sm', busyLabel: 'Committing…', run: () => api().setupProject(dir, 'first-commit') },
      ],
    });
    if (res === 'skip' || res === null) return api().saveProject(dir);
    gitReady = true;
    pick = await api().inspectProject(dir);
  }

  // Make sure agent copies never get committed by accident.
  if (gitReady && !pick.info.ignoresWorktrees) {
    await showModal({
      icon: '◌',
      color: '#7c9cff',
      title: 'Keep agent copies out of git?',
      body: [
        p('Agents’ working copies live in ', code('.claude/worktrees/'), ' inside your project. Adding that to ', code('.gitignore'), ' stops them ever being committed by mistake.'),
        p('This edits and commits only ', code('.gitignore'), ' — nothing else.'),
      ],
      actions: [
        { label: 'Skip', kind: 'btn', value: 'skip' },
        { label: 'Add to .gitignore', kind: 'primary-sm', busyLabel: 'Adding…', run: () => api().setupProject(dir, 'ignore') },
      ],
    });
  }

  return api().saveProject(dir);
}
