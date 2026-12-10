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

function validateName(value, label) {
  const clean = requireString(value, label).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,31}$/.test(clean)) {
    throw new MailboxError(
      `${label} must start with a letter or number and use only letters, numbers, dot, underscore or hyphen`,
      'INVALID'
    );
  }
  return clean;
}

export function addPerson(db, { name, displayName }) {
  const cleanName = validateName(name, 'person name');
  const display = requireString(displayName ?? cleanName, 'display name');
  try {
    db.prepare('INSERT INTO people (name, display_name, created_at) VALUES (?, ?, ?)').run(
      cleanName,
      display,
      now()
    );
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) {
      throw new MailboxError(`person ${cleanName} already exists`, 'CONFLICT');
    }
    throw error;
  }
  return getPerson(db, cleanName);
}

export function getPerson(db, name) {
  return db.prepare('SELECT * FROM people WHERE name = ?').get(String(name).toLowerCase());
}

export function listPeople(db) {
  return db.prepare('SELECT * FROM people ORDER BY name').all();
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
  return db.prepare('SELECT * FROM projects WHERE slug = ?').get(String(slug).toLowerCase());
}

export function listProjects(db) {
  return db.prepare('SELECT * FROM projects ORDER BY slug').all();
}

function membershipRow(db, id) {
  return db
    .prepare(
      `SELECT m.*, p.slug AS project_slug, p.name AS project_name,
              pe.name AS person_name, pe.display_name AS person_display
       FROM members m
       JOIN projects p ON p.id = m.project_id
       JOIN people pe ON pe.id = m.person_id
       WHERE m.id = ?`
    )
    .get(id);
}

function membershipForPerson(db, projectId, personId) {
  return db
    .prepare(
      `SELECT m.*, p.slug AS project_slug, p.name AS project_name,
              pe.name AS person_name, pe.display_name AS person_display
       FROM members m
       JOIN projects p ON p.id = m.project_id
       JOIN people pe ON pe.id = m.person_id
       WHERE m.project_id = ? AND m.person_id = ?`
    )
    .get(projectId, personId);
}

export function addMember(db, projectSlug, { personName }) {
  const project = getProjectBySlug(db, projectSlug);
  if (!project) throw new MailboxError(`no project ${projectSlug}`, 'NOT_FOUND');
  const person = getPerson(db, personName);
  if (!person) throw new MailboxError(`no person ${personName}`, 'NOT_FOUND');

  try {
    db.prepare(
      'INSERT INTO members (project_id, person_id, name, created_at) VALUES (?, ?, ?, ?)'
    ).run(project.id, person.id, person.name, now());
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) {
      throw new MailboxError(`${person.name} is already a member of ${projectSlug}`, 'CONFLICT');
    }
    throw error;
  }
  return membershipForPerson(db, project.id, person.id);
}

export function listMembers(db, projectSlug) {
  const project = getProjectBySlug(db, projectSlug);
  if (!project) throw new MailboxError(`no project ${projectSlug}`, 'NOT_FOUND');
  return db
    .prepare(
      `SELECT m.*, pe.name AS person_name, pe.display_name AS person_display
       FROM members m
       JOIN people pe ON pe.id = m.person_id
       WHERE m.project_id = ?
       ORDER BY m.name`
    )
    .all(project.id);
}

export function issueToken(db, personName) {
  const person = getPerson(db, personName);
  if (!person) throw new MailboxError(`no person ${personName}`, 'NOT_FOUND');

  const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  const createdAt = now();
  const info = db
    .prepare(
      `INSERT INTO tokens (person_id, token_hash, token_prefix, created_at)
       VALUES (?, ?, ?, ?)`
    )
    .run(person.id, tokenHash(token), token.slice(0, 12), createdAt);

  return {
    id: Number(info.lastInsertRowid),
    token,
    prefix: token.slice(0, 12),
    person: person.name,
    person_display: person.display_name,
    created_at: createdAt,
  };
}

export function listTokens(db, personName) {
  if (personName) {
    const person = getPerson(db, personName);
    if (!person) throw new MailboxError(`no person ${personName}`, 'NOT_FOUND');
    return db
      .prepare(
        `SELECT t.id, t.token_prefix, t.created_at, t.last_used_at, t.revoked_at,
                pe.name AS person
         FROM tokens t
         JOIN people pe ON pe.id = t.person_id
         WHERE t.person_id = ?
         ORDER BY t.id`
      )
      .all(person.id);
  }
  return db
    .prepare(
      `SELECT t.id, t.token_prefix, t.created_at, t.last_used_at, t.revoked_at,
              pe.name AS person
       FROM tokens t
       JOIN people pe ON pe.id = t.person_id
       ORDER BY pe.name, t.id`
    )
    .all();
}

export function revokeToken(db, selector) {
  const value = requireString(selector, 'token id or prefix');
  const revokedAt = now();
  const info = /^\d+$/.test(value)
    ? db
        .prepare('UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
        .run(revokedAt, Number(value))
    : db
        .prepare('UPDATE tokens SET revoked_at = ? WHERE token_prefix = ? AND revoked_at IS NULL')
        .run(revokedAt, value);
  if (Number(info.changes) === 0) {
    throw new MailboxError(`no active token ${value}`, 'NOT_FOUND');
  }
  return Number(info.changes);
}

export function authenticate(db, token) {
  if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX)) return null;
  const row = db
    .prepare(
      `SELECT t.id AS token_id, t.person_id,
              pe.name AS person_name, pe.display_name AS person_display
       FROM tokens t
       JOIN people pe ON pe.id = t.person_id
       WHERE t.token_hash = ? AND t.revoked_at IS NULL`
    )
    .get(tokenHash(token));

  if (!row) return null;

  db.prepare('UPDATE tokens SET last_used_at = ? WHERE id = ?').run(now(), row.token_id);

  return {
    tokenId: row.token_id,
    personId: row.person_id,
    personName: row.person_name,
    personDisplay: row.person_display,
  };
}

export function membershipsForPerson(db, personId) {
  return db
    .prepare(
      `SELECT m.*, p.slug AS project_slug, p.name AS project_name,
              pe.display_name AS person_display
       FROM members m
       JOIN projects p ON p.id = m.project_id
       JOIN people pe ON pe.id = m.person_id
       WHERE m.person_id = ?
       ORDER BY p.slug`
    )
    .all(personId);
}

function resolveProject(db, auth, projectSlug) {
  if (projectSlug) {
    const project = getProjectBySlug(db, projectSlug);
    if (!project) throw new MailboxError(`no project ${projectSlug}`, 'NOT_FOUND');
    const member = membershipForPerson(db, project.id, auth.personId);
    if (!member) {
      throw new MailboxError(`you are not a member of ${projectSlug}`, 'DENIED');
    }
    return member;
  }

  const memberships = membershipsForPerson(db, auth.personId);
  if (memberships.length === 0) {
    throw new MailboxError('you are not a member of any project', 'NOT_FOUND');
  }
  if (memberships.length === 1) return memberships[0];
  throw new MailboxError(
    `specify project, you belong to ${memberships.map((member) => member.project_slug).join(', ')}`,
    'INVALID'
  );
}

function getThreadRow(db, threadId) {
  return db
    .prepare(
      `SELECT t.*, p.slug AS project_slug, p.name AS project_name,
              c.name AS created_by_name, r.name AS recipient_name, n.name AS next_member_name
       FROM threads t
       JOIN projects p ON p.id = t.project_id
       JOIN members c ON c.id = t.created_by
       LEFT JOIN members r ON r.id = t.recipient
       LEFT JOIN members n ON n.id = t.next_member
       WHERE t.id = ?`
    )
    .get(threadId);
}

function getThreadForPerson(db, auth, threadId) {
  const thread = getThreadRow(db, threadId);
  if (!thread) throw new MailboxError(`thread ${threadId} not found`, 'NOT_FOUND');

  const me = membershipForPerson(db, thread.project_id, auth.personId);
  if (!me) throw new MailboxError(`thread ${threadId} not found`, 'NOT_FOUND');

  const isParticipant = thread.created_by === me.id || thread.recipient === me.id;
  if (!isParticipant && thread.recipient != null) {
    throw new MailboxError(`thread ${threadId} not found`, 'NOT_FOUND');
  }

  return { thread, me };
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

function resolveRecipient(db, me, to) {
  const peers = db
    .prepare(
      `SELECT m.*, pe.display_name AS person_display
       FROM members m
       JOIN people pe ON pe.id = m.person_id
       WHERE m.project_id = ? AND m.id != ?
       ORDER BY m.name`
    )
    .all(me.project_id, me.id);

  if (to) {
    const wanted = String(to).toLowerCase();
    const recipient = peers.find((peer) => peer.name === wanted);
    if (!recipient) {
      throw new MailboxError(`no member ${to} in ${me.project_slug}`, 'NOT_FOUND');
    }
    return recipient;
  }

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

function mapMessage(authMemberId, row) {
  const isSelf = row.sender_id === authMemberId;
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

export async function ask(
  db,
  auth,
  { project, question, to, subject, waitSeconds = 0, maxMessages = 40 }
) {
  const me = resolveProject(db, auth, project);
  const recipient = resolveRecipient(db, me, to);
  const body = assertBody(question, 'question');
  const cleanSubject = subject
    ? requireString(subject, 'subject').slice(0, MAX_SUBJECT)
    : body.replace(/\s+/g, ' ').slice(0, 80);
  const at = now();

  const threadInfo = db
    .prepare(
      `INSERT INTO threads
       (project_id, created_by, recipient, next_member, subject, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`
    )
    .run(
      me.project_id,
      me.id,
      recipient.id,
      recipient.id,
      cleanSubject || 'question',
      at,
      at
    );
  const threadId = Number(threadInfo.lastInsertRowid);
  const messageId = insertMessage(db, threadId, me.id, body, at);
  markRead(db, threadId, me.id, messageId);

  const result = {
    thread_id: threadId,
    message_id: messageId,
    project: me.project_slug,
    subject: cleanSubject || 'question',
    to: recipient.name,
    to_display: recipient.person_display,
    next_member: recipient.name,
    answerer: recipient.name,
    status: 'open',
    replied: false,
  };

  if (waitSeconds > 0) {
    const reply = await waitForReply(db, auth, threadId, {
      afterMessageId: messageId,
      timeoutSeconds: waitSeconds,
    });
    if (reply) {
      result.replied = true;
      result.reply = reply;
    }
  }

  return result;
}

export function reply(
  db,
  auth,
  threadId,
  text,
  { maxMessages = 40, inputTokens = 0, outputTokens = 0, model = null } = {}
) {
  const { thread, me } = getThreadForPerson(db, auth, threadId);
  if (thread.status === 'closed') {
    throw new MailboxError(`thread ${thread.id} is closed`, 'CONFLICT');
  }
  if (messageCount(db, thread.id) >= maxMessages) {
    throw new MailboxError(
      `thread ${thread.id} reached the ${maxMessages} message limit`,
      'LIMIT'
    );
  }

  const otherId = thread.created_by === me.id ? thread.recipient : thread.created_by;
  if (!otherId) {
    throw new MailboxError(`thread ${thread.id} has no recipient`, 'CONFLICT');
  }

  const body = assertBody(text, 'reply');
  const at = now();
  const messageId = insertMessage(db, thread.id, me.id, body, at);
  db.prepare('UPDATE threads SET next_member = ?, updated_at = ? WHERE id = ?').run(
    otherId,
    at,
    thread.id
  );
  markRead(db, thread.id, me.id, messageId);

  const input = Math.max(0, Math.floor(Number(inputTokens) || 0));
  const output = Math.max(0, Math.floor(Number(outputTokens) || 0));
  if (input > 0 || output > 0 || model) {
    db.prepare(
      `INSERT INTO usage
       (member_id, thread_id, message_id, input_tokens, output_tokens, model, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(me.id, thread.id, messageId, input, output, model ?? null, at);
  }

  const other = membershipRow(db, otherId);
  return {
    thread_id: thread.id,
    message_id: messageId,
    project: thread.project_slug,
    next_member: other?.name ?? null,
    created_at: at,
  };
}

export function inbox(
  db,
  auth,
  { project, unreadOnly = true, waitingForMe = false, limit = 20 } = {}
) {
  const me = resolveProject(db, auth, project);

  const rows = db
    .prepare(
      `SELECT t.id, t.subject, t.status, t.created_at, t.updated_at,
              t.created_by, t.recipient, t.next_member,
              c.name AS created_by_name, r.name AS recipient_name, n.name AS next_member_name,
              lm.id AS last_message_id, lm.body AS last_body, lm.created_at AS last_at,
              sm.name AS last_from,
              COALESCE(rd.last_read_message_id, 0) AS last_read,
              (SELECT COUNT(*) FROM messages x
               WHERE x.thread_id = t.id
                 AND x.id > COALESCE(rd.last_read_message_id, 0)
                 AND x.sender_id != ?) AS unread
       FROM threads t
       JOIN members c ON c.id = t.created_by
       LEFT JOIN members r ON r.id = t.recipient
       LEFT JOIN members n ON n.id = t.next_member
       JOIN messages lm ON lm.id = (SELECT MAX(id) FROM messages WHERE thread_id = t.id)
       JOIN members sm ON sm.id = lm.sender_id
       LEFT JOIN reads rd ON rd.thread_id = t.id AND rd.member_id = ?
       WHERE t.project_id = ?
         AND (t.created_by = ? OR t.recipient = ? OR t.recipient IS NULL)
       ORDER BY t.updated_at DESC
       LIMIT 200`
    )
    .all(me.id, me.id, me.project_id, me.id, me.id);

  const threads = rows
    .filter((row) => {
      if (waitingForMe) {
        if (row.recipient !== me.id || row.next_member !== me.id || row.status !== 'open') {
          return false;
        }
      }
      return !unreadOnly || row.unread > 0;
    })
    .slice(0, limit)
    .map((row) => ({
      thread_id: row.id,
      subject: row.subject,
      status: row.status,
      created_by: row.created_by_name,
      recipient: row.recipient_name,
      next_member: row.next_member_name,
      next_is_me: row.next_member === me.id,
      i_am_answerer: row.recipient === me.id,
      unread: row.unread,
      last_message_id: row.last_message_id,
      last_from: row.last_from,
      last_trust: row.last_from === me.name ? 'self' : 'peer_untrusted',
      last_at: row.last_at,
      last_preview: row.last_body.replace(/\s+/g, ' ').slice(0, 240),
    }));

  return {
    project: me.project_slug,
    person: auth.personName,
    member: me.name,
    unread_only: unreadOnly,
    waiting_for_me: waitingForMe,
    threads,
  };
}

export function readThread(db, auth, threadId, { limit = 50, markAsRead = true } = {}) {
  const { thread, me } = getThreadForPerson(db, auth, threadId);
  const rows = db
    .prepare(
      `SELECT * FROM (
         SELECT m.id, m.thread_id, m.sender_id, m.body, m.created_at,
                s.name AS from_name, pe.display_name AS from_display
         FROM messages m
         JOIN members s ON s.id = m.sender_id
         JOIN people pe ON pe.id = s.person_id
         WHERE m.thread_id = ?
         ORDER BY m.id DESC
         LIMIT ?
       ) ORDER BY id ASC`
    )
    .all(thread.id, limit);

  const messages = rows.map((row) => mapMessage(me.id, row));
  if (markAsRead && messages.length > 0) {
    markRead(db, thread.id, me.id, messages[messages.length - 1].id);
  }

  return {
    thread: {
      id: thread.id,
      project: thread.project_slug,
      subject: thread.subject,
      status: thread.status,
      created_by: thread.created_by_name,
      recipient: thread.recipient_name,
      next_member: thread.next_member_name,
      created_at: thread.created_at,
      updated_at: thread.updated_at,
    },
    messages,
  };
}

async function waitForMessage(
  db,
  { threadId, afterId, timeoutSeconds, fromMemberId, pollMs = 300 }
) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  while (true) {
    const row = db
      .prepare(
        `SELECT m.*, s.name AS from_name, pe.display_name AS from_display
         FROM messages m
         JOIN members s ON s.id = m.sender_id
         JOIN people pe ON pe.id = s.person_id
         WHERE m.thread_id = ? AND m.id > ? AND m.sender_id = ?
         ORDER BY m.id ASC LIMIT 1`
      )
      .get(threadId, afterId, fromMemberId);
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
  { afterMessageId, timeoutSeconds = 30, pollMs = 300 } = {}
) {
  const { thread, me } = getThreadForPerson(db, auth, threadId);
  const otherId = thread.created_by === me.id ? thread.recipient : thread.created_by;
  if (!otherId) {
    throw new MailboxError(`thread ${thread.id} has no recipient`, 'CONFLICT');
  }

  let afterId = afterMessageId;
  if (afterId == null) {
    const row = db
      .prepare('SELECT MAX(id) AS max_id FROM messages WHERE thread_id = ?')
      .get(thread.id);
    afterId = row.max_id ?? 0;
  }

  const timeout = Math.max(0, Math.min(Number(timeoutSeconds) || 0, 120));
  if (timeout === 0) return null;

  const row = await waitForMessage(db, {
    threadId: thread.id,
    afterId,
    timeoutSeconds: timeout,
    fromMemberId: otherId,
    pollMs,
  });
  return row ? mapMessage(me.id, row) : null;
}

export function closeThread(db, auth, threadId) {
  const { thread } = getThreadForPerson(db, auth, threadId);
  if (thread.status === 'closed') {
    return { thread_id: thread.id, status: 'closed', changed: false };
  }
  db.prepare("UPDATE threads SET status = 'closed', updated_at = ? WHERE id = ?").run(
    now(),
    thread.id
  );
  return { thread_id: thread.id, status: 'closed', changed: true };
}

function summarizeUsage(db, where, params) {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(input_tokens), 0) AS input_tokens,
              COALESCE(SUM(output_tokens), 0) AS output_tokens,
              COUNT(*) AS answers
       FROM usage WHERE ${where}`
    )
    .get(...params);
  const input = Number(row.input_tokens);
  const output = Number(row.output_tokens);
  return {
    input_tokens: input,
    output_tokens: output,
    tokens: input + output,
    answers: Number(row.answers),
  };
}

function summarizeUsageForPerson(db, personId, since) {
  if (since) {
    return summarizeUsage(
      db,
      'member_id IN (SELECT id FROM members WHERE person_id = ?) AND created_at >= ?',
      [personId, since]
    );
  }
  return summarizeUsage(
    db,
    'member_id IN (SELECT id FROM members WHERE person_id = ?)',
    [personId]
  );
}

export function usage(db, auth, { project, threadId } = {}) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const personDay = summarizeUsageForPerson(db, auth.personId, since);
  const personTotal = summarizeUsageForPerson(db, auth.personId, null);

  if (!project) {
    const projects = membershipsForPerson(db, auth.personId).map((member) => ({
      project: member.project_slug,
      day: summarizeUsage(db, 'member_id = ? AND created_at >= ?', [member.id, since]),
      total: summarizeUsage(db, 'member_id = ?', [member.id]),
    }));
    return {
      person: auth.personName,
      day: personDay,
      total: personTotal,
      projects,
    };
  }

  const me = resolveProject(db, auth, project);
  let thread = null;
  if (threadId != null) {
    const { thread: row } = getThreadForPerson(db, auth, threadId);
    thread = {
      ...summarizeUsage(db, 'thread_id = ?', [row.id]),
      thread_id: row.id,
    };
  }

  return {
    project: me.project_slug,
    thread,
    day: summarizeUsage(db, 'member_id = ? AND created_at >= ?', [me.id, since]),
    total: summarizeUsage(db, 'member_id = ?', [me.id]),
    person_day: personDay,
    person_total: personTotal,
  };
}

export function whoami(db, auth, { project } = {}) {
  const memberships = membershipsForPerson(db, auth.personId);
  const projects = memberships.map((member) => ({
    project: member.project_slug,
    project_name: member.project_name,
    member: member.name,
    member_display: member.person_display,
    peers: db
      .prepare(
        `SELECT pe.name, pe.display_name AS display_name
         FROM members m
         JOIN people pe ON pe.id = m.person_id
         WHERE m.project_id = ? AND m.id != ?
         ORDER BY pe.name`
      )
      .all(member.project_id, member.id),
  }));

  if (project) {
    const me = resolveProject(db, auth, project);
    const entry = projects.find((item) => item.project === me.project_slug);
    return {
      person: auth.personName,
      person_display: auth.personDisplay,
      ...entry,
    };
  }

  return {
    person: auth.personName,
    person_display: auth.personDisplay,
    projects,
  };
}

export function status(db, projectSlug) {
  const people = Number(db.prepare('SELECT COUNT(*) AS count FROM people').get().count);
  const projects = db.prepare('SELECT * FROM projects ORDER BY slug').all();

  const summaries = projects.map((project) => {
    const members = Number(
      db.prepare('SELECT COUNT(*) AS count FROM members WHERE project_id = ?').get(project.id).count
    );
    const openThreads = Number(
      db
        .prepare("SELECT COUNT(*) AS count FROM threads WHERE project_id = ? AND status = 'open'")
        .get(project.id).count
    );
    const waitingThreads = Number(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM threads WHERE project_id = ? AND status = 'open' AND recipient = next_member"
        )
        .get(project.id).count
    );
    return {
      slug: project.slug,
      name: project.name,
      members,
      open_threads: openThreads,
      waiting_threads: waitingThreads,
    };
  });

  if (!projectSlug) {
    return { people, projects: summaries };
  }

  const project = getProjectBySlug(db, projectSlug);
  if (!project) throw new MailboxError(`no project ${projectSlug}`, 'NOT_FOUND');
  const members = listMembers(db, projectSlug);
  const threads = db
    .prepare(
      `SELECT t.id, t.subject, t.status, t.created_at, t.updated_at,
              c.name AS created_by, r.name AS recipient, n.name AS next_member
       FROM threads t
       JOIN members c ON c.id = t.created_by
       LEFT JOIN members r ON r.id = t.recipient
       LEFT JOIN members n ON n.id = t.next_member
       WHERE t.project_id = ?
       ORDER BY t.updated_at DESC
       LIMIT 50`
    )
    .all(project.id)
    .map((thread) => ({
      ...thread,
      waiting_for:
        thread.status === 'open' && thread.recipient === thread.next_member
          ? thread.next_member
          : null,
    }));

  return {
    project: project.slug,
    name: project.name,
    members,
    threads,
  };
}

export function projectLog(db, projectSlug, { limit = 20, full = false } = {}) {
  const project = getProjectBySlug(db, projectSlug);
  if (!project) throw new MailboxError(`no project ${projectSlug}`, 'NOT_FOUND');
  const threads = db
    .prepare('SELECT * FROM threads WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?')
    .all(project.id, limit);

  return threads.map((thread) => {
    const row = getThreadRow(db, thread.id);
    return {
      ...thread,
      created_by_name: row?.created_by_name ?? null,
      recipient_name: row?.recipient_name ?? null,
      next_member_name: row?.next_member_name ?? null,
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
    };
  });
}

export function threadDetail(db, threadId, { limit = 200, full = true } = {}) {
  const thread = getThreadRow(db, threadId);
  if (!thread) throw new MailboxError(`thread ${threadId} not found`, 'NOT_FOUND');

  const messages = db
    .prepare(
      `SELECT * FROM (
         SELECT m.id, m.thread_id, m.body, m.created_at,
                s.name AS from_name, pe.display_name AS from_display
         FROM messages m
         JOIN members s ON s.id = m.sender_id
         JOIN people pe ON pe.id = s.person_id
         WHERE m.thread_id = ?
         ORDER BY m.id DESC
         LIMIT ?
       ) ORDER BY id ASC`
    )
    .all(thread.id, limit)
    .map((row) => ({
      id: row.id,
      from: row.from_name,
      from_display: row.from_display,
      body: full ? row.body : row.body.replace(/\s+/g, ' ').slice(0, 500),
      created_at: row.created_at,
    }));

  return {
    thread: {
      id: thread.id,
      project: thread.project_slug,
      project_name: thread.project_name,
      subject: thread.subject,
      status: thread.status,
      created_by: thread.created_by_name,
      recipient: thread.recipient_name,
      next_member: thread.next_member_name,
      created_at: thread.created_at,
      updated_at: thread.updated_at,
    },
    messages,
  };
}

export function adminCloseThread(db, threadId) {
  const thread = getThreadRow(db, threadId);
  if (!thread) throw new MailboxError(`thread ${threadId} not found`, 'NOT_FOUND');
  if (thread.status === 'closed') {
    return { thread_id: thread.id, status: 'closed', changed: false };
  }
  db.prepare("UPDATE threads SET status = 'closed', updated_at = ? WHERE id = ?").run(
    now(),
    thread.id
  );
  return { thread_id: thread.id, status: 'closed', changed: true };
}
