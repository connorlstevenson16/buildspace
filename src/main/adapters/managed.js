// Owned provider conversations in main only. Never promote a watched session,
// take a path/command from a message, or hand an agent the user control handle.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { verifyWorkspace } from '../workspaces.js';
import { ownEdit } from '../orchestration/limits.js';
import { executable } from './stdio.js';
import { openClaude } from './claude-code/managed.js';
import { openCodex } from './codex/managed.js';
import { openAntigravity } from './antigravity/managed.js';

const providers = new Map([
  ['claude-code', { program: 'claude', open: openClaude }],
  ['codex', { program: 'codex', open: openCodex, prefix: 'codex-' }],
  ['antigravity', { program: 'agy', open: openAntigravity, prefix: 'antigravity-' }],
]);

export function managedCapabilities(provider, access = 'read') {
  const supported = providers.has(provider);
  return {
    managed: supported, structured: supported, followUp: supported, interrupt: supported,
    approvalRequests: supported, resumeManaged: false, terminal: false,
    workspaceWrites: supported && access === 'write', nativeHelperControl: false,
  };
}

export function createManagedSessions(db, { resolve = executable, connect, read, data = null } = {}) {
  const sessions = new Map();
  const transports = new WeakMap();
  let closing = false;
  const home = data && path.join(data, 'antigravity');

  async function prepare({ provider, projectId, workspaceId = null, access = 'read' }) {
    const adapter = providers.get(provider);
    if (!adapter) throw new Error('Provider supports observation only.');
    const project = db.listProjects().find(p => p.id === projectId);
    const scope = project && db.orchestration(projectId);
    if (!project || scope.mode() !== 'orchestrated') {
      throw new Error('An orchestrated project is required.');
    }
    const workspace = project.workspaces.find(w => w.id === workspaceId);
    if (workspaceId !== null && !workspace) throw new Error('Unknown project workspace.');
    if (!['read', 'write'].includes(access) || (access === 'write' && workspace?.team !== 'agent')) {
      throw new Error('Agents can only edit in a workspace BuildSpace made for them.');
    }
    const cwd = workspace?.root ?? project.path;
    const initial = await stat(cwd, { bigint: true });
    if (!initial.isDirectory()) throw new Error('Project unavailable.');
    async function revalidate(existing = false) {
      const now = db.listProjects().find(p => p.id === projectId);
      if (closing || now?.path !== project.path || !((existing && scope.mode() === 'manual') || scope.mode() === 'orchestrated')) {
        throw new Error('Project or mode changed.');
      }
      const current = await stat(cwd, { bigint: true });
      if (current.dev !== initial.dev || current.ino !== initial.ino) throw new Error('Working directory replaced.');
      if (workspace) {
        const w = now.workspaces.find(item => item.id === workspaceId);
        if (w?.root !== cwd) throw new Error('Workspace changed.');
        await verifyWorkspace(now, w);
      }
    }
    await revalidate();
    const file = await resolve(adapter.program);
    return { adapter, file, cwd, revalidate, scope };
  }

  async function readiness(options) {
    const capabilities = managedCapabilities(options.provider);
    if (!capabilities.managed) return { capabilities, ready: false };
    const { adapter, file, cwd } = await prepare(options);
    if (!file) return { capabilities, installed: false, ready: false };
    try {
      await adapter.open({ cwd, file, inspect: true, connect, read, home, emit() {} });
      return { capabilities, installed: true, ready: true };
    } catch (err) {
      return { capabilities, installed: true, ready: false, reason: err.message };
    }
  }

  async function open(options) {
    const { provider, projectId, workspaceId = null, access = 'read' } = options;
    const { adapter, file, cwd, revalidate, scope } = await prepare(options);
    if (!file) throw new Error('Optional provider is unavailable.');
    const events = [];
    const subscribers = new Set();
    let disconnected = false;
    let busy = false;
    const startedAt = Date.now();
    const waiting = new Map();
    let latest = null;
    let model = null;
    let session;
    const permitted = new Set();
    function emit(event) {
      // The approved plan covers edits in this agent's own folder. Everything
      // else waits for the user.
      if (event.type === 'permission' && access === 'write' && ownEdit(event, cwd)) {
        // Interrupted meanwhile: the request is void, and nobody is waiting.
        try { session.decide(event.request, true); } catch { return; }
        event = { type: 'edit', paths: event.paths, action: event.action };
      }
      if (event.type === 'disconnected') disconnected = true;
      if (event.type === 'model') model = event.model;
      if (event.type === 'permission') waiting.set(event.request, event);
      if (event.type === 'decision' || event.type === 'resolved') waiting.delete(event.request);
      if (event.type === 'result' || event.type === 'error') {
        latest = event;
        waiting.clear();
      }
      events.push({ ...event, at: Date.now() });
      if (events.length > 200) events.shift();
      for (const listener of subscribers) {
        try { listener(structuredClone(events.at(-1))); } catch { subscribers.delete(listener); }
      }
    }
    session = await adapter.open({ file, cwd, emit, access, connect, read, home });
    try { await revalidate(); } catch (error) { session.close(); throw error; }
    const key = (adapter.prefix ?? '') + session.id;
    if (sessions.has(key) || disconnected) {
      session.close();
      throw new Error('Unavailable or duplicate provider session.');
    }

    const view = {
      belongs: () => {
        try { return ['manual', 'orchestrated'].includes(scope.mode()); } catch { return false; }
      },
      key, provider, projectId, workspaceId, cwd, sessionId: session.id,
      get model() { return model ?? session.model ?? null; },
      observation() {
        const state = disconnected ? null : busy ? (waiting.size ? 'blocked' : 'working')
          : latest?.status === 'blocked' ? 'blocked'
          : latest?.status === 'completed' ? 'done' : latest?.status === 'interrupted' ? 'stopped'
          : latest?.status === 'failed' || latest?.type === 'error' ? 'failed' : null;
        return {
          tool: provider, kind: 'structured', providerSessionId: session.id, key, cwd, startedAt, activeAt: events.at(-1)?.at ?? startedAt,
          state, activity: disconnected ? null : busy ? 'busy' : latest ? null : 'idle', waitingFor: waiting.size ? 'permission prompt' : null,
          interrupted: latest?.status === 'interrupted' && !busy, turnId: latest?.turnId, turnOpen: busy,
          // Closing an idle view releases the workspace. Do not fake a PID.
          ownsWorkspace: true,
        };
      },
      transcript() {
        return { prompt: events.find(e => e.type === 'user')?.text ?? null, lastText: latest?.text ?? latest?.error ?? null,
          steps: events.filter(e => e.type === 'tool' || (e.type === 'item/completed' && e.item.type === 'commandExecution'))
            .map(e => ({ at: new Date(e.at).toISOString(), text: e.name ?? e.item.command, failed: e.item?.status === 'failed' })) };
      },
      capabilities: managedCapabilities(provider, access),
      // Files outside the plan that the user allowed this agent to change.
      permitted: () => [...permitted],
      get busy() { return busy; },
      get disconnected() { return disconnected; },
      pending: () => structuredClone([...waiting.values()]),
      snapshot: () => ({ busy, disconnected, events: structuredClone(events) }),
      observe(listener) {
        subscribers.add(listener);
        return () => subscribers.delete(listener);
      },
      sendDirect(prompt, guard) { return view.send(prompt, guard, true); },
      async send(prompt, beforeWrite, direct = false) {
        if (busy || disconnected || closing) throw new Error('Conversation unavailable.');
        if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32000 || prompt.includes('\0')) {
          throw new Error('Invalid prompt.');
        }
        busy = true;
        try {
          await revalidate(direct);
          const result = await session.send(prompt, async () => {
            await revalidate(direct);
            if (disconnected) throw new Error('Conversation closed.');
          }, () => {
            beforeWrite?.();
            // Notify observers only after the synchronous provider write.
            queueMicrotask(() => emit({ type: beforeWrite && !direct ? 'delivery' : 'user', text: prompt }));
          });
          emit({ type: 'result', ...result });
          return result;
        } catch (error) {
          emit({ type: 'error', reason: error.message });
          throw error;
        } finally {
          busy = false;
          if (closing) view.close();
        }
      },
      async decide(request, allowed) {
        if (!session.decide || disconnected) throw new Error('Approval unavailable.');
        await revalidate(true);
        if (closing) throw new Error('Conversation closing.');
        const paths = waiting.get(request)?.paths;
        session.decide(request, allowed);
        if (allowed) for (const file of paths ?? []) permitted.add(path.resolve(cwd, file));
        emit({ type: 'decision', request, allowed });
      },
      async interrupt() {
        if (!busy || disconnected) throw new Error('No active turn.');
        return session.interrupt();
      },
      close() {
        if (busy) throw new Error('Interrupt the active turn before closing.');
        if (sessions.get(key) !== view) return;
        disconnected = true;
        sessions.delete(key);
        session.close();
      },
    };
    transports.set(view, session);
    sessions.set(key, Object.freeze(view));
    return view;
  }

  return {
    readiness, open,
    // Which AIs are installed here. Missing ones are normal.
    async installed() {
      const found = await Promise.all([...providers].map(async ([id, p]) => await resolve(p.program) ? id : null));
      return found.filter(Boolean);
    },
    observations() {
      if (!sessions.size) return [];
      const projects = db.listProjects();
      return [...sessions.values()].filter(view => view.belongs() && projects.some(p => p.id === view.projectId &&
        (view.workspaceId ? p.workspaces.some(w => w.id === view.workspaceId && w.root === view.cwd) : p.path === view.cwd)))
        .map(view => view.observation());
    },
    transcript: key => sessions.get(key)?.transcript(),
    // Call only from a trusted main-process user action for this project.
    find(projectId, key) {
      const view = sessions.get(key);
      return view?.projectId === projectId && view.belongs() ? view : null;
    },
    shutdown() {
      closing = true;
      for (const view of sessions.values()) {
        if (!view.snapshot().busy) view.close();
        else view.interrupt().catch(() => {}).finally(() => {
          if (view.snapshot().busy) transports.get(view).close();
        });
      }
    },
  };
}
