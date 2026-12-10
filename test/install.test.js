import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installResponder } from '../src/install-responder.js';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'project-mailbox-install-'));
  const configHome = join(root, 'config');
  const launchDir = join(root, 'LaunchAgents');
  const project = join(root, 'alpha.io');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'README.md'), 'notes\n');
  const config = {
    url: 'https://mailbox.example.com/mcp',
    person: 'bob',
    projects: [
      {
        project: 'alpha.io',
        folder: project,
        runner: 'opencode',
        sandbox: 'bwrap',
      },
    ],
  };
  return { root, configHome, launchDir, project, config };
}

test('install-responder writes a systemd unit, config and env file', () => {
  const { root, configHome, project, config } = setup();
  try {
    const result = installResponder({
      config,
      token: 'pm_test_token',
      configHome,
      platform: 'linux',
    });

    assert.equal(result.platform, 'linux');
    assert.equal(result.unitName, 'project-mailbox-responder');
    assert.equal(result.configPath, join(configHome, 'project-mailbox', 'responder.json'));
    assert.equal(result.envPath, join(configHome, 'project-mailbox', 'responder.env'));
    assert.ok(result.unitPath.endsWith('project-mailbox-responder.service'));
    assert.equal(result.tokenInstalled, true);

    const unit = readFileSync(result.unitPath, 'utf8');
    assert.match(unit, /ExecStart=/);
    assert.match(unit, /bin\/responder\.js/);
    assert.match(unit, /"--config"/);
    assert.match(unit, new RegExp(`EnvironmentFile=${result.envPath}`));
    assert.doesNotMatch(unit, /--opencode-db/);
    assert.match(unit, /Restart=on-failure/);

    const saved = JSON.parse(readFileSync(result.configPath, 'utf8'));
    assert.equal(saved.url, 'https://mailbox.example.com/mcp');
    assert.equal(saved.projects[0].project, 'alpha.io');
    assert.equal(saved.projects[0].folder, realpathSync(project));

    const env = readFileSync(result.envPath, 'utf8');
    assert.match(env, /MAILBOX_TOKEN=pm_test_token/);
    assert.equal(statSync(result.envPath).mode & 0o777, 0o600);
    assert.equal(statSync(result.configPath).mode & 0o777, 0o644);

    assert.throws(
      () =>
        installResponder({
          config,
          token: 'pm_test_token',
          configHome,
          platform: 'linux',
        }),
      /already installed/
    );

    const forced = installResponder({
      config,
      token: 'pm_second_token',
      configHome,
      platform: 'linux',
      force: true,
    });
    assert.match(readFileSync(forced.envPath, 'utf8'), /MAILBOX_TOKEN=pm_second_token/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('install-responder writes a launchd plist and a wrapper on macOS', () => {
  const { root, configHome, launchDir, config } = setup();
  try {
    const result = installResponder({
      config,
      token: 'pm_test_token',
      configHome,
      launchDir,
      platform: 'darwin',
    });

    assert.equal(result.platform, 'darwin');
    assert.ok(result.unitPath.endsWith('com.project-mailbox.project-mailbox-responder.plist'));
    assert.ok(result.wrapperPath.endsWith('responder.sh'));

    const plist = readFileSync(result.unitPath, 'utf8');
    assert.match(plist, /com\.project-mailbox\.project-mailbox-responder/);
    assert.match(plist, /responder\.sh/);
    assert.match(plist, /KeepAlive/);

    const wrapper = readFileSync(result.wrapperPath, 'utf8');
    assert.match(wrapper, /set -a/);
    assert.match(wrapper, /responder\.env/);
    assert.match(wrapper, /--config/);
    assert.equal(statSync(result.wrapperPath).mode & 0o777, 0o700);

    const commands = result.commands.join('\n');
    assert.match(commands, /launchctl bootstrap/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('install-responder writes a Task Scheduler XML and a cmd wrapper on Windows', () => {
  const { root, configHome, config } = setup();
  try {
    const result = installResponder({
      config,
      token: 'pm_test_token',
      configHome,
      platform: 'win32',
    });

    assert.equal(result.platform, 'win32');
    assert.ok(result.unitPath.endsWith('responder-task.xml'));
    assert.ok(result.wrapperPath.endsWith('responder.cmd'));

    const xml = readFileSync(result.unitPath, 'utf16le');
    assert.match(xml, /<Task/);
    assert.match(xml, /project-mailbox responder/);
    assert.match(xml, /responder\.cmd/);

    const cmd = readFileSync(result.wrapperPath, 'utf8');
    assert.match(cmd, /findstr/);
    assert.match(cmd, /MAILBOX_TOKEN/);
    assert.match(cmd, /--config/);

    const commands = result.commands.join('\n');
    assert.match(commands, /schtasks \/Create/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('install-responder puts the env file next to a custom config', () => {
  const { root, configHome, config } = setup();
  try {
    const custom = join(root, 'custom', 'bob.json');
    const result = installResponder({
      config,
      configPath: custom,
      token: 'pm_test_token',
      configHome,
      platform: 'linux',
      writeConfig: false,
    });
    assert.equal(result.configPath, custom);
    assert.equal(result.envPath, join(root, 'custom', 'bob.env'));
    assert.match(readFileSync(result.unitPath, 'utf8'), /bob\.env/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('install-responder refuses an unknown platform', () => {
  const { root, configHome, config } = setup();
  try {
    assert.throws(
      () =>
        installResponder({
          config,
          configHome,
          platform: 'aix',
        }),
      /unsupported platform/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('install-responder writes a placeholder when no token is available', () => {
  const { root, configHome, config } = setup();
  const previous = process.env.MAILBOX_TOKEN;
  delete process.env.MAILBOX_TOKEN;

  try {
    const result = installResponder({
      config,
      configHome,
      platform: 'linux',
    });
    assert.equal(result.tokenInstalled, false);
    assert.match(readFileSync(result.envPath, 'utf8'), /MAILBOX_TOKEN=pm_replace_me/);
  } finally {
    if (previous !== undefined) process.env.MAILBOX_TOKEN = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
