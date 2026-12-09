import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { ProjectFiles } from '../src/project-files.js';
import { prepareResponderConfig } from '../src/responder-config.js';
import { MailboxError } from '../src/errors.js';

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'project-files-test-'));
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

test('ProjectFiles lists, reads and searches only allowed files', () => {
  const root = makeRoot();
  try {
    const folder = new ProjectFiles(root);

    const names = folder.list().entries.map((entry) => entry.name);
    assert.ok(names.includes('README.md'));
    assert.ok(names.includes('src'));
    assert.ok(!names.includes('.env'));
    assert.ok(!names.includes('server.pem'));
    assert.ok(!names.includes('node_modules'));
    assert.ok(!names.includes('escape'));

    const read = folder.read('README.md');
    assert.equal(read.total_lines, 3);
    assert.match(read.content, /Alpha webhook notes/);

    const example = folder.read('.env.example');
    assert.match(example.content, /change-me/);

    const found = folder.search('retries');
    assert.equal(found.results.length, 2);
    assert.ok(found.results.some((result) => result.path === 'src/webhook.js'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ProjectFiles denies traversal, symlinks, hidden secrets and binary files', () => {
  const root = makeRoot();
  try {
    const folder = new ProjectFiles(root);
    denied(() => folder.read('.env'));
    denied(() => folder.read('server.pem'));
    denied(() => folder.read('../etc/passwd'));
    denied(() => folder.read('/etc/passwd'));
    denied(() => folder.read('escape'));
    denied(() => folder.read('binary.bin'));
    denied(() => folder.read('node_modules/hidden.js'));
    denied(() => folder.read('missing.md'));
    denied(() => folder.list('../'));
    denied(() => folder.search('secret', '../'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('prepareResponderConfig points at the project folder from a separate config folder', () => {
  const project = mkdtempSync(join(tmpdir(), 'responder-project-'));
  writeFileSync(join(project, 'README.md'), 'notes\n');
  const prepared = prepareResponderConfig(project, { model: 'test/model' });
  try {
    const config = JSON.parse(readFileSync(prepared.configPath, 'utf8'));
    const permissions = config.agents.responder.permissions;
    const command = config.mcp.servers.project_files.command;
    const rootIndex = command.indexOf('--root');

    assert.equal(prepared.root, realpathSync(project));
    assert.notEqual(prepared.configDir, prepared.root);
    assert.ok(prepared.configDir.startsWith(tmpdir()));
    assert.equal(command[rootIndex + 1], prepared.root);

    assert.deepEqual(permissions.at(-1), {
      action: 'project_files_*',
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
          policy.resource === 'project_files' &&
          policy.effect === 'allow'
      )
    );
    assert.equal(config.snapshots, false);
    assert.equal(config.mcp.servers.project_files.codemode, false);
  } finally {
    prepared.cleanup();
    rmSync(project, { recursive: true, force: true });
  }
});

test('the project folder MCP server exposes only the project file tools', async () => {
  const root = makeRoot();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dirname, '..', 'bin', 'project-files-mcp.js'), '--root', root],
    cwd: join(import.meta.dirname, '..'),
    stderr: 'pipe',
  });
  const client = new Client({ name: 'project-files-test', version: '0.0.0' });
  try {
    await client.connect(transport);

    const list = await client.callTool({ name: 'list', arguments: {} });
    assert.equal(list.isError, undefined);
    assert.ok(list.structuredContent.entries.some((entry) => entry.name === 'README.md'));

    const read = await client.callTool({
      name: 'read',
      arguments: { path: 'README.md' },
    });
    assert.match(read.structuredContent.content, /Retries three times/);

    const search = await client.callTool({
      name: 'search',
      arguments: { query: 'retries' },
    });
    assert.equal(search.structuredContent.results.length, 2);

    const escape = await client.callTool({
      name: 'read',
      arguments: { path: '../etc/passwd' },
    });
    assert.equal(escape.isError, true);
    assert.match(escape.content[0].text, /DENIED/);

    const tools = await client.listTools();
    assert.deepEqual(
      tools.tools.map((tool) => tool.name).sort(),
      ['list', 'read', 'search']
    );
  } finally {
    await client.close();
    rmSync(root, { recursive: true, force: true });
  }
});
