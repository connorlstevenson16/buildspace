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
  const denied = frame.permission_denials?.length > 0;
  const success = frame.subtype === 'success' && frame.is_error === false && typeof frame.result === 'string';
  return {
    status: denied ? 'blocked' : success ? 'completed' : 'failed',
    text: success ? frame.result.slice(0, 64000) : null,
    error: denied ? 'Permission required in Claude Code.' : success ? null : 'Claude Code turn failed.',
  };
}

// The installed CLI reports manual mode as "default" on its control channel.
// No unattended permission grants. Restricted Read is the only exposed tool.
export async function openClaude({ file, cwd, emit, connect = stdio, inspect = false, read = readCli }) {
  if (!claudeLogin(await read(file, ['auth', 'status', '--json'], cwd))) throw new Error('Claude subscription unverified.');
  const id = randomUUID();
  const args = ['--safe-mode', '--restricted', '--strict-mcp-config', '--permission-mode', 'manual',
    '--permission-prompts', 'none', '--tools', 'Read', '-p', '--input-format', 'stream-json',
    '--output-format', 'stream-json', '--verbose', '--session-id', id];
  let active;
  let control;
  let closed = false;
  let interrupted = false;
  const pipe = connect(file, args, cwd, receive, () => {
    closed = true;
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
    if (frame.type === 'control_request') return pipe.abort();
    if (!active || frame.session_id !== id) return;
    if (frame.type === 'system' && frame.subtype === 'init') {
      if (frame.permissionMode !== 'default' || frame.tools?.some(tool => tool !== 'Read')) return pipe.abort();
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
