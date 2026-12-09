import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Briefcase } from '../src/briefcase.js';
import { initBriefcase } from '../src/briefcase-init.js';
import { MailboxError } from '../src/errors.js';

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'briefcase-test-'));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'node_modules'));
  writeFileSync(join(root, 'README.md'), 'Alpha webhook notes\nRetries three times.\n');
  writeFileSync(join(root, 'src', 'webhook.js'), 'export const retries = 3;\n');
  writeFileSync(join(root, '.env'), 'SECRET=abc\n');
  writeFileSync(join(root, '.env.example'), 'SECRET=change-me\n');
  writeFileSync(join(root, 'server.pem'), 'private key\n');
  writeFileSync(join(root, 'node_modules', 'hidden.js'), 'hidden\n');
  writeFileSync(join(root, 'binary.bin'), Buffer.from([0, 1, 2, 3]));
  symlinkSync('/etc/passwd', join(root, 'escape'));
  return root;
}

function denied(callback) {
  assert.throws(
    callback,
    (error) => error instanceof MailboxError && ['DENIED', 'NOT_FOUND', 'INVALID'].includes(error.code)
  );
}

test('Briefcase lists, reads and searches only allowed files', () => {
  const root = makeRoot();
  try {
    const briefcase = new Briefcase(root);

    const names = briefcase.list().entries.map((entry) => entry.name);
    assert.ok(names.includes('README.md'));
    assert.ok(names.includes('src'));
    assert.ok(!names.includes('.env'));
    assert.ok(!names.includes('server.pem'));
    assert.ok(!names.includes('node_modules'));
    assert.ok(!names.includes('escape'));

    const read = briefcase.read('README.md');
    assert.equal(read.total_lines, 3);
    assert.match(read.content, /Alpha webhook notes/);

    const example = briefcase.read('.env.example');
    assert.match(example.content, /change-me/);

    const found = briefcase.search('retries');
    assert.equal(found.results.length, 2);
    assert.ok(found.results.some((result) => result.path === 'src/webhook.js'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Briefcase denies traversal, symlinks, hidden secrets and binary files', () => {
  const root = makeRoot();
  try {
    const briefcase = new Briefcase(root);
    denied(() => briefcase.read('.env'));
    denied(() => briefcase.read('server.pem'));
    denied(() => briefcase.read('../etc/passwd'));
    denied(() => briefcase.read('/etc/passwd'));
    denied(() => briefcase.read('escape'));
    denied(() => briefcase.read('binary.bin'));
    denied(() => briefcase.read('node_modules/hidden.js'));
    denied(() => briefcase.read('missing.md'));
    denied(() => briefcase.list('../'));
    denied(() => briefcase.search('secret', '../'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('briefcase init writes a deny all config with only the briefcase tools allowed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'briefcase-init-'));
  try {
    const result = initBriefcase(dir, { model: 'test/model' });
    const config = JSON.parse(readFileSync(result.configPath, 'utf8'));
    const permissions = config.agents.responder.permissions;

    assert.deepEqual(permissions.at(-1), {
      action: 'briefcase_*',
      resource: '*',
      effect: 'allow',
    });
    assert.ok(
      permissions.some(
        (rule) => rule.action === '*' && rule.resource === '*' && rule.effect === 'deny'
      )
    );
    assert.ok(
      config.policies.some(
        (policy) =>
          policy.action === 'mcp.use' &&
          policy.resource === '*' &&
          policy.effect === 'deny'
      )
    );
    assert.ok(
      config.policies.some(
        (policy) =>
          policy.action === 'mcp.use' &&
          policy.resource === 'briefcase' &&
          policy.effect === 'allow'
      )
    );
    assert.equal(config.snapshots, false);
    assert.equal(config.mcp.servers.briefcase.codemode, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the briefcase MCP server exposes only the briefcase tools', async () => {
  const root = makeRoot();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dirname, '..', 'bin', 'briefcase-mcp.js'), '--root', root],
    cwd: join(import.meta.dirname, '..'),
    stderr: 'pipe',
  });
  const client = new Client({ name: 'briefcase-test', version: '0.0.0' });
  try {
    await client.connect(transport);

    const list = await client.callTool({ name: 'briefcase_list', arguments: {} });
    assert.equal(list.isError, undefined);
    assert.ok(list.structuredContent.entries.some((entry) => entry.name === 'README.md'));

    const read = await client.callTool({
      name: 'briefcase_read',
      arguments: { path: 'README.md' },
    });
    assert.match(read.structuredContent.content, /Retries three times/);

    const search = await client.callTool({
      name: 'briefcase_search',
      arguments: { query: 'retries' },
    });
    assert.equal(search.structuredContent.results.length, 2);

    const escape = await client.callTool({
      name: 'briefcase_read',
      arguments: { path: '../etc/passwd' },
    });
    assert.equal(escape.isError, true);
    assert.match(escape.content[0].text, /DENIED/);

    const tools = await client.listTools();
    assert.deepEqual(
      tools.tools.map((tool) => tool.name).sort(),
      ['briefcase_list', 'briefcase_read', 'briefcase_search']
    );
  } finally {
    await client.close();
    rmSync(root, { recursive: true, force: true });
  }
});
