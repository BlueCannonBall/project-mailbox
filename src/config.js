import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import * as z from 'zod/v4';

export const RUNNERS = [
  'opencode',
  'claude',
  'hermes',
  'grok',
  'codex',
  'antigravity',
  'command',
];

export const SANDBOXES = ['none', 'bwrap'];

const projectSchema = z
  .object({
    project: z.string().min(1),
    folder: z.string().min(1),
    runner: z.enum(RUNNERS).optional(),
    sandbox: z.enum(SANDBOXES).optional(),
    command: z.array(z.string().min(1)).optional(),
  })
  .strict();

const configSchema = z
  .object({
    url: z.string().url(),
    person: z.string().min(1).optional(),
    intervalSeconds: z.number().positive().optional(),
    timeoutSeconds: z.number().positive().optional(),
    maxAttempts: z.number().int().positive().optional(),
    maxTokensPerThread: z.number().int().positive().optional(),
    maxTokensPerDay: z.number().int().positive().optional(),
    defaults: z
      .object({
        runner: z.enum(RUNNERS).optional(),
        sandbox: z.enum(SANDBOXES).optional(),
      })
      .strict()
      .optional(),
    projects: z.array(projectSchema).min(1),
  })
  .strict();

export function responderPaths({
  configHome,
  name,
  platform = process.platform,
  launchDir,
} = {}) {
  const root = configHome ?? process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
  const baseDir = join(root, 'project-mailbox');
  const unitName = name ?? 'project-mailbox-responder';
  const label = `com.project-mailbox.${unitName}`;
  const suffix = name ? unitName : 'responder';
  const configPath = join(baseDir, `${suffix}.json`);
  const envPath = join(baseDir, `${suffix}.env`);
  const wrapperPath = join(baseDir, `${suffix}.sh`);
  const windowsWrapperPath = join(baseDir, `${suffix}.cmd`);
  const taskPath = join(baseDir, `${suffix}-task.xml`);
  const logPath = join(baseDir, `${suffix}.log`);
  const unitPath =
    platform === 'darwin'
      ? join(launchDir ?? join(homedir(), 'Library', 'LaunchAgents'), `${label}.plist`)
      : platform === 'win32'
        ? taskPath
        : join(root, 'systemd', 'user', `${unitName}.service`);

  return {
    configHome: root,
    baseDir,
    unitName,
    label,
    configPath,
    envPath,
    wrapperPath,
    windowsWrapperPath,
    taskPath,
    logPath,
    unitPath,
  };
}

export function defaultConfigPath(options = {}) {
  return responderPaths(options).configPath;
}

export function envPathForConfig(configPath, paths = responderPaths()) {
  const absolute = resolve(configPath);
  if (absolute === resolve(paths.configPath)) return paths.envPath;
  const base = absolute.endsWith('.json') ? absolute.slice(0, -5) : absolute;
  return `${base}.env`;
}

export function normalizeResponderConfig(input, { baseDir = process.cwd() } = {}) {
  const parsed = configSchema.parse(input);
  const defaults = parsed.defaults ?? {};
  const projects = parsed.projects.map((project) => {
    const runner = project.runner ?? defaults.runner ?? 'opencode';
    const sandbox = project.sandbox ?? defaults.sandbox ?? 'none';
    if (runner === 'command' && (!project.command || project.command.length === 0)) {
      throw new Error(`project ${project.project} uses the command runner but has no command`);
    }
    if (runner !== 'command' && project.command) {
      throw new Error(`project ${project.project} sets command but its runner is ${runner}`);
    }
    return {
      project: project.project,
      folder: resolve(baseDir, project.folder),
      runner,
      sandbox,
      ...(project.command ? { command: project.command } : {}),
    };
  });

  return {
    url: parsed.url,
    ...(parsed.person ? { person: parsed.person } : {}),
    intervalSeconds: parsed.intervalSeconds ?? 10,
    timeoutSeconds: parsed.timeoutSeconds ?? 180,
    maxAttempts: parsed.maxAttempts ?? 3,
    maxTokensPerThread: parsed.maxTokensPerThread ?? 250_000,
    maxTokensPerDay: parsed.maxTokensPerDay ?? 1_000_000,
    projects,
  };
}

export function readResponderConfig(path) {
  const absolute = resolve(path);
  const raw = JSON.parse(readFileSync(absolute, 'utf8'));
  return normalizeResponderConfig(raw, { baseDir: dirname(absolute) });
}

export function writeResponderConfig(path, config) {
  const absolute = resolve(path);
  const normalized = normalizeResponderConfig(config, { baseDir: dirname(absolute) });
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, `${JSON.stringify(normalized, null, 2)}\n`, { mode: 0o644 });
  return normalized;
}

export function configFromOptions({
  url,
  person,
  project,
  folder,
  runner = 'opencode',
  sandbox = 'none',
  command,
  intervalSeconds,
  timeoutSeconds,
  maxAttempts,
  maxTokensPerThread,
  maxTokensPerDay,
}) {
  return normalizeResponderConfig(
    {
      url,
      ...(person ? { person } : {}),
      ...(intervalSeconds ? { intervalSeconds } : {}),
      ...(timeoutSeconds ? { timeoutSeconds } : {}),
      ...(maxAttempts ? { maxAttempts } : {}),
      ...(maxTokensPerThread ? { maxTokensPerThread } : {}),
      ...(maxTokensPerDay ? { maxTokensPerDay } : {}),
      projects: [
        {
          project,
          folder,
          runner,
          sandbox,
          ...(command ? { command } : {}),
        },
      ],
    },
    { baseDir: process.cwd() }
  );
}
