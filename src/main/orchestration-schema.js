// Main owns the connection. Migrations and state transitions commit with their audit rows.
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const migrations = [`
  -- Project rowids can be reused after removal. Detach history permanently
  -- rather than authorizing a replacement project to use an old team.
  CREATE TABLE orch_projects (
    scope TEXT PRIMARY KEY,
    project INTEGER UNIQUE REFERENCES projects(id) ON DELETE SET NULL,
    mode TEXT NOT NULL CHECK(mode IN ('manual','orchestrated','continuous'))
  ) STRICT;

  CREATE TABLE orch_agents (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL REFERENCES orch_projects,
    kind TEXT NOT NULL CHECK(kind IN ('sun','planet','moon')),
    parent TEXT,
    native INTEGER NOT NULL CHECK(native IN (0,1)),
    provider TEXT NOT NULL, session_key TEXT NOT NULL, session_id TEXT NOT NULL,
    model TEXT, name TEXT NOT NULL, role TEXT NOT NULL, cwd TEXT NOT NULL, workspace TEXT,
    status TEXT NOT NULL, manual INTEGER NOT NULL DEFAULT 0 CHECK(manual IN (0,1)),
    generation INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL, updated INTEGER NOT NULL, last_activity INTEGER, retired INTEGER,
    UNIQUE(scope,id),
    FOREIGN KEY(scope,parent) REFERENCES orch_agents(scope,id),
    CHECK((kind='sun') = (parent IS NULL)),
    CHECK(native=0 OR kind='moon')
  ) STRICT;
  CREATE UNIQUE INDEX orch_lead ON orch_agents(scope) WHERE kind='sun' AND retired IS NULL;
  CREATE UNIQUE INDEX orch_session ON orch_agents(scope,provider,session_key) WHERE retired IS NULL;

  CREATE TABLE orch_runs (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL REFERENCES orch_projects,
    lead TEXT NOT NULL, objective TEXT NOT NULL, plan TEXT,
    mode TEXT NOT NULL CHECK(mode IN ('orchestrated','continuous')),
    status TEXT NOT NULL CHECK(status IN ('planning','running','paused','blocked','completed','failed','cancelled')),
    created INTEGER NOT NULL, updated INTEGER NOT NULL, finished INTEGER, summary TEXT, failure TEXT,
    UNIQUE(scope,id), FOREIGN KEY(scope,lead) REFERENCES orch_agents(scope,id)
  ) STRICT;
  CREATE UNIQUE INDEX orch_active ON orch_runs(scope) WHERE finished IS NULL;

  CREATE TABLE orch_tasks (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, run TEXT NOT NULL, title TEXT NOT NULL,
    description TEXT, instructions TEXT, criteria TEXT, assignee TEXT, workspace TEXT,
    user_assigned INTEGER NOT NULL DEFAULT 0 CHECK(user_assigned IN (0,1)),
    reconcile INTEGER NOT NULL DEFAULT 0 CHECK(reconcile IN (0,1)),
    priority INTEGER NOT NULL, retries INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK(status IN ('pending','working','blocked','review','completed','failed','cancelled')),
    summary TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, finished INTEGER,
    UNIQUE(run,id),
    FOREIGN KEY(scope,run) REFERENCES orch_runs(scope,id),
    FOREIGN KEY(scope,assignee) REFERENCES orch_agents(scope,id)
  ) STRICT;
  CREATE TABLE orch_dependencies (
    run TEXT NOT NULL, task TEXT NOT NULL, prerequisite TEXT NOT NULL,
    PRIMARY KEY(run,task,prerequisite), CHECK(task<>prerequisite),
    FOREIGN KEY(run,task) REFERENCES orch_tasks(run,id),
    FOREIGN KEY(run,prerequisite) REFERENCES orch_tasks(run,id)
  ) STRICT;

  -- NULL endpoint denotes the local user. Provider delivery comes later.
  CREATE TABLE orch_messages (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, run TEXT NOT NULL,
    sender TEXT, recipient TEXT, task TEXT, type TEXT NOT NULL, content TEXT NOT NULL,
    delivery TEXT NOT NULL DEFAULT 'pending' CHECK(delivery IN ('pending','held','delivered','failed','obsolete')),
    created INTEGER NOT NULL, acknowledged INTEGER,
    CHECK(sender IS NOT recipient),
    FOREIGN KEY(scope,run) REFERENCES orch_runs(scope,id),
    FOREIGN KEY(scope,sender) REFERENCES orch_agents(scope,id),
    FOREIGN KEY(scope,recipient) REFERENCES orch_agents(scope,id),
    FOREIGN KEY(run,task) REFERENCES orch_tasks(run,id)
  ) STRICT;
  CREATE INDEX orch_inbox ON orch_messages(run,recipient,delivery);
  CREATE TABLE orch_events (
    seq INTEGER PRIMARY KEY, scope TEXT NOT NULL REFERENCES orch_projects,
    run TEXT, actor TEXT, agent TEXT, task TEXT, message TEXT REFERENCES orch_messages,
    type TEXT NOT NULL, detail TEXT, created INTEGER NOT NULL,
    FOREIGN KEY(scope,run) REFERENCES orch_runs(scope,id),
    FOREIGN KEY(run,task) REFERENCES orch_tasks(run,id),
    FOREIGN KEY(scope,actor) REFERENCES orch_agents(scope,id),
    FOREIGN KEY(scope,agent) REFERENCES orch_agents(scope,id)
  ) STRICT;
  CREATE INDEX orch_timeline ON orch_events(scope,seq);
`, `
  -- Only explicitly routed messages may cross a managed stdio channel.
  -- A message has one attempt and at most one reply. Keep uncertain sends
  -- for inspection. Restart must never turn them back into queued work.
  CREATE TABLE orch_dispatch (
    message TEXT PRIMARY KEY REFERENCES orch_messages,
    reply_to TEXT UNIQUE REFERENCES orch_messages,
    stage TEXT NOT NULL CHECK(stage IN ('delegate','work','report','compose','peer','notice','inbox')),
    destination TEXT REFERENCES orch_agents,
    guards TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued','reserved','sent','acknowledged','failed','uncertain')),
    turn TEXT, updated INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX orch_outstanding ON orch_dispatch(status);
  CREATE UNIQUE INDEX orch_one_delegation ON orch_messages(task) WHERE type='delegation-request';
`, `
  CREATE TABLE orch_preferences (
    scope TEXT PRIMARY KEY REFERENCES orch_projects,
    autonomous INTEGER NOT NULL DEFAULT 0 CHECK(autonomous IN (0,1)),
    notifications TEXT NOT NULL DEFAULT 'important' CHECK(notifications IN ('sun','important','all','inspect')),
    revision INTEGER NOT NULL DEFAULT 0
  ) STRICT;
`, `
  CREATE TABLE orch_coordination (
    run TEXT PRIMARY KEY REFERENCES orch_runs,
    limits TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0,
    deadline INTEGER NOT NULL, proposal TEXT, bindings TEXT NOT NULL DEFAULT '{}',
    phase TEXT NOT NULL DEFAULT 'planning', reason TEXT, report TEXT,
    epoch INTEGER NOT NULL DEFAULT 0
  ) STRICT;
`, `
  -- Count working time instead of a fixed end time, so waiting for the user is
  -- free. Unfinished objectives keep their turn count and restart their minutes.
  ALTER TABLE orch_coordination DROP COLUMN deadline;
  ALTER TABLE orch_coordination ADD COLUMN spent INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE orch_coordination ADD COLUMN since INTEGER;
`, `
  -- What an agent asked to do, word for word, and what the user decided.
  -- A live provider channel holds the actual request, so none outlives the app.
  CREATE TABLE orch_requests (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, agent TEXT NOT NULL, run TEXT, task TEXT,
    action TEXT NOT NULL, detail TEXT NOT NULL, can_accept INTEGER NOT NULL CHECK(can_accept IN (0,1)),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','allowed','denied','expired')),
    advice TEXT, created INTEGER NOT NULL, decided INTEGER,
    FOREIGN KEY(scope,agent) REFERENCES orch_agents(scope,id),
    FOREIGN KEY(scope,run) REFERENCES orch_runs(scope,id)
  ) STRICT;
  CREATE INDEX orch_requests_open ON orch_requests(scope,status);
`, `
  -- Workspaces BuildSpace made for a team: one per writing agent and one where
  -- accepted work is combined. The workspaces table still owns the folder.
  CREATE TABLE orch_workspaces (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, run TEXT, agent TEXT, task TEXT,
    kind TEXT NOT NULL CHECK(kind IN ('agent','combined')), CHECK(kind='agent' OR run IS NOT NULL),
    FOREIGN KEY(scope,run) REFERENCES orch_runs(scope,id),
    FOREIGN KEY(scope,agent) REFERENCES orch_agents(scope,id)
  ) STRICT;
  -- One row per task that may change files. start, saved, result and merged are
  -- commits. workspace is where the task was last worked on.
  CREATE TABLE orch_work (
    task TEXT PRIMARY KEY, scope TEXT NOT NULL, run TEXT NOT NULL,
    workspace TEXT, start TEXT, saved TEXT, result TEXT, files TEXT, exam TEXT, merged TEXT, problem TEXT,
    FOREIGN KEY(run,task) REFERENCES orch_tasks(run,id)
  ) STRICT;
`, `
  -- The user's own test commands, and results that belong to one exact commit.
  CREATE TABLE orch_tests (
    scope TEXT PRIMARY KEY REFERENCES orch_projects,
    mode TEXT NOT NULL CHECK(mode IN ('unset','run','none')),
    commands TEXT NOT NULL, minutes INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE orch_checks (
    seq INTEGER PRIMARY KEY, scope TEXT NOT NULL, run TEXT NOT NULL, task TEXT, workspace TEXT NOT NULL,
    commit_id TEXT NOT NULL, commands TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('passed','failed','error')),
    output TEXT NOT NULL, duration INTEGER NOT NULL, created INTEGER NOT NULL,
    FOREIGN KEY(run,task) REFERENCES orch_tasks(run,id)
  ) STRICT;
  CREATE INDEX orch_checks_commit ON orch_checks(scope,commit_id);
`, `
  -- The team as terminals. A row is one terminal BuildSpace opened for an AI.
  CREATE TABLE crew (
    id TEXT PRIMARY KEY, project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parent TEXT REFERENCES crew ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN ('orchestrator','agent','subagent')),
    name TEXT NOT NULL, tool TEXT NOT NULL, workspace TEXT, task TEXT, session TEXT,
    seen INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, closed INTEGER,
    CHECK((kind='orchestrator') = (parent IS NULL))
  ) STRICT;
  -- A copy an AI writes in. Your repository's hooks never run for its commits.
  ALTER TABLE workspaces ADD COLUMN ai INTEGER NOT NULL DEFAULT 0;
  CREATE UNIQUE INDEX crew_lead ON crew(project) WHERE kind='orchestrator' AND closed IS NULL;
  -- What each AI session last said when it finished a turn. One row per finished turn.
  CREATE TABLE crew_updates (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    session TEXT NOT NULL, completion TEXT NOT NULL, name TEXT NOT NULL, tool TEXT NOT NULL,
    asked TEXT, said TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(project,session,completion)
  ) STRICT;
`, `
  -- An agent the user opens needs no orchestrator, so its parent can be empty.
  CREATE TABLE crew_next (
    id TEXT PRIMARY KEY, project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parent TEXT REFERENCES crew_next ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN ('orchestrator','agent','subagent')),
    name TEXT NOT NULL, tool TEXT NOT NULL, workspace TEXT, task TEXT, session TEXT,
    seen INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, closed INTEGER,
    CHECK(kind!='orchestrator' OR parent IS NULL), CHECK(kind!='subagent' OR parent IS NOT NULL)
  ) STRICT;
  INSERT INTO crew_next SELECT id,project,parent,kind,name,tool,workspace,task,session,seen,created,closed FROM crew ORDER BY created,rowid;
  DROP TABLE crew;
  ALTER TABLE crew_next RENAME TO crew;
  CREATE UNIQUE INDEX crew_lead ON crew(project) WHERE kind='orchestrator' AND closed IS NULL;
`, `
  ALTER TABLE workspaces ADD COLUMN step TEXT;
`, `
  -- How much the orchestrator may do by itself in a project. Only the user's own clicks change a row.
  -- No row means Approval-based. hold: why nothing new is handed out right now.
  CREATE TABLE crew_rules (
    project INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    mode TEXT NOT NULL DEFAULT 'approval' CHECK(mode IN ('manual','approval','autonomous')),
    hold TEXT CHECK(hold IN ('paused','stopped')), reason TEXT,
    tools TEXT NOT NULL DEFAULT '[]', checks TEXT NOT NULL DEFAULT '[]', minutes INTEGER NOT NULL DEFAULT 10,
    most INTEGER, revision INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE crew_goals (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    text TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('planning','running','finished','stopped')),
    question TEXT, report TEXT, spent INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, finished INTEGER
  ) STRICT;
  CREATE UNIQUE INDEX crew_goal_open ON crew_goals(project) WHERE finished IS NULL;
  -- owner and recipient are 'lead' or the copy an agent works in, so they survive a closed terminal.
  -- after: tasks it waits for. result: the commit that was reported. base: the commit it started from.
  CREATE TABLE crew_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    goal INTEGER REFERENCES crew_goals ON DELETE CASCADE, owner TEXT NOT NULL,
    name TEXT NOT NULL, agent TEXT NOT NULL, tool TEXT NOT NULL, body TEXT NOT NULL, digest TEXT NOT NULL,
    after TEXT NOT NULL DEFAULT '[]', workspace TEXT, base TEXT, result TEXT, report TEXT, review TEXT, checked TEXT,
    state TEXT NOT NULL CHECK(state IN ('proposed','approval','dependency','ready','assigned','working','clarification','user',
      'blocked','review','revision','completed','failed','cancelled')),
    detail TEXT, attempts INTEGER NOT NULL DEFAULT 0, rounds INTEGER NOT NULL DEFAULT 0, approved TEXT, ended_by TEXT,
    created INTEGER NOT NULL, updated INTEGER NOT NULL, finished INTEGER
  ) STRICT;
  CREATE INDEX crew_tasks_open ON crew_tasks(project,state);
  -- waiting: not given to the AI yet. handed: given, no sign of it being read. read. dropped: no longer valid.
  CREATE TABLE crew_mail (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    task INTEGER REFERENCES crew_tasks ON DELETE CASCADE, sender TEXT NOT NULL, recipient TEXT NOT NULL,
    kind TEXT NOT NULL, body TEXT NOT NULL, wake INTEGER NOT NULL CHECK(wake IN (0,1)),
    state TEXT NOT NULL DEFAULT 'waiting' CHECK(state IN ('waiting','handed','read','dropped')),
    tries INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, handed INTEGER
  ) STRICT;
  CREATE INDEX crew_mail_open ON crew_mail(project,recipient,state);
  -- What needs the user's own click, exactly as asked.
  CREATE TABLE crew_asks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('plan','switch','checks')), sender TEXT NOT NULL, body TEXT NOT NULL, digest TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','denied','expired')),
    created INTEGER NOT NULL, decided INTEGER
  ) STRICT;
  CREATE INDEX crew_asks_open ON crew_asks(project,state);
  -- Agents the user took over. No row: the orchestrator may work with it.
  CREATE TABLE crew_control (
    project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, workspace TEXT NOT NULL,
    since INTEGER NOT NULL, at TEXT, PRIMARY KEY(project,workspace)
  ) STRICT;
  -- quiet: a reply its orchestrator already gets as a report on a task.
  ALTER TABLE crew_updates ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0;
  -- What happened, for the user and for finding out why. Never a transcript.
  CREATE TABLE crew_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    task INTEGER, who TEXT, type TEXT NOT NULL, detail TEXT, created INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX crew_log_project ON crew_log(project,seq);
`, `
  -- The user told the orchestrator to merge this once it is accepted.
  ALTER TABLE crew_tasks ADD COLUMN merge INTEGER NOT NULL DEFAULT 0;
`, `
  -- Why someone new does this, although an agent already knows that part of the project.
  ALTER TABLE crew_tasks ADD COLUMN fresh TEXT;
`, `
  -- The model the orchestrator chose for it. Null: the one that AI normally starts with.
  ALTER TABLE crew_tasks ADD COLUMN model TEXT;
`, `
  -- A review belongs to one reply, including across app restarts.
  ALTER TABLE session_meta ADD COLUMN reviewed_completion TEXT;
`];

export function migrateOrchestration(db, legacySchema) {
  db.exec('PRAGMA foreign_keys = ON');
  transaction(db, () => {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version < 0 || version > migrations.length) throw new Error('Unsupported BuildSpace database version.');
    legacySchema(db);
    for (let i = version; i < migrations.length; i++) {
      db.exec(migrations[i]);
      db.exec('PRAGMA user_version = ' + (i + 1));
    }
    // The running desktop instance owns the database. Startup only records
    // abandoned attempts. There is no automatic dispatch on open.
    db.exec(`
      UPDATE orch_requests SET status='expired',decided=CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE status='pending';
      INSERT INTO orch_events(scope,run,type,detail,created)
        SELECT r.scope,r.id,'coordination-interrupted','restart',CAST(unixepoch('subsec') * 1000 AS INTEGER)
        FROM orch_runs r JOIN orch_coordination c ON c.run=r.id WHERE r.finished IS NULL AND c.phase IN ('planning','creating','scheduling','summarizing');
      UPDATE orch_runs SET status='paused' WHERE status='running' AND id IN (SELECT run FROM orch_coordination);
      UPDATE orch_coordination SET since=NULL, spent=spent+MAX(0,
        COALESCE((SELECT MAX(created) FROM orch_events e WHERE e.run=orch_coordination.run AND e.type!='coordination-interrupted'),since)-since)
        WHERE since IS NOT NULL;
      UPDATE orch_coordination SET phase='interrupted',reason='Restarted. Inspect saved work before starting a fresh run.',epoch=epoch+1
        WHERE run IN (SELECT id FROM orch_runs WHERE finished IS NULL) AND phase IN ('planning','creating','scheduling','summarizing');
      INSERT INTO orch_events(scope,run,agent,task,message,type,created)
      SELECT m.scope,m.run,m.recipient,m.task,m.id,
        CASE d.status WHEN 'sent' THEN 'delivery-uncertain' ELSE 'delivery-failed' END,
        CAST(unixepoch('subsec') * 1000 AS INTEGER)
      FROM orch_dispatch d JOIN orch_messages m ON m.id=d.message WHERE d.status IN ('sent','reserved');
      UPDATE orch_tasks SET status='blocked', reconcile=1, updated=CAST(unixepoch('subsec') * 1000 AS INTEGER)
        WHERE status='working' AND id IN (SELECT m.task FROM orch_dispatch d JOIN orch_messages m
          ON m.id=d.message WHERE d.stage='work' AND d.status='sent');
      UPDATE orch_messages SET delivery='failed' WHERE delivery='pending' AND id IN
        (SELECT message FROM orch_dispatch WHERE status IN ('sent','reserved'));
      UPDATE orch_dispatch SET status=CASE status WHEN 'sent' THEN 'uncertain' ELSE 'failed' END,
        updated=CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE status IN ('sent','reserved');
    `);
  });
}
