// The Files sheet: a file browser and editor for the open project, using VS Code's own editor
// (Monaco). "Viewing" switches between the project folder and an agent's own copy (its worktree).
// Files that changed are marked, and open files refresh when they change on disk.
// Editing: files save by themselves shortly after you stop typing, and when you leave the editor.
// A file that changed on disk while you were editing it is never overwritten or reloaded without
// your say: saving waits until you choose. Edits that couldn't be saved are never dropped without
// asking, whether you close the tab, switch copy or project, or close the app.
// The main process decides which folder each source is; this file only ever sends relative paths.
import { showModal } from './modal.js';
import { createAutosave } from './autosave.js';
import { keyText } from './shortcuts.js';

const $ = (id) => document.getElementById(id);
const POLL_MS = 2500; // open file changed on disk?
const SLOW_POLL_MS = 5000; // file list, changed files, agent list
const MAX_TABS = 12;
const MAX_CHANGED = 300; // rows under Changed; the files themselves are all in the list below it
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
  // { path, kind, size, mtimeMs, model?, viewState?, error?, gone?,
  //   editable, savedVersion, dirty (unsaved edits), diskChanged (changed on disk while dirty), saving, saveError }
  let tabs = [];
  let active = null;
  let editor = null;
  let monaco = null;
  let fastTimer = null;
  let slowTimer = null;
  let generation = 0; // bumps on project/source change, so late answers from the old one are ignored

  // ---------- open / close ----------
  async function show(pid, wantSource = null) {
    if (pid == null) return;
    if (pid !== projectId) {
      if (!(await confirmLeave())) return;
      reset(pid);
    }
    if (wantSource && wantSource !== sourceId) {
      if (!(await confirmLeave())) return;
      await switchSource(wantSource, { keepFile: false });
    }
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
    saveAll();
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
    reportUnsaved();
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
      if (sourceId !== 'project' && !unsavedTabs().length) await switchSource('project', { keepFile: true });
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
    reportUnsaved();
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
      // Too many tabs: close the oldest one you're not looking at (never one with unsaved edits).
      if (tabs.length > MAX_TABS) closeTab(tabs.find((x) => x !== t && x !== active && !x.dirty), { quiet: true });
    }
    await activate(t);
  }

  async function activate(t) {
    if (active && editor && active.model && editor.getModel() === active.model) active.viewState = editor.saveViewState();
    if (active && active !== t) autosave(active);
    active = t;
    renderTabs();
    renderTree();
    renderPath();
    if (t.kind == null) await load(t);
    if (active === t) {
      showActive();
      renderPath(); // now that it's loaded: Saved / Read-only
    }
  }

  async function load(t) {
    const g = generation;
    const typed = t.model?.getAlternativeVersionId();
    const res = await api.readFile(projectId, sourceId, t.path);
    if (g !== generation) return;
    if (t.model && t.model.getAlternativeVersionId() !== typed) return void (t.diskChanged = true); // you typed while it was read: keep that
    if (!res?.ok) {
      t.kind = 'error';
      t.error = res?.error ?? 'Couldn’t read this file.';
      return;
    }
    Object.assign(t, { kind: res.kind, size: res.size, mtimeMs: res.mtimeMs, gone: false, error: null, editable: res.editable !== false });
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
      const model = t.model;
      model.onDidChangeContent(() => {
        const dirty = model.getAlternativeVersionId() !== t.savedVersion; // undo back to the saved text = clean again
        if (dirty !== Boolean(t.dirty)) {
          t.dirty = dirty;
          dirtyChanged();
        }
        if (dirty) timing.touch(t);
        else timing.cancel(t);
      });
    }
    // What's in the editor now is what's on disk.
    t.savedVersion = t.model.getAlternativeVersionId();
    t.diskChanged = false;
    t.saveError = null;
    if (t.dirty) {
      t.dirty = false;
      dirtyChanged();
    }
  }

  // ---------- editing and saving ----------
  const unsavedTabs = () => tabs.filter((t) => t.dirty);
  // By itself, a save never asks anything and never replaces someone else's change.
  const autosave = (t) => (t?.dirty && !t.diskChanged ? save(t, { ask: false }) : null);
  const timing = createAutosave(autosave);
  const saveAll = () => Promise.all(unsavedTabs().map(autosave));
  function reportUnsaved() {
    api.setUnsavedCount?.(unsavedTabs().length); // so closing the window can ask first
  }
  function dirtyChanged() {
    reportUnsaved();
    renderTabs();
    renderPath();
  }

  // ask: false = called from inside a confirm card, which can't open a second card for a conflict.
  async function save(t, { force = false, ask = true } = {}) {
    while (t?.saving) {
      await t.saving; // one at a time, then see whether anything is left to save
      if (!tabs.includes(t)) return { ok: false, error: 'Not saved.' };
    }
    if (!t?.model || !t.editable) return { ok: false, error: 'Not saved.' };
    if (!t.dirty && !force) return { ok: true };
    timing.cancel(t);
    const g = generation;
    const version = t.model.getAlternativeVersionId();
    let done;
    t.saving = new Promise((resolve) => (done = resolve));
    t.saveError = null;
    renderPath();
    let res;
    try {
      res = await api.writeFile(projectId, sourceId, t.path, t.model.getValue(), { size: t.size, mtimeMs: t.mtimeMs }, force);
    } catch (err) {
      res = { ok: false, error: String(err?.message ?? err) };
    }
    t.saving = null;
    done();
    if (g !== generation) return { ok: false, error: 'Not saved.' };
    if (res?.ok) {
      Object.assign(t, { size: res.size, mtimeMs: res.mtimeMs, savedVersion: version, diskChanged: false, gone: false });
      t.dirty = t.model.getAlternativeVersionId() !== version; // you kept typing while it saved
      if (t.dirty) timing.touch(t);
      dirtyChanged();
      refreshChanges();
      return { ok: true };
    }
    if (res?.conflict) {
      // Someone else (an agent, another editor) changed the file since you opened it.
      t.diskChanged = true;
      renderPath();
      if (!ask) return { ok: false, error: 'it changed on disk. Cancel, then save it from the editor to choose what to keep.' };
      const choice = await showModal({
        icon: '!',
        color: '#fbbf24',
        title: `${basename(t.path)} changed on disk`,
        body: 'Something else changed this file after you opened it (an agent, or another editor). Saving now would replace those changes with yours.',
        actions: [
          { label: 'Cancel', kind: 'btn', value: null },
          { label: 'Reload it (lose my edits)', kind: 'danger', value: 'reload' },
          { label: 'Save mine anyway', kind: 'danger', value: 'overwrite' },
        ],
      });
      if (choice === 'overwrite') return save(t, { force: true });
      if (choice === 'reload') await reload(t);
      return { ok: false, error: 'Not saved.' };
    }
    t.saveError = res?.error ?? 'Couldn’t save this file.';
    renderPath();
    return { ok: false, error: t.saveError };
  }

  // Throw away what's in the editor and show the file as it is on disk.
  async function reload(t) {
    await load(t);
    if (t === active) showActive();
    renderTabs();
    renderPath();
  }

  // Before anything that would drop open files (switching copy or project): true = go ahead.
  async function confirmLeave() {
    await saveAll();
    const dirty = unsavedTabs();
    if (!dirty.length) return true;
    const names = dirty.map((t) => basename(t.path)).join(', ');
    const choice = await showModal({
      icon: '✎',
      color: '#fbbf24',
      title: dirty.length === 1 ? 'Save your changes first?' : `Save your changes to ${dirty.length} files first?`,
      body: `Your changes in ${names} couldn’t be saved by themselves, usually because something else changed the file too.`,
      actions: [
        { label: 'Cancel', kind: 'btn', value: null },
        { label: 'Discard changes', kind: 'danger', value: 'discard' },
        {
          label: dirty.length === 1 ? 'Save' : 'Save all',
          kind: 'primary-sm',
          busyLabel: 'Saving…',
          value: 'saved',
          run: async () => {
            for (const t of dirty) {
              const r = await save(t, { ask: false });
              if (!r.ok) return { ok: false, error: `${basename(t.path)}: ${r.error ?? 'not saved'}` };
            }
            return { ok: true };
          },
        },
      ],
    });
    if (choice === 'discard') for (const t of dirty) closeTab(t, { quiet: true });
    return Boolean(choice);
  }

  function ensureEditor() {
    if (editor) return;
    editor = monaco.editor.create(editorEl, {
      theme: 'buildspace',
      readOnly: false,
      readOnlyMessage: { value: 'This file can’t be edited here.' },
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
    editor.onDidBlurEditorText(() => autosave(active));
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save(active));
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
      editor.updateOptions({ readOnly: !t.editable });
      return;
    }
    placeholder.replaceChildren(
      h('div', { class: 'files-ph-card' },
        !t ? [h('b', {}, 'Pick a file on the left to view or edit it.'),
          h('span', {}, sources.length > 1 ? 'Switch “Viewing” at the top to browse a different working copy.' : 'Changed files are marked, open files update by themselves, and your edits save as you go.')]
          : t.kind === 'binary' ? [h('b', {}, 'This isn’t a text file.'), h('span', {}, 'Images and other binary files can’t be shown here.')]
          : t.kind === 'too-big' ? [h('b', {}, 'This file is too large to preview.'), h('span', {}, `It’s ${sizeText(t.size)}; the limit is 2 MB.`)]
          : t.kind === 'error' ? [h('b', {}, 'Can’t show this file.'), h('span', {}, t.error)]
          : [h('span', {}, 'Loading…')]),
    );
  }

  // Closing a tab from the UI: one with unsaved edits asks first.
  async function requestClose(t) {
    await autosave(t);
    if (t.dirty) {
      const choice = await showModal({
        icon: '✎',
        color: '#fbbf24',
        title: `Save your changes to ${basename(t.path)}?`,
        body: t.saveError ?? 'It wasn’t saved by itself because something else changed the file too.',
        actions: [
          { label: 'Cancel', kind: 'btn', value: null },
          { label: 'Discard changes', kind: 'danger', value: 'discard' },
          { label: 'Save', kind: 'primary-sm', busyLabel: 'Saving…', value: 'saved', run: () => save(t, { ask: false }) },
        ],
      });
      if (!choice) return;
    }
    closeTab(t);
  }

  function closeTab(t, { quiet = false } = {}) {
    if (!t) return;
    const i = tabs.indexOf(t);
    if (i < 0) return;
    timing.cancel(t);
    tabs.splice(i, 1);
    if (editor?.getModel() === t.model) editor.setModel(null);
    t.model?.dispose();
    if (t.dirty) reportUnsaved();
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
    const { mtimeMs, saving } = t;
    try {
      const st = await api.statFile(projectId, sourceId, t.path);
      if (t !== active || saving || t.saving || t.mtimeMs !== mtimeMs) return; // a save of ours came in between
      if (!st) {
        if (!t.gone) {
          t.gone = true;
          renderTabs();
          renderPath();
        }
      } else if (t.gone || st.mtimeMs !== t.mtimeMs || st.size !== t.size) {
        if (t.dirty) {
          // You have unsaved edits: keep them, and say the file changed instead of reloading it.
          if (!t.diskChanged) {
            t.diskChanged = true;
            renderPath();
          }
          return;
        }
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
    const wanted = sources.map((s) => `${s.id}\u0000${s.worktree ? `Copy · ${s.label}` : `${s.label} (project folder)`}`).join('\u0001');
    if (current !== wanted) {
      sourceEl.replaceChildren(...sources.map((s) =>
        h('option', { value: s.id }, s.worktree ? `Copy · ${s.label}` : `${s.label} (project folder)`)));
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
        onauxclick: (e) => { if (e.button === 1) requestClose(t); },
      },
      t.dirty && h('span', { class: 'tt-dirty', title: 'Unsaved changes' }, '●'),
      h('span', { class: 'tt-name' }, basename(t.path)),
      h('button', { class: 'tt-close', title: 'Close', 'aria-label': `Close ${basename(t.path)}`,
        onclick: (e) => { e.stopPropagation(); requestClose(t); } }, '✕'))));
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
      rows.push(h('button', { class: 'ft-row ft-switch', title: 'Back to the project folder itself', onclick: () => userSwitchSource('project') },
        h('span', { class: 'ft-caret' }, '←'), h('span', { class: 'ft-name' }, `Back to ${projectSrc?.label ?? 'the project'} (project folder)`)));
      rows.push(h('div', { class: 'ft-section static' }, `Working copy · ${sources.find((s) => s.id === sourceId)?.label ?? ''}`));
    } else if (agents.length) {
      rows.push(h('div', { class: 'ft-section static first' }, `Working copies (${agents.length})`));
      for (const a of agents) {
        rows.push(h('button', { class: 'ft-row ft-switch', title: `See the files in ${a.label}’s own copy of the project`, onclick: () => userSwitchSource(a.id) },
          h('span', { class: 'ft-caret' }, '◆'), h('span', { class: 'ft-name' }, a.label), h('span', { class: 'ft-go' }, 'Open ›')));
      }
      rows.push(h('div', { class: 'ft-section static' }, 'Project folder'));
    }

    if (changedList.length) {
      rows.push(h('button', { class: 'ft-section', onclick: () => { changesOpen = !changesOpen; renderTree(); } },
        h('span', { class: 'ft-caret' }, changesOpen ? '▾' : '▸'),
        viewingAgent ? `Changed in this copy (${changedList.length})` : `Changed (${changedList.length})`));
      if (changesOpen) {
        for (const [p, kind] of changedList.slice(0, MAX_CHANGED)) {
          const deleted = kind === 'deleted';
          rows.push(row({ depth: 1, label: p, rel: p, kind, dimmed: deleted,
            title: deleted ? `${p} (deleted)` : p,
            onclick: deleted ? undefined : () => openFile(p) }));
        }
        if (changedList.length > MAX_CHANGED) rows.push(h('div', { class: 'ft-note' }, `And ${(changedList.length - MAX_CHANGED).toLocaleString()} more. They’re marked in the list below.`));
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
      kind && h('span', { class: `fp-kind ${kind}` }, `${KIND_LABEL[kind] ?? kind}${viewingAgent ? ' in this copy' : ''}`),
      active.gone && h('span', { class: 'fp-kind deleted' }, 'Deleted since you opened it'),
      ...saveState(active),
    ].filter(Boolean));
  }

  // The right-hand end of the path bar: where the open file stands, and the button for it.
  function saveState(t) {
    if (t.kind !== 'text') return [h('span', { class: 'fp-ro' })];
    if (!t.editable) return [h('span', { class: 'fp-ro', title: 'It isn’t plain UTF-8 text, so saving it here could damage it.' }, 'Read-only')];
    const out = [];
    if (t.saveError) out.push(h('span', { class: 'fp-err', title: t.saveError }, t.saveError));
    if (t.diskChanged) {
      out.push(h('span', { class: 'fp-kind' }, 'Changed on disk'),
        h('button', { class: 'fp-btn', title: 'Show the file as it is on disk now. Your unsaved edits are dropped.', onclick: () => reload(t) }, 'Reload'));
    }
    if (t.saving || (t.dirty && !t.diskChanged && !t.saveError)) out.push(h('span', { class: 'fp-ro' }, 'Saving…'));
    else if (t.dirty) out.push(h('button', { class: 'fp-btn fp-save', title: keyText('Save (Ctrl+S)'), onclick: () => save(t) }, 'Save'));
    else if (!t.diskChanged) out.push(h('span', { class: 'fp-ro', title: 'Type to edit. Changes save by themselves.' }, 'Saved'));
    out[0].classList.add('fp-first'); // pushes the group to the right
    return out;
  }

  // Switching copy from the UI: unsaved edits are asked about first.
  async function userSwitchSource(id) {
    if (id !== sourceId && (await confirmLeave())) await switchSource(id);
    renderSources(); // puts the picker back if you cancelled
  }

  // ---------- wiring ----------
  sourceEl.addEventListener('change', () => userSwitchSource(sourceEl.value));
  $('files-close').addEventListener('click', hide);
  $('files-refresh').addEventListener('click', async () => {
    for (const d of [...expanded]) await loadDir(d);
    await refreshChanges();
    // An open file with unsaved edits is left alone (it shows "Changed on disk" if it differs).
    if (active && !active.dirty) {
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
    hasUnsaved: () => unsavedTabs().length > 0,
    // Save what can be saved without asking. → how many files are left with unsaved edits
    saveAll: async () => {
      await saveAll();
      return unsavedTabs().length;
    },
    confirmLeave, // ask about unsaved edits before leaving the project; true = go ahead
    // Esc inside the editor first closes Monaco's own find box; only then the sheet.
    editorWantsEscape: () => Boolean(editorEl.querySelector('.find-widget.visible')),
  };
}
