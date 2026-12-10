import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { openDatabase } from '../src/db.js';
import { addMember, addPerson, createProject, issueToken } from '../src/store.js';
import { startServer } from '../src/server.js';
import { runConfiguredResponder, runResponder } from '../src/responder.js';

const hasBwrap = spawnSync('bwrap', ['--version']).status === 0;

function seed(dbPath) {
  const db = openDatabase(dbPath);
  try {
    addPerson(db, { name: 'alice', displayName: 'Alice' });
    addPerson(db, { name: 'bob', displayName: 'Bob' });

    createProject(db, { slug: 'alpha.io', name: 'Alpha' });
    addMember(db, 'alpha.io', { personName: 'alice', displayName: 'Alice' });
    addMember(db, 'alpha.io', { personName: 'bob', displayName: 'Bob' });
    return {
      alice: issueToken(db, 'alice').token,
      bob: issueToken(db, 'bob').token,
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
  const folder = join(dir, 'project');
  const tokens = seed(dbPath);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'README.md'), 'The webhook retries three times with backoff.\n');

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
        arguments: {
          project: 'alpha.io',
          question: 'How many times does the webhook retry?',
        },
      })
    ).structuredContent;

    await runResponder({
      url: `${instance.url}/mcp`,
      token: tokens.bob,
      project: 'alpha.io',
      member: 'bob',
      folder,
      runner: 'command',
      command: [
        process.execPath,
        '-e',
        "process.stdout.write('The project folder says three times with backoff.')",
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
  const folder = join(dir, 'project');
  const tokens = seed(dbPath);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'README.md'), 'notes\n');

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
        folder,
        runner: 'command',
        command: [process.execPath, '-e', "process.stdout.write('no')"],
        once: true,
        logger: quietLogger(),
      }),
      /token acts as alice in alpha.io, not bob/
    );
  } finally {
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed runner does not post a reply', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-test-'));
  const dbPath = join(dir, 'mailbox.db');
  const folder = join(dir, 'project');
  const tokens = seed(dbPath);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'README.md'), 'notes\n');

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
        arguments: { project: 'alpha.io', question: 'Will this fail?' },
      })
    ).structuredContent;

    await runResponder({
      url: `${instance.url}/mcp`,
      token: tokens.bob,
      project: 'alpha.io',
      member: 'bob',
      folder,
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
  const folder = join(dir, 'project');
  const tokens = seed(dbPath);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'README.md'), 'notes\n');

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
        arguments: { project: 'alpha.io', question: 'Answer through the CLI' },
      })
    ).structuredContent;

    const command = [process.execPath, '-e', "process.stdout.write('CLI runner answer')"];
    await runCli(
      [
        'bin/responder.js',
        'respond',
        '--project',
        'alpha.io',
        '--folder',
        folder,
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

test('two responders on the same thread do not answer each other in a loop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-test-'));
  const dbPath = join(dir, 'mailbox.db');
  const folder = join(dir, 'project');
  const tokens = seed(dbPath);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'README.md'), 'notes\n');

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
        arguments: { project: 'alpha.io', question: 'One question' },
      })
    ).structuredContent;

    await runResponder({
      url: `${instance.url}/mcp`,
      token: tokens.bob,
      project: 'alpha.io',
      member: 'bob',
      folder,
      runner: 'command',
      command: [process.execPath, '-e', "process.stdout.write('Bob answer')"],
      once: true,
      logger: quietLogger(),
    });

    await runResponder({
      url: `${instance.url}/mcp`,
      token: tokens.alice,
      project: 'alpha.io',
      member: 'alice',
      folder,
      runner: 'command',
      command: [process.execPath, '-e', "process.stdout.write('Alice should not answer')"],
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
    assert.equal(thread.messages[1].body, 'Bob answer');
  } finally {
    for (const client of clients) await client.close();
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the responder runs its command inside bwrap with only the project visible', { skip: !hasBwrap }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-test-'));
  const dbPath = join(dir, 'mailbox.db');
  const project = join(dir, 'project');
  const home = join(dir, 'home');
  const tokens = seed(dbPath);
  mkdirSync(join(home, '.ssh'), { recursive: true });
  mkdirSync(project, { recursive: true });
  writeFileSync(join(home, '.ssh', 'secret'), 'HOME_SECRET\n');
  writeFileSync(join(project, 'README.md'), 'PROJECT_NOTE\n');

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
        arguments: { project: 'alpha.io', question: 'Read the project note' },
      })
    ).structuredContent;

    await runResponder({
      url: `${instance.url}/mcp`,
      token: tokens.bob,
      project: 'alpha.io',
      member: 'bob',
      folder: project,
      home,
      sandbox: 'bwrap',
      runner: 'command',
      command: [
        '/bin/sh',
        '-c',
        'cat /project/README.md; cat "$HOME/.ssh/secret" 2>/dev/null || echo BLOCKED',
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
    assert.match(thread.messages[1].body, /PROJECT_NOTE/);
    assert.match(thread.messages[1].body, /BLOCKED/);
    assert.doesNotMatch(thread.messages[1].body, /HOME_SECRET/);
  } finally {
    for (const client of clients) await client.close();
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the responder skips a thread that is over its token budget', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-test-'));
  const dbPath = join(dir, 'mailbox.db');
  const folder = join(dir, 'project');
  const tokens = seed(dbPath);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'README.md'), 'notes\n');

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
        arguments: { project: 'alpha.io', question: 'Budget question' },
      })
    ).structuredContent;

    await alice.callTool({
      name: 'reply',
      arguments: {
        thread_id: asked.thread_id,
        text: 'Huge prior spend',
        input_tokens: 999_999,
        output_tokens: 0,
        model: 'test-model',
      },
    });

    await runResponder({
      url: `${instance.url}/mcp`,
      token: tokens.bob,
      project: 'alpha.io',
      member: 'bob',
      folder,
      runner: 'command',
      command: [process.execPath, '-e', "process.stdout.write('should not answer')"],
      once: true,
      maxTokensPerThread: 1000,
      maxTokensPerDay: 1_000_000,
      logger: quietLogger(),
    });

    const thread = (
      await alice.callTool({
        name: 'read_thread',
        arguments: { thread_id: asked.thread_id },
      })
    ).structuredContent;
    assert.equal(thread.messages.length, 2);
    assert.equal(thread.messages[1].body, 'Huge prior spend');
  } finally {
    for (const client of clients) await client.close();
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the configured responder answers for more than one project', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'responder-config-test-'));
  const dbPath = join(dir, 'mailbox.db');
  const alphaFolder = join(dir, 'alpha.io');
  const betaFolder = join(dir, 'beta.io');
  mkdirSync(alphaFolder, { recursive: true });
  mkdirSync(betaFolder, { recursive: true });
  writeFileSync(join(alphaFolder, 'README.md'), 'alpha notes\n');
  writeFileSync(join(betaFolder, 'README.md'), 'beta notes\n');

  const db = openDatabase(dbPath);
  let tokens;
  try {
    addPerson(db, { name: 'alice', displayName: 'Alice' });
    addPerson(db, { name: 'bob', displayName: 'Bob' });
    createProject(db, { slug: 'alpha.io', name: 'Alpha' });
    createProject(db, { slug: 'beta.io', name: 'Beta' });
    addMember(db, 'alpha.io', { personName: 'alice', displayName: 'Alice' });
    addMember(db, 'alpha.io', { personName: 'bob', displayName: 'Bob' });
    addMember(db, 'beta.io', { personName: 'alice', displayName: 'Alice' });
    addMember(db, 'beta.io', { personName: 'bob', displayName: 'Bob' });
    tokens = {
      alice: issueToken(db, 'alice').token,
      bob: issueToken(db, 'bob').token,
    };
  } finally {
    db.close();
  }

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

    const alpha = (
      await alice.callTool({
        name: 'ask',
        arguments: { project: 'alpha.io', question: 'Alpha question' },
      })
    ).structuredContent;
    const beta = (
      await alice.callTool({
        name: 'ask',
        arguments: { project: 'beta.io', question: 'Beta question' },
      })
    ).structuredContent;

    await runConfiguredResponder({
      config: {
        url: `${instance.url}/mcp`,
        person: 'bob',
        intervalSeconds: 10,
        timeoutSeconds: 30,
        maxAttempts: 3,
        maxTokensPerThread: 250_000,
        maxTokensPerDay: 1_000_000,
        projects: [
          {
            project: 'alpha.io',
            folder: alphaFolder,
            runner: 'command',
            sandbox: 'none',
            command: [
              process.execPath,
              '-e',
              "process.stdout.write('alpha answer')",
            ],
          },
          {
            project: 'beta.io',
            folder: betaFolder,
            runner: 'command',
            sandbox: 'none',
            command: [
              process.execPath,
              '-e',
              "process.stdout.write('beta answer')",
            ],
          },
        ],
      },
      token: tokens.bob,
      once: true,
      logger: quietLogger(),
    });

    const alphaThread = (
      await alice.callTool({
        name: 'read_thread',
        arguments: { thread_id: alpha.thread_id },
      })
    ).structuredContent;
    const betaThread = (
      await alice.callTool({
        name: 'read_thread',
        arguments: { thread_id: beta.thread_id },
      })
    ).structuredContent;

    assert.equal(alphaThread.messages.at(-1).body, 'alpha answer');
    assert.equal(betaThread.messages.at(-1).body, 'beta answer');
  } finally {
    for (const client of clients) await client.close();
    await instance.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
