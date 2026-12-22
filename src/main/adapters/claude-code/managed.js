import { randomUUID } from 'node:crypto';
import { readCli, stdio } from '../stdio.js';

export function claudeLogin(raw) {
  try {
    const info = JSON.parse(raw);
    return info.loggedIn === true && info.authMethod === 'claude.ai' && info.apiProvider === 'firstParty'
      && ['pro', 'max', 'ultra'].includes(info.subscriptionType);
  } catch { return false; }
}

export function includedUsage(info) {
  const limits = info?.rate_limits;
  return info?.rate_limits_available === true && limits?.extra_usage?.is_enabled === false
    && limits.extra_usage.credits_can_pay === 'no' && limits.spend?.enabled === false
    && Array.isArray(limits.limits) && limits.limits.some(w => w.is_active)
    && limits.limits.every(w => !w.is_active || (Number.isFinite(w.percent) && w.percent < 100));
}

export function claudeResult(frame, id) {
  if (frame?.type !== 'result' || frame.session_id !== id) return null;
  const success = frame.subtype === 'success' && frame.is_error === false && typeof frame.result === 'string';
  return {
    status: success ? 'completed' : 'failed',
    text: success ? frame.result.slice(0, 64000) : null,
    error: success ? null : 'Claude Code turn failed.',
  };
}

// One tool call Claude Code wants a person to decide, in BuildSpace's words.
export function requestedAction({ tool_name: tool, input, decision_reason: reason }) {
  const value = input && typeof input === 'object' ? input : {};
  const paths = [value.file_path, value.notebook_path, value.path].filter(p => typeof p === 'string');
  const action = /^(Edit|MultiEdit|Write|NotebookEdit)$/.test(tool) ? 'edit' : /^(Read|Glob|Grep)$/.test(tool) ? 'read' :
    /^(Bash|PowerShell)$/.test(tool) ? 'command' : /^Web/.test(tool) ? 'fetch' : 'other';
  const command = typeof value.command === 'string' ? value.command : [tool, ...paths].join(' ');
  return { action, command: command.slice(0, 8000), paths, reason: typeof reason === 'string' ? reason.slice(0, 1000) : undefined,
    detail: JSON.stringify(value).slice(0, 8000) };
}

// The installed CLI reports manual mode as "default" on its control channel.
// No unattended permission grants: what manual mode asks about reaches the
// user's inbox and waits there. Restricted Read is the only exposed tool, plus
// file editing for an agent in its own workspace. Never a shell.
const tools = { read: ['Read'], write: ['Read', 'Glob', 'Grep', 'Edit', 'Write'] };
export async function openClaude({ file, cwd, emit, access = 'read', connect = stdio, inspect = false, read = readCli }) {
  if (!claudeLogin(await read(file, ['auth', 'status', '--json'], cwd))) throw new Error('Claude subscription unverified.');
  const id = randomUUID();
  const args = ['--safe-mode', '--restricted', '--strict-mcp-config', '--permission-mode', 'manual',
    '--permission-prompts', 'host', '--permission-prompt-tool', 'stdio', '--tools', tools[access].join(','), '-p', '--input-format', 'stream-json',
    '--output-format', 'stream-json', '--verbose', '--session-id', id];
  let active;
  let control;
  let closed = false;
  let interrupted = false;
  const approvals = new Map();
  const pipe = connect(file, args, cwd, receive, () => {
    closed = true;
    approvals.clear();
    control?.reject(new Error('Claude Code disconnected.'));
    active?.reject(new Error('Claude Code disconnected. Outcome unknown.'));
    if (!inspect) emit({ type: 'disconnected' });
  });

  function request(subtype) {
    return new Promise((resolve, reject) => {
      if (closed || control) return reject(new Error('Claude Code unavailable.'));
      const requestId = randomUUID();
      const timer = setTimeout(() => pipe.abort(), 20000);
      control = {
        requestId,
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      };
      pipe.write({ type: 'control_request', request_id: requestId, request: { subtype } });
    });
  }

  function receive(frame) {
    if (frame.type === 'control_response') {
      const response = frame.response;
      if (!control || response?.request_id !== control.requestId) return;
      if (response.subtype === 'success') control.resolve(response.response);
      else control.reject(new Error('Unsupported Claude Code control request.'));
      control = null;
      return;
    }
    if (frame.type === 'control_request') {
      const wanted = frame.request;
      if (!active || wanted?.subtype !== 'can_use_tool' || typeof wanted.tool_name !== 'string' || typeof frame.request_id !== 'string') return pipe.abort();
      const request = randomUUID();
      approvals.set(request, { id: frame.request_id, input: wanted.input ?? {} });
      emit({ type: 'permission', request, canAccept: true, cwd, ...requestedAction(wanted) });
      return;
    }
    if (frame.type === 'control_cancel_request') {
      for (const [key, a] of approvals) if (a.id === frame.request_id) { approvals.delete(key); emit({ type: 'resolved', request: key }); }
      return;
    }
    if (!active || frame.session_id !== id) return;
    if (frame.type === 'system' && frame.subtype === 'init') {
      if (frame.permissionMode !== 'default' || frame.tools?.some(tool => !tools[access].includes(tool))) return pipe.abort();
      emit({ type: 'model', model: frame.model });
    }
    if (frame.type === 'assistant' && Array.isArray(frame.message?.content)) {
      for (const block of frame.message.content) {
        if (block.type === 'tool_use') emit({ type: 'tool', name: block.name, id: block.id });
        if (block.type === 'text') emit({ type: 'text', text: block.text?.slice(0, 64000) });
      }
    }
    if (frame.subtype === 'permission_denied') emit({ type: 'permission-denied' });
    const result = claudeResult(frame, id);
    if (result) {
      if (interrupted && result.status !== 'completed') result.status = 'interrupted';
      active.resolve({ ...result, turnId: active.id });
      active = null;
      approvals.clear();
      interrupted = false;
    }
  }

  async function checkUsage() {
    if (!includedUsage(await request('get_usage'))) throw new Error('Claude included usage or overage status unverified.');
  }

  try {
    const init = await request('initialize');
    if (init?.account?.apiProvider !== 'firstParty' || !/^Claude (Max|Pro|Ultra)$/i.test(init.account.subscriptionType)
        || init.current_permission_mode !== 'default' || !init.capabilities?.includes('get_usage_detached_v1')) {
      throw new Error('Claude account or manual mode unverified.');
    }
    await checkUsage();
    if (inspect) { pipe.close(); return; }
    return {
      id,
      async send(prompt, revalidate, beforeWrite) {
        if (active || /^\s*[/!]/.test(prompt)) throw new Error('Expected an ordinary prompt on an idle session.');
        await checkUsage();
        await revalidate();
        if (active || closed) throw new Error('Session unavailable.');
        beforeWrite();
        return new Promise((resolve, reject) => {
          active = { id: randomUUID(), resolve, reject };
          pipe.write({ type: 'user', session_id: id, parent_tool_use_id: null, uuid: active.id,
            message: { role: 'user', content: [{ type: 'text', text: prompt }] } });
        });
      },
      decide(request, allowed) {
        const a = approvals.get(request);
        if (!a || interrupted || typeof allowed !== 'boolean') throw new Error('Invalid or expired request.');
        approvals.delete(request);
        pipe.write({ type: 'control_response', response: { subtype: 'success', request_id: a.id, response: allowed ?
          { behavior: 'allow', updatedInput: a.input } : { behavior: 'deny', message: 'The user denied this request. Do not retry it.' } } });
      },
      async interrupt() {
        if (!active || interrupted) throw new Error('No interruptible turn.');
        interrupted = true;
        try { await request('interrupt'); }
        catch (error) { interrupted = false; throw error; }
      },
      close: () => pipe.close(),
    };
  } catch (error) {
    pipe.close();
    throw error;
  }
}
