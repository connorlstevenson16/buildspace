import { randomUUID } from 'node:crypto';
import { createCommunication, enqueue } from './communication.js';
import { transaction } from './orchestration-schema.js';
import { workspaceFor } from './state.js';
import { timeLeft } from '../shared/budget.js';

const runEdges = {
  planning: ['running', 'cancelled', 'failed'],
  running: ['paused', 'blocked', 'completed', 'cancelled', 'failed'],
  blocked: ['running', 'paused', 'cancelled', 'failed'],
  paused: ['running', 'cancelled', 'failed'],
};
const taskEdges = {
  pending: ['working', 'cancelled'],
  working: ['blocked', 'review', 'failed', 'cancelled'],
  blocked: ['working', 'failed', 'cancelled'],
  review: ['completed', 'working', 'cancelled'],
};
const reports = ['progress', 'question', 'answer', 'blocker', 'completion', 'review-request', 'review-result', 'approval-request'];
const directions = ['assignment', 'revision'];
const userTypes = ['cancellation', 'intervention', 'control-acquired', 'control-released', 'dependency-satisfied'];

function check(ok, reason) {
  if (!ok) throw new Error(reason);
}
function text(value, max = 32000) {
  check(typeof value === 'string' && value.trim() && value.length <= max && !value.includes('\0'), 'Invalid text.');
  return value;
}
const optional = value => value == null ? null : text(value);
function key(value) {
  check(typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value), 'Invalid operation ID.');
  return value;
}

// Internal main-process API only. Never expose this object over IPC. Session
// observation can bind a record, but only a trusted caller can issue a writer.
export function orchestration(db, projectId, monitor) {
  check(Number.isSafeInteger(projectId), 'Invalid project.');
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args).map(r => ({ ...r }));
  const exec = (sql, ...args) => db.prepare(sql).run(...args);
  const project = one('SELECT name,path,created_at FROM projects WHERE id=?', projectId);
  check(project, 'Unknown project.');
  const current = () => one('SELECT * FROM orch_projects WHERE project=?', projectId);
  let scope = current()?.scope;
  function verify() {
    const found = one('SELECT path,created_at FROM projects WHERE id=?', projectId);
    check(found && found.path === project.path && found.created_at === project.created_at, 'Project changed.');
    const config = current();
    check(config?.scope === scope, 'Project configuration changed. Reopen it.');
    return config?.mode ?? 'manual';
  }
  const active = () => one('SELECT * FROM orch_runs WHERE scope=? AND finished IS NULL', scope);
  function agent(id) {
    const a = one('SELECT * FROM orch_agents WHERE scope=? AND id=? AND retired IS NULL', scope, key(id));
    check(a, 'Unknown active agent.');
    return a;
  }
  function task(run, id) {
    const t = one('SELECT * FROM orch_tasks WHERE scope=? AND run=? AND id=?', scope, run, key(id));
    check(t, 'Unknown task in this run.');
    return t;
  }
  function event(type, { run = null, actor = null, agent = null, task = null, message = null, detail = null } = {}) {
    exec('INSERT INTO orch_events(scope,run,actor,agent,task,message,type,detail,created) VALUES(?,?,?,?,?,?,?,?,?)',
      scope, run, actor, agent, task, message, type, detail, Date.now());
  }
  function session(sessionKey) {
    check(!monitor.current()?.error, 'Session observations unavailable.');
    const found = monitor.findSession(sessionKey);
    check(found?.project.id === projectId && found.project.path === project.path &&
      found.session.key === sessionKey, 'Session outside this project or unavailable.');
    const s = found.session;
    const workspace = workspaceFor(s.cwd, found.project)?.id ?? null;
    if (workspace) check(one('SELECT id FROM workspaces WHERE id=? AND project_path=?', workspace, project.path), 'Unknown workspace.');
    return { s, workspace, provider: s.tool ?? 'claude-code' };
  }
  function available(a) {
    check(!a.native && !a.manual, 'Agent unavailable for automated control.');
    const { s, workspace, provider } = session(a.session_key);
    check(provider === a.provider && a.cwd === s.cwd && workspace === a.workspace && s.state !== 'stopped',
      'Session or workspace changed.');
  }
  function write(fn) {
    return transaction(db, () => {
      const mode = verify();
      check(mode !== 'manual', 'Orchestration is disabled.');
      return fn(mode);
    });
  }
  function configure(mode) {
    check(['manual', 'orchestrated', 'continuous'].includes(mode), 'Unknown mode.');
    const result = transaction(db, () => {
      verify();
      check(!scope || !active(), 'Finish the current run before changing mode.');
      const id = scope ?? randomUUID();
      exec(`INSERT INTO orch_projects(scope,project,mode) VALUES(?,?,?)
        ON CONFLICT(scope) DO UPDATE SET mode=excluded.mode`, id, projectId, mode);
      exec("INSERT INTO orch_events(scope,type,detail,created) VALUES(?,'mode',?,?)", id, mode, Date.now());
      exec('UPDATE orch_preferences SET autonomous=0,revision=revision+1 WHERE scope=?', id);
      return id;
    });
    scope = result;
  }

  function preferences() {
    const mode = verify();
    const prefs = scope && one('SELECT * FROM orch_preferences WHERE scope=?', scope);
    return {
      policy: mode === 'orchestrated' ? (prefs?.autonomous ? 'autonomous' : 'approval') : 'manual',
      notifications: prefs?.notifications ?? 'important', revision: prefs?.revision ?? 0,
    };
  }

  // Only a user action can expand authority. Keep the original configure()
  // strict for non-interactive callers. A switch never resumes work.
  function invalidatePass(run) {
    exec(`UPDATE orch_coordination SET epoch=epoch+1, phase=CASE
      WHEN phase='creating' THEN 'proposed'
      WHEN phase IN ('planning','scheduling','summarizing') THEN 'interrupted'
      ELSE phase END WHERE run=?`, run);
  }

  function changePolicy(policy, revision, confirmed) {
    const next = transaction(db, () => {
      const prev = preferences();
      check(prev.revision === revision && verify() !== 'continuous', 'Review current project settings.');
      check(['manual', 'approval', 'autonomous'].includes(policy), 'Invalid policy.');
      check(policy !== 'autonomous' || confirmed === true, 'Confirm autonomous handoffs first.');
      const id = scope ?? randomUUID();
      const mode = policy === 'manual' ? 'manual' : 'orchestrated';
      exec(`INSERT INTO orch_projects(scope,project,mode) VALUES(?,?,?)
        ON CONFLICT(scope) DO UPDATE SET mode=excluded.mode`, id, projectId, mode);
      exec(`INSERT INTO orch_preferences(scope,autonomous,revision) VALUES(?,?,1)
        ON CONFLICT(scope) DO UPDATE SET autonomous=excluded.autonomous,revision=revision+1`, id, Number(policy === 'autonomous'));
      const r = scope && active();
      if (r) invalidatePass(r.id);
      if (r?.status === 'running') {
        exec("UPDATE orch_runs SET status='paused',updated=? WHERE id=?", Date.now(), r.id);
        event('run-paused', { run: r.id, detail: 'mode change' });
      }
      exec("INSERT INTO orch_events(scope,run,type,detail,created) VALUES(?,?,'policy',?,?)",
        id, r?.id ?? null, policy, Date.now());
      return id;
    });
    scope = next;
  }

  function enroll({ kind, parent = null, sessionKey, helperId = null, name, role, model = null }) {
    return write(() => {
      check(['sun', 'planet', 'moon'].includes(kind), 'Invalid agent kind.');
      const owner = parent === null ? null : agent(parent);
      check(kind === 'sun' ? !owner : owner?.kind === (kind === 'planet' ? 'sun' : 'planet'), 'Invalid parent.');
      const native = helperId !== null;
      if (native) {
        check(kind === 'moon' && owner.session_key === sessionKey, 'Invalid native parent.');
        available(owner);
        const rows = monitor.current()?.projects.find(p => p.id === projectId)?.sessions;
        check(rows?.find(row => row.key === sessionKey)?.subagents.some(h => h.id === helperId), 'Unknown native helper.');
      }
      const { s, workspace, provider } = session(text(sessionKey, 512));
      const id = randomUUID();
      const now = Date.now();
      const binding = native ? JSON.stringify([sessionKey, text(helperId, 512)]) : sessionKey;
      exec(`INSERT INTO orch_agents(id,scope,kind,parent,native,provider,session_key,session_id,model,name,role,cwd,
        workspace,status,created,updated,last_activity) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, scope, kind, parent, Number(native), provider, binding, helperId ?? s.providerSessionId ?? s.resumeId ?? sessionKey,
        optional(model), text(name, 120), text(role, 500), s.cwd, workspace, native ? 'observed' : s.state ?? 'unknown',
        now, now, s.activeAt ?? s.startedAt ?? null);
      event('enrolled', { agent: id, run: active()?.id, detail: kind });
      return id;
    });
  }

  function retireTeam() {
    write(() => {
      check(!active(), 'Finish the current run before changing lead.');
      for (const a of all('SELECT id,manual FROM orch_agents WHERE scope=? AND retired IS NULL', scope)) {
        check(!a.manual, 'Release manual control first.');
        event('retired', { agent: a.id });
      }
      exec('UPDATE orch_agents SET retired=?,updated=? WHERE scope=? AND retired IS NULL', Date.now(), Date.now(), scope);
    });
  }

  // One worker whose conversation ended before it was given any work.
  function retire(id) {
    write(() => {
      const a = agent(id);
      check(a.parent && !a.manual && !one('SELECT 1 FROM orch_agents WHERE scope=? AND parent=? AND retired IS NULL', scope, id) &&
        !one('SELECT 1 FROM orch_tasks WHERE scope=? AND assignee=? AND finished IS NULL', scope, id), 'Agent still has work or helpers.');
      exec('UPDATE orch_agents SET retired=?,updated=? WHERE id=?', Date.now(), Date.now(), id);
      event('retired', { agent: id, run: active()?.id });
    });
  }

  function startRun({ id = randomUUID(), lead, objective }, limits) {
    return write(mode => {
      check(mode === 'orchestrated', 'Continuous execution requires future budget controls.');
      const sun = agent(lead);
      check(sun.kind === 'sun', 'Lead required.');
      available(sun);
      const now = Date.now();
      exec(`INSERT INTO orch_runs(id,scope,lead,objective,mode,status,created,updated)
        VALUES(?,?,?,?,?,'planning',?,?)`, key(id), scope, lead, text(objective), mode, now, now);
      if (limits) exec('INSERT INTO orch_coordination(run,limits) VALUES(?,?)', id, JSON.stringify(limits));
      event('planning', { run: id, agent: lead });
      return id;
    });
  }

  function notifyLead(run, id, type, summary = null) {
    const r = active();
    if (!r || r.id !== run || r.lead === id || agent(r.lead).manual) return;
    enqueue({ scope, exec, event, agent }, run, {
      type, stage: 'notice', recipient: r.lead,
      content: JSON.stringify({ agent: id, action: type, summary: summary?.slice(0, 4000) }),
    });
  }

  function control(id, manual, summary) {
    transaction(db, () => {
      verify();
      const a = agent(id);
      check(!a.native && typeof manual === 'boolean' && Boolean(a.manual) !== manual, 'Invalid control change.');
      const detail = manual ? optional(summary) : text(summary);
      exec('UPDATE orch_agents SET manual=?,generation=generation+1,updated=? WHERE id=?', Number(manual), Date.now(), id);
      const run = active()?.id;
      if (run) {
        exec(`UPDATE orch_messages SET delivery=? WHERE run=? AND recipient IS NOT NULL AND (sender=? OR recipient=?)
          AND delivery IN ('pending','held')`, manual ? 'held' : 'obsolete', run, id, id);
        // Keep the provider running. Previously assigned work must be reconciled explicitly.
        if (manual) {
          exec('UPDATE orch_tasks SET reconcile=1,updated=? WHERE run=? AND assignee=? AND finished IS NULL', Date.now(), run, id);
          for (const t of all("SELECT id FROM orch_tasks WHERE run=? AND assignee=? AND status IN ('working','review')", run, id)) {
            exec("UPDATE orch_tasks SET status='blocked',updated=? WHERE id=?", Date.now(), t.id);
            event('blocked', { run, task: t.id, agent: id, detail: 'manual' });
          }
        }
      }
      if (run && verify() === 'orchestrated') notifyLead(run, id, manual ? 'control-acquired' : 'control-released', detail);
      event(manual ? 'control-acquired' : 'control-released', { run, agent: id, detail });
    });
  }

  function runState(id, status, detail) {
    write(() => {
      const r = active();
      const archive = r?.status === 'paused' && status === 'completed' && coordination(id)?.phase === 'review';
      check(r && r.id === id && (archive || runEdges[r.status]?.includes(status)), 'Invalid run transition.');
      const closing = !runEdges[status];
      if (status !== 'running') invalidatePass(id);
      if (status === 'completed') {
        const tasks = all('SELECT status FROM orch_tasks WHERE run=?', id);
        check(tasks.length && tasks.every(t => t.status === 'completed'), 'Incomplete tasks.');
      }
      if (status === 'running') {
        available(agent(r.lead));
        if (r.status === 'planning') text(detail);
      }
      if (closing) {
        exec("UPDATE orch_messages SET delivery='obsolete' WHERE run=? AND recipient IS NOT NULL AND delivery IN ('pending','held')", id);
        for (const t of all('SELECT id FROM orch_tasks WHERE run=? AND finished IS NULL', id)) {
          exec("UPDATE orch_tasks SET status='cancelled',finished=?,updated=? WHERE id=?", Date.now(), Date.now(), t.id);
          event('cancelled', { run: id, task: t.id });
        }
      }
      exec(`UPDATE orch_runs SET status=?,plan=?,updated=?,finished=?,summary=?,failure=? WHERE id=?`,
        status, r.status === 'planning' && status === 'running' ? detail : r.plan, Date.now(), closing ? Date.now() : null,
        status === 'completed' ? text(detail) : null, status === 'failed' ? text(detail) : null, id);
      event('run-' + status, { run: id });
    });
  }

  function coordination(run) {
    verify();
    const row = run && one(`SELECT c.* FROM orch_coordination c JOIN orch_runs r ON c.run=r.id
      WHERE c.run=? AND r.scope=?`, run, scope);
    if (!row) return null;
    return { ...row, proposal: JSON.parse(row.proposal), limits: JSON.parse(row.limits), bindings: JSON.parse(row.bindings) };
  }

  // Main-only. Model output never selects an operation, binding or budget.
  function checkpoint(run, epoch, phase, patch = {}) {
    return write(() => {
      const c = coordination(run);
      check(c && c.epoch === epoch && active()?.id === run, 'Coordination interrupted.');
      if (phase === 'ready') {
        check(active().status === 'planning' && c.phase === 'creating', 'Unexpected plan state.');
        const user = commands(run, null, true);
        const ids = new Map(c.proposal.tasks.map(t => [t.key, t.id]));
        for (const t of c.proposal.tasks) user.addTask({
          id: t.id, title: t.title, instructions: t.instructions, criteria: t.criteria,
          assignee: c.bindings[t.worker] ?? t.worker, dependencies: t.dependsOn.map(k => ids.get(k)), edits: t.edits === true,
        });
        available(agent(active().lead));
        exec("UPDATE orch_runs SET status='running',plan=?,updated=? WHERE id=?",
          c.proposal.tasks.map(t => t.title).join('\n'), Date.now(), run);
        event('run-running', { run });
      }
      exec('UPDATE orch_coordination SET phase=?,proposal=?,bindings=?,report=?,reason=? WHERE run=?',
        phase, JSON.stringify(patch.proposal === undefined ? c.proposal : patch.proposal), JSON.stringify(patch.bindings ?? c.bindings),
        patch.report ?? c.report, patch.reason ?? null, run);
      event('coordination-' + phase, { run, detail: patch.reason ?? null });
    });
  }

  function charge(run, epoch) {
    const c = coordination(run);
    check(c && c.epoch === epoch && active()?.id === run && ['planning','running'].includes(active().status),
      'Stale coordination.');
    check(timeLeft(c) > 0 && c.used < c.limits.turns, 'Paused by the safety stop. Choose Keep going to continue.');
    exec('UPDATE orch_coordination SET used=used+1 WHERE run=?', run);
    event('turn-reserved', { run });
  }

  // Only a user action reaches this. Agents never set or extend their own limits.
  function extend(run, { turns = 0, minutes = 0 }) {
    write(() => {
      const c = coordination(run);
      check(c && active()?.id === run, 'Run is inactive.');
      check([[turns, 500], [minutes, 240]].every(([n, max]) => Number.isSafeInteger(n) && n >= 0 && n <= max) &&
        turns + minutes > 0, 'Enter how many turns or minutes to add.');
      exec('UPDATE orch_coordination SET limits=? WHERE run=?', JSON.stringify({ ...c.limits,
        turns: c.limits.turns + turns, minutes: c.limits.minutes + minutes }), run);
      event('budget-extended', { run, detail: turns + ' turns, ' + minutes + ' minutes' });
    });
  }

  const workRow = r => r && { ...r, files: r.files ? JSON.parse(r.files) : [], exam: r.exam ? JSON.parse(r.exam) : [], problem: r.problem ? JSON.parse(r.problem) : null };

  // Bind once in main. Command bodies never choose their actor. No provider
  // transport currently receives these methods.
  // `settling` only records the outcome of a turn that was already sent, which
  // may arrive after a pause or a mode change. It never allows new work.
  function commands(run, identity = null, inTransaction = false, settling = false) {
    verify();
    const actor = identity?.id ?? null;
    function change(fn) {
      const apply = inTransaction ? operation => operation() : write;
      return apply(() => {
        const r = active();
        check(r && r.id === run, 'Run is inactive.');
        const a = actor ? agent(actor) : null;
        if (a) {
          check(a.generation === identity.generation, 'Stale authority.');
          available(a);
          check(['planning', 'running'].includes(r.status) || (settling && r.status === 'paused'), 'Run is on hold.');
        }
        return fn(r, a);
      });
    }
    function planner(r) {
      check(!actor || actor === r.lead, 'Only the lead or user can plan.');
      check(r.status === 'planning', 'Plan already closed.');
    }
    function assignable(id) {
      const a = agent(id);
      available(a);
      return a;
    }
    function depend(id, prerequisite) {
      task(run, id);
      task(run, prerequisite);
      check(!one(`WITH RECURSIVE parents(id) AS (
        SELECT ? UNION SELECT d.prerequisite FROM orch_dependencies d JOIN parents p ON d.task=p.id WHERE d.run=?
      ) SELECT 1 FROM parents WHERE id=?`, prerequisite, run, id), 'Circular dependency.');
      exec('INSERT INTO orch_dependencies VALUES(?,?,?)', run, id, prerequisite);
      event('dependency', { run, actor, task: id, detail: prerequisite });
    }
    return {
      addTask({ id, title, description, instructions, criteria, priority = 0, assignee = null, dependencies = [], edits = false }) {
        return change(r => {
          planner(r);
          check(Number.isSafeInteger(priority) && Array.isArray(dependencies), 'Invalid task.');
          const a = assignee === null ? null : assignable(assignee);
          const now = Date.now();
          exec(`INSERT INTO orch_tasks(id,scope,run,title,description,instructions,criteria,priority,assignee,workspace,user_assigned,status,created,updated)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`, key(id), scope, run, text(title, 300), optional(description),
            optional(instructions), optional(criteria), priority, assignee, a?.workspace ?? null, Number(!actor && !!a), now, now);
          event('task-created', { run, actor, task: id });
          if (a) event('assigned', { run, actor, task: id, agent: a.id });
          if (edits) {
            check(!actor, 'Only an approved plan or the user can allow edits.');
            exec('INSERT INTO orch_work(task,scope,run) VALUES(?,?,?)', id, scope, run);
          }
          for (const p of dependencies) depend(id, p);
          return id;
        });
      },
      depend(id, prerequisite) {
        change(r => {
          planner(r);
          depend(id, prerequisite);
        });
      },
      priority(id, priority) {
        change(() => {
          const t = task(run, id);
          check(!actor && !t.finished && Number.isSafeInteger(priority), 'User priority required.');
          exec('UPDATE orch_tasks SET priority=?,updated=? WHERE id=?', priority, Date.now(), id);
          event('priority', { run, task: id, agent: t.assignee, detail: String(priority) });
        });
      },
      assign(id, assignee) {
        change(r => {
          check(!actor || actor === r.lead, 'Only the lead or user can assign.');
          const t = task(run, id);
          check(t.status === 'pending', 'Task cannot be reassigned.');
          if (actor && t.assignee) {
            check(!agent(t.assignee).manual, 'Under manual control.');
            check(!t.user_assigned && !t.reconcile, 'User assignment protected.');
          }
          const a = assignable(assignee);
          exec("UPDATE orch_messages SET delivery='obsolete' WHERE task=? AND recipient IS NOT NULL AND delivery IN ('pending','held')", id);
          exec('UPDATE orch_tasks SET assignee=?,workspace=?,user_assigned=?,reconcile=0,updated=? WHERE id=?',
            a.id, a.workspace, Number(!actor), Date.now(), id);
          event('assigned', { run, actor, task: id, agent: a.id });
        });
      },
      transition(id, status, summary) {
        change(r => {
          const t = task(run, id);
          check(taskEdges[t.status]?.includes(status), 'Invalid task transition.');
          const offline = !actor && r.status === 'paused' && status === 'completed' && !t.reconcile &&
            coordination(run)?.phase === 'review';
          check(status === 'cancelled' ? !actor : offline || r.status === 'running' || (settling && r.status === 'paused'),
            'User cancellation or running plan required.');
          if (actor) {
            check(!t.reconcile, 'Reconcile with the user first.');
            check(actor === t.assignee && ['working', 'blocked', 'review', 'failed'].includes(status)
              && t.status !== 'review', 'Cannot change this task.');
          }
          if (status === 'working') {
            check(t.assignee, 'Assign the task first.');
            const a = agent(t.assignee);
            if (actor || !a.manual) available(a);
            check(!one(`SELECT 1 FROM orch_dependencies d JOIN orch_tasks p ON d.prerequisite=p.id
              WHERE d.task=? AND p.status!='completed'`, id), 'Prerequisites incomplete.');
          }
          if (status === 'review' || status === 'failed') text(summary);
          const closed = !taskEdges[status];
          exec('UPDATE orch_tasks SET status=?,summary=?,reconcile=0,finished=?,updated=? WHERE id=?',
            status, optional(summary) ?? t.summary, closed ? Date.now() : null, Date.now(), id);
          if (closed) exec("UPDATE orch_messages SET delivery='obsolete' WHERE task=? AND recipient IS NOT NULL AND delivery IN ('pending','held')", id);
          if (status === 'cancelled' && t.assignee) notifyLead(run, t.assignee, 'cancellation', id);
          event('task-' + status, { run, actor, task: id, agent: t.assignee });
        });
      },
      message({ id, recipient = null, task: taskId = null, type, content }) {
        return change(r => {
          const target = recipient === null ? null : agent(recipient);
          check(actor !== recipient && !target?.native, 'Invalid recipient.');
          const t = taskId === null ? null : task(run, taskId);
          check(reports.includes(type) || (directions.includes(type) && (!actor || actor === r.lead))
            || (!actor && userTypes.includes(type)), 'Unauthorized message type.');
          if (actor && t) check(actor === r.lead || actor === t.assignee, 'Unrelated task.');
          if (directions.includes(type)) {
            check(!actor || !t?.reconcile, 'Reconcile with the user first.');
            check(t && !t.finished && target && target.id === t.assignee, 'Invalid task direction.');
          }
          check(!actor || !target?.manual, 'Under manual control.');
          if (!actor && type === 'intervention' && !t) {
            exec('UPDATE orch_agents SET generation=generation+1,updated=? WHERE id=?', Date.now(), recipient);
            exec('UPDATE orch_tasks SET reconcile=1,updated=? WHERE run=? AND assignee=? AND finished IS NULL',
              Date.now(), run, recipient);
          }
          if (!actor && t && type === 'intervention') {
            check(!t.finished && t.assignee === recipient, 'Invalid intervention.');
            exec("UPDATE orch_messages SET delivery='obsolete' WHERE task=? AND recipient IS NOT NULL AND delivery IN ('pending','held')", t.id);
            exec('UPDATE orch_tasks SET reconcile=1,updated=? WHERE id=?', Date.now(), t.id);
          }
          exec(`INSERT INTO orch_messages(id,scope,run,sender,recipient,task,type,content,created)
            VALUES(?,?,?,?,?,?,?,?,?)`, key(id), scope, run, actor, recipient, taskId, type, text(content), Date.now());
          if (!actor && type === 'intervention') notifyLead(run, recipient, type, content);
          event(actor ? 'message' : 'intervention', { run, actor, agent: recipient, task: taskId, message: id, detail: type });
          return id;
        });
      },
    };
  }

  return {
    mode: verify, preferences, changePolicy,
    suspendPlanning(run) {
      write(() => {
        check(active()?.id === run && active().status === 'planning' && coordination(run), 'No planning pass.');
        invalidatePass(run);
        event('coordination-interrupted', { run, detail: 'User paused planning' });
      });
    }, coordination, checkpoint,
    reserveTurn: (run, epoch) => write(() => charge(run, epoch)),
    // Autonomous mode only: the orchestrator approved this task, and main has checked
    // the user's tests and combined the work. Never reachable from a reply.
    pass(run, epoch, taskId, detail) {
      write(() => {
        check(preferences().policy === 'autonomous' && coordination(run)?.epoch === epoch && active()?.status === 'running', 'Automatic acceptance is off.');
        const t = task(run, taskId), job = one('SELECT merged FROM orch_work WHERE task=?', taskId);
        check(!t.reconcile && (!job || job.merged), 'This task needs a look first.');
        commands(run, null, true).transition(taskId, 'completed');
        event('auto-accepted', { run, task: taskId, agent: t.assignee, detail });
      });
    },
    extend, retire,
    clock(run, { spent, since }) {
      transaction(db, () => {
        verify();
        exec(`UPDATE orch_coordination SET spent=?,since=? WHERE run=?
          AND run IN (SELECT id FROM orch_runs WHERE scope=?)`, spent, since, run, scope);
      });
    },
    // Files and Git. Only work.js calls these, never a provider reply.
    workspaces: () => scope ? all('SELECT * FROM orch_workspaces WHERE scope=?', scope) : [],
    addWorkspace: (id, run, kind) => write(() => {
      check(run === null || one('SELECT 1 FROM orch_runs WHERE id=? AND scope=?', run, scope), 'Unknown run.');
      exec('INSERT INTO orch_workspaces(id,scope,run,kind) VALUES(?,?,?,?)', id, scope, run, kind);
      event('workspace-' + kind, { run, detail: id });
    }),
    holds: (id, taskId) => write(() => exec('UPDATE orch_workspaces SET task=? WHERE id=? AND scope=?', taskId, id, scope)),
    claimWorkspace: (id, agentId) => write(() => exec("UPDATE orch_workspaces SET agent=? WHERE id=? AND scope=? AND kind='agent'", agent(agentId).id, id, scope)),
    work: taskId => workRow(one('SELECT * FROM orch_work WHERE task=? AND scope=?', taskId, scope)),
    saveWork(taskId, patch) {
      transaction(db, () => {
        verify();
        for (const [name, value] of Object.entries(patch)) {
          check(['workspace', 'start', 'saved', 'result', 'files', 'exam', 'merged', 'problem'].includes(name), 'Unknown field.');
          exec('UPDATE orch_work SET ' + name + '=? WHERE task=? AND scope=?', value && typeof value === 'object' ? JSON.stringify(value) : value, taskId, scope);
        }
        if (patch.result) event('work-saved', { run: active()?.id, task: taskId, detail: patch.result });
        if (patch.merged) event('work-combined', { run: active()?.id, task: taskId, detail: patch.merged });
      });
    },
    note(type, detail) { transaction(db, () => { verify(); event(type, { run: active()?.id, ...detail }); }); },
    tests: () => (scope && one('SELECT mode,commands,minutes FROM orch_tests WHERE scope=?', scope)) || { mode: 'unset', commands: '', minutes: 10 },
    // Only the user's own form reaches this.
    setTests({ mode, commands = '', minutes = 10 }) {
      transaction(db, () => {
        verify();
        check(scope && ['run', 'none'].includes(mode) && typeof commands === 'string' && commands.length <= 4000 && !commands.includes('\0') &&
          (mode === 'none' || commands.trim()) && Number.isSafeInteger(minutes) && minutes >= 1 && minutes <= 120, 'Enter the test commands and a time limit.');
        exec(`INSERT INTO orch_tests(scope,mode,commands,minutes) VALUES(?,?,?,?)
          ON CONFLICT(scope) DO UPDATE SET mode=excluded.mode,commands=excluded.commands,minutes=excluded.minutes`, scope, mode, commands.trim(), minutes);
        event('tests-changed', { detail: mode === 'none' ? 'No tests' : commands.trim().slice(0, 500) });
      });
    },
    addCheck({ run, task: taskId = null, workspace, commit, commands, status, output, duration }) {
      transaction(db, () => {
        verify();
        exec('INSERT INTO orch_checks(scope,run,task,workspace,commit_id,commands,status,output,duration,created) VALUES(?,?,?,?,?,?,?,?,?,?)',
          scope, run, taskId, workspace, commit, commands, status, output, duration, Date.now());
        event('tests-' + status, { run, task: taskId, detail: commit });
      });
    },
    // Only a result of today's commands counts.
    checkFor: commit => scope && commit ? one(`SELECT c.* FROM orch_checks c JOIN orch_tests t ON t.scope=c.scope AND t.commands=c.commands
      WHERE c.scope=? AND c.commit_id=? AND t.mode='run' ORDER BY c.seq DESC LIMIT 1`, scope, commit) : null,
    // The permission inbox. Recording a request grants nothing, and only the
    // user's own click reaches the provider with an answer.
    requested(id, { request, action, canAccept, ...detail }) {
      transaction(db, () => {
        verify();
        agent(id);
        const run = active()?.id ?? null;
        const t = run && one("SELECT id FROM orch_tasks WHERE run=? AND assignee=? AND status='working'", run, id);
        const text = JSON.stringify(Object.fromEntries(['command', 'cwd', 'reason', 'paths', 'detail']
          .map(k => [k, typeof detail[k] === 'string' ? detail[k].slice(0, 8000) : detail[k]?.slice(0, 50)])));
        exec('INSERT INTO orch_requests(id,scope,agent,run,task,action,detail,can_accept,created) VALUES(?,?,?,?,?,?,?,?,?)',
          key(request), scope, id, run, t?.id ?? null, String(action ?? 'other').slice(0, 40), text, canAccept ? 1 : 0, Date.now());
        event('permission', { agent: id, run, task: t?.id, detail: String(detail.command ?? action ?? '').slice(0, 500) });
      });
    },
    // `request` null closes everything that agent still had open.
    settled(id, request, status) {
      transaction(db, () => {
        verify();
        check(['allowed', 'denied', 'expired'].includes(status), 'Unknown decision.');
        const open = all("SELECT * FROM orch_requests WHERE scope=? AND agent=? AND status='pending' AND (? IS NULL OR id=?)", scope, id, request, request);
        for (const r of open) {
          exec('UPDATE orch_requests SET status=?,decided=? WHERE id=?', status, Date.now(), r.id);
          event('permission-' + status, { agent: id, run: r.run, task: r.task, detail: JSON.parse(r.detail).command?.slice(0, 500) });
        }
      });
    },
    advised(request, text) {
      transaction(db, () => {
        verify();
        exec("UPDATE orch_requests SET advice=? WHERE scope=? AND id=? AND status='pending'", text.slice(0, 8000), scope, request);
      });
    },
    userEvent(id, type, detail) {
      transaction(db, () => {
        verify();
        agent(id);
        check(['direct', 'interrupt', 'closed', 'error'].includes(type), 'Unknown event.');
        event(type, { agent: id, run: active()?.id, detail: optional(detail) });
      });
    },
    notifications(value) {
      transaction(db, () => {
        verify();
        check(scope && ['sun', 'important', 'all', 'inspect'].includes(value), 'Invalid preferences.');
        exec(`INSERT INTO orch_preferences(scope,notifications) VALUES(?,?)
          ON CONFLICT(scope) DO UPDATE SET notifications=excluded.notifications`, scope, value);
        event('notifications', { detail: value });
      });
    },
    communication(run, managed, context = {}, clock = null, work = null) {
      check(verify() === 'orchestrated' && active()?.id === key(run), 'No active orchestration.');
      const revision = preferences().revision;
      const epoch = coordination(run)?.epoch;
      return createCommunication({
        scope, projectId, write, one, exec, agent, task, available, event,
        projectName: project.name, policy: preferences().policy, context, clock, work,
        job: id => workRow(one('SELECT * FROM orch_work WHERE task=? AND scope=?', id, scope)),
        charge: () => { if (epoch != null) charge(run, epoch); },
        prerequisites: id => all(`SELECT p.title,p.summary FROM orch_tasks p JOIN orch_dependencies d
          ON d.prerequisite=p.id WHERE d.task=? AND p.run=? AND p.status='completed'`, id, run),
        active: () => preferences().revision === revision && coordination(run)?.epoch === epoch ? active() : null,
        revise(taskId) {
          commands(run, null, true).transition(taskId, 'working');
          exec("UPDATE orch_coordination SET phase=CASE phase WHEN 'review' THEN 'waiting' ELSE phase END,report=NULL WHERE run=?", run);
        },
        transition: (id, actor, ...args) => commands(id, actor, true).transition(...args),
        ongoing: active,
        team: () => all("SELECT * FROM orch_agents WHERE scope=? AND retired IS NULL AND parent IS NOT NULL ORDER BY kind='moon',rowid", scope),
        // Turns left after everything still planned, so an optional extra
        // look never uses up what the approved work needs.
        spare(run, author) {
          const c = coordination(run);
          if (!c) return true;
          const { planned } = one(`SELECT COALESCE(SUM(CASE WHEN t.status='pending' THEN 3 ELSE 2 END + (a.kind='moon')),0) planned
            FROM orch_tasks t JOIN orch_agents a ON a.id=t.assignee WHERE t.run=? AND t.assignee!=? AND t.finished IS NULL AND t.status!='review'`, run, author.id);
          return c.limits.turns - c.used > planned + 2 + (author.kind === 'moon');
        },
        settle: fn => transaction(db, () => { verify(); return fn(); }),
        settled: (id, actor, ...args) => commands(id, actor, true, true).transition(...args),
      }, run, managed);
    },
    configure, enroll, retireTeam, startRun, runState, control,
    reconcile(run, id, summary) {
      write(() => {
        check(active()?.id === key(run), 'Run is inactive.');
        const t = task(run, id);
        check(t.reconcile && !t.finished && !agent(t.assignee).manual, 'Task cannot be reconciled.');
        exec('UPDATE orch_tasks SET reconcile=0,updated=? WHERE id=?', Date.now(), id);
        event('reconciled', { run, agent: t.assignee, task: id, detail: text(summary) });
      });
    },
    // Audit an already-made human decision. This never issues a provider approval.
    recordDecision(run, agentId, requestId, allowed) {
      write(() => {
        check(active()?.id === key(run) && typeof allowed === 'boolean', 'Invalid decision.');
        agent(agentId);
        const detail = key(requestId);
        check(!one("SELECT 1 FROM orch_events WHERE run=? AND agent=? AND detail=? AND type IN ('approved','denied')",
          run, agentId, detail), 'Decision already recorded.');
        event(allowed ? 'approved' : 'denied', { run, agent: agentId, detail });
      });
    },
    user: run => commands(run),
    forSession(run, sessionKey) {
      verify();
      check(scope, 'No team.');
      const a = one('SELECT * FROM orch_agents WHERE scope=? AND session_key=? AND retired IS NULL', scope, text(sessionKey, 512));
      check(a, 'Unknown session.');
      available(a);
      return commands(run, a);
    },
    // The scheduler reads one run many times. Leave finished history out of that.
    current(run) {
      verify();
      const rows = (table, order = 'rowid') => all('SELECT * FROM orch_' + table + ' WHERE scope=? AND run=? ORDER BY ' + order, scope, run);
      return {
        agents: all('SELECT * FROM orch_agents WHERE scope=? AND retired IS NULL ORDER BY rowid', scope),
        runs: all('SELECT * FROM orch_runs WHERE scope=? AND id=?', scope, run),
        tasks: rows('tasks'), messages: rows('messages'), events: rows('events', 'seq'), work: rows('work').map(workRow),
        dependencies: all('SELECT * FROM orch_dependencies WHERE run=?', run),
        dispatch: all('SELECT d.* FROM orch_dispatch d JOIN orch_messages m ON m.id=d.message WHERE m.run=? AND m.scope=? ORDER BY m.rowid', run, scope),
      };
    },
    snapshot() {
      const mode = verify();
      const rows = (table, order = 'rowid') => scope ? all('SELECT * FROM orch_' + table + ' WHERE scope=? ORDER BY ' + order, scope) : [];
      return {
        mode, agents: rows('agents'), runs: rows('runs'), tasks: rows('tasks'),
        dependencies: scope ? all('SELECT d.* FROM orch_dependencies d JOIN orch_runs r ON r.id=d.run WHERE r.scope=?', scope) : [],
        dispatch: scope ? all(`SELECT d.* FROM orch_dispatch d JOIN orch_messages m ON m.id=d.message
          WHERE m.scope=? ORDER BY m.rowid`, scope) : [],
        messages: rows('messages'), events: rows('events', 'seq'),
        requests: rows('requests').map(r => ({ ...r, detail: JSON.parse(r.detail) })),
        work: rows('work').map(workRow), checks: rows('checks', 'seq').map(c => ({ ...c, output: c.output.slice(-4000) })), spaces: rows('workspaces'),
        tests: (scope && one('SELECT mode,commands,minutes FROM orch_tests WHERE scope=?', scope)) || { mode: 'unset', commands: '', minutes: 10 },
      };
    },
  };
}

// Passive only. Missing observations never imply successful completion.
// Avoid transactions on the normal manual path and on unchanged polls.
export function observeSessions(db, projects) {
  const enrolled = db.prepare(`SELECT a.*,p.project FROM orch_agents a JOIN orch_projects p USING(scope)
    WHERE p.project IS NOT NULL AND p.mode!='manual' AND a.retired IS NULL`).all();
  if (!enrolled.length) return;
  const changes = [];
  for (const a of enrolled) {
    const project = projects.find(p => p.id === a.project);
    const sessionKey = a.native ? JSON.parse(a.session_key)[0] : a.session_key;
    const row = project?.sessions.find(s => s.tool === a.provider && s.key === sessionKey && s.workspaceId === a.workspace);
    const helper = a.native && row?.subagents.find(h => h.id === a.session_id);
    const status = a.native ? (helper ? helper.finished ? 'done' : 'observed' : 'disconnected')
      : row?.appState ?? 'disconnected';
    const activity = Math.max(a.last_activity ?? 0, a.native ? 0 : row?.activeAt ?? 0);
    if (status !== a.status || activity !== (a.last_activity ?? 0)) changes.push({ a, status, activity });
  }
  if (!changes.length) return;
  transaction(db, () => {
    for (const { a, status, activity } of changes) {
      const now = Date.now();
      db.prepare('UPDATE orch_agents SET status=?,last_activity=?,updated=? WHERE id=?')
        .run(status, activity, now, a.id);
      if (a.status !== status) {
        db.prepare(`INSERT INTO orch_events(scope,run,agent,type,detail,created)
          VALUES(?,(SELECT id FROM orch_runs WHERE scope=? AND finished IS NULL),?,'activity',?,?)`)
          .run(a.scope, a.scope, a.id, status, now);
      }
    }
  });
}
