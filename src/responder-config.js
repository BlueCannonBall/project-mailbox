import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export function buildResponderConfig({ root, serverScript, model }) {
  const config = {
    $schema: 'https://opencode.ai/config.json',
    default_agent: 'responder',
    snapshots: false,
    agents: {
      responder: {
        description: 'Answer mailbox questions from the project folder only',
        mode: 'primary',
        permissions: [
          { action: 'external_directory', resource: '*', effect: 'deny' },
          { action: 'read', resource: '*', effect: 'deny' },
          { action: 'glob', resource: '*', effect: 'deny' },
          { action: 'grep', resource: '*', effect: 'deny' },
          { action: 'shell', resource: '*', effect: 'deny' },
          { action: 'edit', resource: '*', effect: 'deny' },
          { action: 'webfetch', resource: '*', effect: 'deny' },
          { action: 'websearch', resource: '*', effect: 'deny' },
          { action: 'subagent', resource: '*', effect: 'deny' },
          { action: 'skill', resource: '*', effect: 'deny' },
          { action: 'question', resource: '*', effect: 'deny' },
          { action: 'execute', resource: '*', effect: 'deny' },
          { action: 'generate_image', resource: '*', effect: 'deny' },
          { action: '*', resource: '*', effect: 'deny' },
          { action: 'project_files_*', resource: '*', effect: 'allow' },
        ],
      },
    },
    policies: [
      { action: 'mcp.use', resource: '*', effect: 'deny' },
      { action: 'mcp.use', resource: 'project_files', effect: 'allow' },
      { action: 'skill.use', resource: '*', effect: 'deny' },
      { action: 'plugin.use', resource: '*', effect: 'deny' },
      { action: 'tool.use', resource: 'shell:*', effect: 'deny' },
      { action: 'tool.use', resource: 'edit:*', effect: 'deny' },
      { action: 'tool.use', resource: 'external_directory:*', effect: 'deny' },
      { action: 'tool.use', resource: 'read:*', effect: 'deny' },
      { action: 'tool.use', resource: 'glob:*', effect: 'deny' },
      { action: 'tool.use', resource: 'grep:*', effect: 'deny' },
      { action: 'tool.use', resource: 'webfetch:*', effect: 'deny' },
      { action: 'tool.use', resource: 'websearch:*', effect: 'deny' },
      { action: 'tool.use', resource: 'subagent:*', effect: 'deny' },
      { action: 'tool.use', resource: 'skill:*', effect: 'deny' },
      { action: 'tool.use', resource: 'question:*', effect: 'deny' },
      { action: 'tool.use', resource: 'generate_image:*', effect: 'deny' },
    ],
    mcp: {
      servers: {
        project_files: {
          type: 'local',
          command: [process.execPath, serverScript, '--root', root],
          codemode: false,
        },
      },
    },
  };

  if (model) config.model = model;
  return config;
}

export function prepareResponderConfig(
  folder,
  { model, baseDir, rootOverride, serverScriptOverride } = {}
) {
  const root = realpathSync(resolve(folder));
  if (!statSync(root).isDirectory()) {
    throw new Error(`not a directory: ${folder}`);
  }

  const configDir = mkdtempSync(join(baseDir ?? tmpdir(), 'project-mailbox-responder-'));
  const serverScript =
    serverScriptOverride ?? resolve(import.meta.dirname, '../bin/project-files-mcp.js');
  const config = buildResponderConfig({
    root: rootOverride ?? root,
    serverScript,
    model,
  });
  const configPath = join(configDir, 'opencode.jsonc');
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });

  return {
    root,
    configDir,
    configPath,
    cleanup() {
      rmSync(configDir, { recursive: true, force: true });
    },
  };
}
