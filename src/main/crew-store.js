// Everything the team keeps in SQLite: who was open, what they finished, the objective and its
// tasks, messages between agents, and what waits for the user's click.
import { transaction } from './orchestration-schema.js';

const RULES = { mode: 'approval', hold: null, reason: null, tools: [], checks: [], minutes: 10, most: null, revision: 0 };

export function crewStore(db) {
  const prepared = new Map();
  const q = sql => prepared.get(sql) ?? prepared.set(sql, db.prepare(sql)).get(sql);
  const one = (sql, ...a) => { const r = q(sql).get(...a); return r ? { ...r } : null; };
  const all = (sql, ...a) => q(sql).all(...a).map(r => ({ ...r }));
  const exec = (sql, ...a) => q(sql).run(...a);
  const task = r => r && { ...r, after: JSON.parse(r.after), checked: r.checked ? JSON.parse(r.checked) : null };
  const ask = r => r && { ...r, body: JSON.parse(r.body) };
  const set = (table, id, patch) => {
    const keys = Object.keys(patch);
    exec('UPDATE ' + table + ' SET ' + keys.map(k => k + '=?').join(',') + ' WHERE id=?', ...keys.map(k => patch[k] !== null && typeof patch[k] === 'object' ? JSON.stringify(patch[k]) : patch[k]), id);
  };
  return {
    transaction: fn => transaction(db, fn),

    // ---- Terminals and what they finished ----
    add: m => exec('INSERT INTO crew(id,project,parent,kind,name,tool,workspace,task,seen,created) VALUES(?,?,?,?,?,?,?,?,?,?)', m.id, m.project, m.parent, m.kind, m.name, m.tool, m.workspace, m.task, m.seen, Date.now()),
    setSession: (id, key) => exec('UPDATE crew SET session=? WHERE id=?', key, id),
    setSeen: (id, seq) => exec('UPDATE crew SET seen=? WHERE id=?', seq, id),
    past: project => one("SELECT tool,session,seen FROM crew WHERE project=? AND kind='orchestrator' AND session IS NOT NULL ORDER BY created DESC,rowid DESC LIMIT 1", project),
    inCopy: (project, workspace) => one('SELECT * FROM crew WHERE project=? AND workspace=? ORDER BY created DESC,rowid DESC LIMIT 1', project, workspace),
    // Every chat that has worked as somebody's agent here.
    agents: project => new Set(all("SELECT DISTINCT session FROM crew WHERE project=? AND kind<>'orchestrator' AND session IS NOT NULL", project).map(r => r.session)),
    close: id => exec('UPDATE crew SET closed=? WHERE id=? AND closed IS NULL', Date.now(), id),
    closeAll: () => exec('UPDATE crew SET closed=? WHERE closed IS NULL', Date.now()),
    note(project, u) {
      if (exec('INSERT OR IGNORE INTO crew_updates(project,session,completion,name,tool,asked,said,quiet,created) VALUES(?,?,?,?,?,?,?,?,?)', project, u.session, u.completion, u.name, u.tool, u.asked, u.said, u.quiet ? 1 : 0, Date.now()).changes)
        exec('DELETE FROM crew_updates WHERE project=? AND seq <= (SELECT seq FROM crew_updates WHERE project=? ORDER BY seq DESC LIMIT 1 OFFSET 500)', project, project);
    },
    since: (project, seq) => all('SELECT * FROM crew_updates WHERE project=? AND seq>? AND quiet=0 ORDER BY seq', project, seq),
    last: () => one('SELECT COALESCE(MAX(seq),0) AS seq FROM crew_updates').seq,

    // ---- How much the orchestrator may do ----
    rules(project) {
      const r = one('SELECT * FROM crew_rules WHERE project=?', project);
      return r ? { ...r, tools: JSON.parse(r.tools), checks: JSON.parse(r.checks) } : { project, ...RULES };
    },
    setRules(project, patch) {
      exec('INSERT OR IGNORE INTO crew_rules(project) VALUES(?)', project);
      const keys = Object.keys(patch);
      exec('UPDATE crew_rules SET ' + keys.map(k => k + '=?').join(',') + ',revision=revision+1 WHERE project=?', ...keys.map(k => Array.isArray(patch[k]) ? JSON.stringify(patch[k]) : patch[k]), project);
    },

    // ---- The objective and its tasks ----
    goal: project => one('SELECT * FROM crew_goals WHERE project=? AND finished IS NULL', project),
    lastGoal: project => one('SELECT * FROM crew_goals WHERE project=? ORDER BY id DESC LIMIT 1', project),
    addGoal: (project, text) => Number(exec("INSERT INTO crew_goals(project,text,state,created) VALUES(?,?,'planning',?)", project, text, Date.now()).lastInsertRowid),
    setGoal: (id, patch) => set('crew_goals', id, patch),
    addTask: t => Number(exec(`INSERT INTO crew_tasks(project,goal,owner,name,agent,tool,body,digest,after,level,model,state,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,'proposed',?,?)`,
      t.project, t.goal, t.owner, t.name, t.agent, t.tool, t.body, t.digest, JSON.stringify(t.after ?? []), t.level ?? null, t.model ?? null, Date.now(), Date.now()).lastInsertRowid),
    setTask: (id, patch) => set('crew_tasks', id, { ...patch, updated: Date.now() }),
    dropTask: id => exec("DELETE FROM crew_tasks WHERE id=? AND state='proposed'", id),
    task: id => task(one('SELECT * FROM crew_tasks WHERE id=?', id)),
    // What a copy was last used for, also after its objective ended.
    lastTask: (project, workspace) => task(one('SELECT * FROM crew_tasks WHERE project=? AND workspace=? ORDER BY id DESC LIMIT 1', project, workspace)),
    // The open objective's tasks and everything unfinished outside one.
    tasks: project => all(`SELECT * FROM crew_tasks WHERE project=? AND (goal=(SELECT id FROM crew_goals WHERE project=? AND finished IS NULL)
      OR (goal IS NULL AND (finished IS NULL OR finished>?))) ORDER BY id`, project, project, Date.now() - 86_400_000).map(task),
    tasksOf: goal => all('SELECT * FROM crew_tasks WHERE goal=? ORDER BY id', goal).map(task),
    lastTaskIn: (project, workspace) => task(one('SELECT * FROM crew_tasks WHERE project=? AND workspace=? ORDER BY id DESC LIMIT 1', project, workspace)),

    // The last things done in a copy, newest first.
    tasksIn: (project, workspace, n = 5) => all("SELECT * FROM crew_tasks WHERE project=? AND workspace=? AND state NOT IN ('proposed','approval') ORDER BY id DESC LIMIT ?", project, workspace, n).map(task),

    // ---- Messages ----
    post: m => Number(exec('INSERT INTO crew_mail(project,task,sender,recipient,kind,body,wake,created) VALUES(?,?,?,?,?,?,?,?)', m.project, m.task ?? null, m.from, m.to, m.kind, m.body, m.wake ? 1 : 0, m.created ?? Date.now()).lastInsertRowid),
    mail: (project, to, state = 'waiting') => all('SELECT * FROM crew_mail WHERE project=? AND recipient=? AND state=? ORDER BY id', project, to, state),
    allMail: (project, state) => all('SELECT * FROM crew_mail WHERE project=? AND state=? ORDER BY id', project, state),
    setMail: (id, patch) => set('crew_mail', id, patch),
    unhand: id => exec("UPDATE crew_mail SET state='waiting' WHERE id=? AND state='handed'", id),
    pruneMail: project => exec("DELETE FROM crew_mail WHERE project=? AND state IN ('read','dropped') AND id <= (SELECT id FROM crew_mail WHERE project=? ORDER BY id DESC LIMIT 1 OFFSET 500)", project, project),

    // ---- What needs the user's click ----
    addAsk: a => Number(exec('INSERT INTO crew_asks(project,kind,sender,body,digest,created) VALUES(?,?,?,?,?,?)', a.project, a.kind, a.sender, JSON.stringify(a.body), a.digest, Date.now()).lastInsertRowid),
    ask: id => ask(one('SELECT * FROM crew_asks WHERE id=?', id)),
    asks: project => all("SELECT * FROM crew_asks WHERE project=? AND state='pending' ORDER BY id", project).map(ask),
    // The same words the user cancelled ('user'), said no to ('refused'), or said no to as part of a plan ('declined').
    ended: (project, digest) => all("SELECT DISTINCT ended_by AS how, tool, level FROM crew_tasks WHERE project=? AND digest=? AND ended_by IN ('user','refused','declined')", project, digest),
    lastDenied: (project, digest) => ask(one("SELECT * FROM crew_asks WHERE project=? AND digest=? AND state='denied' ORDER BY id DESC LIMIT 1", project, digest)),
    decide: (id, state) => exec("UPDATE crew_asks SET state=?,decided=? WHERE id=? AND state='pending'", state, Date.now(), id).changes === 1,

    // ---- Agents the user took over ----
    held: project => all('SELECT * FROM crew_control WHERE project=?', project),
    hold: (project, workspace, at) => exec('INSERT OR IGNORE INTO crew_control(project,workspace,since,at) VALUES(?,?,?,?)', project, workspace, Date.now(), at),
    release: (project, workspace) => exec('DELETE FROM crew_control WHERE project=? AND workspace=?', project, workspace).changes === 1,

    log(project, type, { task = null, who = null, detail = null } = {}) {
      exec('INSERT INTO crew_log(project,task,who,type,detail,created) VALUES(?,?,?,?,?,?)', project, task, who, type, detail && String(detail).slice(0, 500), Date.now());
      exec('DELETE FROM crew_log WHERE project=? AND seq <= (SELECT seq FROM crew_log WHERE project=? ORDER BY seq DESC LIMIT 1 OFFSET 2000)', project, project);
    },
    countSince: (project, type, time) => all('SELECT created FROM crew_log WHERE project=? AND type=? AND created>?', project, type, time).map(r => r.created),
    history: (project, n = 50) => all('SELECT * FROM crew_log WHERE project=? ORDER BY seq DESC LIMIT ?', project, n).reverse(),
  };
}
