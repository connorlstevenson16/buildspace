// Turns a Claude Code transcript (JSONL) into plain-English steps.
// The transcript format is NOT a documented API (see SPIKE.md), so everything here is defensive:
// unknown line types are skipped, malformed lines are skipped, nothing throws.

const MAX_STEPS = 40;

export function parseTranscript(text) {
  // repliedAt: when its last turn ended with an answer. Null while it works, and after an interrupt or error.
  // error: why its last turn stopped, such as a usage limit.
  const result = { prompt: null, steps: [], lastText: null, lastTextAt: null, lastActivityAt: null, repliedAt: null, error: null };
  const byToolId = new Map();

  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (!e || (e.type !== 'user' && e.type !== 'assistant')) continue;
    if (e.isSidechain) continue; // subagent chatter is shown via the subagent dots instead
    const at = typeof e.timestamp === 'string' ? e.timestamp : null;
    if (at) result.lastActivityAt = at;
    const content = e.message?.content;

    if (e.type === 'user') {
      // Only real human messages count as "You said". Newer transcripts mark them with
      // origin.kind === 'human'; injected ones carry isMeta or another origin (peer, task-notification).
      const fromHuman = !e.isMeta && (!e.origin || e.origin.kind === 'human');
      if (!fromHuman) {
        markFailures(content, byToolId);
        continue;
      }
      if (typeof content === 'string') {
        addUserText(result, content, at);
      } else if (Array.isArray(content)) {
        for (const part of content) if (part?.type === 'text') addUserText(result, part.text, at);
        markFailures(content, byToolId);
      }
      continue;
    }

    if (!Array.isArray(content)) continue;
    if (e.isApiErrorMessage) {
      const text = content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join(' ').trim() || 'It stopped with an error.';
      result.error = { text: clip(oneLine(text), 300), limit: e.apiError === 'usage_limit_reached' || e.error === 'rate_limit' };
      result.lastText = text;
      result.lastTextAt = at;
      result.repliedAt = null;
      continue;
    }
    result.error = null;
    for (const part of content) {
      if (part?.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
        result.lastText = part.text.trim();
        result.lastTextAt = result.repliedAt = at;
      } else if (part?.type === 'tool_use') {
        result.repliedAt = null;
        // pending = no result yet: still running, or waiting for your permission
        const step = { at, text: describeTool(part.name, part.input ?? {}), failed: false, pending: Boolean(part.id) };
        result.steps.push(step);
        if (part.id) byToolId.set(part.id, step);
      }
    }
  }

  if (result.steps.length > MAX_STEPS) result.steps = result.steps.slice(-MAX_STEPS);
  return result;
}

function markFailures(content, byToolId) {
  if (!Array.isArray(content)) return;
  for (const part of content) {
    if (part?.type !== 'tool_result' || !byToolId.has(part.tool_use_id)) continue;
    const step = byToolId.get(part.tool_use_id);
    step.pending = false;
    if (part.is_error) step.failed = true;
  }
}

function addUserText(result, text, at) {
  if (typeof text !== 'string') return;
  // Pasted text arrives wrapped in <pasted_content …> tags; keep what's inside.
  const t = text.replace(/<\/?pasted_content[^>]*>/g, '').trim();
  if (t) result.repliedAt = result.error = null; // your message, or an interrupt
  // Skip machine-injected messages (command wrappers, reminders, interrupts).
  if (!t || t.startsWith('<') || t.startsWith('[Request interrupted')) return;
  // The first message is the task, shown in its own "Task" box, so it isn't repeated as a step.
  if (!result.prompt) {
    result.prompt = clip(t, 300);
    return;
  }
  result.steps.push({ at, text: `You said: “${clip(oneLine(t), 80)}”`, failed: false });
}

export function describeTool(name, input) {
  const file = baseName(input.file_path ?? input.notebook_path ?? input.path);
  switch (name) {
    case 'Write':
      return file ? `Created ${file}` : 'Created a file';
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return file ? `Edited ${file}` : 'Edited a file';
    case 'Read':
      return file ? `Read ${file}` : 'Read a file';
    case 'Bash':
    case 'PowerShell':
      return input.description
        ? `Ran a command: ${clip(oneLine(input.description), 70)}`
        : `Ran: ${clip(oneLine(input.command ?? ''), 70)}`;
    case 'Grep':
      return `Searched the code for “${clip(oneLine(input.pattern ?? ''), 50)}”`;
    case 'Glob':
      return `Looked for files matching ${clip(input.pattern ?? '', 50)}`;
    case 'WebSearch':
      return `Searched the web for “${clip(oneLine(input.query ?? ''), 50)}”`;
    case 'WebFetch':
      return `Read a web page (${hostOf(input.url)})`;
    case 'Agent':
    case 'Task':
      return `Started a helper: ${clip(oneLine(input.description ?? 'subtask'), 60)}`;
    case 'TodoWrite':
      return 'Updated its to-do list';
    case 'AskUserQuestion':
      return 'Asked you a question';
    case 'EnterPlanMode':
      return 'Started planning';
    case 'ExitPlanMode':
      return 'Finished a plan for you to review';
    default:
      return `Used ${String(name ?? 'a tool').replace(/^mcp__/, '').replace(/__/g, ' › ')}`;
  }
}

function baseName(p) {
  if (typeof p !== 'string' || !p) return null;
  return p.split(/[\\/]/).filter(Boolean).pop() ?? null;
}
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'unknown site';
  }
}
function oneLine(s) {
  return String(s).replace(/\s+/g, ' ').trim();
}
function clip(s, n) {
  s = String(s);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
