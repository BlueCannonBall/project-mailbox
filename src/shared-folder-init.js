import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

function responderConfig({ root, serverScript, model }) {
  const config = {
    $schema: 'https://opencode.ai/config.json',
    default_agent: 'responder',
    snapshots: false,
    agents: {
      responder: {
        description: 'Answer mailbox questions from the shared folder only',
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
          { action: 'shared_folder_*', resource: '*', effect: 'allow' },
        ],
      },
    },
    policies: [
      { action: 'mcp.use', resource: '*', effect: 'deny' },
      { action: 'mcp.use', resource: 'shared_folder', effect: 'allow' },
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
        shared_folder: {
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

export function initSharedFolder(dir, { model, force = false } = {}) {
  const root = resolve(dir);
  mkdirSync(root, { recursive: true });

  const configPath = join(root, 'opencode.jsonc');
  const readmePath = join(root, 'SHARED_FOLDER.md');
  if (!force && existsSync(configPath)) {
    throw new Error(`shared folder already initialized: ${configPath}`);
  }

  const serverScript = resolve(import.meta.dirname, '../bin/shared-folder-mcp.js');
  const config = responderConfig({ root, serverScript, model });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });

  if (!existsSync(readmePath) || force) {
    writeFileSync(
      readmePath,
      `# Shared folder\n\nEverything in this folder can be read by the peer responder agent.\n\nPut only what you are willing to share. The responder cannot read outside this folder. It cannot run shell commands, edit files, browse the web, or use other MCP servers.\n\nAdd project docs, code excerpts and notes here. Do not add .env files, private keys, customer data, or credentials.\n`
    );
  }

  return { root, configPath, readmePath };
}
