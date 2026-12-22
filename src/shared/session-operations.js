// UI choices only. Main checks every operation against the current session.
export function replyMode(s, canOpen) {
  if (s.waitingFor === 'permission prompt') return null;
  if (s.capabilities.reply) return 'send';
  if (!canOpen || s.kind !== 'interactive') return null;
  if (s.rawState === 'done' || s.appState === 'idle' || s.appState === 'needs-you' || s.interrupted) return 'copy';
  return null;
}

// A manual paste should never contain a hidden Enter or terminal escape.
export const draftLine = text => text.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim();

export function stopMode(s, canOpen) {
  if (s.capabilities.stop) return 'stop';
  if (canOpen && s.kind === 'interactive' && (s.appState === 'working' || s.rawState === 'blocked')) return 'terminal';
  return null;
}

export function closeWarning({ resumed, codex, antigravity, resumedTool, background }) {
  if ((resumed && resumedTool === 'antigravity') || antigravity) {
    return 'Closing disconnects Antigravity. Work may stop unless its local server continues running. You can reopen a listed session from the sidebar.' +
      (resumed ? '' : ' Other programs in this terminal stop.');
  }
  if (resumed || codex) {
    return 'Closing disconnects Codex. Work may stop unless its background service is running. You can reopen a listed session from the sidebar.' +
      (resumed ? '' : ' Other programs in this terminal stop.');
  }
  if (background) return 'Closing ends Claude Code and other programs in this terminal. To continue after quitting BuildSpace, cancel and choose “Keep running after I close”.';
  return 'Closing ends this terminal and the programs running in it. Hide keeps the terminal open while BuildSpace runs.';
}
