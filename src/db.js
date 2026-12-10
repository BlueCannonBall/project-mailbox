import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, name),
  UNIQUE(project_id, person_id)
);

CREATE TABLE IF NOT EXISTS tokens (
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS threads (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by INTEGER NOT NULL REFERENCES members(id),
  recipient INTEGER REFERENCES members(id),
  next_member INTEGER REFERENCES members(id),
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'closed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES members(id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reads (
  thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  last_read_message_id INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(thread_id, member_id)
);

CREATE TABLE IF NOT EXISTS usage (
  id INTEGER PRIMARY KEY,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  model TEXT,
  created_at TEXT NOT NULL
);
`;

const INDEXES_CORE = `
CREATE UNIQUE INDEX IF NOT EXISTS members_project_person
  ON members(project_id, person_id);
CREATE INDEX IF NOT EXISTS members_person
  ON members(person_id);
CREATE INDEX IF NOT EXISTS threads_project_updated
  ON threads(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS threads_participants
  ON threads(project_id, created_by, recipient);
CREATE INDEX IF NOT EXISTS messages_thread_id
  ON messages(thread_id, id);
CREATE INDEX IF NOT EXISTS tokens_hash
  ON tokens(token_hash);
CREATE INDEX IF NOT EXISTS tokens_person
  ON tokens(person_id);
`;

const INDEXES_USAGE = `
CREATE INDEX IF NOT EXISTS usage_thread
  ON usage(thread_id);
CREATE INDEX IF NOT EXISTS usage_member_time
  ON usage(member_id, created_at);
`;

function columns(db, table) {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((column) => column.name);
}

function migrateV1ToV2(db) {
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS people (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    if (!columns(db, 'members').includes('person_id')) {
      db.exec('ALTER TABLE members ADD COLUMN person_id INTEGER REFERENCES people(id)');
    }

    db.exec(`
      INSERT INTO people (name, display_name, created_at)
      SELECT name, display_name, MIN(created_at)
      FROM members
      GROUP BY name;
    `);

    db.exec(`
      UPDATE members
      SET person_id = (SELECT id FROM people WHERE people.name = members.name)
      WHERE person_id IS NULL;
    `);

    db.exec(`
      CREATE TABLE tokens_v2 (
        id INTEGER PRIMARY KEY,
        person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        token_prefix TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_used_at TEXT,
        revoked_at TEXT
      );
      INSERT INTO tokens_v2 (id, person_id, token_hash, token_prefix, created_at, last_used_at, revoked_at)
      SELECT t.id, m.person_id, t.token_hash, t.token_prefix, t.created_at, t.last_used_at, t.revoked_at
      FROM tokens t
      JOIN members m ON m.id = t.member_id;
      DROP TABLE tokens;
      ALTER TABLE tokens_v2 RENAME TO tokens;
    `);

    const threadColumns = columns(db, 'threads');
    if (!threadColumns.includes('recipient')) {
      db.exec('ALTER TABLE threads ADD COLUMN recipient INTEGER REFERENCES members(id)');
    }
    if (!threadColumns.includes('next_member')) {
      db.exec('ALTER TABLE threads ADD COLUMN next_member INTEGER REFERENCES members(id)');
    }

    const threads = db
      .prepare('SELECT id, project_id, created_by FROM threads WHERE recipient IS NULL OR next_member IS NULL')
      .all();
    for (const thread of threads) {
      const others = db
        .prepare('SELECT id FROM members WHERE project_id = ? AND id != ?')
        .all(thread.project_id, thread.created_by);
      if (others.length === 1) {
        db.prepare('UPDATE threads SET recipient = ?, next_member = ? WHERE id = ?').run(
          others[0].id,
          others[0].id,
          thread.id
        );
      }
    }

    db.exec(INDEXES_CORE);
    db.exec('PRAGMA user_version = 2');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function migrateV3ToV4(db) {
  db.exec('BEGIN');
  try {
    if (columns(db, 'members').includes('display_name')) {
      db.exec('ALTER TABLE members DROP COLUMN display_name');
    }
    db.exec('PRAGMA user_version = 4');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function migrateV2ToV3(db) {
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS usage (
        id INTEGER PRIMARY KEY,
        member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        model TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS usage_thread ON usage(thread_id);
      CREATE INDEX IF NOT EXISTS usage_member_time ON usage(member_id, created_at);
    `);
    db.exec('PRAGMA user_version = 3');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openDatabase(path) {
  const absolute = resolve(path);
  mkdirSync(dirname(absolute), { recursive: true });

  const db = new DatabaseSync(absolute);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');

  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version === 0) {
    db.exec(SCHEMA);
    db.exec(INDEXES_CORE);
    db.exec(INDEXES_USAGE);
    db.exec('PRAGMA user_version = 4');
  } else if (version === 1) {
    migrateV1ToV2(db);
    migrateV2ToV3(db);
    migrateV3ToV4(db);
  } else if (version === 2) {
    migrateV2ToV3(db);
    migrateV3ToV4(db);
  } else if (version === 3) {
    migrateV3ToV4(db);
  } else if (version === 4) {
    db.exec(SCHEMA);
    db.exec(INDEXES_CORE);
    db.exec(INDEXES_USAGE);
  } else {
    db.close();
    throw new Error(`database schema version ${version} is newer than this program`);
  }

  return db;
}
