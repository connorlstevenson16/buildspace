import { briefing } from './orchestration/briefing.js';
import { randomUUID } from 'node:crypto';
import { messagePrompt, messageReply } from './message-protocol.js';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// Called inside the same transaction as the originating action. A route is a
// single authorized exchange, never a free-form command or a writable mailbox.
export function enqueue({ scope, exec, event, agent, task: lookup }, run, {
  id = randomUUID(), sender = null, recipient, task = null, type, content,
  stage, destination = null, replyTo = null,
}) {
  check(typeof id === 'string' && /^[\w-]{1,128}$/.test(id), 'Invalid message ID.');
  check(typeof content === 'string' && content.trim() && content.length <= 32000 && !content.includes('\0'), 'Invalid message.');
  const guards = {};
  const worker = task ? lookup(run, task).assignee : null;
  for (const endpoint of [sender, recipient, destination, worker]) {
    if (endpoint === null) continue;
    const a = agent(endpoint);
    check(!a.native && !a.manual, 'Unavailable or manually controlled agent.');
    guards[a.id] = a.generation;
  }
  const now = Date.now();
  exec(`INSERT INTO orch_messages(id,scope,run,sender,recipient,task,type,content,created)
    VALUES(?,?,?,?,?,?,?,?,?)`, id, scope, run, sender, recipient, task, type, content, now);
  exec(`INSERT INTO orch_dispatch(message,reply_to,stage,destination,guards,status,updated)
    VALUES(?,?,?,?,?,'queued',?)`, id, replyTo, stage, destination, JSON.stringify(guards), now);
  event('message-queued', { run, actor: sender, agent: recipient, task, message: id, detail: type });
  return id;
}

export function createCommunication(context, run, managed) {
  const { scope, projectId, write, settle, one, exec, agent, active, ongoing, task, available, event, transition, settled } = context;
  const queue = packet => enqueue(context, run, packet);
  function running() {
    const r = active();
    check(r && r.id === run && r.status === 'running', 'Run is not running.');
    return r;
  }
  function channel(a) {
    available(a);
    const view = managed.find(projectId, a.session_key);
    check(view && view.projectId === projectId && view.provider === a.provider && view.cwd === a.cwd && view.workspaceId === a.workspace &&
      view.key === a.session_key && !view.disconnected, 'Owned session unavailable.');
    return view;
  }
  // A task that changes files needs an agent with a workspace of its own.
  function editable(taskId, view) {
    const edits = !!context.job(taskId);
    check(!edits || (context.work && view.capabilities?.workspaceWrites), 'This agent cannot edit files. Choose one with its own workspace.');
    return edits;
  }
  function eligible(t) {
    check(!t.finished && !t.reconcile && t.assignee, 'Task needs reconciliation or is closed.');
    check(!one(`SELECT 1 FROM orch_dependencies d JOIN orch_tasks p ON p.id=d.prerequisite
      WHERE d.task=? AND p.status!='completed'`, t.id), 'Prerequisites incomplete.');
    const worker = agent(t.assignee);
    check(worker.workspace === t.workspace && worker.parent, 'Invalid delegation workspace or parent.');
    return worker;
  }
  // When everyone above the author runs on the author's own AI, a different AI on
  // the team looks first. It's a preference: nobody free means the work goes on.
  function secondLook(author, r) {
    if ([agent(author.parent), agent(r.lead)].some(a => a.provider !== author.provider) || !context.spare(run, author)) return null;
    return context.team().find(a => {
      const view = !a.native && !a.manual && a.provider !== author.provider && managed.find(projectId, a.session_key);
      return view && !view.busy && !view.disconnected;
    }) ?? null;
  }
  const looksFirst = m => m.stage === 'peer' && m.task && m.destination;
  // Carry on without the extra look. The report still says who reviewed it.
  function passOn(m) {
    const t = task(run, m.task);
    return queue({ sender: t.assignee, recipient: m.destination, task: t.id, type: 'completion', content: t.summary,
      stage: 'report', replyTo: m.id });
  }
  function delegate(taskId) {
    return write(() => {
      running();
      const t = task(run, taskId);
      const worker = eligible(t);
      check(t.status === 'pending', 'Task already started.');
      return queue({ recipient: worker.parent, destination: worker.id, task: t.id, type: 'delegation-request',
        content: t.title, stage: 'delegate' });
    });
  }
  // Human-only follow-up to a specific report, never an automatic retry.
  function followUp(reportId, content) {
    return write(() => {
      running();
      const report = read(reportId);
      check(report.stage === 'report' && report.status === 'acknowledged' &&
        ['blocker', 'progress', 'question'].includes(report.type), 'No open report.');
      const t = task(run, report.task);
      const worker = eligible(t);
      check(worker.id === report.sender && ['working', 'blocked'].includes(t.status), 'Assignment changed.');
      const last = one(`SELECT m.id,d.stage FROM orch_messages m JOIN orch_dispatch d ON d.message=m.id
        WHERE m.task=? ORDER BY m.rowid DESC LIMIT 1`, t.id);
      const latest = one(`SELECT m.id FROM orch_messages m JOIN orch_dispatch d ON d.message=m.id
        WHERE m.task=? AND m.sender=? AND d.stage='report' ORDER BY m.rowid DESC LIMIT 1`, t.id, worker.id);
      check(last?.stage === 'inbox' && latest?.id === report.id, 'Stale report.');
      return queue({ recipient: worker.id, task: t.id, stage: 'work', type: 'answer', content, replyTo: last.id });
    });
  }
  // From the user, from the orchestrator's own review, or a correction from BuildSpace
  // because the tests failed or the work clashed.
  function revise(taskId, content, { from = null, type = 'revision' } = {}) {
    return write(() => {
      check(['revision', 'correction'].includes(type) && (from === null || from === active()?.lead), 'Invalid revision.');
      running();
      const t = task(run, taskId);
      const worker = eligible(t);
      const last = one(`SELECT m.id,d.stage FROM orch_messages m JOIN orch_dispatch d ON d.message=m.id
        WHERE m.task=? ORDER BY m.rowid DESC LIMIT 1`, t.id);
      check(t.status === 'review' && last?.stage === 'inbox', 'Wait for the current review.');
      return queue({ sender: from, recipient: worker.id, task: t.id, stage: 'work', type, content, replyTo: last.id });
    });
  }
  // Human-selected next attempt after an acknowledged blocker, or after a
  // delivery that was lost and reconciled. A unique reply_to records the
  // decision without replaying the original attempt.
  function reassign(taskId, workerId) {
    return write(() => {
      running();
      const t = task(run, taskId);
      const previous = eligible(t);
      const worker = agent(workerId);
      const last = one(`SELECT m.id,d.stage,d.status FROM orch_messages m JOIN orch_dispatch d ON d.message=m.id
        WHERE m.task=? ORDER BY m.rowid DESC LIMIT 1`, t.id);
      const lost = ['failed', 'uncertain'].includes(last?.status) && ['delegate', 'work'].includes(last.stage);
      check((t.status === 'blocked' || (lost && t.status === 'pending')) && (lost || previous.id !== worker.id) &&
        worker.parent && !worker.manual && !previous.manual, 'No replaceable blocked assignment.');
      editable(taskId, channel(worker));
      check(lost || last?.stage === 'inbox', 'Wait for the blocker report.');
      exec(`UPDATE orch_tasks SET assignee=?,workspace=?,user_assigned=1,retries=retries+1,updated=?
        WHERE id=?`, worker.id, worker.workspace, Date.now(), taskId);
      event('reassigned', { run, task: taskId, agent: worker.id, detail: previous.id });
      return queue({ recipient: worker.parent, destination: worker.id, task: taskId,
        type: 'reassignment-request', stage: 'delegate', content: t.summary ?? t.title, replyTo: last.id });
    });
  }
  function discuss({ id, from, to, topic }) {
    return write(() => {
      running();
      const a = agent(from);
      const b = agent(to);
      check(a.id !== b.id && (a.parent === b.id || b.parent === a.id ||
        (a.kind === 'planet' && b.kind === 'planet' && a.parent === b.parent)), 'Unrelated agents.');
      return queue({ id, recipient: from, destination: to, type: 'discussion-request', content: topic, stage: 'compose' });
    });
  }
  function read(id) {
    const m = one(`SELECT m.*,d.stage,d.destination,d.guards,d.status FROM orch_messages m
      JOIN orch_dispatch d ON d.message=m.id WHERE m.id=? AND m.scope=? AND m.run=?`, id, scope, run);
    check(m, 'Unknown routed message.');
    return m;
  }
  // A finished turn is recorded even if the run was paused meanwhile. Its next
  // message then waits in the queue for the user to continue.
  function finishing() {
    const r = ongoing();
    check(r && r.id === run && ['running', 'paused'].includes(r.status), 'Run ended.');
    return r;
  }
  function validate(m, status) {
    const r = status === 'sent' ? finishing() : running();
    check(m.status === status && m.delivery === 'pending' && m.recipient, 'Delivery unavailable or already attempted.');
    const guards = JSON.parse(m.guards);
    for (const [id, generation] of Object.entries(guards)) {
      const a = agent(id);
      check(a.generation === generation, 'Stale authority.');
      channel(a);
    }
    const t = m.task ? task(run, m.task) : null;
    if (t) {
      const worker = eligible(t);
      check(guards[worker.id] !== undefined, 'Assignment changed.');
      if (m.stage === 'delegate') check(worker.id === m.destination && worker.parent === m.recipient &&
        (t.status === 'pending' || (m.type === 'reassignment-request' && t.status === 'blocked')), 'Assignment changed.');
      if (m.stage === 'work') check(worker.id === m.recipient && (worker.parent === m.sender ||
        (m.sender === r.lead && ['answer', 'revision'].includes(m.type)) || (m.sender === null && ['answer', 'revision', 'correction'].includes(m.type))) &&
        (status === 'sent' ? t.status === 'working' : ['revision', 'correction'].includes(m.type) ? t.status === 'review' : ['pending', 'working', 'blocked'].includes(t.status)), 'Assignment changed.');
    }
    return { view: channel(agent(m.recipient)), t, r };
  }
  function audit(m, type, detail = null) {
    event(type, { run, agent: m.recipient, actor: m.sender, task: m.task, message: m.id, detail });
  }
  function mark(m, status, turn = null) {
    exec('UPDATE orch_dispatch SET status=?,turn=?,updated=? WHERE message=?', status, turn, Date.now(), m.id);
    audit(m, 'delivery-' + status);
  }
  function acknowledged(m, turn) {
    exec("UPDATE orch_messages SET delivery='delivered',acknowledged=? WHERE id=?", Date.now(), m.id);
    mark(m, 'acknowledged', turn);
  }

  // Every reply destination is fixed before the provider sees the request.
  // User summaries remain in the local inbox until explicitly acknowledged.
  function respond(m, reply, t, r) {
    const actor = agent(m.recipient);
    const packet = { ...reply, sender: actor.id, task: m.task, replyTo: m.id };
    const inbox = () => queue({ ...packet, recipient: null, stage: 'inbox' });
    if (m.stage === 'notice') return null;
    if (m.stage === 'delegate' && reply.type === 'assignment') {
      return queue({ ...packet, recipient: m.destination, stage: 'work' });
    }
    if (m.stage === 'work') {
      if (['completion', 'review-request'].includes(reply.type)) settled(run, actor, t.id, 'review', reply.content);
      if (['question', 'blocker'].includes(reply.type)) settled(run, actor, t.id, 'blocked', reply.content);
      const look = ['completion', 'review-request'].includes(reply.type) && secondLook(actor, r);
      if (look) return queue({ ...packet, type: 'review-request', recipient: look.id, destination: actor.parent, stage: 'peer' });
      return queue({ ...packet, recipient: actor.parent, stage: 'report' });
    }
    if (m.stage === 'compose') return queue({ ...packet, recipient: m.destination, stage: 'peer' });
    if (m.stage === 'peer') return queue({ ...packet, recipient: m.destination ?? m.sender, stage: 'report' });
    // An open question or blocker is answered by whoever above the worker can:
    // its parent first, then the orchestrator. Only what neither can settle reaches the user.
    if (m.stage === 'report' && t?.status === 'blocked' && ['question', 'blocker'].includes(m.type) &&
        reply.type === 'answer' && (agent(t.assignee).parent === actor.id || actor.id === r.lead)) {
      return queue({ ...packet, recipient: t.assignee, stage: 'work' });
    }
    if (actor.kind === 'planet' && t && actor.id !== r.lead) {
      return queue({ ...packet, recipient: r.lead, stage: 'report' });
    }
    return inbox();
  }

  async function deliver(id) {
    const m = write(() => {
      const row = read(id);
      check(row.status === 'queued' && row.delivery === 'pending' && row.stage !== 'inbox', 'Message unavailable or already attempted.');
      running();
      // A busy channel has not attempted this delivery. Leave it queued.
      check(!managed.find(projectId, agent(row.recipient).session_key)?.busy, 'Recipient busy.');
      mark(row, 'reserved');
      return row;
    });
    let turn = null;
    try {
      const { view, t, r } = write(() => validate(read(id), 'reserved'));
      const recipient = agent(m.recipient);
      const edits = m.stage === 'work' && editable(t.id, view);
      const guarded = context.work && view.capabilities?.workspaceWrites;
      if (guarded) await context.work.before(projectId, run, edits ? t : null, recipient);
      const job = t && context.job(t.id);
      const header = briefing(recipient, recipient.parent ? agent(recipient.parent) : null, context.policy,
        context.projectName, m.task ? context.context : {}, edits);
      const data = {
        prerequisites: t ? context.prerequisites(t.id).map(p => ({ title: p.title, summary: p.summary?.slice(0, 1500) })) : undefined,
        kind: m.type, content: m.content, role: agent(m.recipient).role,
        from: m.sender ? agent(m.sender).role : m.type === 'correction' ? 'BuildSpace checks' : 'local user',
        submission: t && m.stage === 'report' && m.sender !== t.assignee ? t.summary : undefined,
        to: m.destination ? agent(m.destination).role : undefined,
        objective: m.stage === 'delegate' && r.lead === m.recipient ? r.objective : undefined,
        task: t ? { title: t.title, instructions: t.instructions, criteria: t.criteria, description: m.stage === 'work' ? t.description : undefined } : undefined,
        clash: edits && job.problem?.files?.length ? job.problem.files.slice(0, 50) : undefined,
      };
      const compose = () => header + '\n' + messagePrompt(m.stage, data, { edits });
      if (job?.result && context.work && ['report', 'peer'].includes(m.stage)) {
        data.evidence = await context.work.evidence(projectId, t.id, 31000 - compose().length);
      }
      const prompt = compose();
      // This synchronous guard runs at the actual pipe write, after async
      // billing and workspace checks. Takeover during either invalidates it.
      context.clock?.begin(run, m.recipient);
      let sent = false, result;
      try {
        result = await view.send(prompt, () => write(() => {
          const checked = validate(read(id), 'reserved');
          check(checked.view === view, 'Provider channel changed.');
          if (['revision', 'correction'].includes(m.type)) context.revise(m.task);
          else if (m.stage === 'work' && checked.t.status !== 'working') transition(run, agent(m.recipient), m.task, 'working');
          context.charge();
          mark(m, 'sent');
          sent = true;
        }));
      } finally {
        context.clock?.end(run, m.recipient);
        // Even a failed or interrupted turn may have changed files.
        if (guarded && sent) await context.work.inspect(projectId, recipient, view);
      }
      check(typeof result.turnId === 'string' && result.turnId.length <= 256 && result.turnId.length, 'Missing turn receipt.');
      turn = result.turnId;
      check(result.status === 'completed', result.status === 'interrupted' && result.error || 'Provider did not complete.');
      let reply = messageReply(m.stage, result.text);
      if (edits && ['completion', 'review-request'].includes(reply.type)) {
        const open = await context.work.finish(projectId, run, t, recipient);
        if (open) reply = { type: 'blocker', content: 'BuildSpace check: ' + open + '\n' + reply.content };
      }
      return settle(() => {
        const checked = validate(read(id), 'sent');
        check(checked.view === view, 'Provider channel changed.');
        acknowledged(m, turn);
        return respond(m, reply, checked.t, checked.r);
      });
    } catch (error) {
      let next = null;
      settle(() => {
        const current = read(id);
        if (!['reserved', 'sent'].includes(current.status)) return;
        // Nothing reached the provider and nobody took over: keep it queued so
        // a pause, a mode change or a failed check never strands the task.
        if (looksFirst(m) && (current.status === 'sent' || ongoing()?.status === 'running')) {
          mark(m, current.status === 'sent' ? 'uncertain' : 'failed', turn);
          exec("UPDATE orch_messages SET delivery='failed' WHERE id=? AND delivery='pending'", id);
          next = passOn(m);
          return;
        }
        if (current.status === 'reserved' && current.delivery === 'pending' && ongoing()?.id === run &&
            Object.entries(JSON.parse(current.guards)).every(([a, generation]) => agent(a).generation === generation)) {
          return mark(m, 'queued');
        }
        if (current.status === 'sent' && m.stage === 'work') {
          const changed = exec("UPDATE orch_tasks SET status='blocked',reconcile=1,updated=? WHERE id=? AND status='working'",
            Date.now(), m.task);
          if (changed.changes) audit(m, 'blocked', 'delivery uncertain');
        }
        mark(m, current.status === 'sent' ? 'uncertain' : 'failed', turn);
        exec("UPDATE orch_messages SET delivery='failed' WHERE id=? AND delivery='pending'", id);
      });
      if (next) return next;
      throw error;
    }
  }

  return {
    delegate, discuss, followUp, revise, reassign, deliver,
    optional: id => looksFirst(read(id)),
    skip(id) {
      return write(() => {
        const m = read(id);
        check(looksFirst(m) && m.status === 'queued', 'Only an optional review can be skipped.');
        mark(m, 'failed');
        exec("UPDATE orch_messages SET delivery='failed' WHERE id=?", id);
        return passOn(m);
      });
    },
    async relay(id, limit = 3) {
      check(Number.isInteger(limit) && limit >= 1 && limit <= 6, 'Invalid exchange limit.');
      for (let i = 0; id && i < limit; i++) {
        if (write(() => read(id).stage === 'inbox')) break;
        id = await deliver(id);
      }
      return id;
    },
    acknowledge(id) {
      write(() => {
        const m = read(id);
        check(m.stage === 'inbox' && !m.recipient && m.status === 'queued' && m.delivery === 'pending', 'No unread user message.');
        acknowledged(m, null);
      });
    },
  };
}
