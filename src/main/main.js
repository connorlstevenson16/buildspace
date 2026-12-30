import { createTeamController } from './team.js';
import { createCrew } from './crew.js';
import { copyWork } from './crew-copies.js';
import { typedByHand } from './crew-mail.js';
import { leadChats, quitIn } from './lead-chats.js';
import { createResources } from './resources.js';
import { parseCommands, runChecks } from './orchestration/checks.js';
import { queueNews } from './adapters/codex/queue.js';
import { changesIn, createCopyWatch } from './clash.js';
import { createLinks } from './link.js';
import { createLocks } from './locks.js';
import { bulkIn, createWorkspace, ignoreBulk, mergeSaved, reviewWorkspace, finishWorkspace, workspaceBusy, workspacePresent, workspaceChanges, verifyWorkspace, workspaceTip } from './workspaces.js';
import { mendWorkspace, repairWorkspace } from './mend.js';
import { pastSessions } from './history.js';
import { openSession } from './open-session.js';
import { createClosedChats, endChat } from './closed-chats.js';
import { sessionCapabilities } from './session-capabilities.js';
import { app, BrowserWindow, ipcMain, dialog, shell, Notification, screen, session, Menu } from 'electron';
import { transitions, sessionStates, sameWait, describe, shouldAlert, teamWants, createMissed } from './notify.js';
import { createModels } from './models.js';
import { removeStrayShortcuts } from './stray-shortcut.js';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { writeFileSync, existsSync } from 'node:fs';
import { openDb } from './db.js';
import { createClaudeCodeAdapter, childEnv, MAX_TASK_CHARS } from './adapters/claude-code/index.js';
import { createMonitor } from './monitor.js';
import { quitCleanly } from './quit.js';
import { createCodexAdapter } from './adapters/codex/index.js';
import { createAntigravityAdapter } from './adapters/antigravity/index.js';
import { combineAdapters } from './adapters/combined.js';
import { createTerminalHost } from './terminal.js';
import { createTrustWatch } from './trust-watch.js';
import * as git from './git.js';
import { createFinisher, resolveWorktree } from './finish.js';
import { readSettings, writeSetting } from './settings.js';
import { cleanDisplayName, matchProject, workspaceFor } from './state.js';
import { createShellClaudeWatch } from './shell-claude.js';
import { createCodexProcs, matchCodexTabs } from './codex-procs.js';
import { agyRunning, matchAntigravityTabs } from './antigravity-procs.js';
import { writeTerminalSettings } from './adapters/antigravity/terminal-settings.js';
import { cliFolder } from './crew-terminals.js';
import * as files from './files.js';
import * as preflight from './preflight.js';
import { writeFile } from 'node:fs/promises';
import * as platform from './platform.js';
import { APP_ID, PRODUCT_NAME, TOAST_CLSID, DB_FILE, dataFolder, migrateLegacyData } from './app-identity.js';

const here = import.meta.dirname;

// Developer switches that drive the app (answer the folder dialog, run script in the page, take a
// screenshot) only work in a dev copy (`npm start`), never in the installed app.
const devEnv = (name) => (app.isPackaged ? undefined : process.env[name]);

app.setName(PRODUCT_NAME);
// Git runs inside folders agents write to. See trustedSearch.
for (const [name, value] of Object.entries(platform.trustedSearch())) process.env[name] ??= value;

// No outbound network, enforced (see CLAUDE.md). BuildSpace's own code never connects anywhere;
// these also stop Chromium's built-in background traffic: proxy auto-detection (a "wpad" lookup on
// the local network), name lookups of any kind, component updates and reliability reports.
// Checked with --log-net-log: no sockets, no lookups.
app.commandLine.appendSwitch('no-proxy-server');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');

// Data folder: always %APPDATA%\BuildSpace (on a Mac: ~/Library/Application Support/BuildSpace;
// dev and installed share it), unless the
// BUDDY_DATA_DIR developer switch points somewhere else for testing.
// First run after the rename: move the old %APPDATA%\project-buddy folder over.
let dataMigration = 'none';
if (!process.env.BUDDY_DATA_DIR) {
  try {
    dataMigration = migrateLegacyData(app.getPath('appData'));
  } catch (err) {
    dataMigration = `failed: ${err?.message ?? err}`;
  }
}
app.setPath('userData', dataFolder(app.getPath('appData'), process.env.BUDDY_DATA_DIR));

// Only one copy at a time: a second launch just brings the open window to the front
// (two copies would fight over the cache folder and send every alert twice).
if (!devEnv('BUDDY_CAPTURE') && !app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

// Windows labels desktop alerts with the app's identity; without this they say "Electron".
// The installed app's Start-menu shortcut carries the same ID, which adds the name and icon.
if (platform.isWindows()) {
  app.setAppUserModelId(APP_ID);
  app.setToastActivatorCLSID(TOAST_CLSID); // matches the shortcuts, so Electron doesn't make an "Electron" one
}
const ICON = path.join(here, '..', '..', 'assets', 'icon.png');

let win = null;
let monitor = null;
let db = null;
let chats = null; // which ones the user closed
let terminals = null;
let finisher = null;
let teams = null;
let crew = null; // the orchestrator and agents, each in a terminal of its own
let links = null;
let copyWatch = null; // which copies would clash if they were merged now
let closeConfirmed = false; // you confirmed closing while plain terminals or unsaved files were open
let viewing = null; // the terminal on screen, as the page last said
let unsavedFiles = 0; // files with unsaved edits in the Files view (reported by the page)
// Claude Code sessions can be started, stopped and merged; Codex and Antigravity sessions are
// only watched (and reopened with `codex resume` / `agy --resume` in a visible tab).
const codexProcs = createCodexProcs({ log: (m) => log(m) });
const codexAdapter = createCodexAdapter({
  codexRunning: () => codexProcs.running(),
  env: () => childEnv(),
  log: (m) => log(m),
});
const antigravityAdapter = createAntigravityAdapter({
  agyRunning: () => {
    const procs = codexProcs.cached();
    return procs ? agyRunning(procs) : null;
  },
  env: () => childEnv(),
  log: (m) => log(m),
});
const claudeAdapter = createClaudeCodeAdapter();
const adapter = combineAdapters(claudeAdapter, [codexAdapter, antigravityAdapter], { log: (m) => log(m) });
const trustWatch = createTrustWatch();
const shellClaude = createShellClaudeWatch({ log: (m) => log(m) });
let shellClaudeNow = new Map(); // plain-terminal tab id -> the interactive claude session running in it
let shellCodexNow = new Map(); // plain-terminal tab id -> the Codex session running in it
let shellAgyNow = new Map(); // plain-terminal tab id -> the Antigravity session running in it
const codexBindings = new Map(), agyBindings = new Map();
let shellSessionsJson = '';
const shellOf = (key) => [shellClaudeNow, shellCodexNow, shellAgyNow].flatMap((map) => [...map]).find(([, s]) => s.key === key)?.[0] ?? null;
async function refreshShellSessions(sessions) {
  if (!terminals) return;
  const shells = terminals.list().filter((t) => t.kind === 'shell').map((t) => ({ id: t.id, pid: terminals.pidOf(t.id), cwd: t.cwd }));
  const [claude, procMatched] = await Promise.all([
    shellClaude.update(sessions, shells),
    shellWatched(sessions, shells).catch((err) => {
      log(`shell session check: ${errText(err)}`);
      return { codex: shellCodexNow, antigravity: shellAgyNow };
    }),
  ]);
  shellClaudeNow = claude;
  shellCodexNow = procMatched.codex;
  shellAgyNow = procMatched.antigravity;
  // The page only needs to know which tabs have one, which tool, and its name and activity.
  const forPage = {};
  for (const [tool, map] of [['claude', shellClaudeNow], ['codex', shellCodexNow], ['antigravity', shellAgyNow]]) {
    for (const [id, s] of map) {
      if (!terminals.pidOf(id)) { map.delete(id); continue; }
      chats.reopen(s.key);
      forPage[id] ??= { key: s.key, name: s.name, activity: s.activity, tool, background: sessionCapabilities(s).background };
    }
  }
  const json = JSON.stringify(forPage);
  if (json !== shellSessionsJson) {
    shellSessionsJson = json;
    send('shell:sessions', forPage);
  }
}
// Reading the process list starts PowerShell on Windows, so only do it when a Codex or Antigravity
// session is in the same folder as an open terminal.
async function shellWatched(sessions, shells) {
  const available = sessions.filter(s => !terminals.findByKey(s.key));
  const codex = available.filter((s) => s.tool === 'codex');
  const agy = available.filter((s) => s.tool === 'antigravity');
  const fold = (p) => path.resolve(String(p ?? '')).toLowerCase();
  const sharesFolder = (list) => list.some((s) => shells.some((t) => t.cwd && fold(t.cwd) === fold(s.cwd)));
  const needCodex = shells.length > 0 && sharesFolder(codex);
  const needAgy = shells.length > 0 && sharesFolder(agy);
  if (!needCodex && !needAgy) return { codex: new Map(), antigravity: new Map() };
  const procs = await codexProcs.get();
  if (!procs) return { codex: needCodex ? shellCodexNow : new Map(), antigravity: needAgy ? shellAgyNow : new Map() };
  return {
    codex: needCodex ? matchCodexTabs({ shells, procs, sessions: codex, bindings: codexBindings }) : new Map(),
    antigravity: needAgy ? matchAntigravityTabs({ shells, procs, sessions: agy, bindings: agyBindings }) : new Map(),
  };
}
const processAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const log = (msg) => console.log(`[buddy] ${msg}`);
const send = (channel, payload) => win?.webContents.send(channel, payload);

// ---- First-run checks (Claude Code installed, new enough, logged in; Git installed) ----
// Run at start. While anything is wrong, re-run every 15 s with a fresh PATH (see platform.js),
// so installing a missing program in another window is noticed without restarting the app.
let setup = { checked: false, items: [] };
let setupRun = null;
let setupTimer = null;
function checkSetup({ refreshPath = false } = {}) {
  setupRun ??= (async () => {
    if (refreshPath) {
      const fresh = await preflight.freshPath().catch(() => null);
      if (fresh) process.env.PATH = preflight.mergePath(fresh, process.env.PATH);
      adapter.resetExe();
    }
    const items = await preflight.runChecks({ env: childEnv() }).catch((err) => {
      log(`setup check failed: ${errText(err)}`);
      return setup.items;
    });
    const wasBroken = setup.items.length > 0;
    const changed = !setup.checked || JSON.stringify(items) !== JSON.stringify(setup.items);
    setup = { checked: true, items };
    if (changed) {
      log(`setup check: ${items.length ? items.map((i) => i.id).join(', ') : 'all good'}`);
      send('setup', setup);
    }
    if (wasBroken && !items.length) monitor?.poll().catch(() => {});
    clearTimeout(setupTimer);
    if (items.length) setupTimer = setTimeout(() => checkSetup({ refreshPath: true }), 15000);
    return setup;
  })().finally(() => {
    setupRun = null;
  });
  return setupRun;
}

// Window size/position from last time, if it still fits on a connected screen.
function savedBounds() {
  const b = db.getSetting('window.bounds');
  if (!b || !Number.isFinite(b.width) || !Number.isFinite(b.height)) return {};
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x < a.x + a.width - 100 && b.x + b.width > a.x + 100 && b.y >= a.y - 10 && b.y < a.y + a.height - 100;
  });
  return visible ? { x: b.x, y: b.y, width: b.width, height: b.height } : { width: b.width, height: b.height };
}

function createWindow() {
  const bounds = savedBounds();
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    ...bounds,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#0a0b0f',
    icon: ICON,
    title: PRODUCT_NAME,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  // The page only ever loads the app's own files. Anything else is refused before it starts
  // (the page's CSP already says the same; this is the second lock).
  win.webContents.session.webRequest.onBeforeRequest((details, cb) => {
    cb({ cancel: !/^(file|devtools|blob|data):/i.test(details.url) });
  });
  if (db.getSetting('window.maximized')) win.maximize();
  win.on('closed', () => { win = null; }); // work that is still ending must not reach for it
  win.on('close', (e) => {
    // Plain terminals die with the window, and unsaved edits would be lost: ask in the page first
    // (never a native dialog).
    const shells = terminals?.shellCount() ?? 0;
    const resumed = terminals?.resumeCount() ?? 0;
    const managed = adapter.managed.observations().length;
    if (!closeConfirmed && (managed || shells > 0 || resumed > 0 || unsavedFiles > 0)) {
      e.preventDefault();
      const resumedCodex = terminals?.list().filter((t) => t.kind === 'resume' && String(t.key ?? '').startsWith('codex-')).length ?? 0;
      const resumedAgy = terminals?.list().filter((t) => t.kind === 'resume' && String(t.key ?? '').startsWith('antigravity-')).length ?? 0;
      send('app:close-requested', {
        shells, managed, resumed,
        claudes: shellClaudeNow.size,
        codexes: shellCodexNow.size + resumedCodex,
        antigravities: shellAgyNow.size + resumedAgy,
        unsaved: unsavedFiles,
      });
      return;
    }
    db.putSetting('window.bounds', win.getNormalBounds());
    db.putSetting('window.maximized', win.isMaximized());
  });
  // The page never needs camera, microphone, screen capture, location, etc.
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  // Never navigate away or open new windows; external links go to the real browser.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // Surface page errors in the terminal that ran `npm start`.
  win.webContents.on('console-message', (e) => {
    if (e.level === 'warning' || e.level === 'error') log(`page ${e.level}: ${e.message} (${e.sourceId}:${e.lineNumber})`);
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    unsavedFiles = 0; // the page that held them is gone, and couldn't answer a close question
    log(`page crashed: ${d.reason}`);
  });
  win.loadFile(path.join(here, '..', 'renderer', 'index.html'));
}

const projectById = (id) => db.listProjects().find((p) => p.id === Number(id)) ?? null;
const errText = (err) => String(err?.message ?? err);

function registerIpc() {
  const locks = createLocks();
  teams = createTeamController({ db, monitor, managed: adapter.managed, locks, notify: teamAlert,
    busyIn: async (p, w) => workspaceBusy(p, w, terminals.list(), await adapter.list(), unsavedFiles),
    changed: () => {} });
  teams.work.recover().catch(err => log('checking team workspaces failed: ' + errText(err)));
  const copyBusy = (p, w) => async () => workspaceBusy(p, w, terminals.list(), await adapter.list(), unsavedFiles);
  // Finish or undo whatever a crash cut off. What needs a decision waits for Review on its row.
  for (const p of db.listProjects()) for (const w of p.workspaces.filter((w) => w.step)) {
    locks.run(p.id, () => mendWorkspace(db, p, w, copyBusy(p, w)))
      .then((left) => log('interrupted copy ' + w.id + ': ' + (left ? left.kind : 'whole') + (left?.left ? ', but these folders could not be opened and stay: ' + left.left.join(', ') : '')), (err) => log('mending a copy failed: ' + errText(err)))
      .finally(() => monitor.refresh());
  }
  links = createLinks({ root: path.join(app.getPath('userData'), 'link'), handle: (id, request, req) => crew.handle(id, request, req), settled: (id, req, taken) => crew.settle(id, req, taken), asks: (id, yes) => crew.asks(id, yes), log });
  const resources = createResources();
  setInterval(() => resources.look(), 3000).unref();
  const models = createModels({ env: () => childEnv() });
  copyWatch = createCopyWatch({ project: projectById, changed: sendCopies, log });
  crew = createCrew({ store: db.crew(), copies: { latest: copyWatch.latest, fresh: copyWatch.fresh, text: changesIn }, projects: () => db.listProjects(), terminals, links, env: () => childEnv(), log,
    agySettings: (edits) => writeTerminalSettings(path.join(app.getPath('userData'), 'terminal-settings'), { edits, cli: cliFolder }),
    // A subagent's copy starts from its agent's last commit, anyone else's from the project's.
    copy: (project, name, from) => locks.run(project.id, async () => {
      const p = projectById(project.id);
      const w = from && p.workspaces.find((w) => w.id === from);
      if (from && !w) throw new Error('Your own copy of the project is gone.');
      if (w) await verifyWorkspace(p, w);
      return createWorkspace(db, p, name, { ai: true, start: w ? await workspaceTip(w) : null });
    }),
    installed: async () => await adapter.managed?.installed?.() ?? null,
    models,
    // It goes on in a new terminal, so its old tab has nothing to show anymore.
    closedTerm: (term) => send('term:exit', { id: term, exitCode: 0, closedByApp: true }),
    closedChat: key => {
      chats.close(key);
      monitor.refresh().catch(err => log(errText(err)));
    },
    git: copyWork, checks: runChecks, resources, locked: (id, fn) => locks.run(id, fn),
    watching: (termId) => termId === viewing && windowFocused(),
    // The user told the orchestrator to merge an agent's work. crew-rules.js decides whether they really did.
    land: (id, copyId, commit) => locks.run(id, async () => {
      const p = projectById(id), w = owned(p, copyId);
      if (unsavedFiles) throw new Error('The user has edits in Files that aren’t saved yet. They have to be saved first.');
      const clash = (await copyWatch.fresh(id)).copies[w.id]?.clashes.find((c) => c.with === null);
      if (clash) return { base: w.base, clash: clash.files };
      const done = await mergeSaved(db, p, w, commit);
      copyWatch.fresh(id).catch(() => {}); // the others may clash with what was just merged
      monitor.refresh().catch(() => {});
      return done;
    }),
    // Codex has a command of its own for this. Claude Code is woken by its hook, and Antigravity by the end of its `buildspace wait`.
    wake: { codex: (m) => queueNews(m.session?.replace(/^codex-/, ''), { cwd: projectById(m.project)?.path, env: childEnv() }) },
    alert: (id, ev) => {
      const prefs = readSettings(db), p = projectById(id);
      if (!p || prefs['alerts.team'] === 'quiet') return;
      const text = { title: ev.title + ' · ' + p.name, body: ev.body ?? '' }, key = ev.session ?? crew.list(id).find((m) => m.kind === 'orchestrator')?.session ?? null;
      if (!shouldAlert(ev, prefs, windowFocused())) {
        // In the app already, but looking at something else: a note in the window instead of a desktop alert.
        if (ev.still && shouldAlert(ev, prefs, false)) missed.add(id + ' ' + ev.title, { text, key }, ev.still);
        if (ev.news && windowFocused() && shouldAlert(ev, prefs, false)) send('crew:news', { projectId: id, title: ev.title, body: ev.body ?? '', key: ev.session ?? null });
        return;
      }
      showAlert(text, key, prefs);
    },
    // A message that was really handed over, for the line between two planets.
    passed: (id, from, to) => send('crew:signal', { projectId: id, from, to }),
    // Codex and Antigravity want to be opened where the conversation was. Claude Code goes back there by itself.
    folderOf: (key) => { const s = monitor.findSession(key)?.session; return s && ['codex', 'antigravity'].includes(s.tool) && existsSync(s.cwd) ? s.cwd : null; },
    sessionIn: (termId) => (shellClaudeNow.get(termId) ?? shellCodexNow.get(termId) ?? shellAgyNow.get(termId))?.key ?? null,
    // Its own first words would be "run buildspace brief", so use the name it was given.
    named: (key, name) => { if (!db.displayName(key)) db.setDisplayName(key, name); },
    opened: (info) => send('crew:opened', info),
    changed: (id) => {
      send('crew:changed', crewNow(id));
      // A hook, plan decision or reading news changes the displayed state
      // even when the next provider poll returns exactly the same records.
      const snap = monitor.current();
      if (snap) send('snapshot', crew.settled(snap));
      sendCopies(id, copyWatch.latest(id));
    } });
  // What each copy's row shows: how much changed, clashes, and which AI could carry on in it.
  function sendCopies(id, found) {
    const copies = (projectById(id)?.workspaces ?? []).map((w) => {
      const c = found?.copies[w.id];
      return [w.id, { files: c?.files.length ?? null, aside: c?.aside ?? [], clashes: c?.clashes ?? [], tool: crew.whoIn(id, w.id), missing: !w.step && !workspacePresent(projectById(id), w) }];
    });
    send('copies:changed', { projectId: id, base: found?.base ?? null, copies: Object.fromEntries(copies) });
  }
  ipcMain.handle('crew:tools', async (_e, id) => ({ installed: await adapter.managed?.installed?.() ?? null, past: crew.past(Number(id))?.tool ?? null }));
  const crewNow = (id) => ({ projectId: id, members: crew.list(id), past: crew.past(id), team: crew.view(id) });
  ipcMain.handle('crew:list', (_e, id) => crewNow(Number(id)));
  // A plan from before a restart shows its models by name as soon as the AIs have listed them.
  models.look().then(() => { for (const p of db.listProjects()) send('crew:changed', crewNow(p.id)); }).catch((err) => log('listing models: ' + errText(err)));
  const crewHandler = (channel, fn) => ipcMain.handle(channel, async (_e, id, ...args) => {
    try {
      const project = projectById(id);
      if (!project) return { ok: false, error: 'Unknown project.' };
      return { ok: true, ...await fn(project, ...args) };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });
  crewHandler('crew:agent', async (p, name, tool) => {
    const info = await git.inspectFolder(p.path);
    if (!info.isRepo || !info.hasCommits) throw new Error('An agent works in its own copy, which needs a Git project with at least one commit. New terminal works without Git.');
    return crew.openAgent(p.id, { name: String(name ?? ''), tool: String(tool) });
  });
  // The page asked first: anything else running in that terminal stops with it.
  function clearEnded(projectId, copy = null) {
    const term = crew.endedIn(projectId, copy);
    if (term == null) return;
    terminals.close(term);
    send('term:exit', { id: term, exitCode: 0, closedByApp: true });
    crew.closed(term);
  }
  crewHandler('crew:reopen', async (p, copy) => {
    clearEnded(p.id, String(copy));
    return crew.reopen(p.id, String(copy));
  });
  // The user's own decisions about their team. Only this window can send them.
  crewHandler('team:mode', async (p, input) => {
    const tools = Array.isArray(input?.tools) ? input.tools.filter((t) => ['claude-code', 'codex', 'antigravity'].includes(t)) : [];
    if (input?.mode === 'autonomous' && !tools.length) throw new Error('Allow at least one AI.');
    const checks = typeof input?.checks === 'string' ? parseCommands(input.checks) : undefined;
    if (checks && (checks.length > 8 || checks.some((c) => c.length > 300))) throw new Error('Use at most 8 test commands of up to 300 characters.');
    const most = input?.most === null || input?.most === undefined ? input?.most : Number(input.most);
    if (most != null && !(Number.isInteger(most) && most > 0 && most < 1000)) throw new Error('Use a whole number, or leave it empty.');
    crew.user.setMode(p.id, { mode: String(input?.mode), tools, checks, most });
    return {};
  });
  crewHandler('team:decide', async (p, askId, yes) => { crew.user.decide(p.id, Number(askId), yes === true); return {}; });
  crewHandler('team:hold', async (p, what) => {
    if (what === 'pause') crew.user.pause(p.id);
    else if (what === 'resume') await crew.user.resume(p.id);
    else if (what === 'stop') return crew.user.stop(p.id);
    else throw new Error('Unknown action.');
    return {};
  });
  crewHandler('team:control', async (p, copy, take) => {
    if (take === true) await crew.user.takeControl(p.id, String(copy));
    else await crew.user.returnControl(p.id, String(copy));
    return {};
  });
  crewHandler('team:cancel', async (p, task) => ({ text: crew.user.cancel(p.id, Number(task)) }));
  crewHandler('crew:solve', async (p, copy) => {
    await copyWatch.fresh(p.id);
    return crew.askToSolve(p.id, String(copy));
  });
  ipcMain.handle('crew:open', async (_e, id, tool) => {
    try {
      const project = projectById(id);
      if (!project) return { ok: false, error: 'Unknown project.' };
      if (locks.busy(project.id)) return { ok: false, error: busyError };
      if (tool === null) clearEnded(project.id);
      return { ok: true, ...crew.openLead(project.id, tool === null ? null : String(tool)) };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });
  // ---- A chat the user already had becomes the orchestrator (see lead-chats.js) ----
  // The ordinary terminal it runs in, or null.
  async function chatsIn(p) {
    const sessions = monitor.current()?.projects.find((x) => x.id === p.id)?.sessions ?? [];
    const [codex, agy, kept] = await Promise.all([codexAdapter.history().catch(() => []), antigravityAdapter.history().catch(() => []), claudeAdapter.savedIn(p.path).catch(() => new Set())]);
    // Only what can really be opened again: Claude Code still has the conversation, or the other AI lists it.
    const saved = pastSessions(db, [...codex, ...agy]).filter((s) => s.projectId === p.id && (s.resumable || (s.tool === 'claude-code' && kept.has(s.key))));
    return leadChats({ sessions, saved, agents: crew.agents(p.id), lead: crew.leadNow(p.id)?.session ?? null, copies: p.workspaces.map((w) => w.name),
      here: (key) => shellOf(key) != null || !!terminals.findByKey(key) });
  }
  async function chatIn(p, key) {
    const chat = (await chatsIn(p)).find((c) => c.key === String(key));
    if (!chat) throw new Error('That chat is no longer listed in this project.');
    if (chat.cannot) throw new Error(chat.cannot);
    return chat;
  }
  crewHandler('lead:chats', async (p) => ({ chats: await chatsIn(p) }));
  crewHandler('lead:about', async (p, key) => {
    const chat = await chatIn(p, key);
    return { chat, own: await copyWork.standing(p, chat.worktree).catch(() => null), replaces: !!crew.leadNow(p.id) };
  });
  async function closeChat(chat) {
    const found = monitor.findSession(chat.key), s = found?.session;
    if (!s) return;
    if (s.shortId && (s.tool ?? 'claude-code') === 'claude-code' && s.kind === 'background') {
      if (s.state !== 'stopped') await adapter.stop(s).catch((err) => { if (s.pid) throw err; }); // without a process there may be nothing to stop
      terminals.closeForSession(s.shortId);
      for (let i = 0; i < 20 && s.pid && processAlive(s.pid); i++) await new Promise((r) => setTimeout(r, 250));
      if (s.pid && processAlive(s.pid)) throw new Error('It didn’t stop, so nothing was changed. Try again in a moment.');
      return;
    }
    const view = terminals.findByKey(chat.key), shell = shellOf(chat.key);
    if (view) {
      terminals.close(view.id);
      send('term:exit', { id: view.id, exitCode: 0, closedByApp: true });
    } else if (shell != null) {
      const gone = s.tool === 'codex' || s.tool === 'antigravity' ? async () => {
        const procs = await codexProcs.get(1000), at = [{ id: shell, pid: terminals.pidOf(shell), cwd: terminals.list().find((t) => t.id === shell)?.cwd }];
        return !!procs && !(s.tool === 'codex' ? matchCodexTabs({ shells: at, procs, sessions: [s] }) : matchAntigravityTabs({ shells: at, procs, sessions: [s] })).size;
      } : null;
      if (!(gone ? await quitIn((text) => terminals.write(shell, text), gone, { tries: 6, every: 1000 }) : await endClaude(shell, s, { ownTree: !!chat.worktree }))) throw new Error('It didn’t close, so nothing was changed. Type /exit in its terminal, then try again.');
    }
  }
  const taking = new Set(); // one at a time, so a second click can't open the same conversation twice
  crewHandler('lead:use', async (p, key) => {
    if (locks.busy(p.id)) throw new Error(busyError);
    if (taking.has(p.id)) throw new Error('That is already being done.');
    taking.add(p.id);
    try {
      const chat = await chatIn(p, key), now = crew.leadNow(p.id);
      if (now?.busy) throw new Error('Your current orchestrator is in the middle of something. Try again when it’s done.');
      log('making ' + chat.key + ' the orchestrator of project ' + p.id);
      if (!db.displayName(chat.key)) db.setDisplayName(chat.key, cleanDisplayName(chat.name)); // it keeps its own name
      await closeChat(chat);
      if (now) {
        terminals.close(now.term);
        send('term:exit', { id: now.term, exitCode: 0, closedByApp: true });
        crew.closed(now.term);
      }
      return crew.openLead(p.id, null, { tool: chat.tool, session: chat.key, worktree: chat.worktree });
    } finally {
      taking.delete(p.id);
      monitor.poll().catch(() => {});
    }
  });
  ipcMain.handle('snapshot:get', () => monitor.current() && crew.settled(monitor.current()));
  ipcMain.handle('setup:get', () => (setup.checked ? setup : checkSetup()));
  ipcMain.handle('setup:recheck', () => checkSetup({ refreshPath: true }));
  ipcMain.handle('ui:get-last-project', () => db.getSetting('ui.lastProject'));
  // "Open when I sign in" is Windows' own startup setting, so it's read live rather than stored.
  // Only meaningful for the installed app (a dev copy would register electron.exe).
  const loginItem = () => ({
    available: app.isPackaged,
    enabled: app.isPackaged && app.getLoginItemSettings().openAtLogin,
  });
  ipcMain.handle('login-item:set', (_e, enabled) => {
    if (!app.isPackaged) return { ok: false, error: 'Install the app to use this.' };
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled), path: process.execPath });
    return { ok: true, ...loginItem() };
  });
  ipcMain.handle('settings:get', () => ({
    settings: readSettings(db),
    loginItem: loginItem(),
    installed: app.isPackaged,
    dataFolder: app.getPath('userData'),
  }));
  ipcMain.handle('settings:set', (_e, key, value) => writeSetting(db, String(key), value));
  ipcMain.handle('settings:open-data-folder', () => shell.openPath(app.getPath('userData')));
  ipcMain.on('ui:set-last-project', (_e, id) => db.putSetting('ui.lastProject', id == null ? null : Number(id)));

  // ---- Add project: pick → inspect → (optional git setup steps you confirm) → save ----
  // Only folders you picked in the dialog (or the repo they sit in) are accepted by the steps below.
  const picked = new Set();
  const allowed = (dir) => typeof dir === 'string' && picked.has(path.resolve(dir).toLowerCase());
  const allow = (dir) => dir && picked.add(path.resolve(dir).toLowerCase());

  ipcMain.handle('project:pick', async () => {
    const res = devEnv('BUDDY_PICK_DIR') // dev switch: answer the folder dialog in automated tests
      ? { canceled: false, filePaths: [devEnv('BUDDY_PICK_DIR')] }
      : await dialog.showOpenDialog(win, { title: 'Choose a project folder', properties: ['openDirectory'] });
    if (res.canceled || !res.filePaths[0]) return null;
    const dir = res.filePaths[0];
    let info;
    try {
      info = await git.inspectFolder(dir);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      checkSetup({ refreshPath: true }); // git can't be run: bring up the setup card
      return { gitMissing: true };
    }
    allow(dir);
    allow(info.toplevel);
    return { dir, name: path.basename(dir), info };
  });
  ipcMain.handle('project:inspect', async (_e, dir) => {
    if (!allowed(dir)) return null;
    return { dir, name: path.basename(dir), info: await git.inspectFolder(dir) };
  });
  ipcMain.handle('project:preview', async (_e, dir) => (allowed(dir) ? git.previewFirstCommit(dir) : null));
  ipcMain.handle('project:setup', async (_e, dir, step) => {
    if (!allowed(dir)) return { ok: false, error: 'Unknown folder.' };
    try {
      if (step === 'init') await git.initRepo(dir);
      else if (step === 'first-commit') return { ok: true, ...(await git.firstCommit(dir)) };
      else if (step === 'ignore') await git.ignoreWorktrees(dir);
      else return { ok: false, error: 'Unknown step.' };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });
  ipcMain.handle('project:save', async (_e, dir) => {
    if (!allowed(dir)) return null;
    const project = db.addProject(path.basename(dir), dir);
    await monitor.refresh();
    return project;
  });
  ipcMain.handle('project:remove', async (_e, id) => {
    if (adapter.managed.observations().some(s => adapter.managed.find(Number(id), s.key))) {
      throw new Error('Close managed conversations before removing this project.');
    }
    db.removeProject(Number(id));
    await monitor.refresh();
  });
  ipcMain.handle('session:reviewed', async (_e, key, reviewed, completion) => {
    if (!monitor.findSession(String(key))?.capabilities.review) return;
    const row = monitor.current()?.projects.flatMap(p => p.sessions).find(s => s.key === key);
    if (!row || row.completion !== completion || row.rawState !== 'done') return;
    db.setReviewed(key, Boolean(reviewed), row.completion);
    await monitor.refresh();
  });

  // Rename an agent in BuildSpace only (its worktree, branch and Claude Code name are unchanged).
  ipcMain.handle('session:rename', async (_e, key, name) => {
    const found = monitor.findSession(String(key));
    if (!found) return { ok: false, error: 'That session is no longer listed.' };
    db.setDisplayName(found.session.key, cleanDisplayName(name));
    await monitor.refresh();
    return { ok: true };
  });

  const busyError = 'Another workspace operation is in progress. Try again in a moment.';
  const testingError = 'Tests are running in this workspace. Try again when they are done.';
  function workspaceHandler(channel, fn) {
    ipcMain.handle(channel, async (_event, projectId, ...args) => {
      const p = projectById(projectId);
      if (!p) return { ok: false, error: 'Unknown project.' };
      if (locks.busy(p.id)) return { ok: false, error: busyError };
      try {
        return { ok: true, ...await locks.run(p.id, () => fn(p, ...args)) };
      } catch (err) {
        return { ok: false, error: errText(err) };
      } finally {
        await monitor.refresh();
      }
    });
  }
  function owned(p, id) {
    const w = p.workspaces.find(w => w.id === id);
    if (!w) throw new Error('This workspace is no longer listed.');
    return w;
  }
  workspaceHandler('workspace:review', async (p, id, options) => {
    let w = owned(p, id);
    const wrong = await mendWorkspace(db, p, w, copyBusy(p, w));
    if (wrong) return { wrong: { ...wrong, base: w.base, root: w.root, branchName: w.branch } };
    w = owned(projectById(p.id), id);
    if (w.team && workspacePresent(p, w)) await teams.work.settle(p.id, w);
    // Thousands of new files are most likely packages. Ask before reading them all.
    if (options?.everything !== true) {
      const bulk = await bulkIn(p, w);
      if (bulk.folders.length) return { bulk };
    }
    const report = await reviewWorkspace(p, w);
    // Results belong to one exact commit, so later edits make them out of date.
    const ran = w.team ? null : crew.testsFor(p.id, w.id), tests = w.team ? db.orchestration(p.id).checkFor(report.tip) : ran?.commit ? ran : null;
    const steers = w.ai ? await copyWork.notableIn(w, report.tip, crew.view(p.id).checks).catch(() => null) : null;
    const found = (await copyWatch.fresh(p.id).catch(() => null))?.copies[w.id];
    const sessions = await adapter.list(), agent = crew.memberIn(p.id, w.id);
    return { ...report, tests: tests && { status: tests.status, output: tests.output.slice(-4000), stale: report.uncommitted.length > 0 || (!!ran && ran.commit !== report.tip) }, steers,
      clash: found?.clashes.find((c) => c.with === null)?.files ?? null,
      alsoIn: (found?.clashes ?? []).filter((c) => c.with !== null).map((c) => ({ name: p.workspaces.find((o) => o.id === c.with)?.name, files: c.files })),
      agent: agent && { name: agent.name, quiet: crew.quiet(agent) },
      closes: agent && onlyItsAgent(p, w, agent, sessions) ? agent.name : null,
      busy: workspaceBusy(p, w, terminals.list(), sessions, unsavedFiles) };
  });
  // The one thing keeping the copy in use is its own agent, and that agent has finished.
  const onlyItsAgent = (p, w, agent, sessions) => crew.quiet(agent) &&
    !workspaceBusy(p, w, terminals.list().filter((t) => t.id !== agent.term), sessions.filter((s) => s.key !== agent.session), unsavedFiles);
  async function closeItsAgent(p, w, options) {
    const agent = crew.memberIn(p.id, w.id);
    if (!agent) return;
    // Anything that would stop the merge has to come up while its terminal is still open.
    const report = await reviewWorkspace(p, w);
    if (report.version !== options.version) throw new Error('The workspace or project changed. Review it again.');
    if (options.action === 'merge' && report.blocked) throw new Error(report.blocked);
    const clash = options.action === 'merge' && (await copyWatch.fresh(p.id)).copies[w.id]?.clashes.find((c) => c.with === null);
    if (clash) throw new Error('This clashes with ' + report.base + ' now. Review it again.');
    if (!onlyItsAgent(p, w, agent, await adapter.list())) throw new Error(agent.name + ' is busy again. Review it when it’s done.');
    terminals.close(agent.term);
    send('term:exit', { id: agent.term, exitCode: 0, closedByApp: true });
    crew.closed(agent.term);
    for (let i = 0; i < 40 && workspaceBusy(p, w, terminals.list(), await adapter.list(), unsavedFiles); i++) await new Promise((r) => setTimeout(r, 300));
  }
  workspaceHandler('workspace:ignore', async (p, id) => {
    const w = owned(p, id), agent = crew.memberIn(p.id, w.id);
    if (agent && !crew.quiet(agent)) throw new Error(agent.name + ' is still working in this copy. Try again when it’s done.');
    await ignoreBulk(p, w);
    copyWatch.fresh(p.id).catch(() => {});
    return {};
  });
  workspaceHandler('workspace:repair', async (p, id, options) => {
    const w = owned(p, id);
    const done = await repairWorkspace(db, p, w, { action: String(options?.action), typed: options?.typed }, copyBusy(p, w));
    copyWatch.fresh(p.id).catch(() => {});
    return done;
  });
  workspaceHandler('workspace:finish', async (p, id, options) => {
    const w = owned(p, id);
    if (teams.work.testing(w.id) || (w.team === 'combined' && locks.busy('combine:' + p.id))) throw new Error('The team is adding work to this workspace. Try again when its tests are done.');
    if (options?.closeAgent === true && (options.action !== 'discard' || options.typed === w.name)) await closeItsAgent(p, w, options);
    const done = await finishWorkspace(db, p, w, options, async () => {
      const sessions = await adapter.list();
      if (projectById(p.id)?.path !== p.path) throw new Error('Project changed.');
      const busy = workspaceBusy(p, w, terminals.list(), sessions, unsavedFiles);
      if (busy) throw new Error(busy);
    });
    crew.copyFinished(p.id, w.id, options.action === 'merge');
    copyWatch.fresh(p.id).catch(() => {}); // the others may clash with what was just merged
    return done;
  });

  // ---- Files view. The page names a project and a source: 'project', or an agent's
  // session key for its worktree. The folder is always worked out here, never taken from the page.
  function fileSources(projectId) {
    const project = projectById(projectId);
    if (!project) return null;
    const list = [{ id: 'project', label: project.name, root: project.path, worktree: false }];
    const seen = new Set([path.resolve(project.path).toLowerCase()]);
    for (const w of project.workspaces) {
      if (workspacePresent(project, w)) list.push({ id: w.id, label: w.name, root: w.root, worktree: true, workspace: w });
    }
    const sessions = monitor.current()?.projects.find((p) => p.id === project.id)?.sessions ?? [];
    for (const s of sessions) {
      if (s.workspaceId) continue;
      const found = monitor.findSession(s.key);
      if (!found) continue;
      const wt = resolveWorktree(found.session, found.project, found.rememberedWorktree);
      if (!wt || !git.insideWorktreesDir(project.path, wt) || !existsSync(wt)) continue;
      const k = path.resolve(wt).toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      list.push({ id: s.key, label: s.name, root: wt, worktree: true });
    }
    // Dev switch for screenshot runs: a worktree folder treated as an agent's copy, so the Files
    // view can be checked without starting a real agent. Same rule: only under .claude/worktrees.
    const devWt = devEnv('BUDDY_DEV_WORKTREE');
    if (devWt && git.insideWorktreesDir(project.path, devWt) && existsSync(devWt) && !seen.has(path.resolve(devWt).toLowerCase())) {
      list.push({ id: 'dev-worktree', label: path.basename(devWt), root: devWt, worktree: true });
    }
    return { project, list };
  }
  const fileRoot = (projectId, sourceId) => fileSources(projectId)?.list.find((x) => x.id === String(sourceId)) ?? null;
  ipcMain.handle('files:sources', (_e, projectId) =>
    fileSources(projectId)?.list.map(({ id, label, worktree }) => ({ id, label, worktree })) ?? []);
  ipcMain.handle('files:list', async (_e, projectId, sourceId, rel) => {
    const src = fileRoot(projectId, sourceId);
    return src ? files.listDir(src.root, String(rel ?? '')) : { ok: false, error: 'That copy of the project is gone.' };
  });
  ipcMain.handle('files:read', async (_e, projectId, sourceId, rel) => {
    const src = fileRoot(projectId, sourceId);
    return src ? files.readFile(src.root, String(rel ?? '')) : { ok: false, error: 'That copy of the project is gone.' };
  });
  ipcMain.handle('files:stat', async (_e, projectId, sourceId, rel) => {
    const src = fileRoot(projectId, sourceId);
    return src ? files.statFile(src.root, String(rel ?? '')) : null;
  });
  // Saving from the editor. Same rule as reading: the page names a project (or agent) and a path
  // inside it, never a folder. files.writeFile refuses anything outside it, and .git.
  ipcMain.handle('files:write', async (_e, projectId, sourceId, rel, text, expected, force) => {
    const src = fileRoot(projectId, sourceId);
    if (!src) return { ok: false, error: 'That copy of the project is gone.' };
    if (locks.busy(Number(projectId))) return { ok: false, error: busyError };
    if (src.workspace && teams.work.testing(src.workspace.id)) return { ok: false, error: testingError };
    const seen = expected && Number.isFinite(expected.size) && Number.isFinite(expected.mtimeMs) ? { size: expected.size, mtimeMs: expected.mtimeMs } : null;
    return files.writeFile(src.root, String(rel ?? ''), text, seen, { force: force === true });
  });
  // How many open files have unsaved edits, so closing the window can ask first.
  ipcMain.on('files:unsaved', (_e, n) => {
    unsavedFiles = Number.isInteger(n) && n > 0 ? n : 0;
  });
  // What's changed: your uncommitted edits for the project, or everything an agent changed in its copy.
  ipcMain.handle('files:changes', async (_e, projectId, sourceId) => {
    const found = fileSources(projectId);
    const src = found?.list.find((x) => x.id === String(sourceId));
    if (!src) return [];
    try {
      let changed;
      if (src.workspace) {
        changed = (await workspaceChanges(found.project, src.workspace)).files;
      } else if (src.worktree) {
        const rep = await git.worktreeReport(found.project.path, src.root);
        changed = [...rep.committed, ...rep.uncommitted];
      } else {
        const out = await git.git(src.root, ['status', '--porcelain=v1', '-uall']);
        changed = out.code === 0 ? git.parseStatus(out.stdout).filter((f) => !/^\.claude\/worktrees\//.test(f.path)) : [];
      }
      const byPath = new Map();
      for (const f of changed) byPath.set(f.path.replace(/^"|"$/g, ''), f.kind);
      return [...byPath].slice(0, 2000).map(([p, kind]) => ({ path: p, kind }));
    } catch {
      return [];
    }
  });

  // ---- New terminal: a plain shell (PowerShell; your login shell on a Mac) in the project folder. You type claude, codex… yourself.
  // The API key is still kept out, so a `claude` typed here uses your Claude Code login.
  ipcMain.handle('shell:open', async (_e, projectId, workspaceId) => {
    const project = projectById(projectId);
    if (!project) return { ok: false, error: 'Unknown project.' };
    const sh = platform.shellSpec({ env: childEnv() });
    try {
      const w = workspaceId == null ? null : owned(project, workspaceId);
      if (w) await verifyWorkspace(project, w);
      if (locks.busy(project.id)) return { ok: false, error: busyError };
      if (w && teams.work.testing(w.id)) return { ok: false, error: testingError };
      const spec = { file: sh.file, args: sh.args, cwd: w?.root ?? project.path, env: sh.env };
      return { ok: true, termId: terminals.open(spec, { label: `shell ${project.name}`, kind: 'shell' }) };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });
  // Ask it to quit the normal way first (Ctrl+C twice), then make sure. → is it gone?
  // A chat with its own worktree is ended directly: quitting removes a worktree without changes,
  // and offers to delete one with changes in it.
  async function endClaude(id, s, { ownTree = false } = {}) {
    if (!ownTree && await quitIn((text) => terminals.write(id, text), () => !processAlive(s.pid))) return true;
    log(`ending claude ${s.pid}` + (ownTree ? '' : ', which didn’t exit on Ctrl+C'));
    await platform.forceStop(s.pid);
    for (let i = 0; i < 20 && processAlive(s.pid); i++) await new Promise((r) => setTimeout(r, 250));
    return !processAlive(s.pid);
  }
  // Move to background: the `claude` running in a plain terminal ends there and continues as a
  // background agent under the same id (SPIKE.md #11), so it outlives the app. Always manual mode.
  ipcMain.handle('shell:to-background', async (_e, termId, key) => {
    const id = Number(termId);
    const s = shellClaudeNow.get(id);
    if (!s || s.key !== key || !sessionCapabilities(s).background || !terminals.pidOf(id)) return { ok: false, error: 'No Claude Code session is running in this terminal.' };
    if (!db.listProjects().some((p) => matchProject(s.cwd, [p]))) return { ok: false, error: 'That session isn’t in one of your projects.' };
    log(`moving ${s.key} (pid ${s.pid}) from terminal ${id} to the background`);
    if (!(await endClaude(id, s))) return { ok: false, error: 'It didn’t stop, so nothing was changed. Try typing /exit in the terminal first.' };
    let moved;
    try {
      moved = await adapter.resumeInBackground(s.key, s.cwd);
      log(`moved to the background as ${moved.shortId}`);
      shellClaudeNow.delete(id);
      // `--bg --resume` names it by its id; keep the name it had (unless you already renamed it).
      if (s.name && !db.displayName(s.key)) db.setDisplayName(s.key, cleanDisplayName(s.name));
      monitor.poll().catch(() => {});
      const spec = await adapter.attachSpec({ shortId: moved.shortId, cwd: s.cwd });
      const attachId = terminals.open(spec, { label: `attach ${moved.shortId}`, shortId: moved.shortId, replaceShellId: id });
      return { ok: true, shortId: moved.shortId, name: db.displayName(s.key) ?? moved.shortId, termId: attachId };
    } catch (err) {
      log(`move to background failed: ${errText(err)}`);
      if (moved) return { ok: false, error: 'The background session started but its tab could not open. Cancel and select the session in the sidebar.' };
      return { ok: false, error: `${errText(err)}\n\nThe conversation is saved: run \`claude --resume\` in the terminal to pick it up.` };
    }
  });

  // Closing the window ends plain terminals, so the page asks first (agents keep running).
  ipcMain.handle('app:confirm-close', () => {
    closeConfirmed = true;
    win?.close();
  });

  // ---- Claude Code agent: start a background session in its own worktree, then attach to it ----
  ipcMain.handle('session:new', async (_e, projectId, name, task) => {
    const project = projectById(projectId);
    if (!project) return { ok: false, error: 'Unknown project.' };
    task = typeof task === 'string' ? task.trim() : '';
    if (task.length > MAX_TASK_CHARS) return { ok: false, error: 'That task is very long. Start the agent with a shorter one and paste the rest in its terminal.' };
    name = typeof name === 'string' ? name : null;
    const t0 = Date.now();
    log(`starting a session in ${project.path}`);
    try {
      const started = await adapter.start(project.path, { name, task: task || null });
      log(`started ${started.shortId} (${started.name}) in ${Date.now() - t0} ms`);
      monitor.poll().catch(() => {});
      const spec = await adapter.attachSpec({ shortId: started.shortId, cwd: project.path });
      const termId = terminals.open(spec, { label: `attach ${started.shortId}`, shortId: started.shortId });
      return { ok: true, ...started, termId };
    } catch (err) {
      log(`start ended after ${Date.now() - t0} ms: ${err?.code ?? ''} ${errText(err)}`);
      if (err?.code === 'TRUST_REQUIRED') return { ok: false, trustRequired: true };
      log(`start failed: ${errText(err)}`);
      return { ok: false, error: errText(err) };
    }
  });

  // One-time folder trust: plain interactive `claude` in the project. Once you choose "Yes", the
  // monitor sees it (trust-watch.js) and ends it, so you're never left typing into it; the page then
  // starts the agent you asked for. Choosing "No" or typing /exit ends it too.
  ipcMain.handle('trust:open', async (_e, projectId) => {
    const project = projectById(projectId);
    if (!project) return { ok: false, error: 'Unknown project.' };
    const spec = await adapter.trustSpec(project.path);
    const termId = terminals.open(spec, { label: `trust ${project.name}`, onExit: () => trustWatch.remove(termId) });
    trustWatch.add(termId, terminals.pidOf(termId));
    monitor.poll().catch(() => {});
    return { ok: true, termId };
  });

  ipcMain.handle('session:history', async () => {
    const [codexHist, agyHist] = await Promise.all([
      codexAdapter.history().catch(() => []),
      antigravityAdapter.history().catch(() => []),
    ]);
    return pastSessions(db, [...codexHist, ...agyHist]);
  });
  ipcMain.handle('term:open', async (_e, key, historyProject) => {
    try {
      key = String(key);
      const historical = historyProject != null && !monitor.findSession(key)
        ? key.startsWith('antigravity-')
          ? await antigravityAdapter.historicalSession(key)
          : await codexAdapter.historicalSession(key)
        : null;
      const lookup = { findSession(id) {
        const current = monitor.findSession(id);
        if (current || !historical || id !== historical.key) return current;
        const project = matchProject(historical.cwd, db.listProjects());
        if (project?.id !== historyProject) return null;
        return { session: historical, project, capabilities: sessionCapabilities(historical) };
      } };
      const found = lookup.findSession(key);
      if (!found || (historyProject != null && historyProject !== found.project.id)) {
        return { ok: false, error: 'This session is no longer available in that project.' };
      }
      const w = workspaceFor(found.session.cwd, found.project);
      if (w) await verifyWorkspace(found.project, w);
      const opened = await openSession(key, { monitor: lookup, terminals, adapter,
        folderExists: dir => !locks.busy(found.project.id) && existsSync(dir) });
      if (opened.ok) {
        chats.reopen(key);
        monitor.refresh().catch(err => log(errText(err)));
      }
      return opened;
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });
  ipcMain.on('term:input', (_e, id, data) => {
    if (typedByHand(data)) crew.typed(Number(id));
    terminals.write(id, data);
  });
  ipcMain.on('term:viewing', (_e, id) => {
    viewing = Number.isInteger(id) ? id : null;
    if (viewing !== null && windowFocused()) crew.looked(viewing);
  });
  ipcMain.on('term:resize', (_e, id, cols, rows) => terminals.resize(id, cols, rows));
  ipcMain.handle('term:close', (_e, id) => {
    trustWatch.remove(Number(id));
    terminals.close(Number(id));
    crew.closed(Number(id));
  });

  // Quick reply: type a message into a session that's waiting for one. Never for permission prompts.
  ipcMain.handle('session:reply', async (_e, key, text) => {
    const found = monitor.findSession(String(key));
    const msg = String(text ?? '').trim();
    if (!found) return { ok: false, error: 'That session is no longer running here.' };
    if (!msg) return { ok: false, error: 'Type a message first.' };
    if (msg.length > 4000) return { ok: false, error: 'That message is too long for a quick reply; open the terminal instead.' };
    if (found.session.waitingFor === 'permission prompt') {
      return { ok: false, error: 'It’s asking for permission. Review that in the terminal so you can see exactly what it wants to do.' };
    }
    if (!found.capabilities.reply) return { ok: false, error: 'Quick reply is unavailable. Use the terminal instead.' };
    const stillAllowed = () => {
      const current = monitor.findSession(found.session.key);
      return current?.capabilities.reply && current.session.shortId === found.session.shortId;
    };
    try {
      const spec = await adapter.attachSpec(found.session);
      if (!spec || !stillAllowed()) return { ok: false, error: 'Open the terminal to reply.' };
      const tab = terminals.findBySession(found.session.shortId);
      if (tab) {
        await terminals.typeInto(tab.id, msg, stillAllowed); // already open in a tab: type straight into it
      } else {
        await terminals.sendOnce(spec, msg, stillAllowed);
      }
      db.setReviewed(found.session.key, false);
      monitor.poll().catch(() => {});
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  ipcMain.handle('session:stop', async (_e, key) => {
    const found = monitor.findSession(String(key));
    if (!found) return { ok: false, error: 'That session is no longer running here.' };
    if (!found.capabilities.stop) return { ok: false, error: 'This session cannot be stopped here.' };
    try {
      await adapter.stop(found.session);
      terminals.closeForSession(found.session.shortId);
      monitor.poll().catch(() => {});
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  // Close a chat for good: end it if it runs in the background, close its view and take it off the
  // list. The conversation and its folder stay.
  ipcMain.handle('session:close', async (_e, key) => {
    key = String(key);
    const found = monitor.findSession(key);
    if (!found) return { ok: false, error: 'That chat is no longer listed.' };
    if (!found.capabilities.close) return { ok: false, error: 'This chat can’t be closed from here. Close it in its own terminal.' };
    const { session } = found;
    try {
      if (!await endChat(session, adapter)) return { ok: false, error: 'It didn’t stop. Try again in a moment.' };
      if (session.shortId) terminals.closeForSession(session.shortId);
      const view = terminals.findByKey(key);
      if (view) terminals.close(view.id);
      // A program writes its last lines while it closes. Those don't mean that it came back.
      if (found.capabilities.resume) await new Promise((r) => setTimeout(r, 1500));
      chats.close(key);
      await monitor.poll();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  // ---- Finish a completed agent: review → merge / discard (each confirmed in the app first) ----
  async function finishTarget(key) {
    const found = monitor.findSession(String(key));
    if (!found?.capabilities.inspectChanges) return null;
    const wt = resolveWorktree(found.session, found.project, found.rememberedWorktree);
    return { ...found, wt };
  }
  ipcMain.handle('finish:inspect', async (_e, key, review) => {
    const t = await finishTarget(key);
    if (!t) return { ok: false, error: 'That session is no longer listed.' };
    return finisher.inspect(t.session, t.project, t.wt, review === true);
  });
  // A failure comes back as a plain message for the card, never as a raw "Error invoking remote method".
  async function finishStep(what, key, run) {
    const t = await finishTarget(key);
    if (!t) return { ok: false, error: 'That session is no longer listed.' };
    terminals.closeForSession(t.session.shortId);
    let res;
    try {
      res = await run(t);
    } catch (err) {
      res = { ok: false, error: errText(err) };
    }
    log(`finish/${what} ${t.session.shortId}: ${res.ok ? 'done' : res.error}`);
    await monitor.poll().catch(() => {});
    return res;
  }
  ipcMain.handle('finish:merge', (_e, key, version) => finishStep('merge', key, (t) => finisher.merge(t.session, t.project, t.wt, version)));
  ipcMain.handle('finish:discard', (_e, key) => finishStep('discard', key, (t) => finisher.discard(t.session, t.project, t.wt)));
  ipcMain.handle('finish:forget', (_e, key) => finishStep('forget', key, (t) => finisher.forgetOnly(t.session)));

  // Pop out: the same attach, in a real Windows Terminal window (Terminal.app on a Mac).
  ipcMain.handle('term:popout', async (_e, key) => {
    const found = monitor.findSession(String(key));
    if (!found?.capabilities.attach) return { ok: false, error: 'That session is no longer running here.' };
    const spec = await adapter.attachSpec(found.session);
    if (!spec) return { ok: false, error: 'This session lives in its own terminal window.' };
    terminals.closeForSession(found.session.shortId); // it moves to the other window
    if (!platform.isWindows()) {
      // Terminal.app runs a ".command" file opened with it (see platform.popoutScript).
      try {
        const file = path.join(app.getPath('temp'), `buildspace-popout-${String(found.session.shortId).replace(/[^0-9A-Za-z]/g, '')}.command`);
        await writeFile(file, platform.popoutScript(spec), { mode: 0o700 });
        spawn('open', [file], { detached: true, stdio: 'ignore' }).unref();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: errText(err) };
      }
    }
    // Windows Terminal reads ';' as "start another command", so a folder name containing one must be escaped.
    const wtArg = (a) => String(a).replace(/;/g, '\\;');
    const child = spawn('wt', ['-d', spec.cwd, spec.file, ...spec.args].map(wtArg), { env: spec.env, detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', () => {
      // No Windows Terminal: fall back to a classic console window.
      spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), ['/c', 'start', '""', spec.file, ...spec.args], { cwd: spec.cwd, env: spec.env, detached: true, stdio: 'ignore' }).unref();
    });
    child.unref();
    return { ok: true };
  });
}

// Electron makes an "Electron" Start-menu shortcut when an alert is shown (see stray-shortcut.js).
function cleanStrayShortcuts() {
  if (!platform.isWindows()) return;
  removeStrayShortcuts({
    dir: path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    exe: process.execPath,
    appId: APP_ID,
    keepName: PRODUCT_NAME,
    readLink: (file) => shell.readShortcutLink(file),
    log,
  });
}
function cleanStrayShortcutSoon() {
  for (const ms of [3000, 15000]) setTimeout(cleanStrayShortcuts, ms);
}

app.whenReady().then(() => {
  db = openDb(path.join(app.getPath('userData'), DB_FILE));
  chats = createClosedChats(db);
  adapter.bindManaged(db, { data: app.getPath('userData') });
  cleanStrayShortcuts();
  log(`data folder: ${app.getPath('userData')}${app.isPackaged ? ' (installed app)' : ''}`);
  if (dataMigration !== 'none') log(`old Project Buddy data: ${dataMigration}`);
  monitor = createMonitor({
    adapter,
    db,
    chats,
    log,
    // "+N files" badges: what a finished agent changed (committed + uncommitted), via git.
    changedFiles: async (session, project, remembered) => {
      const wt = resolveWorktree(session, project, remembered);
      if (!wt) return null;
      const rep = await git.worktreeReport(project.path, wt);
      return new Set([...rep.committed, ...rep.uncommitted].map((f) => f.path)).size;
    },
    // A trust tab's `claude` showing up in the list means you accepted the prompt: end it.
    onSessions: async (sessions) => {
      await refreshShellSessions(sessions).catch((err) => log(`shell session check: ${errText(err)}`));
      for (const id of trustWatch.accepted(sessions)) {
        log(`trust accepted in terminal ${id}`);
        terminals.end(id);
      }
    },
    ignore: (s) => trustWatch.isTrustSession(s), // never shown as an agent
    isOpen: key => !!terminals.findByKey(key) || shellOf(key) != null,
    onPoll: (snap) => {
      crew?.observe(snap);
      alertOnChanges(snap);
    },
    onSnapshot: (snap) => {
      send('snapshot', crew ? crew.settled(snap) : snap);
      copyWatch?.poll(snap.projects);
    },
  });
  terminals = createTerminalHost({ send, log });
  finisher = createFinisher({ adapter, log });

  registerIpc();
  // A Mac gets its own short menu (see platform.js); Windows keeps what it had.
  const menu = platform.appMenuTemplate(PRODUCT_NAME);
  if (menu) Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
  createWindow();
  // On a Mac the app starts with a bare PATH, so read the real one before looking for git or claude.
  if (platform.isWindows()) {
    monitor.start();
    checkSetup();
  } else {
    checkSetup({ refreshPath: true }).finally(() => monitor.start());
  }
  if (devEnv('BUDDY_CAPTURE')) captureForDev(devEnv('BUDDY_CAPTURE'), devEnv('BUDDY_CAPTURE_JS'));
  if (devEnv('BUDDY_TEST_ALERT')) {
    // dev switch: show one sample alert so you can check how Windows labels it
    setTimeout(() => {
      new Notification({ title: `✓ Test alert · ${PRODUCT_NAME}`, body: 'This is how agent alerts will look.' }).show();
      cleanStrayShortcutSoon();
    }, 2500);
  }
});

// ---- Desktop alerts: only for real changes, only when you're not already looking at the app ----
let lastStates = null;
const missed = createMissed(); // needs you, but came up while you were in the app
const windowFocused = () => Boolean(win?.isFocused()) && !devEnv('BUDDY_ALERT_WHEN_FOCUSED'); // dev switch for testing
function showAlert({ title, body }, key, prefs) {
  const n = new Notification({ title, body: body.slice(0, 300), silent: !prefs['alerts.sound'], icon: ICON });
  n.on('click', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    send('focus-session', key);
  });
  n.show();
  cleanStrayShortcutSoon();
  win?.flashFrame(true);
  log(`alert: ${title}`);
}
// A team's own news: work that passed, needs you or was paused.
function teamAlert({ project, kind, key, title, body }) {
  const prefs = readSettings(db);
  if (db.orchestration(project).preferences().notifications === 'inspect' || !shouldAlert({ kind }, prefs, windowFocused())) return;
  showAlert({ title, body }, key, prefs);
}
function alertOnChanges(snap) {
  const next = sessionStates(snap);
  if (lastStates) {
    const prefs = readSettings(db);
    const focused = windowFocused();
    for (const ev of transitions(lastStates, next)) {
      const project = snap.projects.find(p => p.sessions.some(s => s.key === ev.key));
      if (project && adapter.managed.find(project.id, ev.key)) {
        const api = db.orchestration(project.id);
        const { notifications } = api.preferences();
        const lead = api.snapshot().agents.some(a => !a.retired && a.kind === 'sun' && a.session_key === ev.key);
        // While a team works by itself it reports results, not every turn.
        if (ev.kind === 'finished' && (notifications === 'inspect' ||
            (notifications !== 'all' && (!lead || teams?.busy(project.id))))) continue;
        if (ev.kind === 'needs-you' && (notifications === 'inspect' ||
            (notifications === 'sun' && !lead && !adapter.managed.find(project.id, ev.key).pending().length))) continue;
      }
      const wanted = !project || teamWants(ev, crew?.roleOf(project.id, ev.key), prefs);
      if (!wanted || !shouldAlert(ev, prefs, focused)) {
        if (wanted && ev.kind === 'needs-you' && shouldAlert(ev, prefs, false)) missed.add(ev.key, { text: describe(ev), key: ev.key }, () => sameWait(lastStates.get(ev.key), ev));
        log(`alert skipped by settings: ${ev.kind} ${ev.name}`);
        continue;
      }
      showAlert(describe(ev), ev.key, prefs);
    }
  }
  lastStates = next;
  for (const { text, key } of missed.due(windowFocused())) showAlert(text, key, readSettings(db));
}

// BUDDY_CAPTURE=out.png [BUDDY_CAPTURE_JS="js to run in the page first"] → saves a screenshot, then quits.
async function captureForDev(out, js) {
  await new Promise((r) => setTimeout(r, 4000));
  if (js) {
    await win.webContents.executeJavaScript(js);
    await new Promise((r) => setTimeout(r, Number(devEnv('BUDDY_CAPTURE_WAIT') ?? 2500)));
  }
  const img = await win.webContents.capturePage();
  writeFileSync(out, img.toPNG());
  log(`captured ${out}`);
  closeConfirmed = true; // nobody is there to answer "close anyway?"
  app.quit();
}

quitCleanly(app, {
  async stop() {
    adapter.managed?.shutdown();
    crew?.shutdown(); // before the terminals go, so this doesn't look like every agent crashed
    monitor?.stop();
    teams?.work.stopTests();
    const gone = (await terminals?.closeAll()) ?? true;
    links?.close();
    db?.close(); // last: until here something may still save
    return gone;
  },
  // Everything is saved by now. The page's own small settings (sidebar width) are written out first.
  force() {
    log('a terminal did not end, so the app ends itself');
    session.defaultSession.flushStorageData();
    process.kill(process.pid, 'SIGKILL');
  },
  log,
});
