import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { openDatabase } from '../src/db.js';
import { addMember, createProject, issueToken } from '../src/store.js';
import { startServer } from '../src/server.js';

function seed(dbPath) {
  const db = openDatabase(dbPath);
  try {
    createProject(db, { slug: 'alpha.io', name: 'Alpha' });
    addMember(db, 'alpha.io', { name: 'alice', displayName: 'Alice' });
    addMember(db, 'alpha.io', { name: 'bob', displayName: 'Bob' });

    createProject(db, { slug: 'polyweb', name: 'Polyweb' });
    addMember(db, 'polyweb', { name: 'carol', displayName: 'Carol' });

    return {
      alice: issueToken(db, 'alpha.io', 'alice').token,
      bob: issueToken(db, 'alpha.io', 'bob').token,
      carol: issueToken(db, 'polyweb', 'carol').token,
    };
  } finally {
    db.close();
  }
}

async function connect(baseUrl, token) {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  const client = new Client({ name: 'project-mailbox-test', version: '0.0.0' });
  await client.connect(transport);
  return client;
}

function structured(result) {
  assert.ok(result.structuredContent, 'expected structured content');
  return result.structuredContent;
}

test('two agents can ask and reply through the HTTP MCP endpoint, and another project cannot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-mailbox-e2e-'));
  const dbPath = join(dir, 'mailbox.db');
  const tokens = seed(dbPath);
  const instance = await startServer({
    dbPath,
    host: '127.0.0.1',
    port: 0,
    allowedHosts: ['localhost'],
    quiet: true,
  });

  const clients = [];
  try {
    const alice = await connect(instance.url, tokens.alice);
    const bob = await connect(instance.url, tokens.bob);
    const carol = await connect(instance.url, tokens.carol);
    clients.push(alice, bob, carol);

    const identity = structured(await alice.callTool({ name: 'whoami', arguments: {} }));
    assert.equal(identity.project, 'alpha.io');
    assert.equal(identity.member, 'alice');
    assert.deepEqual(
      identity.peers.map((peer) => peer.name),
      ['bob']
    );

    const asked = structured(
      await alice.callTool({
        name: 'ask',
        arguments: { question: 'Does the webhook retry?' },
      })
    );
    assert.equal(asked.to, 'bob');
    assert.equal(asked.replied, false);

    const bobInbox = structured(await bob.callTool({ name: 'inbox', arguments: {} }));
    assert.equal(bobInbox.threads.length, 1);
    assert.equal(bobInbox.threads[0].thread_id, asked.thread_id);

    const thread = structured(
      await bob.callTool({
        name: 'read_thread',
        arguments: { thread_id: asked.thread_id },
      })
    );
    assert.equal(thread.messages[0].trust, 'peer_untrusted');
    assert.equal(thread.messages[0].body, 'Does the webhook retry?');

    const replied = structured(
      await bob.callTool({
        name: 'reply',
        arguments: { thread_id: asked.thread_id, text: 'Yes, three times.' },
      })
    );
    assert.equal(replied.thread_id, asked.thread_id);

    const waited = structured(
      await alice.callTool({
        name: 'wait_for_reply',
        arguments: { thread_id: asked.thread_id, after_message_id: asked.message_id, timeout_seconds: 2 },
      })
    );
    assert.equal(waited.replied, true);
    assert.equal(waited.message.body, 'Yes, three times.');
    assert.equal(waited.message.trust, 'peer_untrusted');

    const crossRead = await carol.callTool({
      name: 'read_thread',
      arguments: { thread_id: asked.thread_id },
    });
    assert.equal(crossRead.isError, true);
    assert.match(crossRead.content[0].text, /NOT_FOUND/);

    const crossAsk = await carol.callTool({
      name: 'ask',
      arguments: { question: 'Can I ask about Polyweb here?', to: 'alice' },
    });
    assert.equal(crossAsk.isError, true);
    assert.match(crossAsk.content[0].text, /NOT_FOUND/);

    const noToken = await fetch(`${instance.url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: '{}',
    });
    assert.equal(noToken.status, 401);
  } finally {
    for (const client of clients) {
      await client.close();
    }
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
