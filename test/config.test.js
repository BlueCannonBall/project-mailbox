import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  configFromOptions,
  normalizeResponderConfig,
  readResponderConfig,
  responderPaths,
  writeResponderConfig,
} from '../src/config.js';

test('normalizeResponderConfig fills defaults and resolves folders', () => {
  const root = mkdtempSync(join(tmpdir(), 'mailbox-config-'));
  try {
    const config = normalizeResponderConfig(
      {
        url: 'https://mailbox.example.com/mcp',
        projects: [{ project: 'alpha.io', folder: 'code/alpha.io' }],
      },
      { baseDir: root }
    );

    assert.equal(config.intervalSeconds, 10);
    assert.equal(config.timeoutSeconds, 180);
    assert.equal(config.maxAttempts, 3);
    assert.equal(config.maxTokensPerThread, 250_000);
    assert.equal(config.maxTokensPerDay, 1_000_000);
    assert.equal(config.projects[0].runner, 'opencode');
    assert.equal(config.projects[0].sandbox, 'none');
    assert.equal(config.projects[0].folder, join(root, 'code', 'alpha.io'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('normalizeResponderConfig applies defaults per project', () => {
  const config = normalizeResponderConfig({
    url: 'https://mailbox.example.com/mcp',
    defaults: { runner: 'claude', sandbox: 'bwrap' },
    projects: [{ project: 'alpha.io', folder: '/tmp/alpha' }],
  });
  assert.equal(config.projects[0].runner, 'claude');
  assert.equal(config.projects[0].sandbox, 'bwrap');
});

test('normalizeResponderConfig rejects a command runner without a command', () => {
  assert.throws(
    () =>
      normalizeResponderConfig({
        url: 'https://mailbox.example.com/mcp',
        projects: [
          { project: 'alpha.io', folder: '/tmp/alpha', runner: 'command' },
        ],
      }),
    /uses the command runner but has no command/
  );
});

test('normalizeResponderConfig rejects a command on another runner', () => {
  assert.throws(
    () =>
      normalizeResponderConfig({
        url: 'https://mailbox.example.com/mcp',
        projects: [
          {
            project: 'alpha.io',
            folder: '/tmp/alpha',
            runner: 'opencode',
            command: ['my-server'],
          },
        ],
      }),
    /sets command but its runner is opencode/
  );
});

test('normalizeResponderConfig requires at least one project', () => {
  assert.throws(
    () =>
      normalizeResponderConfig({
        url: 'https://mailbox.example.com/mcp',
        projects: [],
      }),
    /projects/
  );
});

test('readResponderConfig resolves folders against the config file', () => {
  const root = mkdtempSync(join(tmpdir(), 'mailbox-config-'));
  try {
    const configPath = join(root, 'nested', 'responder.json');
    mkdirSync(join(root, 'nested'), { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({
        url: 'https://mailbox.example.com/mcp',
        projects: [{ project: 'alpha.io', folder: '../code/alpha.io' }],
      })
    );

    const config = readResponderConfig(configPath);
    assert.equal(config.projects[0].folder, join(root, 'code', 'alpha.io'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('writeResponderConfig writes normalized JSON', () => {
  const root = mkdtempSync(join(tmpdir(), 'mailbox-config-'));
  try {
    const configPath = join(root, 'responder.json');
    writeResponderConfig(configPath, {
      url: 'https://mailbox.example.com/mcp',
      projects: [{ project: 'alpha.io', folder: 'alpha.io' }],
    });
    const saved = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.equal(saved.projects[0].folder, join(root, 'alpha.io'));
    assert.equal(saved.intervalSeconds, 10);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('configFromOptions builds a single project config', () => {
  const config = configFromOptions({
    url: 'https://mailbox.example.com/mcp',
    person: 'bob',
    project: 'alpha.io',
    folder: '/tmp/alpha.io',
    runner: 'command',
    sandbox: 'none',
    command: ['my-server'],
  });
  assert.equal(config.person, 'bob');
  assert.equal(config.projects.length, 1);
  assert.equal(config.projects[0].runner, 'command');
  assert.deepEqual(config.projects[0].command, ['my-server']);
});

test('responderPaths keeps the default names and splits named units', () => {
  const configHome = '/tmp/config-home';
  const defaults = responderPaths({ configHome, platform: 'linux' });
  assert.equal(defaults.unitName, 'project-mailbox-responder');
  assert.equal(defaults.configPath, join(configHome, 'project-mailbox', 'responder.json'));
  assert.equal(defaults.envPath, join(configHome, 'project-mailbox', 'responder.env'));

  const named = responderPaths({
    configHome,
    platform: 'linux',
    name: 'project-mailbox-responder-bob',
  });
  assert.equal(
    named.configPath,
    join(configHome, 'project-mailbox', 'project-mailbox-responder-bob.json')
  );
  assert.equal(
    named.envPath,
    join(configHome, 'project-mailbox', 'project-mailbox-responder-bob.env')
  );
});
