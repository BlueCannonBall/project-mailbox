import { createHash, randomBytes } from 'node:crypto';
import { assertBody, MailboxError, requireString } from './errors.js';

const TOKEN_PREFIX = 'pm_';
const MAX_SUBJECT = 200;

function now() {
  return new Date().toISOString();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function createProject(db, { slug, name }) {
  const cleanSlug = requireString(slug, 'project slug').toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(cleanSlug)) {
    throw new MailboxError(
      'project slug must start with a letter or number and use only letters, numbers, dot, underscore or hyphen',
      'INVALID'
    );
  }
  const display = requireString(name ?? cleanSlug, 'project name');
  const createdAt = now();
  try {
    db.prepare('INSERT INTO projects (slug, name, created_at) VALUES (?, ?, ?)').run(
      cleanSlug,
      display,
      createdAt
    );
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) {
      throw new MailboxError(`project ${cleanSlug} already exists`, 'CONFLICT');
    }
    throw error;
  }
  return getProjectBySlug(db, cleanSlug);
}

export function getProjectBySlug(db, slug) {
  return db.prepare('SELECT * FROM projects WHERE slug = ?').get(slug);
}

export function listProjects(db) {
  return db.prepare('SELECT * FROM projects ORDER BY slug').all();
}

export function addMember(db, projectSlug, { name, displayName }) {
  const project = getProjectBySlug(db, projectSlug);
  if (!project) throw new MailboxError(`no project ${projectSlug}`, 'NOT_FOUND');

  const cleanName = requireString(name, 'member name').toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,31}$/.test(cleanName)) {
    throw new MailboxError(
      'member name must start with a letter or number and use only letters, numbers, dot, underscore or hyphen',
      'INVALID'
    );
  }
  const display = requireString(displayName ?? cleanName, 'display name');
  try {
    db.prepare(
      'INSERT INTO members (project_id, name, display_name, created_at) VALUES (?, ?, ?, ?)'
    ).run(project.id, cleanName, display, now());
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) {
      throw new MailboxError(`member ${cleanName} already exists in ${projectSlug}`, 'CONFLICT');
    }
    throw error;
  }
  return getMember(db, project.id, cleanName);
}

export function getMember(db, projectId, name) {
  return db.prepare('SELECT * FROM members WHERE project_id = ? AND name = ?').get(projectId, name);
}

export function listMembers(db, projectSlug) {
  const project = getProjectBySlug(db, projectSlug);
  if (!project) throw new MailboxError(`no project ${projectSlug}`, 'NOT_FOUND');
  return db
    .prepare('SELECT * FROM members WHERE project_id = ? ORDER BY name')
    .all(project.id);
}

export function issueToken(db, projectSlug, memberName) {
  const project = getProjectBySlug(db, projectSlug);
  if (!project) throw new MailboxError(`no project ${projectSlug}`, 'NOT_FOUND');
  const member = getMember(db, project.id, memberName);
  if (!member) throw new MailboxError(`no member ${memberName} in ${projectSlug}`, 'NOT_FOUND');

  const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  const createdAt = now();
  const info = db
    .prepare(
      `INSERT INTO tokens (project_id, member_id, token_hash, token_prefix, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(project.id, member.id, tokenHash(token), token.slice(0, 12), createdAt);

  return {
    id: Number(info.lastInsertRowid),
    token,
    prefix: token.slice(0, 12),
    project: project.slug,
    member: member.name,
    created_at: createdAt,
  };
}

export function listTokens(db, projectSlug) {
  const project = getProjectBySlug(db, projectSlug);
  if (!project) throw new MailboxError(`no project ${projectSlug}`, 'NOT_FOUND');
  return db
    .prepare(
      `SELECT t.id, t.token_prefix, t.created_at, t.last_used_at, t.revoked_at,
              m.name AS member
       FROM tokens t
       JOIN members m ON m.id = t.member_id
       WHERE t.project_id = ?
       ORDER BY t.id`
    )
    .all(project.id);
}

export function revokeToken(db, projectSlug, selector) {
  const project = getProjectBySlug(db, projectSlug);
  if (!project) throw new MailboxError(`no project ${projectSlug}`, 'NOT_FOUND');
  const value = requireString(selector, 'token id or prefix');
  const revokedAt = now();
  const info = /^\d+$/.test(value)
    ? db
        .prepare(
          'UPDATE tokens SET revoked_at = ? WHERE project_id = ? AND id = ? AND revoked_at IS NULL'
        )
        .run(revokedAt, project.id, Number(value))
    : db
        .prepare(
          'UPDATE tokens SET revoked_at = ? WHERE project_id = ? AND token_prefix = ? AND revoked_at IS NULL'
        )
        .run(revokedAt, project.id, value);
  if (Number(info.changes) === 0) {
    throw new MailboxError(`no active token ${value} in ${projectSlug}`, 'NOT_FOUND');
  }
  return Number(info.changes);
}

export function authenticate(db, token) {
  if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX)) return null;
  const row = db
    .prepare(
      `SELECT t.id AS token_id, t.project_id, t.member_id,
              m.name AS member_name, m.display_name,
              p.slug AS project_slug, p.name AS project_name
       FROM tokens t
       JOIN members m ON m.id = t.member_id
       JOIN projects p ON p.id = t.project_id
       WHERE t.token_hash = ? AND t.revoked_at IS NULL`
    )
    .get(tokenHash(token));

  if (!row) return null;

  const usedAt = now();
  db.prepare('UPDATE tokens SET last_used_at = ? WHERE id = ?').run(usedAt, row.token_id);

  return {
    tokenId: row.token_id,
    projectId: row.project_id,
    projectSlug: row.project_slug,
    projectName: row.project_name,
    memberId: row.member_id,
    memberName: row.member_name,
    displayName: row.display_name,
  };
}

function getThread(db, auth, threadId) {
  const thread = db
    .prepare(
      `SELECT t.*, m.name AS created_by_name
       FROM threads t
       JOIN members m ON m.id = t.created_by
       WHERE t.id = ? AND t.project_id = ?`
    )
    .get(threadId, auth.projectId);
  if (!thread) {
    throw new MailboxError(`thread ${threadId} not found in project ${auth.projectSlug}`, 'NOT_FOUND');
  }
  return thread;
}

function messageCount(db, threadId) {
  return Number(
    db.prepare('SELECT COUNT(*) AS count FROM messages WHERE thread_id = ?').get(threadId).count
  );
}

function insertMessage(db, threadId, senderId, body, at) {
  const info = db
    .prepare('INSERT INTO messages (thread_id, sender_id, body, created_at) VALUES (?, ?, ?, ?)')
    .run(threadId, senderId, body, at);
  db.prepare('UPDATE threads SET updated_at = ? WHERE id = ?').run(at, threadId);
  return Number(info.lastInsertRowid);
}

function markRead(db, threadId, memberId, messageId) {
  const at = now();
  db.prepare(
    `INSERT INTO reads (thread_id, member_id, last_read_message_id, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(thread_id, member_id) DO UPDATE SET
       last_read_message_id = MAX(last_read_message_id, excluded.last_read_message_id),
       updated_at = excluded.updated_at`
  ).run(threadId, memberId, messageId, at);
}

function resolveRecipient(db, auth, to) {
  if (to) {
    const member = db
      .prepare('SELECT * FROM members WHERE project_id = ? AND name = ?')
      .get(auth.projectId, to);
    if (!member) {
      throw new MailboxError(`no member ${to} in ${auth.projectSlug}`, 'NOT_FOUND');
    }
    if (member.id === auth.memberId) {
      throw new MailboxError('cannot ask yourself', 'INVALID');
    }
    return member;
  }

  const peers = db
    .prepare('SELECT * FROM members WHERE project_id = ? AND id != ? ORDER BY name')
    .all(auth.projectId, auth.memberId);
  if (peers.length === 0) {
    throw new MailboxError('no peer in this project', 'NOT_FOUND');
  }
  if (peers.length > 1) {
    throw new MailboxError(
      `specify to, peers are ${peers.map((peer) => peer.name).join(', ')}`,
      'INVALID'
    );
  }
  return peers[0];
}

function mapMessage(auth, row) {
  const isSelf = row.sender_id === auth.memberId;
  return {
    id: row.id,
    thread_id: row.thread_id,
    from: row.from_name,
    from_display: row.from_display,
    is_self: isSelf,
    trust: isSelf ? 'self' : 'peer_untrusted',
    body: row.body,
    created_at: row.created_at,
  };
}

export async function ask(db, auth, { question, to, subject, waitSeconds = 0, maxMessages = 40 }) {
  const body = assertBody(question, 'question');
  const recipient = resolveRecipient(db, auth, to);
  const cleanSubject = subject
    ? requireString(subject, 'subject').slice(0, MAX_SUBJECT)
    : body.replace(/\s+/g, ' ').slice(0, 80);
  const at = now();

  const threadInfo = db
    .prepare(
      `INSERT INTO threads (project_id, created_by, subject, status, created_at, updated_at)
       VALUES (?, ?, ?, 'open', ?, ?)`
    )
    .run(auth.projectId, auth.memberId, cleanSubject || 'question', at, at);
  const threadId = Number(threadInfo.lastInsertRowid);
  const messageId = insertMessage(db, threadId, auth.memberId, body, at);
  markRead(db, threadId, auth.memberId, messageId);

  const result = {
    thread_id: threadId,
    message_id: messageId,
    subject: cleanSubject || 'question',
    to: recipient.name,
    to_display: recipient.display_name,
    status: 'open',
    replied: false,
  };

  if (waitSeconds > 0) {
    const reply = await waitForReply(db, auth, threadId, {
      afterMessageId: messageId,
      timeoutSeconds: waitSeconds,
      fromMemberId: recipient.id,
    });
    if (reply) {
      result.replied = true;
      result.reply = reply;
    }
  }

  return result;
}

export function reply(db, auth, threadId, text, { maxMessages = 40 } = {}) {
  const thread = getThread(db, auth, threadId);
  if (thread.status === 'closed') {
    throw new MailboxError(`thread ${thread.id} is closed`, 'CONFLICT');
  }
  if (messageCount(db, thread.id) >= maxMessages) {
    throw new MailboxError(
      `thread ${thread.id} reached the ${maxMessages} message limit`,
      'LIMIT'
    );
  }
  const body = assertBody(text, 'reply');
  const at = now();
  const messageId = insertMessage(db, thread.id, auth.memberId, body, at);
  markRead(db, thread.id, auth.memberId, messageId);
  return {
    thread_id: thread.id,
    message_id: messageId,
    created_at: at,
  };
}

export function inbox(db, auth, { unreadOnly = true, limit = 20 } = {}) {
  const rows = db
    .prepare(
      `SELECT t.id, t.subject, t.status, t.created_at, t.updated_at,
              lm.id AS last_message_id, lm.body AS last_body, lm.created_at AS last_at,
              sm.name AS last_from,
              COALESCE(r.last_read_message_id, 0) AS last_read,
              (SELECT COUNT(*) FROM messages x
               WHERE x.thread_id = t.id
                 AND x.id > COALESCE(r.last_read_message_id, 0)
                 AND x.sender_id != ?) AS unread
       FROM threads t
       JOIN messages lm ON lm.id = (SELECT MAX(id) FROM messages WHERE thread_id = t.id)
       JOIN members sm ON sm.id = lm.sender_id
       LEFT JOIN reads r ON r.thread_id = t.id AND r.member_id = ?
       WHERE t.project_id = ?
       ORDER BY t.updated_at DESC
       LIMIT 200`
    )
    .all(auth.memberId, auth.memberId, auth.projectId);

  const threads = rows
    .filter((row) => !unreadOnly || row.unread > 0)
    .slice(0, limit)
    .map((row) => ({
      thread_id: row.id,
      subject: row.subject,
      status: row.status,
      unread: row.unread,
      last_message_id: row.last_message_id,
      last_from: row.last_from,
      last_trust: row.last_from === auth.memberName ? 'self' : 'peer_untrusted',
      last_at: row.last_at,
      last_preview: row.last_body.replace(/\s+/g, ' ').slice(0, 240),
    }));

  return {
    project: auth.projectSlug,
    member: auth.memberName,
    unread_only: unreadOnly,
    threads,
  };
}

export function readThread(db, auth, threadId, { limit = 50, markAsRead = true } = {}) {
  const thread = getThread(db, auth, threadId);
  const rows = db
    .prepare(
      `SELECT * FROM (
         SELECT m.id, m.thread_id, m.sender_id, m.body, m.created_at,
                s.name AS from_name, s.display_name AS from_display
         FROM messages m
         JOIN members s ON s.id = m.sender_id
         WHERE m.thread_id = ?
         ORDER BY m.id DESC
         LIMIT ?
       ) ORDER BY id ASC`
    )
    .all(thread.id, limit);

  const messages = rows.map((row) => mapMessage(auth, row));
  if (markAsRead && messages.length > 0) {
    markRead(db, thread.id, auth.memberId, messages[messages.length - 1].id);
  }

  return {
    thread: {
      id: thread.id,
      subject: thread.subject,
      status: thread.status,
      created_by: thread.created_by_name,
      created_at: thread.created_at,
      updated_at: thread.updated_at,
    },
    messages,
  };
}

async function waitForMessage(
  db,
  { threadId, afterId, timeoutSeconds, fromMemberId, memberId, pollMs = 300 }
) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  while (true) {
    const row = fromMemberId
      ? db
          .prepare(
            `SELECT m.*, s.name AS from_name, s.display_name AS from_display
             FROM messages m
             JOIN members s ON s.id = m.sender_id
             WHERE m.thread_id = ? AND m.id > ? AND m.sender_id = ?
             ORDER BY m.id ASC LIMIT 1`
          )
          .get(threadId, afterId, fromMemberId)
      : db
          .prepare(
            `SELECT m.*, s.name AS from_name, s.display_name AS from_display
             FROM messages m
             JOIN members s ON s.id = m.sender_id
             WHERE m.thread_id = ? AND m.id > ? AND m.sender_id != ?
             ORDER BY m.id ASC LIMIT 1`
          )
          .get(threadId, afterId, memberId);
    if (row) return row;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    await sleep(Math.min(pollMs, remaining));
  }
}

export async function waitForReply(
  db,
  auth,
  threadId,
  { afterMessageId, timeoutSeconds = 30, fromMemberId, pollMs = 300 } = {}
) {
  const thread = getThread(db, auth, threadId);
  let afterId = afterMessageId;
  if (afterId == null) {
    const row = db
      .prepare('SELECT MAX(id) AS max_id FROM messages WHERE thread_id = ?')
      .get(thread.id);
    afterId = row.max_id ?? 0;
  }

  const timeout = Math.max(0, Math.min(Number(timeoutSeconds) || 0, 120));
  if (timeout === 0) {
    return null;
  }

  const row = await waitForMessage(db, {
    threadId: thread.id,
    afterId,
    timeoutSeconds: timeout,
    fromMemberId,
    memberId: auth.memberId,
    pollMs,
  });
  return row ? mapMessage(auth, row) : null;
}

export function closeThread(db, auth, threadId) {
  const thread = getThread(db, auth, threadId);
  if (thread.status === 'closed') {
    return { thread_id: thread.id, status: 'closed', changed: false };
  }
  db.prepare("UPDATE threads SET status = 'closed', updated_at = ? WHERE id = ?").run(now(), thread.id);
  return { thread_id: thread.id, status: 'closed', changed: true };
}

export function whoami(db, auth) {
  const peers = db
    .prepare(
      'SELECT name, display_name FROM members WHERE project_id = ? AND id != ? ORDER BY name'
    )
    .all(auth.projectId, auth.memberId);
  return {
    project: auth.projectSlug,
    project_name: auth.projectName,
    member: auth.memberName,
    display_name: auth.displayName,
    peers,
  };
}

export function projectLog(db, projectSlug, { limit = 20, full = false } = {}) {
  const project = getProjectBySlug(db, projectSlug);
  if (!project) throw new MailboxError(`no project ${projectSlug}`, 'NOT_FOUND');
  const threads = db
    .prepare(
      'SELECT * FROM threads WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?'
    )
    .all(project.id, limit);

  return threads.map((thread) => ({
    ...thread,
    messages: db
      .prepare(
        `SELECT m.id, m.body, m.created_at, s.name AS from_name
         FROM messages m
         JOIN members s ON s.id = m.sender_id
         WHERE m.thread_id = ?
         ORDER BY m.id ASC`
      )
      .all(thread.id)
      .map((message) => ({
        ...message,
        body: full ? message.body : message.body.replace(/\s+/g, ' ').slice(0, 500),
      })),
  }));
}
