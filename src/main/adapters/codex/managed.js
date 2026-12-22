import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { stdio } from '../stdio.js';

const args = ['app-server', '--stdio', '-c', 'forced_login_method="chatgpt"', '-c', 'analytics.enabled=false',
  '-c', 'features.hooks=false', '-c', 'features.multi_agent=false'];
// Writing is limited to the one folder, without network or shared temp folders.
const writing = ['network_access=false', 'exclude_tmpdir_env_var=true', 'exclude_slash_tmp=true', 'writable_roots=[]']
  .flatMap(value => ['-c', 'sandbox_workspace_write.' + value]);
const manual = { approvalPolicy: 'untrusted', approvalsReviewer: 'user' };

export function includedUsage(account, usage) {
  const bucket = usage?.rateLimits;
  return account?.type === 'chatgpt' && ['plus', 'pro', 'prolite', 'promax'].includes(account.planType)
    && usage?.ordinaryUsageAllowed === true && bucket?.credits?.hasCredits === false
    && bucket.credits.unlimited === false && !bucket.spendControlReached && !bucket.rateLimitReachedType
    && [bucket.primary, bucket.secondary].every(w => !w || (Number.isFinite(w.usedPercent) && w.usedPercent < 100));
}

function limited(sandbox, cwd, access) {
  if (sandbox?.networkAccess !== false) return false;
  return access === 'read' ? sandbox.type === 'readOnly' : sandbox.type === 'workspaceWrite' && sandbox.excludeTmpdirEnvVar === true &&
    sandbox.excludeSlashTmp === true && (sandbox.writableRoots ?? []).every(root => path.relative(cwd, root) === '');
}

export function checkedThread(r, cwd, access = 'read') {
  if (typeof r?.thread?.id !== 'string' || !r.thread.id || r.modelProvider !== 'openai'
      || typeof r.cwd !== 'string' || path.relative(cwd, r.cwd) !== ''
      || r.approvalPolicy !== manual.approvalPolicy || r.approvalsReviewer !== manual.approvalsReviewer
      || !limited(r.sandbox, cwd, access)) {
    throw new Error('Codex did not confirm the requested directory, provider and manual sandbox policy.');
  }
  return r.thread.id;
}

export function codexActivity(item) {
  if (typeof item?.id !== 'string') return null;
  const { type, id } = item;
  if (type === 'agentMessage' && typeof item.text === 'string') return { type, id, text: item.text.slice(0, 64000), phase: item.phase };
  if (type === 'commandExecution') return { type, id, command: item.command, status: item.status,
    exitCode: item.exitCode, output: item.aggregatedOutput?.slice(-16000) };
  if (type === 'fileChange') return { type, id, status: item.status, files: item.changes?.map(c => c.path) };
  if (type === 'subAgentActivity') return { type, id, helper: item.agentThreadId, kind: item.kind };
  if (type === 'mcpToolCall') return { type, id, tool: item.tool, status: item.status };
  return null;
}

export async function openCodex({ file, cwd, emit, access = 'read', connect = stdio, inspect = false }) {
  const pending = new Map();
  const approvals = new Map();
  let sequence = 0;
  let threadId;
  let active;
  let closed = false;
  let interrupting = false;
  const changes = new Map();
  const pipe = connect(file, access === 'write' ? [...args, ...writing] : args, cwd, receive, () => {
    closed = true;
    for (const waiter of pending.values()) waiter.reject(new Error('Codex disconnected.'));
    pending.clear();
    approvals.clear();
    active?.reject(new Error('Codex disconnected. Outcome unknown.'));
    active = null;
    if (threadId) emit({ type: 'disconnected' });
  });

  function call(method, params) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(new Error('Codex disconnected.'));
      const id = ++sequence;
      const timer = setTimeout(() => pipe.abort(), 30000);
      pending.set(id, {
        resolve: r => { clearTimeout(timer); resolve(r); },
        reject: err => { clearTimeout(timer); reject(err); },
      });
      pipe.write({ id, method, params });
    });
  }

  function resolved(key) {
    approvals.delete(key);
    emit({ type: 'resolved', request: key });
  }

  function receive({ method, id, params: p, result, error }) {
    if (!method) {
      const waiter = pending.get(id);
      if (!waiter) return;
      pending.delete(id);
      if (error || result == null) waiter.reject(new Error('Codex request failed (' + (error?.code ?? 'invalid response') + ').'));
      else waiter.resolve(result);
      return;
    }
    if (method === 'account/updated' && p?.authMode !== 'chatgpt') return pipe.abort();
    if (id != null) {
      // Server and client request IDs use independent namespaces.
      if (active?.id && p?.threadId === threadId && p.turnId === active.id &&
          ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)) {
        const request = randomUUID();
        if ([...approvals.values()].some(a => a.id === id)) return;
        const files = changes.get(p.itemId);
        const canAccept = method === 'item/fileChange/requestApproval' ? access === 'write' && !p.grantRoot && !!files?.length :
          typeof p.command === 'string'
          && !!p.command && !p.networkApprovalContext && !p.additionalPermissions && p.cwd === cwd
          && (!p.availableDecisions || p.availableDecisions.includes('accept'));
        approvals.set(request, { id, canAccept, item: p.itemId });
        emit({ type: 'permission', request, canAccept, action: method.includes('fileChange') ? 'edit' : 'command', paths: files,
          command: p.command ?? (files ? 'Change ' + files.join(', ') : undefined), reason: p.reason, cwd: p.cwd, item: p.itemId });
      } else {
        pipe.write({ id, error: { code: -32601, message: 'Unsupported or unrelated request' } });
        emit({ type: 'unsupported-request' });
      }
      return;
    }
    if (!active || p?.threadId !== threadId) return;
    if (!active.id) {
      if (active.early.length >= 128) return pipe.abort();
      active.early.push({ method, params: p });
      return;
    }
    if (method === 'turn/completed' && p.turn?.id === active.id) {
      const turn = active;
      interrupting = false;
      active = null;
      approvals.clear();
      changes.clear();
      const status = p.turn.status;
      turn.resolve({ turnId: turn.id, status: ['completed', 'interrupted', 'failed'].includes(status) ? status : 'unknown',
        text: turn.answer, error: status === 'failed' ? 'Codex turn failed.' : null });
    } else if (p.turnId === active.id && ['item/started', 'item/completed'].includes(method)) {
      const item = codexActivity(p.item);
      if (p.item?.type === 'fileChange' && Array.isArray(p.item.changes)) changes.set(p.item.id,
        p.item.changes.flatMap(c => [c?.path, c?.kind?.move_path]).filter(f => typeof f === 'string'));
      if (method === 'item/completed') {
        for (const [key, a] of approvals) if (a.item === p.item?.id) resolved(key);
        if (item?.type === 'agentMessage' && item.phase !== 'commentary') active.answer = item.text;
      }
      if (item) emit({ type: method, item });
    } else if (method === 'serverRequest/resolved') {
      for (const [key, a] of approvals) if (a.id === p.requestId) resolved(key);
    }
  }

  async function checkUsage() {
    const { account } = await call('account/read', { refreshToken: false });
    if (account?.type !== 'chatgpt' || !includedUsage(account, await call('account/rateLimits/read', {}))) {
      throw new Error('Included ChatGPT usage unavailable or additional credits possible.');
    }
  }

  try {
    await call('initialize', { clientInfo: { name: 'buildspace', version: '1' }, capabilities: null });
    pipe.write({ method: 'initialized' });
    await checkUsage();
    if (inspect) { pipe.close(); return; }
    const r = await call('thread/start', { cwd, modelProvider: 'openai', ...manual, sandbox: access === 'write' ? 'workspace-write' : 'read-only' });
    threadId = checkedThread(r, cwd, access);
    return {
      id: threadId, model: r.model,
      async send(prompt, revalidate, beforeWrite) {
        if (active) throw new Error('Turn in progress.');
        await checkUsage();
        await revalidate();
        if (active || closed) throw new Error('Session unavailable.');
        beforeWrite();
        return new Promise((resolve, reject) => {
          active = { resolve, reject, early: [], answer: null };
          call('turn/start', { threadId, ...manual, sandboxPolicy: r.sandbox,
            input: [{ type: 'text', text: prompt, text_elements: [] }] }).then(({ turn }) => {
            if (!active || typeof turn?.id !== 'string') return pipe.abort();
            active.id = turn.id;
            for (const event of active.early) receive(event);
          }).catch(err => {
            reject(err);
            pipe.abort();
          });
        });
      },
      decide(request, allowed) {
        const a = approvals.get(request);
        if (!a || interrupting || typeof allowed !== 'boolean' || (allowed && !a.canAccept)) throw new Error('Invalid or expired request.');
        approvals.delete(request);
        pipe.write({ id: a.id, result: { decision: allowed ? 'accept' : 'decline' } });
      },
      interrupt() {
        if (!active?.id || interrupting) throw new Error('No interruptible turn.');
        interrupting = true;
        const turn = active;
        return call('turn/interrupt', { threadId, turnId: turn.id }).catch(error => {
          if (turn === active) interrupting = false;
          throw error;
        });
      },
      close: () => pipe.close(),
    };
  } catch (error) {
    pipe.close();
    throw error;
  }
}
