import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db.js';
import { authenticate, inbox, whoami } from '../src/store.js';

const V1_SCHEMA = `
CREATE TABLE projects (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE members (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, name)
);
CREATE TABLE tokens (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE TABLE threads (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by INTEGER NOT NULL REFERENCES members(id),
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES members(id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE reads (
  thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  last_read_message_id INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(thread_id, member_id)
);
PRAGMA user_version = 1;
`;

test('a version 1 database migrates to the person token model', () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-mailbox-migration-'));
  const dbPath = join(dir, 'mailbox.db');
  const at = '2026-12-01T00:00:00.000Z';
  const aliceToken = 'pm_alice_migration_token';
  const bobToken = 'pm_bob_migration_token';

  const oldDb = new DatabaseSync(dbPath);
  try {
    oldDb.exec(V1_SCHEMA);
    oldDb.prepare('INSERT INTO projects (id, slug, name, created_at) VALUES (1, ?, ?, ?)').run(
      'alpha.io',
      'Alpha',
      at
    );
    oldDb.prepare(
      'INSERT INTO members (id, project_id, name, display_name, created_at) VALUES (1, 1, ?, ?, ?)'
    ).run('alice', 'Alice', at);
    oldDb.prepare(
      'INSERT INTO members (id, project_id, name, display_name, created_at) VALUES (2, 1, ?, ?, ?)'
    ).run('bob', 'Bob', at);
    oldDb.prepare(
      'INSERT INTO tokens (id, project_id, member_id, token_hash, token_prefix, created_at) VALUES (1, 1, 1, ?, ?, ?)'
    ).run(createHash('sha256').update(aliceToken).digest('hex'), aliceToken.slice(0, 12), at);
    oldDb.prepare(
      'INSERT INTO tokens (id, project_id, member_id, token_hash, token_prefix, created_at) VALUES (2, 1, 2, ?, ?, ?)'
    ).run(createHash('sha256').update(bobToken).digest('hex'), bobToken.slice(0, 12), at);
    oldDb.prepare(
      'INSERT INTO threads (id, project_id, created_by, subject, status, created_at, updated_at) VALUES (1, 1, 1, ?, ?, ?, ?)'
    ).run('Old question', 'open', at, at);
    oldDb.prepare(
      'INSERT INTO messages (id, thread_id, sender_id, body, created_at) VALUES (1, 1, 1, ?, ?)'
    ).run('Does the webhook retry?', at);
  } finally {
    oldDb.close();
  }

  const db = openDatabase(dbPath);
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
    assert.equal(
      db
        .prepare('PRAGMA table_info(members)')
        .all()
        .some((column) => column.name === 'display_name'),
      false
    );
    assert.equal(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'usage'").get().name,
      'usage'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM people').get().count, 2);
    assert.equal(
      db.prepare('SELECT COUNT(*) AS count FROM members WHERE person_id IS NULL').get().count,
      0
    );
    assert.equal(
      db.prepare('PRAGMA table_info(tokens)').all().some((column) => column.name === 'person_id'),
      true
    );
    assert.equal(
      db.prepare('PRAGMA table_info(tokens)').all().some((column) => column.name === 'project_id'),
      false
    );

    const thread = db.prepare('SELECT recipient, next_member FROM threads WHERE id = 1').get();
    assert.equal(thread.recipient, 2);
    assert.equal(thread.next_member, 2);

    const alice = authenticate(db, aliceToken);
    assert.equal(alice.personName, 'alice');
    const identity = whoami(db, alice, { project: 'alpha.io' });
    assert.equal(identity.member, 'alice');

    const bob = authenticate(db, bobToken);
    const bobInbox = inbox(db, bob, { project: 'alpha.io', waitingForMe: true });
    assert.equal(bobInbox.threads.length, 1);
    assert.equal(bobInbox.threads[0].thread_id, 1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
