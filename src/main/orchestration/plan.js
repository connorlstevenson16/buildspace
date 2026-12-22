import { randomUUID } from 'node:crypto';
import { allowedProviders, providerIds } from '../../shared/providers.js';
import { kindName } from '../../shared/team-view.js';
import { finalJson } from '../message-protocol.js';

function requirePlan(ok, reason) {
  if (!ok) throw new Error(reason);
}
const string = (s, limit) => typeof s === 'string' && s.length <= limit && s.trim() && !s.includes('\0');
const key = s => typeof s === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(s) &&
  !['sun', 'orchestrator', 'constructor', 'prototype'].includes(s);
const fields = (obj, names) => obj && !Array.isArray(obj) && typeof obj === 'object' &&
  Object.keys(obj).length === names.length && names.every(k => Object.hasOwn(obj, k));

// Nobody fills these in. They are the built-in stop for a team that never settles.
export function bounds(input, policy) {
  const { turns = 100, minutes = 120, concurrency = 4, providers = 'any', automatic = false, edits = false } = input;
  for (const [value, max] of [[turns, 500], [minutes, 240], [concurrency, 16]]) {
    requirePlan(Number.isSafeInteger(value) && value >= 1 && value <= max, 'Invalid safety limits.');
  }
  const allowed = allowedProviders(providers);
  requirePlan(allowed.length && allowed.every(p => providerIds.includes(p)), 'Invalid worker provider.');
  requirePlan(typeof edits === 'boolean', 'Invalid editing choice.');
  requirePlan(typeof automatic === 'boolean' && (!automatic || policy === 'autonomous'),
    'Automatic provisioning requires explicit autonomous mode.');
  return { turns, minutes, concurrency, providers: [...new Set(allowed)], automatic, edits };
}

// `files` lists the project's tracked files, so a plan can name real ones.
export function planPrompt(header, objective, team, limits, files = null) {
  const { edits } = limits;
  const build = shown => [header,
    (edits ? 'Propose a plan to build this objective.' : 'Propose a read-only analysis plan.') + ' Return only a JSON object with exactly this shape:',
    '{"agents":[{"key":"analyst","name":"Analyst","role":"Analyze","provider":"codex","parent":"orchestrator"}],"tasks":[{"key":"analysis","worker":"analyst","title":"Assess","instructions":"Analyze supplied evidence","criteria":"Cite evidence","dependsOn":[]' + (edits ? ',"edits":false' : '') + '}]}',
    'Use lower-case local keys starting with a letter. No extra fields. Reuse a listed worker by its exact id instead of declaring it. Declare only new workers. Parent is orchestrator or an agent key or id. A subagent cannot have children. Use the fewest workers and tasks that do the job well. Each new worker must have work or a working child. Use only the worker providers listed in limits.providers. They are equals: none has a fixed job, and mixing them gives different perspectives. Any provider can report to any other. To compare perspectives on an important question, give the same question to workers from different providers as separate independent tasks. The final review compares their answers.',
    'Use independent tasks where possible. Dependencies reference task keys. ' + (edits ?
      'Set edits to true for a task that changes files. That worker gets its own copy of the project, and a listed worker needs canEdit true. BuildSpace saves its work, runs the user\'s tests and combines accepted tasks in dependency order. Independent editing tasks should touch different files: when two must change the same file or one builds on the other, use dependsOn. Ask for tests where the project has them. Put what each worker must know in its instructions, including which files matter. Nobody runs commands, installs packages or commits.' :
      'No file edits or running tests.') + ' Ask for evidence in task instructions.',
    JSON.stringify({ objective, team: team.map(a => ({ ...a, kind: kindName[a.kind]?.toLowerCase() })), limits, projectFiles: files ? { shown: files.shown.slice(0, shown), total: files.total } : undefined })].join('\n');
  let shown = files?.shown.length ?? 0, prompt = build(shown);
  while (shown > 0 && prompt.length > 32000) prompt = build(shown = Math.floor(shown / 2));
  requirePlan(prompt.length <= 32000, 'Planning context too large.');
  return prompt;
}

export function parsePlan(raw, team, limits) {
  requirePlan(string(raw, 30000), 'Plan missing or too large.');
  let plan;
  try { plan = JSON.parse(finalJson(raw)); } catch { throw new Error('Expected a JSON plan.'); }
  requirePlan(fields(plan, ['agents', 'tasks']) && Array.isArray(plan.agents) && Array.isArray(plan.tasks) &&
    plan.tasks.length, 'Invalid plan structure.');
  const allowed = p => providerIds.includes(p) && allowedProviders(limits.providers).includes(p);
  for (const a of plan.agents) if (a?.parent === 'orchestrator') a.parent = 'sun'; // the saved name
  const workers = new Map(team.map(a => [a.id, a]));
  const names = new Set(team.map(a => a.name.toLowerCase()));
  const fresh = new Map();
  for (const a of plan.agents) {
    requirePlan(fields(a, ['key', 'parent', 'name', 'role', 'provider']) && key(a.key) && !fresh.has(a.key) &&
      !workers.has(a.key) && allowed(a.provider) && string(a.role, 120) && string(a.name, 120) &&
      !names.has(a.name.trim().toLowerCase()), 'Invalid or duplicate proposed worker.');
    fresh.set(a.key, a);
    names.add(a.name.trim().toLowerCase());
  }
  for (const a of fresh.values()) {
    requirePlan(a.parent === 'sun' || workers.get(a.parent)?.kind === 'planet' ||
      fresh.get(a.parent)?.parent === 'sun', 'Invalid helper parent or excessive depth.');
  }
  const remaining = new Map(), used = new Set();
  let minimum = 2;
  for (const t of plan.tasks) {
    requirePlan(fields(t, ['key', 'worker', 'title', 'instructions', 'criteria', 'dependsOn', ...(limits.edits ? ['edits'] : [])]) &&
      (!limits.edits || typeof t.edits === 'boolean') &&
      key(t.key) && !remaining.has(t.key) && string(t.title, 300) && string(t.instructions, 4000) &&
      string(t.criteria, 1500) && Array.isArray(t.dependsOn) && t.dependsOn.every(key) &&
      new Set(t.dependsOn).size === t.dependsOn.length, 'Invalid task or duplicate key.');
    const a = fresh.get(t.worker) ?? workers.get(t.worker);
    requirePlan(a && allowed(a.provider) && a.kind !== 'sun', 'Unknown or disallowed worker.');
    requirePlan(!t.edits || !a.kind || a.canEdit === true, a?.name + ' cannot edit files. The plan needs a new worker for that task.');
    used.add(t.worker);
    used.add(a.parent);
    minimum += (a.kind ? a.kind === 'moon' : a.parent !== 'sun') ? 4 : 3;
    remaining.set(t.key, t);
  }
  requirePlan([...fresh.keys()].every(k => used.has(k)), 'Unused worker requested.');
  requirePlan(minimum <= limits.turns, 'Plan needs more turns than the safety stop allows.');
  const tasks = [], done = new Set();
  while (remaining.size) {
    const before = remaining.size;
    for (const [id, task] of remaining) {
      if (!task.dependsOn.every(k => done.has(k))) continue;
      tasks.push({ ...task, id: randomUUID() });
      done.add(id);
      remaining.delete(id);
    }
    requirePlan(before > remaining.size, 'Missing or circular prerequisite.');
  }
  return { agents: plan.agents.sort((a, b) => Number(b.parent === 'sun') - Number(a.parent === 'sun')), tasks, minimum };
}
