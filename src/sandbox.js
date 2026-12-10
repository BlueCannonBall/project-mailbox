import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const RUNNER_MOUNTS = {
  opencode: [
    ['.local/share/opencode', 'rw'],
    ['.local/state/opencode', 'rw'],
    ['.cache/opencode', 'rw'],
    ['.config/opencode', 'ro'],
  ],
  hermes: [['.hermes', 'rw']],
  grok: [
    ['.grok', 'rw'],
    ['.config/grok', 'ro'],
  ],
  codex: [['.codex', 'rw']],
  antigravity: [
    ['.gemini', 'rw'],
    ['.config/antigravity', 'rw'],
  ],
  agy: [
    ['.gemini', 'rw'],
    ['.config/antigravity', 'rw'],
  ],
  claude: [
    ['.claude', 'rw'],
    ['.config/claude', 'ro'],
  ],
  command: [],
};

const ENV_KEYS = new Set([
  'PATH',
  'TERM',
  'LANG',
  'LC_ALL',
  'TZ',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GOOGLE_API_KEY',
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
  'CODEX_API_KEY',
  'OPENCODE_API_KEY',
]);

export function assertBwrapAvailable() {
  const result = spawnSync('bwrap', ['--version'], { encoding: 'utf8' });
  if (result.error) {
    throw new Error(
      'bwrap is not installed. Install bubblewrap, or run without --sandbox bwrap.'
    );
  }
  if (result.status !== 0) {
    throw new Error(`bwrap failed: ${result.stderr.trim() || 'unknown error'}`);
  }
}

export function prepareSandboxHome({ runner, home = homedir() }) {
  const root = mkdtempSync(join(tmpdir(), 'project-mailbox-sandbox-'));
  const mounts = [];
  const env = {};

  for (const [relative, mode] of RUNNER_MOUNTS[runner] ?? []) {
    const source = join(home, relative);
    if (!existsSync(source)) continue;
    mkdirSync(join(root, relative), { recursive: true });
    mounts.push({
      source,
      destination: `/sandbox-home/${relative}`,
      mode,
    });
  }

  if (runner === 'opencode') {
    // OpenCode archives projects whose worktree directory it cannot see.
    // Inside the sandbox it cannot see any host worktree, so it must never
    // open the real database. Keep its database in the sandbox home instead.
    mkdirSync(join(root, 'opencode-db'), { recursive: true });
    env.OPENCODE_DB = '/sandbox-home/opencode-db/responder.db';
  }

  return {
    path: root,
    mounts,
    env,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export function sandboxEnv(extra = {}) {
  const env = {
    HOME: '/sandbox-home',
    TMPDIR: '/tmp',
  };

  for (const [key, value] of Object.entries(process.env)) {
    if (ENV_KEYS.has(key) && value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) env[key] = value;
  }

  return env;
}

export function buildBwrapArgs({ project, sandboxHome, env }) {
  const args = [
    '--die-with-parent',
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
    '--cap-drop',
    'ALL',
    '--dev',
    '/dev',
    '--tmpfs',
    '/dev/shm',
    '--proc',
    '/proc',
    '--tmpfs',
    '/tmp',
    '--dir',
    '/run',
    '--ro-bind',
    '/usr',
    '/usr',
  ];

  for (const path of ['/bin', '/lib', '/lib64', '/sbin']) {
    if (existsSync(path)) args.push('--ro-bind', path, path);
  }

  args.push('--ro-bind', '/etc', '/etc');
  args.push('--dir', '/sandbox-home');
  args.push('--bind', sandboxHome.path, '/sandbox-home');

  for (const mount of sandboxHome.mounts) {
    args.push(mount.mode === 'ro' ? '--ro-bind' : '--bind', mount.source, mount.destination);
  }

  args.push('--dir', '/project');
  args.push('--ro-bind', project, '/project');
  args.push('--chdir', '/project');
  args.push('--clearenv');

  for (const [key, value] of Object.entries(env)) {
    args.push('--setenv', key, value);
  }

  args.push('--');
  return args;
}
