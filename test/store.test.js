import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.js';
import {
  addMember,
  addPerson,
  ask,
  authenticate,
  createProject,
  inbox,
  issueToken,
  readThread,
  reply,
  revokeToken,
  status,
  usage,
  waitForReply,
  whoami,
} from '../src/store.js';
import { MailboxError } from '../src/errors.js';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'project-mailbox-store-'));
  const db = openDatabase(join(dir, 'mailbox.db'));

  addPerson(db, { name: 'alice', displayName: 'Alice' });
  addPerson(db, { name: 'bob', displayName: 'Bob' });
  addPerson(db, { name: 'carol', displayName: 'Carol' });

  createProject(db, { slug: 'alpha.io', name: 'Alpha' });
  addMember(db, 'alpha.io', { personName: 'alice', displayName: 'Alice' });
  addMember(db, 'alpha.io', { personName: 'bob', displayName: 'Bob' });

  createProject(db, { slug: 'polyweb', name: 'Polyweb' });
  addMember(db, 'polyweb', { personName: 'carol', displayName: 'Carol' });

  const alice = issueToken(db, 'alice');
  const bob = issueToken(db, 'bob');
  const carol = issueToken(db, 'carol');

  return {
    dir,
    db,
    alice: authenticate(db, alice.token),
    bob: authenticate(db, bob.token),
    carol: authenticate(db, carol.token),
    aliceTokenId: alice.id,
    close() {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('ask creates a thread, inbox shows it, reply and read work', async () => {
  const ctx = setup();
  try {
    const asked = await ask(ctx.db, ctx.alice, {
      project: 'alpha.io',
      question: 'Does the webhook retry?',
    });
    assert.equal(asked.to, 'bob');
    assert.equal(asked.status, 'open');
    assert.equal(asked.answerer, 'bob');

    const bobInbox = inbox(ctx.db, ctx.bob, { project: 'alpha.io' });
    assert.equal(bobInbox.threads.length, 1);
    assert.equal(bobInbox.threads[0].thread_id, asked.thread_id);
    assert.equal(bobInbox.threads[0].unread, 1);

    const waiting = inbox(ctx.db, ctx.bob, {
      project: 'alpha.io',
      waitingForMe: true,
    });
    assert.equal(waiting.threads.length, 1);
    assert.equal(waiting.threads[0].next_member, 'bob');

    reply(ctx.db, ctx.bob, asked.thread_id, 'Three times with backoff.');
    const thread = readThread(ctx.db, ctx.alice, asked.thread_id);
    assert.equal(thread.messages.length, 2);
    assert.equal(thread.messages[0].is_self, true);
    assert.equal(thread.messages[1].trust, 'peer_untrusted');
    assert.equal(thread.messages[1].body, 'Three times with backoff.');

    const afterRead = inbox(ctx.db, ctx.alice, { project: 'alpha.io' });
    assert.equal(afterRead.threads.length, 0);

    const bobWaitingAfterReply = inbox(ctx.db, ctx.bob, {
      project: 'alpha.io',
      waitingForMe: true,
    });
    assert.equal(bobWaitingAfterReply.threads.length, 0);
  } finally {
    ctx.close();
  }
});

test('wait_for_reply returns a peer message', async () => {
  const ctx = setup();
  try {
    const asked = await ask(ctx.db, ctx.alice, {
      project: 'alpha.io',
      question: 'Question',
    });
    setTimeout(() => {
      reply(ctx.db, ctx.bob, asked.thread_id, 'Answer');
    }, 100);

    const message = await waitForReply(ctx.db, ctx.alice, asked.thread_id, {
      timeoutSeconds: 2,
      pollMs: 25,
    });
    assert.equal(message.from, 'bob');
    assert.equal(message.body, 'Answer');
  } finally {
    ctx.close();
  }
});

test('ask with wait_seconds includes the reply', async () => {
  const ctx = setup();
  try {
    setTimeout(() => {
      const threads = inbox(ctx.db, ctx.bob, {
        project: 'alpha.io',
        waitingForMe: true,
      }).threads;
      if (threads[0]) reply(ctx.db, ctx.bob, threads[0].thread_id, 'Inline answer');
    }, 100);

    const asked = await ask(ctx.db, ctx.alice, {
      project: 'alpha.io',
      question: 'Inline question',
      waitSeconds: 2,
    });
    assert.equal(asked.replied, true);
    assert.equal(asked.reply.body, 'Inline answer');
  } finally {
    ctx.close();
  }
});

test('a token from another project cannot read, reply, or ask into this project', async () => {
  const ctx = setup();
  try {
    const asked = await ask(ctx.db, ctx.alice, {
      project: 'alpha.io',
      question: 'Private to alpha',
    });

    assert.throws(
      () => readThread(ctx.db, ctx.carol, asked.thread_id),
      (error) => error instanceof MailboxError && error.code === 'NOT_FOUND'
    );
    assert.throws(
      () => reply(ctx.db, ctx.carol, asked.thread_id, 'Cross project reply'),
      (error) => error instanceof MailboxError && error.code === 'NOT_FOUND'
    );
    await assert.rejects(
      ask(ctx.db, ctx.carol, {
        project: 'alpha.io',
        question: 'Cross project question',
        to: 'alice',
      }),
      (error) => error instanceof MailboxError && error.code === 'DENIED'
    );
    assert.throws(
      () => inbox(ctx.db, ctx.carol, { project: 'alpha.io' }),
      (error) => error instanceof MailboxError && error.code === 'DENIED'
    );
  } finally {
    ctx.close();
  }
});

test('one token works across every project the person belongs to', async () => {
  const ctx = setup();
  try {
    addMember(ctx.db, 'polyweb', { personName: 'alice', displayName: 'Alice' });

    const identity = whoami(ctx.db, ctx.alice);
    assert.deepEqual(
      identity.projects.map((project) => project.project),
      ['alpha.io', 'polyweb']
    );

    const polywebAsk = await ask(ctx.db, ctx.alice, {
      project: 'polyweb',
      question: 'Polyweb question',
    });
    assert.equal(polywebAsk.to, 'carol');

    const alphaAsk = await ask(ctx.db, ctx.alice, {
      project: 'alpha.io',
      question: 'Alpha question',
    });
    assert.equal(alphaAsk.to, 'bob');

    await assert.rejects(
      ask(ctx.db, ctx.alice, { question: 'Which project?' }),
      (error) => error instanceof MailboxError && error.code === 'INVALID'
    );
  } finally {
    ctx.close();
  }
});

test('a third project member cannot read or answer a thread between two others', async () => {
  const ctx = setup();
  try {
    addMember(ctx.db, 'alpha.io', { personName: 'carol', displayName: 'Carol' });

    const asked = await ask(ctx.db, ctx.alice, {
      project: 'alpha.io',
      question: 'For Carol only',
      to: 'carol',
    });

    const bobInbox = inbox(ctx.db, ctx.bob, { project: 'alpha.io' });
    assert.equal(bobInbox.threads.length, 0);

    const bobWaiting = inbox(ctx.db, ctx.bob, {
      project: 'alpha.io',
      waitingForMe: true,
    });
    assert.equal(bobWaiting.threads.length, 0);

    assert.throws(
      () => readThread(ctx.db, ctx.bob, asked.thread_id),
      (error) => error instanceof MailboxError && error.code === 'NOT_FOUND'
    );

    const carolWaiting = inbox(ctx.db, ctx.carol, {
      project: 'alpha.io',
      waitingForMe: true,
    });
    assert.equal(carolWaiting.threads.length, 1);
    assert.equal(carolWaiting.threads[0].thread_id, asked.thread_id);

    reply(ctx.db, ctx.carol, asked.thread_id, 'Carol answered.');
    const thread = readThread(ctx.db, ctx.alice, asked.thread_id);
    assert.equal(thread.messages.at(-1).from, 'carol');

    const carolWaitingAfterReply = inbox(ctx.db, ctx.carol, {
      project: 'alpha.io',
      waitingForMe: true,
    });
    assert.equal(carolWaitingAfterReply.threads.length, 0);
  } finally {
    ctx.close();
  }
});

test('status reports projects, members and waiting threads', async () => {
  const ctx = setup();
  try {
    const overview = status(ctx.db);
    assert.equal(overview.people, 3);
    assert.equal(overview.projects.find((project) => project.slug === 'alpha.io').waiting_threads, 0);

    const asked = await ask(ctx.db, ctx.alice, {
      project: 'alpha.io',
      question: 'Status question',
    });
    const detail = status(ctx.db, 'alpha.io');
    assert.equal(detail.threads.length, 1);
    assert.equal(detail.threads[0].waiting_for, 'bob');

    reply(ctx.db, ctx.bob, asked.thread_id, 'Status answer');
    const answered = status(ctx.db, 'alpha.io');
    assert.equal(answered.threads[0].waiting_for, null);
  } finally {
    ctx.close();
  }
});

test('usage records tokens and reports thread, day and total', async () => {
  const ctx = setup();
  try {
    const asked = await ask(ctx.db, ctx.alice, {
      project: 'alpha.io',
      question: 'Usage question',
    });
    reply(ctx.db, ctx.bob, asked.thread_id, 'Usage answer', {
      inputTokens: 100,
      outputTokens: 50,
      model: 'test-model',
    });

    const bobUsage = usage(ctx.db, ctx.bob, {
      project: 'alpha.io',
      threadId: asked.thread_id,
    });
    assert.equal(bobUsage.thread.tokens, 150);
    assert.equal(bobUsage.day.tokens, 150);
    assert.equal(bobUsage.total.tokens, 150);
    assert.equal(bobUsage.total.answers, 1);
    assert.equal(bobUsage.person_day.tokens, 150);

    const bobAll = usage(ctx.db, ctx.bob);
    assert.equal(bobAll.person, 'bob');
    assert.equal(bobAll.day.tokens, 150);
    assert.equal(bobAll.projects.length, 1);
    assert.equal(bobAll.projects[0].project, 'alpha.io');

    const aliceUsage = usage(ctx.db, ctx.alice, {
      project: 'alpha.io',
      threadId: asked.thread_id,
    });
    assert.equal(aliceUsage.thread.tokens, 150);
    assert.equal(aliceUsage.day.tokens, 0);
  } finally {
    ctx.close();
  }
});

test('the per thread message limit is enforced', async () => {
  const ctx = setup();
  try {
    const asked = await ask(ctx.db, ctx.alice, {
      project: 'alpha.io',
      question: 'Limited',
    });
    reply(ctx.db, ctx.bob, asked.thread_id, 'one', { maxMessages: 2 });
    assert.throws(
      () => reply(ctx.db, ctx.alice, asked.thread_id, 'two', { maxMessages: 2 }),
      (error) => error instanceof MailboxError && error.code === 'LIMIT'
    );
  } finally {
    ctx.close();
  }
});

test('a revoked token no longer authenticates', () => {
  const ctx = setup();
  try {
    revokeToken(ctx.db, String(ctx.aliceTokenId));
    assert.equal(authenticate(ctx.db, 'pm_not_a_real_token'), null);
    const token = ctx.db
      .prepare('SELECT revoked_at FROM tokens WHERE id = ?')
      .get(ctx.aliceTokenId);
    assert.ok(token.revoked_at);
  } finally {
    ctx.close();
  }
});
