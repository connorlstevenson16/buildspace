// Safe activity labels for Antigravity tool calls. Never store or display tool
// inputs, command text, file paths, or raw outputs—only short labels and status.
const LABELS = new Map([
  ['run_command', 'Run command'],
  ['manage_task', 'Check task'],
  ['read_file', 'Read file'],
  ['edit_file', 'Edit file'],
  ['write_file', 'Write file'],
  ['search_web', 'Search web'],
  ['invoke_subagent', 'Start helper'],
  ['define_subagent', 'Define helper'],
  ['manage_subagents', 'Manage helpers'],
  ['send_message', 'Message helper'],
  ['ask_question', 'Ask a question'],
  ['schedule', 'Schedule task'],
  ['run_workflow', 'Run workflow'],
  ['update_steps', 'Update plan'],
  ['swarm', 'Coordinate swarm'],
]);

const QUESTION_TOOLS = new Set(['ask_question']);
const HELPER_TOOLS = new Set(['invoke_subagent']);

export function trackToolCalls(r, toolCalls, at) {
  if (!Array.isArray(toolCalls) || !toolCalls.length) return;
  for (const tc of toolCalls) {
    const name = typeof tc?.name === 'string' ? tc.name : '';
    if (!name) continue;
    const isQuestion = QUESTION_TOOLS.has(name);
    const isHelper = HELPER_TOOLS.has(name);
    const stepId = typeof tc.id === 'string' && tc.id.length <= 200 ? tc.id : `step-${r.seq++}`;
    r.steps.push({
      id: stepId,
      at,
      text: LABELS.get(name) ?? 'Use tool',
      pending: true,
      failed: false,
      question: isQuestion,
      helper: isHelper,
    });
    if (r.steps.length > 40) r.steps.shift();
    if (isHelper) {
      const desc = cleanHelperLabel(tc?.args?.Role) ?? `Helper ${r.helpers.length + 1}`;
      r.helpers.push({ id: stepId, description: desc, finished: false });
      if (r.helpers.length > 32) r.helpers.shift();
    }
  }
}

export function resolveToolResult(r, entry) {
  const callId = typeof entry?.call_id === 'string' ? entry.call_id : null;
  let step = callId ? r.steps.find((s) => s.id === callId && s.pending) : null;
  if (!step) step = r.steps.find((s) => s.pending);
  if (!step) return;
  const status = typeof entry?.status === 'string' ? entry.status.toUpperCase() : '';
  if (status === 'WAITING' || status === 'PENDING' || status === 'RUNNING') return;
  step.pending = false;
  if (Number.isInteger(entry?.exit_code) && entry.exit_code !== 0) {
    step.failed = true;
  } else if (status === 'ERROR' || status === 'FAILED') {
    step.failed = true;
  }
  if (step.helper) {
    const helper = r.helpers.find((h) => h.id === step.id);
    if (helper) helper.finished = true;
  }
}

export function endTurn(r) {
  r.turnOpen = false;
  for (const step of r.steps) step.pending = false;
  for (const helper of r.helpers) helper.finished = true;
}

function cleanHelperLabel(value) {
  if (typeof value !== 'string') return null;
  const s = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, 60) : null;
}
