import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readCli, stdio } from '../stdio.js';

// The official CLI's own Agent Client Protocol server, one process per
// conversation. It signs in by itself: BuildSpace never sees the login.
const args = home => ['acp', '--stdio', '--sandbox', '--disable-telemetry', '--gemini-dir', home];

// BuildSpace's own settings folder keeps the user's personal hooks, tool servers
// and allow rules out of team conversations, and paid credits off.
export const settings = {
  useG1Credits: false,
  enableTerminalSandbox: true,
  allowNonWorkspaceAccess: false,
  permissions: { deny: ['write_file(*)', 'command(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'] },
};
// In its own workspace each edit still asks, and BuildSpace answers for that folder only.
export const writeSettings = { ...settings, permissions: { ask: settings.permissions.deny } };

export async function prepareHome(home, content = settings) {
  if (!home) throw new Error('Antigravity settings folder unavailable.');
  const dir = path.join(home, 'antigravity-cli');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'settings.json');
  const text = JSON.stringify(content, null, 2);
  if (await fs.readFile(file, 'utf8').catch(() => null) !== text) await fs.writeFile(file, text);
}

const REFUSED = 'Antigravity stopped its turn because a request was denied. Tell it how to go on.';

export const googleLogin = raw => /^Signed in as .+\(Google OAuth\)/m.test(raw ?? '');

// Included quota for the model in use. Limits it doesn't recognise count too.
export function includedUsage(raw, model = '') {
  let groups;
  try { groups = JSON.parse(raw)?.command?.data?.groups; } catch { return false; }
  if (!Array.isArray(groups) || !groups.length) return false;
  const name = model.replace(/\s*\(.*\)$/, '').toLowerCase();
  const mine = name ? groups.filter(g => String(g?.description ?? '').toLowerCase().includes(name)) : [];
  return (mine.length ? mine : groups).every(g => Array.isArray(g?.buckets) && g.buckets.length &&
    g.buckets.every(b => Number.isFinite(b?.remaining_fraction) && b.remaining_fraction > 0));
}

export function checkedSession(r) {
  if (typeof r?.sessionId !== 'string' || !r.sessionId || r.modes?.currentModeId !== 'default') {
    throw new Error('Antigravity did not confirm that it asks before edits and commands.');
  }
  return { id: r.sessionId, model: r.models?.availableModels?.find(m => m.modelId === r.models.currentModelId)?.name ?? null };
}

export function requestedAction(p) {
  const call = p?.toolCall ?? {};
  const input = call.rawInput && typeof call.rawInput === 'object' ? call.rawInput : {};
  const command = [input.command, input.CommandLine, input.commandLine].find(c => typeof c === 'string');
  const paths = (Array.isArray(call.locations) ? call.locations : []).map(l => l?.path).filter(f => typeof f === 'string');
  return { action: call.kind ?? 'other', title: String(call.title ?? 'Unnamed action').slice(0, 2000), command, paths,
    detail: JSON.stringify(input).slice(0, 8000) };
}

export async function openAntigravity({ file, cwd, emit, home: base, access = 'read', connect = stdio, inspect = false, read = readCli }) {
  // Antigravity runs a project's own hooks outside its sandbox.
  if (await fs.stat(path.join(cwd, '.agents', 'hooks.json')).then(() => true, () => false)) {
    throw new Error('This project has its own Antigravity hooks (.agents/hooks.json). They would run outside the limits BuildSpace sets.');
  }
  const home = base && path.join(base, access);
  await prepareHome(home, access === 'write' ? writeSettings : settings);
  if (!googleLogin(await read(file, ['login', '--status'], home))) throw new Error('Antigravity Google sign-in unverified.');
  const pending = new Map();
  const approvals = new Map();
  let sequence = 0;
  let session;
  let active;
  let closed = false;
  const pipe = connect(file, args(home), cwd, receive, () => {
    closed = true;
    for (const waiter of pending.values()) waiter.reject(new Error('Antigravity disconnected.'));
    pending.clear();
    approvals.clear();
    active?.reject(new Error('Antigravity disconnected. Outcome unknown.'));
    active = null;
    if (session) emit({ type: 'disconnected' });
  });
  const write = frame => pipe.write({ jsonrpc: '2.0', ...frame });

  function call(method, params, limit = 30000) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(new Error('Antigravity disconnected.'));
      const id = ++sequence;
      const timer = limit && setTimeout(() => pipe.abort(), limit);
      pending.set(id, {
        resolve: r => { clearTimeout(timer); resolve(r); },
        reject: err => { clearTimeout(timer); reject(err); },
      });
      write({ id, method, params });
    });
  }

  function receive({ method, id, params: p, result, error }) {
    if (!method) {
      const waiter = pending.get(id);
      if (!waiter) return;
      pending.delete(id);
      if (error || result == null) waiter.reject(new Error('Antigravity request failed (' + (error?.code ?? 'invalid response') + ').'));
      else waiter.resolve(result);
      return;
    }
    if (id != null) {
      const options = Array.isArray(p?.options) ? p.options : [];
      const pick = kind => options.find(o => o?.kind === kind && typeof o.optionId === 'string')?.optionId;
      if (active && method === 'session/request_permission' && p?.sessionId === session.id) {
        const request = randomUUID();
        const once = pick('allow_once');
        approvals.set(request, { id, once, reject: pick('reject_once'), call: p.toolCall?.toolCallId });
        const wanted = requestedAction(p);
        emit({ type: 'permission', request, canAccept: !!once, cwd, ...wanted, command: wanted.command ?? wanted.title });
      } else {
        write({ id, error: { code: -32601, message: 'Unsupported or unrelated request' } });
        emit({ type: 'unsupported-request' });
      }
      return;
    }
    if (method !== 'session/update' || !session || p?.sessionId !== session.id) return;
    const u = p.update ?? {};
    if (u.sessionUpdate === 'current_mode_update' && u.currentModeId !== 'default') return pipe.abort();
    if (!active) return;
    // Private reasoning arrives as agent_thought_chunk and is never read.
    if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
      active.answer = (active.answer + u.content.text).slice(0, 64000);
    } else if (u.sessionUpdate === 'tool_call') {
      active.answer = '';
      emit({ type: 'tool', name: String(u.title ?? u.kind ?? 'tool').slice(0, 500), id: u.toolCallId, kind: u.kind });
    } else if (u.sessionUpdate === 'tool_call_update' && ['completed', 'failed'].includes(u.status)) {
      for (const [key, a] of approvals) if (a.call === u.toolCallId) { approvals.delete(key); emit({ type: 'resolved', request: key }); }
    }
  }

  async function checkUsage() {
    if (!includedUsage(await read(file, ['usage', '--json'], home), session?.model ?? '')) {
      throw new Error('Included Antigravity quota is used up or unverified.');
    }
  }

  try {
    const info = await call('initialize', { protocolVersion: 1, clientInfo: { name: 'buildspace', version: '1' },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    if (info.protocolVersion !== 1) throw new Error('Unsupported Antigravity protocol version.');
    const opened = checkedSession(await call('session/new', { cwd, mcpServers: [] }));
    await checkUsage();
    if (inspect) { pipe.close(); return; }
    session = opened;
    return {
      id: session.id, model: session.model,
      async send(prompt, revalidate, beforeWrite) {
        if (active || /^\s*[/!]/.test(prompt)) throw new Error('Expected an ordinary prompt on an idle session.');
        await checkUsage();
        await revalidate();
        if (active || closed) throw new Error('Session unavailable.');
        beforeWrite();
        return new Promise((resolve, reject) => {
          const turn = active = { id: randomUUID(), answer: '', reject };
          call('session/prompt', { sessionId: session.id, prompt: [{ type: 'text', text: prompt }] }, 0).then(({ stopReason }) => {
            if (active === turn) active = null;
            approvals.clear();
            const text = turn.answer.trim() || null;
            // Denying one request ends its whole turn, usually without a word (SPIKE.md).
            const refused = turn.denied && !text;
            const status = refused || stopReason === 'cancelled' ? 'interrupted' : stopReason === 'end_turn' ? 'completed' : 'failed';
            resolve({ turnId: turn.id, status, text, error: refused ? REFUSED : status === 'failed' ? 'Antigravity stopped (' + String(stopReason).slice(0, 60) + ').' : null });
          }, err => {
            if (active === turn) active = null;
            reject(err);
          });
        });
      },
      decide(request, allowed) {
        const a = approvals.get(request);
        if (!a || typeof allowed !== 'boolean' || (allowed && !a.once)) throw new Error('Invalid or expired request.');
        approvals.delete(request);
        const optionId = allowed ? a.once : a.reject;
        if (!allowed && active) active.denied = true;
        write({ id: a.id, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
      },
      async interrupt() {
        if (!active) throw new Error('No interruptible turn.');
        for (const a of approvals.values()) write({ id: a.id, result: { outcome: { outcome: 'cancelled' } } });
        approvals.clear();
        write({ method: 'session/cancel', params: { sessionId: session.id } });
      },
      close: () => pipe.close(),
    };
  } catch (error) {
    pipe.close();
    throw error;
  }
}
