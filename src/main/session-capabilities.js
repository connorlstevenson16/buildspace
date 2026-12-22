// Session actions are computed from main-process data only. A host tab can always
// be focused by the renderer, even when there is no way to reconnect to a session.
import { deriveState } from './state.js';

export function sessionCapabilities(s, workspace = null) {
  const claude = (s.tool ?? 'claude-code') === 'claude-code';
  const managed = claude && s.kind === 'background' && Boolean(s.shortId);
  const codexResume = s.tool === 'codex' && Boolean(s.resumeId) && s.key === `codex-${s.resumeId}`;
  const agyResume = s.tool === 'antigravity' && Boolean(s.resumeId) && s.key === `antigravity-${s.resumeId}`;
  const resume = codexResume || agyResume;
  const attach = managed && s.state !== 'stopped';
  const permission = s.waitingFor === 'permission prompt';
  const { appState } = deriveState(s);
  return {
    attach,
    reopen: managed && s.state === 'stopped', // attaching starts it again, so only when asked for
    resume,
    background: claude && s.kind === 'interactive' && s.pid != null,
    reply: attach && !permission && (appState === 'idle' || appState === 'needs-you'),
    stop: attach && s.pid != null,
    // Taking it off the list. Codex and Antigravity don't say whether they still run somewhere
    // else, so one that is in the middle of something stays.
    close: managed || (resume && appState !== 'working'),
    inspectChanges: !workspace && managed && (s.state === 'done' || s.state === 'stopped'),
    review: s.state === 'done',
    detectPermissions: claude || (resume && s.hookEvents === true),
    steps: claude || resume,
    helpers: claude || agyResume || (resume && s.hookEvents === true),
  };
}
