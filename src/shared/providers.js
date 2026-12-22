// The AIs that can join a team. They are equals: any of them can be the orchestrator,
// an agent or a subagent. Mixing them gives different perspectives, not fixed jobs.
export const teamProviders = [['claude-code', 'Claude Code'], ['codex', 'Codex'], ['antigravity', 'Antigravity']];
export const providerIds = teamProviders.map(([id]) => id);
export const providerName = id => teamProviders.find(([p]) => p === id)?.[1] ?? id;

// Also reads objectives saved before Antigravity could join.
export function allowedProviders(value) {
  if (Array.isArray(value)) return value;
  if (value === 'any') return providerIds;
  if (value === 'both') return ['claude-code', 'codex'];
  return String(value).split(',');
}

// Every mix the user can pick, largest first.
export function providerMixes() {
  const pairs = teamProviders.flatMap((a, i) => teamProviders.slice(i + 1).map(b => [a, b]));
  return [['any', 'Any mix of the three'],
    ...pairs.map(p => [p.map(([id]) => id).join(','), p.map(([, name]) => name).join(' and ')]),
    ...teamProviders.map(([id, name]) => [id, 'Only ' + name])];
}

// Who looked at finished work, judged only from delivered messages.
export function reviewedBy(task, { messages, agents }) {
  const provider = id => agents.find(a => a.id === id)?.provider;
  const mine = messages.filter(m => m.task === task.id);
  const done = mine.findLastIndex(m => m.sender === task.assignee && ['completion', 'review-request'].includes(m.type));
  if (done < 0) return null;
  const looks = mine.slice(done + 1).filter(m => m.sender && m.sender !== task.assignee &&
    ['summary', 'review-result', 'revision-request'].includes(m.type)).map(m => provider(m.sender));
  if (!looks.length) return null;
  const other = looks.find(p => p !== provider(task.assignee));
  return other ? 'Reviewed by a different AI (' + providerName(other) + ')' : 'Reviewed by the same AI';
}
