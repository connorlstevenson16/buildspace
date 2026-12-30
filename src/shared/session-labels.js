// Keep the task name primary. Provider and state form the same second line
// in the sidebar, on planets, and in terminal and notification text.
export function providerName(tool) {
  if (tool === 'claude-code' || tool === 'claude') return 'Claude Code';
  if (tool === 'codex') return 'Codex';
  if (tool === 'antigravity') return 'Antigravity';
  return 'Terminal';
}

export function sessionStatus(s) {
  if (s.closed) return 'Closed';
  if (s.interrupted) return 'Interrupted';
  if (s.problem?.limit) return 'Out of quota';
  if (s.rawState === 'done') return s.reviewed || s.appState === 'done' ? 'Reviewed' : 'Ready for review';
  if (s.appState === 'needs-you') {
    if (s.waitingFor === 'permission prompt') return 'Needs permission';
    if (s.waitingFor === 'your answer') return 'Needs an answer';
    return 'Needs you';
  }
  switch (s.appState) {
    case 'working': return 'Working';
    case 'idle': return 'Idle';
    case 'done': return 'Done';
    case 'failed': return 'Failed';
    case 'stopped': return 'Stopped';
    default: return 'Status unknown';
  }
}

export function attentionLine(sessions) {
  let waiting = 0, ready = 0;
  for (const s of sessions) {
    if (s.appState !== 'needs-you') continue;
    if (s.rawState === 'done') ready++;
    else waiting++;
  }
  return [waiting && `${waiting} ${waiting === 1 ? 'needs' : 'need'} you`, ready && `${ready} ready for review`].filter(Boolean).join(', ');
}

export function sessionLine(s) {
  return providerName(s.tool) + ' · ' + sessionStatus(s);
}

export function terminalAction(s, open) {
  if (s.waitingFor === 'permission prompt') return 'Review in terminal';
  if (open) return 'Go to terminal';
  return s.capabilities.resume ? 'Resume session' : 'Open terminal';
}
