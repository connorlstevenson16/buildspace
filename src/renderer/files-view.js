// The Files sheet: a read-only file browser for the open project, with VS Code's own editor
// (Monaco) for viewing. "Viewing" switches between the project folder and an agent's own copy
// (its worktree). Files that changed are marked, and open files refresh when they change on disk.
// The main process decides which folder each source is; this file only ever sends relative paths.

const $ = (id) => document.getElementById(id);
const POLL_MS = 2500; // open file changed on disk?
const SLOW_POLL_MS = 5000; // file list, changed files, agent list
const MAX_TABS = 12;
const KIND_LETTER = { changed: 'M', added: 'A', new: 'U', deleted: 'D', renamed: 'R', copied: 'C' };
const KIND_LABEL = { changed: 'Changed', added: 'Added', new: 'New file', deleted: 'Deleted', renamed: 'Renamed', copied: 'Copied' };

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(3)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const basename = (p) => p.slice(p.lastIndexOf('/') + 1);
function sizeText(n) {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// ---------- Monaco, loaded the first time a file is opened ----------
let monacoPromise = null;
function loadMonaco() {
  monacoPromise ??= new Promise((resolve, reject) => {
    // Monaco starts its helpers as web workers from blob: URLs, which the page's CSP blocks. With
    // Worker unavailable it runs that (small) helper code on the page instead. Nothing else here
    // uses web workers.
    class NoWorker {
      constructor() {
        throw new Error('Web workers are off in BuildSpace');
      }
    }
    self.Worker = NoWorker;
    const s = document.createElement('script');
    s.src = 'vendor/monaco/vs/loader.js';
    s.onerror = () => reject(new Error('The code viewer’s files are missing (run npm start again).'));
    s.onload = () => {
      window.require.config({ paths: { vs: 'vendor/monaco/vs' } });
      window.require(['vs/editor/editor.main'], () => resolve(setupMonaco(window.monaco)), reject);
    };
    document.head.append(s);
  });
  return monacoPromise;
}

function setupMonaco(m) {
  // Syntax colours stay; the language services (type checking, hovers…) are off. They'd need the
  // blocked workers, and red squiggles on a file you're only reading are noise.
  const off = (defaults, keep = {}) =>
    defaults?.setModeConfiguration?.(Object.fromEntries(Object.keys(defaults.modeConfiguration ?? {}).map((k) => [k, !!keep[k]])));
  const ts = m.typescript ?? m.languages.typescript;
  off(ts?.typescriptDefaults);
  off(ts?.javascriptDefaults);
  off((m.json ?? m.languages.json)?.jsonDefaults, { tokens: true });
  for (const k of ['cssDefaults', 'scssDefaults', 'lessDefaults']) off((m.css ?? m.languages.css)?.[k], { tokens: true });
  for (const k of ['htmlDefaults', 'handlebarDefaults', 'razorDefaults']) off((m.html ?? m.languages.html)?.[k], { tokens: true });

  m.editor.defineTheme('buildspace', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#0c0e13',
      'editorGutter.background': '#0c0e13',
      'minimap.background': '#0c0e13',
      'editor.lineHighlightBackground': '#ffffff08',
      'editorLineNumber.foreground': '#4b5263',
      'editorLineNumber.activeForeground': '#b4bac8',
      'scrollbarSlider.background': '#ffffff14',
      'scrollbarSlider.hoverBackground': '#ffffff22',
    },
  });
  return m;
}

export function createFilesView(api, { onOpen = () => {} } = {}) {
  const sheet = $('files-sheet');
  const treeEl = $('files-tree');
  const tabsEl = $('files-tabs');
  const sourceEl = $('files-source');
  const pathEl = $('files-path');
  const editorEl = $('files-editor');
  const placeholder = $('files-placeholder');

  let open = false;
  let projectId = null;
  let sources = [];
  let sourceId = 'project';
  let dirs = new Map(); // folder path ('' = top) -> { entries, truncated } | { error }
  let expanded = new Set(['']);
  let changes = new Map(); // file path -> kind
  let changesOpen = true;
  let tabs = []; // { path, kind, text?, size, mtimeMs, model?, viewState?, error?, gone? }
  let active = null;
  let editor = null;
  let monaco = null;
  let fastTimer = null;
  let slowTimer = null;
  let generation = 0; // bumps on project/source change, so late answers from the old one are ignored

  // ---------- open / close ----------
  async function show(pid, wantSource = null) {
    if (pid == null) return;
    if (pid !== projectId) reset(pid);
    if (wantSource && wantSource !== sourceId) await switchSource(wantSource, { keepFile: false });
    open = true;
    sheet.classList.add('open');
    onOpen();
    await refreshSources();
    if (!dirs.has('')) await loadDir('');
    refreshChanges();
    render();
    startPolling();
  }
  function hide() {
    if (!open) return;
    open = false;
    sheet.classList.remove('open');
    stopPolling();
  }
  function reset(pid) {
    for (const t of tabs) t.model?.dispose();
    projectId = pid;
    sourceId = 'project';
    sources = [];
    dirs = new Map();
    expanded = new Set(['']);
    changes = new Map();
    tabs = [];
    active = null;
    generation++;
    editor?.setModel(null);
  }
  // The open project changed (or was removed): start fresh next time.
  function setProject(pid) {
    if (pid === projectId) return;
    hide();
    reset(pid);
    render();
  }

  // ---------- data ----------
  async function refreshSources() {
    const g = generation;
    const list = await api.fileSources(projectId);
    if (g !== generation) return;
    const before = JSON.stringify(sources);
    sources = Array.isArray(list) ? list : [];
    if (JSON.stringify(sources) !== before) renderTree(); // the "Agents' copies" list is in the tree
    if (!sources.some((s) => s.id === sourceId)) {
      // The agent we were looking at is gone (merged or discarded): back to the project.
      if (sourceId !== 'project') await switchSource('project', { keepFile: true });
    }
    renderSources();
  }

  async function switchSource(id, { keepFile = true } = {}) {
    const keep = keepFile ? active?.path : null;
    for (const t of tabs) t.model?.dispose();
    tabs = [];
    active = null;
    sourceId = id;
    dirs = new Map();
    changes = new Map();
    generation++;
    editor?.setModel(null);
    await loadDir('');
    // Reopen the folders you had open, so comparing copies is quick.
    for (const d of [...expanded].filter(Boolean).sort()) {
      if ((await loadDir(d)).error) expanded.delete(d);
    }
    refreshChanges();
    if (keep) await openFile(keep);
    render();
  }

  async function loadDir(rel) {
    const g = generation;
    const res = await api.listFiles(projectId, sourceId, rel);
    if (g !== generation) return {};
    const val = res?.ok ? { entries: res.entries, truncated: res.truncated } : { error: res?.error ?? 'Couldn’t read this folder.' };
    dirs.set(rel, val);
    return val;
  }

  async function refreshChanges() {
    const g = generation;
    const list = await api.fileChanges(projectId, sourceId);
    if (g !== generation) return;
    const next = new Map((list ?? []).map((c) => [c.path, c.kind]));
    if (JSON.stringify([...next]) !== JSON.stringify([...changes])) {
      changes = next;
      renderTree();
      renderPath();
    }
  }

  // ---------- files and tabs ----------
  async function openFile(path) {
    let t = tabs.find((x) => x.path === path);
    if (!t) {
      t = { path };
      tabs.push(t);
      // Too many tabs: close the oldest one you're not looking at.
      if (tabs.length > MAX_TABS) closeTab(tabs.find((x) => x !== t && x !== active), { quiet: true });
    }
    await activate(t);
  }

  async function activate(t) {
    if (active && editor && active.model && editor.getModel() === active.model) active.viewState = editor.saveViewState();
    active = t;
    renderTabs();
    renderTree();
    renderPath();
    if (t.kind == null) await load(t);
    if (active === t) showActive();
  }

  async function load(t) {
    const g = generation;
    const res = await api.readFile(projectId, sourceId, t.path);
    if (g !== generation) return;
    if (!res?.ok) {
      t.kind = 'error';
      t.error = res?.error ?? 'Couldn’t read this file.';
      return;
    }
    Object.assign(t, { kind: res.kind, size: res.size, mtimeMs: res.mtimeMs, gone: false, error: null });
    if (res.kind !== 'text') return;
    try {
      monaco ??= await loadMonaco();
    } catch (err) {
      t.kind = 'error';
      t.error = `The code viewer didn’t load: ${err?.message ?? err}`;
      return;
    }
    if (g !== generation) return;
    if (t.model) {
      // Changed on disk: new text, same scroll position.
      const keepView = editor && editor.getModel() === t.model ? editor.saveViewState() : t.viewState;
      t.model.setValue(res.text);
      t.viewState = keepView;
    } else {
      const uri = monaco.Uri.from({ scheme: 'buildspace', path: `/${t.path}` });
      monaco.editor.getModel(uri)?.dispose();
      t.model = monaco.editor.createModel(res.text, undefined, uri); // language from the file name
    }
  }

  function ensureEditor() {
    if (editor) return;
    editor = monaco.editor.create(editorEl, {
      theme: 'buildspace',
      readOnly: true,
      readOnlyMessage: { value: 'This view is read-only.' },
      automaticLayout: true,
      fontFamily: '"Cascadia Code", Consolas, monospace',
      fontSize: 13,
      lineHeight: 20,
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      renderWhitespace: 'selection',
      minimap: { enabled: true, renderCharacters: false },
      padding: { top: 10 },
      contextmenu: true,
      links: false, // a link in a file never opens anything
    });
  }

  function showActive() {
    const t = active;
    const text = t?.kind === 'text' && t.model;
    editorEl.hidden = !text;
    placeholder.hidden = Boolean(text);
    if (text) {
      ensureEditor();
      if (editor.getModel() !== t.model) {
        editor.setModel(t.model);
        if (t.viewState) editor.restoreViewState(t.viewState);
      }
      return;
    }
    placeholder.replaceChildren(
      h('div', { class: 'files-ph-card' },
        !t ? [h('b', {}, 'Pick a file on the left to view it.'),
          h('span', {}, sources.length > 1 ? 'Switch “Viewing” at the top to see an agent’s own copy of the project.' : 'Changed files are marked, and open files update by themselves.')]
          : t.kind === 'binary' ? [h('b', {}, 'This isn’t a text file.'), h('span', {}, 'Images and other binary files can’t be shown here.')]
          : t.kind === 'too-big' ? [h('b', {}, 'This file is too large to preview.'), h('span', {}, `It’s ${sizeText(t.size)}; the limit is 2 MB.`)]
          : t.kind === 'error' ? [h('b', {}, 'Can’t show this file.'), h('span', {}, t.error)]
          : [h('span', {}, 'Loading…')]),
    );
  }

  function closeTab(t, { quiet = false } = {}) {
    if (!t) return;
    const i = tabs.indexOf(t);
    if (i < 0) return;
    tabs.splice(i, 1);
    if (editor?.getModel() === t.model) editor.setModel(null);
    t.model?.dispose();
    if (active === t) {
      active = null;
      const next = tabs[i] ?? tabs[i - 1];
      if (next && !quiet) return activate(next);
      if (next) active = next;
    }
    renderTabs();
    renderTree();
    renderPath();
    showActive();
  }

  async function toggleDir(rel) {
    if (expanded.has(rel)) {
      expanded.delete(rel);
    } else {
      expanded.add(rel);
      if (!dirs.has(rel)) await loadDir(rel);
    }
    renderTree();
  }

  // ---------- polling while the sheet is open ----------
  function startPolling() {
    stopPolling();
    fastTimer = setInterval(checkActive, POLL_MS);
    slowTimer = setInterval(slowRefresh, SLOW_POLL_MS);
  }
  function stopPolling() {
    clearInterval(fastTimer);
    clearInterval(slowTimer);
    fastTimer = slowTimer = null;
  }
  let checking = false;
  async function checkActive() {
    const t = active;
    if (!open || !t || checking || t.kind === 'error') return;
    checking = true;
    try {
      const st = await api.statFile(projectId, sourceId, t.path);
      if (t !== active) return;
      if (!st) {
        if (!t.gone) {
          t.gone = true;
          renderTabs();
          renderPath();
        }
      } else if (t.gone || st.mtimeMs !== t.mtimeMs || st.size !== t.size) {
        await load(t);
        if (t === active) {
          showActive();
          renderTabs();
          renderPath();
        }
      }
    } finally {
      checking = false;
    }
  }
  let slowBusy = false;
  async function slowRefresh() {
    if (!open || slowBusy) return;
    slowBusy = true;
    try {
      const g = generation;
      await refreshSources();
      if (g !== generation) return;
      const before = JSON.stringify([...dirs]);
      for (const d of [...expanded]) await loadDir(d);
      if (g !== generation) return;
      if (JSON.stringify([...dirs]) !== before) renderTree();
      await refreshChanges();
    } finally {
      slowBusy = false;
    }
  }

  // ---------- rendering ----------
  function render() {
    renderSources();
    renderTabs();
    renderTree();
    renderPath();
    showActive();
  }

  function renderSources() {
    const current = [...sourceEl.options].map((o) => `${o.value}\u0000${o.textContent}`).join('\u0001');
    const wanted = sources.map((s) => `${s.id}\u0000${s.worktree ? `Agent: ${s.label}` : `${s.label} (project folder)`}`).join('\u0001');
    if (current !== wanted) {
      sourceEl.replaceChildren(...sources.map((s) =>
        h('option', { value: s.id }, s.worktree ? `Agent: ${s.label}` : `${s.label} (project folder)`)));
    }
    sourceEl.value = sourceId;
    sourceEl.disabled = sources.length < 2;
  }

  function renderTabs() {
    tabsEl.replaceChildren(...tabs.map((t) =>
      h('div', {
        class: `term-tab${t === active ? ' active' : ''}${t.gone ? ' ended' : ''}`,
        role: 'tab',
        title: t.path,
        onclick: () => activate(t),
        onauxclick: (e) => { if (e.button === 1) closeTab(t); },
      },
      h('span', { class: 'tt-name' }, basename(t.path)),
      h('button', { class: 'tt-close', title: 'Close', 'aria-label': `Close ${basename(t.path)}`,
        onclick: (e) => { e.stopPropagation(); closeTab(t); } }, '✕'))));
  }

  function badge(kind) {
    return kind ? h('span', { class: `ft-badge ${kind}`, title: KIND_LABEL[kind] ?? kind }, KIND_LETTER[kind] ?? '•') : null;
  }

  function row({ depth, label, dir, isOpen, rel, kind, dimmed, title, onclick, dot }) {
    const el = h('button', {
      class: `ft-row${dir ? ' dir' : ''}${active?.path === rel && !dir ? ' active' : ''}${dimmed ? ' dimmed' : ''}`,
      title: title ?? rel,
      onclick,
    },
    h('span', { class: 'ft-caret' }, dir ? (isOpen ? '▾' : '▸') : ''),
    h('span', { class: 'ft-name' }, label),
    dot ? h('span', { class: 'ft-dot', title: 'Something inside changed' }) : badge(kind));
    el.style.paddingLeft = `${8 + depth * 14}px`;
    return el;
  }

  function renderTree() {
    const rows = [];
    const changedList = [...changes].sort(([a], [b]) => a.localeCompare(b));
    const viewingAgent = sources.find((s) => s.id === sourceId)?.worktree;
    const agents = sources.filter((s) => s.worktree);

    // Agents work in their own copies of the project (worktrees), which the plain tree hides.
    // List them right here, so a project whose work is all in agents doesn't look empty.
    if (viewingAgent) {
      const projectSrc = sources.find((s) => !s.worktree);
      rows.push(h('button', { class: 'ft-row ft-switch', title: 'Back to the project folder itself', onclick: () => switchSource('project') },
        h('span', { class: 'ft-caret' }, '←'), h('span', { class: 'ft-name' }, `Back to ${projectSrc?.label ?? 'the project'} (project folder)`)));
      rows.push(h('div', { class: 'ft-section static' }, `Agent ${sources.find((s) => s.id === sourceId)?.label ?? ''}’s copy`));
    } else if (agents.length) {
      rows.push(h('div', { class: 'ft-section static first' }, `Agents’ copies (${agents.length})`));
      for (const a of agents) {
        rows.push(h('button', { class: 'ft-row ft-switch', title: `See the files in ${a.label}’s own copy of the project`, onclick: () => switchSource(a.id) },
          h('span', { class: 'ft-caret' }, '◆'), h('span', { class: 'ft-name' }, a.label), h('span', { class: 'ft-go' }, 'Open ›')));
      }
      rows.push(h('div', { class: 'ft-section static' }, 'Project folder'));
    }

    if (changedList.length) {
      rows.push(h('button', { class: 'ft-section', onclick: () => { changesOpen = !changesOpen; renderTree(); } },
        h('span', { class: 'ft-caret' }, changesOpen ? '▾' : '▸'),
        viewingAgent ? `Changed by this agent (${changedList.length})` : `Changed (${changedList.length})`));
      if (changesOpen) {
        for (const [p, kind] of changedList) {
          const deleted = kind === 'deleted';
          rows.push(row({ depth: 1, label: p, rel: p, kind, dimmed: deleted,
            title: deleted ? `${p} (deleted)` : p,
            onclick: deleted ? undefined : () => openFile(p) }));
        }
      }
      rows.push(h('div', { class: 'ft-section static' }, 'All files'));
    }

    const changedDirs = new Set();
    for (const p of changes.keys()) {
      const parts = p.split('/');
      for (let i = 1; i < parts.length; i++) changedDirs.add(parts.slice(0, i).join('/'));
    }

    const walk = (rel, depth) => {
      const d = dirs.get(rel);
      if (!d) return rows.push(h('div', { class: 'ft-note' }, 'Loading…'));
      if (d.error) return rows.push(h('div', { class: 'ft-note error' }, d.error));
      if (!d.entries.length) {
        const note = rel === '.claude' ? 'Nothing else here. Agents’ copies live in this folder; open them from the list above.'
          : rel === '' ? 'This folder is empty.' : 'Empty folder.';
        const el = h('div', { class: 'ft-note' }, note);
        el.style.paddingLeft = `${22 + depth * 14}px`;
        rows.push(el);
      }
      for (const e of d.entries) {
        if (e.dir) {
          const isOpen = expanded.has(e.path);
          rows.push(row({ depth, label: e.name, dir: true, isOpen, rel: e.path, dot: changedDirs.has(e.path), onclick: () => toggleDir(e.path) }));
          if (isOpen) walk(e.path, depth + 1);
        } else {
          rows.push(row({ depth, label: e.name, rel: e.path, kind: changes.get(e.path), onclick: () => openFile(e.path) }));
        }
      }
      if (d.truncated) rows.push(h('div', { class: 'ft-note' }, 'Only the first 3,000 items are shown.'));
    };
    walk('', 0);

    const scroll = treeEl.scrollTop;
    treeEl.replaceChildren(...rows);
    treeEl.scrollTop = scroll;
  }

  function renderPath() {
    if (!active) return pathEl.replaceChildren();
    const kind = changes.get(active.path);
    const viewingAgent = sources.find((s) => s.id === sourceId)?.worktree;
    // replaceChildren() would print `undefined`/`false` as text, so drop the empty parts first.
    pathEl.replaceChildren(...[
      h('span', { class: 'fp-crumbs' }, active.path.split('/').join('  ›  ')),
      kind && h('span', { class: `fp-kind ${kind}` }, `${KIND_LABEL[kind] ?? kind}${viewingAgent ? ' by this agent' : ''}`),
      active.gone && h('span', { class: 'fp-kind deleted' }, 'Deleted since you opened it'),
      h('span', { class: 'fp-ro' }, 'Read-only'),
    ].filter(Boolean));
  }

  // ---------- wiring ----------
  sourceEl.addEventListener('change', () => switchSource(sourceEl.value));
  $('files-close').addEventListener('click', hide);
  $('files-refresh').addEventListener('click', async () => {
    for (const d of [...expanded]) await loadDir(d);
    await refreshChanges();
    if (active) {
      active.kind = null;
      await activate(active);
    }
    renderTree();
  });

  return {
    show,
    hide,
    toggle: (pid) => (open && pid === projectId ? hide() : show(pid)),
    isOpen: () => open,
    setProject,
    // Esc inside the editor first closes Monaco's own find box; only then the sheet.
    editorWantsEscape: () => Boolean(editorEl.querySelector('.find-widget.visible')),
  };
}
