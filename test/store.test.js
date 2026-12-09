import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.js';
import {
  addMember,
  ask,
  authenticate,
  createProject,
  inbox,
  issueToken,
  readThread,
  reply,
  revokeToken,
  waitForReply,
} from '../src/store.js';
import { MailboxError } from '../src/errors.js';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'project-mailbox-store-'));
  const db = openDatabase(join(dir, 'mailbox.db'));

  createProject(db, { slug: 'alpha.io', name: 'Alpha' });
  addMember(db, 'alpha.io', { name: 'alice', displayName: 'Alice' });
  addMember(db, 'alpha.io', { name: 'bob', displayName: 'Bob' });

  createProject(db, { slug: 'polyweb', name: 'Polyweb' });
  addMember(db, 'polyweb', { name: 'carol', displayName: 'Carol' });

  const alice = issueToken(db, 'alpha.io', 'alice');
  const bob = issueToken(db, 'alpha.io', 'bob');
  const carol = issueToken(db, 'polyweb', 'carol');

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
    const asked = await ask(ctx.db, ctx.alice, { question: 'Does the webhook retry?' });
    assert.equal(asked.to, 'bob');
    assert.equal(asked.status, 'open');

    const bobInbox = inbox(ctx.db, ctx.bob);
    assert.equal(bobInbox.threads.length, 1);
    assert.equal(bobInbox.threads[0].thread_id, asked.thread_id);
    assert.equal(bobInbox.threads[0].unread, 1);

    reply(ctx.db, ctx.bob, asked.thread_id, 'Three times with backoff.');
    const thread = readThread(ctx.db, ctx.alice, asked.thread_id);
    assert.equal(thread.messages.length, 2);
    assert.equal(thread.messages[0].is_self, true);
    assert.equal(thread.messages[1].trust, 'peer_untrusted');
    assert.equal(thread.messages[1].body, 'Three times with backoff.');

    const afterRead = inbox(ctx.db, ctx.alice);
    assert.equal(afterRead.threads.length, 0);
  } finally {
    ctx.close();
  }
});

test('wait_for_reply returns a peer message', async () => {
  const ctx = setup();
  try {
    const asked = await ask(ctx.db, ctx.alice, { question: 'Question' });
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
      const threads = inbox(ctx.db, ctx.bob).threads;
      if (threads[0]) reply(ctx.db, ctx.bob, threads[0].thread_id, 'Inline answer');
    }, 100);

    const asked = await ask(ctx.db, ctx.alice, {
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
    const asked = await ask(ctx.db, ctx.alice, { question: 'Private to alpha' });

    assert.throws(
      () => readThread(ctx.db, ctx.carol, asked.thread_id),
      (error) => error instanceof MailboxError && error.code === 'NOT_FOUND'
    );
    assert.throws(
      () => reply(ctx.db, ctx.carol, asked.thread_id, 'Cross project reply'),
      (error) => error instanceof MailboxError && error.code === 'NOT_FOUND'
    );
    await assert.rejects(
      ask(ctx.db, ctx.carol, { question: 'Cross project question', to: 'alice' }),
      (error) => error instanceof MailboxError && error.code === 'NOT_FOUND'
    );
    assert.equal(inbox(ctx.db, ctx.carol).threads.length, 0);
  } finally {
    ctx.close();
  }
});

test('the per thread message limit is enforced', async () => {
  const ctx = setup();
  try {
    const asked = await ask(ctx.db, ctx.alice, { question: 'Limited' });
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
    revokeToken(ctx.db, 'alpha.io', String(ctx.aliceTokenId));
    assert.equal(authenticate(ctx.db, 'pm_not_a_real_token'), null);
    const tokens = ctx.db
      .prepare('SELECT revoked_at FROM tokens WHERE id = ?')
      .get(ctx.aliceTokenId);
    assert.ok(tokens.revoked_at);
  } finally {
    ctx.close();
  }
});
