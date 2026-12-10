import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = join(import.meta.dirname, '..');

function run(bin, args, options = {}) {
  const env = { ...process.env };
  delete env.MAILBOX_DB;
  return spawnSync(process.execPath, [join(repo, 'bin', bin), ...args], {
    encoding: 'utf8',
    cwd: options.cwd ?? repo,
    env,
  });
}

test('the mailbox binary runs the relay and admin commands only', () => {
  const result = run('mailbox.js', ['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /project-mailbox serve/);
  assert.match(result.stdout, /project-mailbox status/);
  assert.doesNotMatch(result.stdout, /project-mailbox respond/);
  assert.doesNotMatch(result.stdout, /install-responder/);
  assert.match(result.stdout, /project-mailbox-responder --help/);
});

test('the responder binary runs the responder commands only', () => {
  const result = run('responder.js', ['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /project-mailbox-responder respond/);
  assert.match(result.stdout, /project-mailbox-responder install-responder/);
  assert.match(result.stdout, /project-mailbox-responder responder-ui/);
  assert.doesNotMatch(result.stdout, /project-mailbox serve/);
  assert.doesNotMatch(result.stdout, /project-mailbox status/);
});

test('an unknown responder command does not create a database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-mailbox-cli-'));
  try {
    const result = run('responder.js', ['not-a-command'], { cwd: dir });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /project-mailbox-responder/);
    assert.equal(existsSync(join(dir, 'mailbox.db')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an unknown mailbox command does not create a database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'project-mailbox-cli-'));
  try {
    const result = run('mailbox.js', ['not-a-command'], { cwd: dir });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /project-mailbox serve/);
    assert.equal(existsSync(join(dir, 'mailbox.db')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
