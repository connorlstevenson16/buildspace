// A chat the user already had can become the orchestrator: which ones can, and how it is closed first.
// A conversation is never open in two places, and nothing is closed in the middle of its work.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// sessions: the project's rows in the latest snapshot. saved: conversations that aren't open now.
// agents: keys of chats that work, or worked, as somebody's agent. lead: the orchestrator open now.
// here(key): is it open in one of BuildSpace's own terminals?
export function leadChats({ sessions, saved = [], agents = new Set(), lead = null, copies = [], here }) {
  const open = sessions.filter((s) => s.kind !== 'structured' && s.key !== lead && !s.workspaceId && !agents.has(s.key));
  const listed = new Set(sessions.map((s) => s.key));
  const older = saved.filter((s) => !listed.has(s.key) && s.key !== lead && !agents.has(s.key) && !copies.includes(s.worktree));
  return [
    ...open.map((s) => ({ key: s.key, name: s.name, tool: s.tool, worktree: s.worktree ?? null, at: s.activeAt ?? 0, open: s.alive || here(s.key), cannot: cannotLead(s, here(s.key)) })),
    ...older.map((s) => ({ key: s.key, name: s.name || 'Older chat', tool: s.tool, worktree: s.worktree ?? null, at: s.activeAt ?? 0, open: false, cannot: null })),
  ].sort((a, b) => b.at - a.at);
}

function cannotLead(s, here) {
  if (s.appState === 'working') return 'It’s still working. Try again when it’s done.';
  if (s.waitingFor) return 'It’s waiting for your answer. Give it one first.';
  // Closing a program in somebody else's window isn't ours to do.
  if (s.tool === 'claude-code' && s.kind === 'interactive' && s.alive && !here) return 'It’s open outside BuildSpace. Close it there with /exit first.';
  return null;
}

// Asks the program in an ordinary terminal to quit the way a user would, with Ctrl+C. The shell stays.
// `gone` says whether it did. → true when it's closed
export async function quitIn(write, gone, { tries = 20, pause = 400, every = 250 } = {}) {
  write('\x03');
  await wait(pause);
  write('\x03');
  for (let i = 0; i < tries; i++) {
    if (await gone()) return true;
    await wait(every);
  }
  return gone();
}
