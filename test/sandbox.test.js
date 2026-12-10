import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildBwrapArgs, prepareSandboxHome } from '../src/sandbox.js';

const hasBwrap = spawnSync('bwrap', ['--version']).status === 0;

test('prepareSandboxHome creates only the runner mount points', () => {
  const root = mkdtempSync(join(tmpdir(), 'sandbox-home-test-'));
  const home = join(root, 'home');
  mkdirSync(join(home, '.local', 'share', 'opencode'), { recursive: true });
  mkdirSync(join(home, '.config', 'opencode'), { recursive: true });
  mkdirSync(join(home, '.ssh'), { recursive: true });
  writeFileSync(join(home, '.ssh', 'secret'), 'do not mount\n');

  const sandboxHome = prepareSandboxHome({ runner: 'opencode', home });
  try {
    assert.ok(existsSync(sandboxHome.path));
    assert.deepEqual(
      sandboxHome.mounts.map((mount) => mount.destination),
      ['/sandbox-home/.local/share/opencode', '/sandbox-home/.config/opencode']
    );
    assert.deepEqual(
      sandboxHome.mounts.map((mount) => mount.mode),
      ['overlay', 'ro']
    );
    assert.ok(!sandboxHome.mounts.some((mount) => mount.source.includes('.ssh')));
  } finally {
    sandboxHome.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
});

test('buildBwrapArgs mounts the project and hides the rest of home', () => {
  const root = mkdtempSync(join(tmpdir(), 'sandbox-args-test-'));
  const sandboxHome = {
    path: join(root, 'sandbox-home'),
    mounts: [
      {
        source: join(root, 'home', '.codex'),
        destination: '/sandbox-home/.codex',
        mode: 'overlay',
      },
    ],
  };

  const args = buildBwrapArgs({
    project: '/host/project',
    sandboxHome,
    env: { HOME: '/sandbox-home', PATH: '/usr/bin' },
  });

  assert.ok(args.includes('--die-with-parent'));
  assert.ok(args.includes('--unshare-pid'));
  assert.ok(args.includes('--ro-bind'));
  assert.ok(args.includes('/etc'));
  assert.ok(args.includes('/host/project'));
  assert.ok(args.includes('/project'));
  assert.ok(args.includes('/sandbox-home'));
  assert.ok(args.includes('/sandbox-home/.codex'));
  assert.ok(args.includes('--overlay-src'));
  assert.ok(args.includes('--tmp-overlay'));
  assert.ok(args.includes('--clearenv'));
  assert.ok(args.includes('--setenv'));
  assert.equal(args.at(-1), '--');
  assert.ok(!args.includes('/host/home/.ssh'));
  rmSync(root, { recursive: true, force: true });
});

test('bwrap hides a secret in the real home and still reads the project', { skip: !hasBwrap }, () => {
  const root = mkdtempSync(join(tmpdir(), 'sandbox-run-test-'));
  const home = join(root, 'home');
  const project = join(root, 'project');
  mkdirSync(join(home, '.ssh'), { recursive: true });
  mkdirSync(project, { recursive: true });
  writeFileSync(join(home, '.ssh', 'secret'), 'HOME_SECRET\n');
  writeFileSync(join(project, 'README.md'), 'PROJECT_NOTE\n');

  const sandboxHome = prepareSandboxHome({ runner: 'command', home });
  try {
    const args = buildBwrapArgs({
      project,
      sandboxHome,
      env: { HOME: '/sandbox-home', PATH: '/usr/bin' },
    });
    const result = spawnSync(
      'bwrap',
      [
        ...args,
        '/bin/sh',
        '-c',
        'cat /project/README.md; cat "$HOME/.ssh/secret" 2>/dev/null || echo BLOCKED',
      ],
      { encoding: 'utf8' }
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /PROJECT_NOTE/);
    assert.match(result.stdout, /BLOCKED/);
    assert.doesNotMatch(result.stdout, /HOME_SECRET/);
  } finally {
    sandboxHome.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
});

test('bwrap overlay reads real state and discards writes', { skip: !hasBwrap }, () => {
  const root = mkdtempSync(join(tmpdir(), 'sandbox-overlay-test-'));
  const home = join(root, 'home');
  const project = join(root, 'project');
  const state = join(home, '.local', 'share', 'opencode');
  mkdirSync(state, { recursive: true });
  mkdirSync(project, { recursive: true });
  writeFileSync(join(state, 'state.txt'), 'ORIGINAL\n');

  const sandboxHome = prepareSandboxHome({ runner: 'opencode', home });
  try {
    const args = buildBwrapArgs({
      project,
      sandboxHome,
      env: { HOME: '/sandbox-home', PATH: '/usr/bin' },
    });
    const result = spawnSync(
      'bwrap',
      [
        ...args,
        '/bin/sh',
        '-c',
        'cat "$HOME/.local/share/opencode/state.txt"; ' +
          'printf "CHANGED\\n" > "$HOME/.local/share/opencode/state.txt"; ' +
          'printf "NEW\\n" > "$HOME/.local/share/opencode/new.txt"; ' +
          'cat "$HOME/.local/share/opencode/state.txt"',
      ],
      { encoding: 'utf8' }
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /ORIGINAL/);
    assert.match(result.stdout, /CHANGED/);
    assert.equal(readFileSync(join(state, 'state.txt'), 'utf8'), 'ORIGINAL\n');
    assert.ok(!existsSync(join(state, 'new.txt')));
  } finally {
    sandboxHome.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
});
