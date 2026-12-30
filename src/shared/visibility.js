// Which agents count as "finished" and get tucked away unless "Show finished" is on.
// Shared by the window and the tests (no Node or browser APIs here).
//
// Hidden: stopped agents, and finished agents you've already marked reviewed.
// Never hidden: anything working, waiting on you, failed, or finished-but-not-reviewed.
// A chat you closed isn't listed at all, whatever "Show finished" says. Session history has it.
export function isTuckedAway(s) {
  if (s.closed) return true;
  // An interrupted turn is still available for the user to resume.
  if (s.rawState === 'stopped') return !s.interrupted;
  if (s.rawState === 'done' && s.reviewed) return true;
  return false;
}

// Projects with their sessions filtered for display, plus how many were tucked away.
export function visibleProjects(projects, showFinished) {
  return projects.map((p) => {
    const listed = p.sessions.filter((s) => !s.closed && !s.metadataOnly);
    const sessions = showFinished ? listed : listed.filter((s) => !isTuckedAway(s));
    return { ...p, sessions, hiddenCount: listed.length - sessions.length };
  });
}
