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
  });
}
