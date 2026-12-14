// Never execute or display a tool's input or output. Keep only short activity
// labels and correlation ids, even when a command prints an entire transcript.
const labels = new Map([
  ['exec_command', 'Run command'], ['shell', 'Run command'], ['shell_command', 'Run command'],
  ['write_stdin', 'Check command'], ['apply_patch', 'Edit files'], ['spawn_agent', 'Start helper'],
  ['wait_agent', 'Wait for helpers'], ['request_user_input', 'Ask a question'],
]);

export function trackTool(r, p, at) {
  if (!r.turnOpen || typeof p.call_id !== 'string' || !p.call_id || p.call_id.length > 200) return;
  const id = p.call_id;
  if (p.type === 'function_call' || p.type === 'custom_tool_call') {
    if (typeof p.name !== 'string' || r.steps.some(s => s.id === id)) return;
    let name = p.name;
    if (name === 'exec' && typeof p.input === 'string') {
      name = /tools\.(exec_command|write_stdin|apply_patch)\s*\(/.exec(p.input)?.[1] ?? name;
    }
    r.steps.push({ id, at, text: labels.get(name) ?? 'Use tool', pending: true, failed: false, question: name === 'request_user_input' });
    if (r.steps.length > 40) r.steps.shift();
    return;
  }
  if (p.type !== 'function_call_output' && p.type !== 'custom_tool_call_output') return;
  const step = r.steps.find(s => s.id === id);
  if (!step) return;
  step.pending = false;
  const parts = Array.isArray(p.output) ? p.output.map(x => x?.text) : [p.output];
  // A rejected launch has no child process or exit code. Codex reports
  // the error in the wrapper header, even when the turn itself completes.
  if (p.type === 'custom_tool_call_output' && typeof parts[0] === 'string' && /^Script (?:failed|error:)\r?\n/.test(parts[0])) {
    step.failed = true;
  }
  for (const part of parts) {
    if (typeof part !== 'string' || !part.startsWith('{')) continue;
    let result;
    try { result = JSON.parse(part); } catch { continue; }
    if (!result) continue;
    if (Number.isInteger(result.exit_code)) step.failed ||= result.exit_code !== 0;
    if (Number.isInteger(result.session_id) && step.text === 'Run command') step.text = 'Start command';
  }
}

export function endTurn(r) {
  r.turnOpen = false;
  for (const step of r.steps) step.pending = false;
}
