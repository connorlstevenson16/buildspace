// The only bridge between the page and the main process: a fixed, small set of functions.
const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('buddy', {
  platform: process.platform, // 'win32' or 'darwin': only used to word a few labels
  openLead: (projectId, tool) => ipcRenderer.invoke('crew:open', projectId, tool),
  leadChats: (projectId) => ipcRenderer.invoke('lead:chats', projectId),
  aboutChat: (projectId, key) => ipcRenderer.invoke('lead:about', projectId, key),
  useChat: (projectId, key) => ipcRenderer.invoke('lead:use', projectId, key),
  crewTools: (projectId) => ipcRenderer.invoke('crew:tools', projectId),
  crewList: (projectId) => ipcRenderer.invoke('crew:list', projectId),
  openAgent: (projectId, name, tool) => ipcRenderer.invoke('crew:agent', projectId, name, tool),
  reopenAgent: (projectId, copyId) => ipcRenderer.invoke('crew:reopen', projectId, copyId),
  askToSolve: (projectId, copyId) => ipcRenderer.invoke('crew:solve', projectId, copyId),
  onCopiesChanged: (cb) => subscribe('copies:changed', cb),
  onCrewOpened: (cb) => subscribe('crew:opened', cb),
  onCrewChanged: (cb) => subscribe('crew:changed', cb),
  onCrewSignal: (cb) => subscribe('crew:signal', cb),
  setTeamMode: (projectId, input) => ipcRenderer.invoke('team:mode', projectId, input),
  decideAsk: (projectId, askId, yes) => ipcRenderer.invoke('team:decide', projectId, askId, yes),
  holdTeam: (projectId, what) => ipcRenderer.invoke('team:hold', projectId, what),
  controlAgent: (projectId, copyId, take) => ipcRenderer.invoke('team:control', projectId, copyId, take),
  cancelTask: (projectId, taskId) => ipcRenderer.invoke('team:cancel', projectId, taskId),
  sessionHistory: () => ipcRenderer.invoke('session:history'),
  resumeHistory: (key, projectId) => ipcRenderer.invoke('term:open', key, projectId),
  getSnapshot: () => ipcRenderer.invoke('snapshot:get'),
  getSetup: () => ipcRenderer.invoke('setup:get'),
  recheckSetup: () => ipcRenderer.invoke('setup:recheck'),
  onSetup: (cb) => subscribe('setup', cb),
  onSnapshot: (cb) => subscribe('snapshot', cb),
  getLastProject: () => ipcRenderer.invoke('ui:get-last-project'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSetting: (key, value) => ipcRenderer.invoke('settings:set', key, value),
  openDataFolder: () => ipcRenderer.invoke('settings:open-data-folder'),
  setOpenAtLogin: (enabled) => ipcRenderer.invoke('login-item:set', enabled),
  setLastProject: (id) => ipcRenderer.send('ui:set-last-project', id),

  pickProject: () => ipcRenderer.invoke('project:pick'),
  inspectProject: (dir) => ipcRenderer.invoke('project:inspect', dir),
  previewFirstCommit: (dir) => ipcRenderer.invoke('project:preview', dir),
  setupProject: (dir, step) => ipcRenderer.invoke('project:setup', dir, step),
  saveProject: (dir) => ipcRenderer.invoke('project:save', dir),
  removeProject: (id) => ipcRenderer.invoke('project:remove', id),
  setReviewed: (sessionKey, reviewed) => ipcRenderer.invoke('session:reviewed', sessionKey, reviewed),
  renameSession: (sessionKey, name) => ipcRenderer.invoke('session:rename', sessionKey, name),

  newSession: (projectId, name, task) => ipcRenderer.invoke('session:new', projectId, name, task),
  openTrust: (projectId) => ipcRenderer.invoke('trust:open', projectId),

  reply: (sessionKey, text) => ipcRenderer.invoke('session:reply', sessionKey, text),
  stop: (sessionKey) => ipcRenderer.invoke('session:stop', sessionKey),
  onFocusSession: (cb) => subscribe('focus-session', cb),
  finishInspect: (sessionKey, value) => ipcRenderer.invoke('finish:inspect', sessionKey, value),
  finishMerge: (sessionKey, value) => ipcRenderer.invoke('finish:merge', sessionKey, value),
  finishDiscard: (sessionKey) => ipcRenderer.invoke('finish:discard', sessionKey),
  finishForget: (sessionKey) => ipcRenderer.invoke('finish:forget', sessionKey),

  fileSources: (projectId) => ipcRenderer.invoke('files:sources', projectId),
  listFiles: (projectId, sourceId, rel) => ipcRenderer.invoke('files:list', projectId, sourceId, rel),
  readFile: (projectId, sourceId, rel) => ipcRenderer.invoke('files:read', projectId, sourceId, rel),
  statFile: (projectId, sourceId, rel) => ipcRenderer.invoke('files:stat', projectId, sourceId, rel),
  fileChanges: (projectId, sourceId) => ipcRenderer.invoke('files:changes', projectId, sourceId),
  writeFile: (projectId, sourceId, rel, text, expected, force) => ipcRenderer.invoke('files:write', projectId, sourceId, rel, text, expected, force),
  setUnsavedCount: (n) => ipcRenderer.send('files:unsaved', n),

  reviewWorkspace: (projectId, id, options) => ipcRenderer.invoke('workspace:review', projectId, id, options),
  ignoreInWorkspace: (projectId, id) => ipcRenderer.invoke('workspace:ignore', projectId, id),
  repairWorkspace: (projectId, id, options) => ipcRenderer.invoke('workspace:repair', projectId, id, options),
  finishWorkspace: (projectId, id, options) => ipcRenderer.invoke('workspace:finish', projectId, id, options),
  openShell: (projectId, workspaceId) => ipcRenderer.invoke('shell:open', projectId, workspaceId),
  moveToBackground: (termId, key) => ipcRenderer.invoke('shell:to-background', termId, key),
  onShellSessions: (cb) => subscribe('shell:sessions', cb),
  onCloseRequested: (cb) => subscribe('app:close-requested', cb),
  confirmClose: () => ipcRenderer.invoke('app:confirm-close'),
  openTerminal: (sessionKey) => ipcRenderer.invoke('term:open', sessionKey),
  popOut: (sessionKey) => ipcRenderer.invoke('term:popout', sessionKey),
  closeTerminal: (id) => ipcRenderer.invoke('term:close', id),
  onTermEvicted: (cb) => subscribe('term:evicted', cb),
  termInput: (id, data) => ipcRenderer.send('term:input', id, data),
  termResize: (id, cols, rows) => ipcRenderer.send('term:resize', id, cols, rows),
  onTermData: (cb) => subscribe('term:data', cb),
  onTermExit: (cb) => subscribe('term:exit', cb),
});
