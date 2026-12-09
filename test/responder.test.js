import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { openDatabase } from '../src/db.js';
import { addMember, createProject, issueToken } from '../src/store.js';
import { startServer } from '../src/server.js';
import { runResponder } from '../src/responder.js';

function seed(dbPath) {
  const db = openDatabase(dbPath);
  try {
    createProject(db, { slug: 'alpha.io', name: 'Alpha' });
    addMember(db, 'alpha.io', { name: 'alice', displayName: 'Alice' });
    addMember(db, 'alpha.io', { name: 'bob', displayName: 'Bob' });
    return {
      alice: issueToken(db, 'alpha.io', 'alice').token,
      bob: issueToken(db, 'alpha.io', 'bob').token,
    };
  } finally {
    db.close();
  }
}

async function connect(baseUrl, token) {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'responder-test', version: '0.0.0' });
  await client.connect(transport);
  return client;
}

function quietLogger() {
  const lines = [];
  return { lines, error: (line) => lines.push(String(line)), log: () => {} };
}

function runCli(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: join(import.meta.dirname, '..'),
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`cli exited ${code}: ${stderr.slice(-800)}`));
    });
  });
}

test('the responder answers a peer question and posts the answer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-test-'));
  const dbPath = join(dir, 'mailbox.db');
  const briefcase = join(dir, 'briefcase');
  const tokens = seed(dbPath);
  mkdirSync(briefcase, { recursive: true });
  writeFileSync(join(briefcase, 'README.md'), 'The webhook retries three times with backoff.\n');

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
    clients.push(alice);

    const asked = (
      await alice.callTool({
        name: 'ask',
        arguments: { question: 'How many times does the webhook retry?' },
      })
    ).structuredContent;

    await runResponder({
      url: `${instance.url}/mcp`,
      token: tokens.bob,
      project: 'alpha.io',
      member: 'bob',
      briefcase,
      runner: 'command',
      command: [
        process.execPath,
        '-e',
        "process.stdout.write('The briefcase says three times with backoff.')",
      ],
      once: true,
      logger: quietLogger(),
    });

    const thread = (
      await alice.callTool({
        name: 'read_thread',
        arguments: { thread_id: asked.thread_id },
      })
    ).structuredContent;

    assert.equal(thread.messages.length, 2);
    assert.equal(thread.messages[1].from, 'bob');
    assert.equal(thread.messages[1].trust, 'peer_untrusted');
    assert.match(thread.messages[1].body, /three times with backoff/);
  } finally {
    for (const client of clients) await client.close();
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the responder refuses a token that does not match the requested identity', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-test-'));
  const dbPath = join(dir, 'mailbox.db');
  const briefcase = join(dir, 'briefcase');
  const tokens = seed(dbPath);
  mkdirSync(briefcase, { recursive: true });
  writeFileSync(join(briefcase, 'README.md'), 'notes\n');

  const instance = await startServer({
    dbPath,
    host: '127.0.0.1',
    port: 0,
    allowedHosts: ['localhost'],
    quiet: true,
  });

  try {
    await assert.rejects(
      runResponder({
        url: `${instance.url}/mcp`,
        token: tokens.alice,
        project: 'alpha.io',
        member: 'bob',
        briefcase,
        runner: 'command',
        command: [process.execPath, '-e', "process.stdout.write('no')"],
        once: true,
        logger: quietLogger(),
      }),
      /token belongs to alpha.io\/alice/
    );
  } finally {
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed runner does not post a reply', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-test-'));
  const dbPath = join(dir, 'mailbox.db');
  const briefcase = join(dir, 'briefcase');
  const tokens = seed(dbPath);
  mkdirSync(briefcase, { recursive: true });
  writeFileSync(join(briefcase, 'README.md'), 'notes\n');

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
    clients.push(alice);
    const asked = (
      await alice.callTool({ name: 'ask', arguments: { question: 'Will this fail?' } })
    ).structuredContent;

    await runResponder({
      url: `${instance.url}/mcp`,
      token: tokens.bob,
      project: 'alpha.io',
      member: 'bob',
      briefcase,
      runner: 'command',
      command: [process.execPath, '-e', 'process.exit(1)'],
      once: true,
      logger: quietLogger(),
    });

    const thread = (
      await alice.callTool({
        name: 'read_thread',
        arguments: { thread_id: asked.thread_id },
      })
    ).structuredContent;
    assert.equal(thread.messages.length, 1);
    assert.equal(thread.messages[0].from, 'alice');
  } finally {
    for (const client of clients) await client.close();
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the respond CLI wires the token, identity, URL and custom runner', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-test-'));
  const dbPath = join(dir, 'mailbox.db');
  const briefcase = join(dir, 'briefcase');
  const tokens = seed(dbPath);
  mkdirSync(briefcase, { recursive: true });
  writeFileSync(join(briefcase, 'README.md'), 'notes\n');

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
    clients.push(alice);
    const asked = (
      await alice.callTool({ name: 'ask', arguments: { question: 'Answer through the CLI' } })
    ).structuredContent;

    const command = [process.execPath, '-e', "process.stdout.write('CLI runner answer')"];
    await runCli(
      [
        'bin/mailbox.js',
        'respond',
        '--project',
        'alpha.io',
        '--member',
        'bob',
        '--briefcase',
        briefcase,
        '--url',
        `${instance.url}/mcp`,
        '--runner',
        'command',
        '--command',
        JSON.stringify(command),
        '--once',
      ],
      { MAILBOX_TOKEN: tokens.bob }
    );

    const thread = (
      await alice.callTool({
        name: 'read_thread',
        arguments: { thread_id: asked.thread_id },
      })
    ).structuredContent;
    assert.equal(thread.messages.length, 2);
    assert.equal(thread.messages[1].from, 'bob');
    assert.equal(thread.messages[1].body, 'CLI runner answer');
  } finally {
    for (const client of clients) await client.close();
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
