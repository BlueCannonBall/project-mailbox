import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installResponder } from '../src/install-responder.js';

test('install-responder writes a systemd unit and a private env file', () => {
  const root = mkdtempSync(join(tmpdir(), 'project-mailbox-install-'));
  const configHome = join(root, 'config');
  const project = join(root, 'alpha.io');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'README.md'), 'notes\n');

  try {
    const result = installResponder({
      project: 'alpha.io',
      folder: project,
      url: 'https://mailbox.example.com/mcp',
      token: 'pm_test_token',
      sandbox: 'bwrap',
      configHome,
    });

    assert.equal(result.unitName, 'project-mailbox-responder-alpha-io');
    assert.ok(result.unitPath.startsWith(join(configHome, 'systemd', 'user')));
    assert.ok(result.envPath.startsWith(join(configHome, 'project-mailbox')));

    const unit = readFileSync(result.unitPath, 'utf8');
    assert.match(unit, /ExecStart=/);
    assert.match(unit, /"--project" "alpha\.io"/);
    assert.match(
      unit,
      new RegExp(`"--folder" "${realpathSync(project).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`)
    );
    assert.match(unit, /"--url" "https:\/\/mailbox\.example\.com\/mcp"/);
    assert.match(unit, /"--sandbox" "bwrap"/);
    assert.doesNotMatch(unit, /--opencode-db/);
    assert.match(unit, /Restart=on-failure/);
    assert.match(unit, new RegExp(`EnvironmentFile=${result.envPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

    const env = readFileSync(result.envPath, 'utf8');
    assert.match(env, /MAILBOX_TOKEN=pm_test_token/);
    assert.equal(statSync(result.envPath).mode & 0o777, 0o600);
    assert.equal(result.tokenInstalled, true);

    assert.throws(
      () =>
        installResponder({
          project: 'alpha.io',
          folder: project,
          url: 'https://mailbox.example.com/mcp',
          token: 'pm_test_token',
          configHome,
        }),
      /already installed/
    );

    const forced = installResponder({
      project: 'alpha.io',
      folder: project,
      url: 'https://mailbox.example.com/mcp',
      token: 'pm_second_token',
      configHome,
      force: true,
    });
    assert.match(readFileSync(forced.envPath, 'utf8'), /MAILBOX_TOKEN=pm_second_token/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('install-responder refuses a non Linux platform', () => {
  const root = mkdtempSync(join(tmpdir(), 'project-mailbox-install-'));
  const project = join(root, 'alpha.io');
  mkdirSync(project, { recursive: true });

  try {
    assert.throws(
      () =>
        installResponder({
          project: 'alpha.io',
          folder: project,
          url: 'https://mailbox.example.com/mcp',
          configHome: join(root, 'config'),
          platform: 'darwin',
        }),
      /systemd unit, which only works on Linux/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('install-responder writes a placeholder when no token is available', () => {
  const root = mkdtempSync(join(tmpdir(), 'project-mailbox-install-'));
  const configHome = join(root, 'config');
  const project = join(root, 'alpha.io');
  mkdirSync(project, { recursive: true });
  const previous = process.env.MAILBOX_TOKEN;
  delete process.env.MAILBOX_TOKEN;

  try {
    const result = installResponder({
      project: 'alpha.io',
      folder: project,
      url: 'https://mailbox.example.com/mcp',
      configHome,
    });
    assert.equal(result.tokenInstalled, false);
    assert.match(readFileSync(result.envPath, 'utf8'), /MAILBOX_TOKEN=pm_replace_me/);
    assert.match(readFileSync(result.unitPath, 'utf8'), /"--opencode-db" "responder\.db"/);
  } finally {
    if (previous !== undefined) process.env.MAILBOX_TOKEN = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
