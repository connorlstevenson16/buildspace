// Reuse an existing view even if another click opened it while attachSpec
// was resolving. Never attach or resume a session outside a tracked project.
export async function openSession(key, { monitor, terminals, adapter, folderExists }) {
  const found = monitor.findSession(key);
  if (!found) return { ok: false, error: 'This session is no longer listed.' };
  const { session, capabilities } = found;
  const how = (c) => c?.resume ? 'resume' : c?.attach || c?.reopen ? 'attach' : null;
  const mode = how(capabilities);
  if (!mode) return { ok: false, error: 'Use the original terminal for this session.' };
  const existing = () => mode === 'resume' ? terminals.findByKey(key) : terminals.findBySession(session.shortId);
  let tab = existing();
  if (!tab) {
    const spec = await adapter.attachSpec(session);
    const current = monitor.findSession(key);
    if (!spec || spec.cwd !== session.cwd || how(current?.capabilities) !== mode || current.project.id !== found.project.id ||
        current.session.cwd !== session.cwd || current.session.shortId !== session.shortId ||
        current.session.tool !== session.tool) {
      return { ok: false, error: 'This session changed. Open it again from the sidebar.' };
    }
    tab = existing();
    if (!tab) {
      if (!folderExists(spec.cwd)) return { ok: false, gone: true, error: 'The folder this chat worked in no longer exists.' };
      const resumeLabel = session.tool === 'antigravity' ? 'agy --resume ' + session.resumeId : 'codex resume ' + session.resumeId;
      const info = mode === 'resume'
        ? { kind: mode, key, label: resumeLabel }
        : { kind: mode, shortId: session.shortId, label: 'attach ' + session.shortId };
      return { ok: true, termId: terminals.open(spec, info) };
    }
  }
  return { ok: true, termId: tab.id, existing: true };
}
