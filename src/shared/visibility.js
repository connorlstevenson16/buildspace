// Which agents count as "finished" and get tucked away unless "Show finished" is on.
// Shared by the window and the tests (no Node or browser APIs here).
//
// Hidden: stopped agents, and finished agents you've already marked reviewed.
// Never hidden: anything working, waiting on you, failed, or finished-but-not-reviewed.
export function isTuckedAway(s) {
  // An interrupted turn is still available for the user to resume.
  if (s.rawState === 'stopped') return !s.interrupted;
  if (s.rawState === 'done' && s.reviewed) return true;
  return false;
}

// Projects with their sessions filtered for display, plus how many were tucked away.
export function visibleProjects(projects, showFinished) {
  return projects.map((p) => {
    if (showFinished) return { ...p, hiddenCount: 0 };
    const sessions = p.sessions.filter((s) => !isTuckedAway(s));
    return { ...p, sessions, hiddenCount: p.sessions.length - sessions.length };
  });
}
