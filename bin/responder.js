#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { numberOption, parseOptions, runMain } from '../src/cli.js';
import {
  configFromOptions,
  defaultConfigPath,
  readResponderConfig,
} from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { installResponder } from '../src/install-responder.js';
import { runConfiguredResponder, runResponder } from '../src/responder.js';
import { startResponderUiServer } from '../src/responder-ui-server.js';
import { getProjectBySlug } from '../src/store.js';

const HELP = `project-mailbox-responder

Answers mailbox questions by running a harness in a project folder.
The mailbox is a separate program.

Usage:
  project-mailbox-responder respond --config PATH
  project-mailbox-responder respond --project P [--member M] --folder DIR [--runner opencode]
  project-mailbox-responder install-responder --config PATH
  project-mailbox-responder install-responder --project P --folder DIR --url URL [--runner opencode]
  project-mailbox-responder responder-ui [--config PATH] [--port PORT] [--mailbox-url URL] [--no-open]

Options:
  --config PATH          Responder config file. Default: ~/.config/project-mailbox/responder.json
  --db PATH              Local SQLite database, used only to check --project on install. Default: MAILBOX_DB or ./mailbox.db
  --mailbox-url URL      Public mailbox URL shown in the UI
  --project P            Project for respond
  --member M             Optional member name check for respond
  --folder DIR           Project folder the responder may read
  --runner NAME          Responder runner. opencode, claude, hermes, grok, codex, antigravity, or command. Default: opencode
  --sandbox NAME         Runner sandbox. none or bwrap. Default: none
  --command JSON         JSON array for a custom ACP server command
  --token-file PATH      File holding the mailbox token. Default: MAILBOX_TOKEN
  --url URL              Mailbox MCP endpoint. Default: MAILBOX_URL or http://127.0.0.1:8787/mcp
  --interval N           Seconds between inbox polls. Default: 10
  --timeout N            Seconds allowed for one answer. Default: 180
  --max-answers N        Stop after N answers
  --max-attempts N       Tries per unanswered message in one run. Default: 3
  --max-tokens-per-thread N  Token budget for one thread. Default: 250000
  --max-tokens-per-day N     Token budget per person per day. Default: 1000000
  --once                 Poll once and exit
  --unit-name NAME       Service unit name for install-responder
  --platform NAME        Service platform for install-responder. linux, darwin, or win32
  --force                Overwrite an existing service, config, or env file
  --host HOST            Bind address for responder-ui. Default: MAILBOX_RESPONDER_UI_HOST or 127.0.0.1
  --port PORT            Bind port for responder-ui. Default: MAILBOX_RESPONDER_UI_PORT or 8790
  --no-open              Do not open the browser for responder-ui
  --help                 Show this help

Examples:
  project-mailbox-responder respond --project alpha.io --folder ~/code/alpha.io
  project-mailbox-responder install-responder --project alpha.io --folder ~/code/alpha.io --url https://mailbox.example.com/mcp
  project-mailbox-responder responder-ui
`;

function mailboxToken(values) {
  return (
    process.env.MAILBOX_TOKEN ??
    (values['token-file']
      ? readFileSync(resolve(values['token-file']), 'utf8').trim()
      : undefined)
  );
}

function parseCommandOption(values) {
  if (!values.command) return undefined;
  try {
    return JSON.parse(values.command);
  } catch {
    throw new Error('--command must be a valid JSON array');
  }
}

function printInstallResult(result) {
  console.log(`wrote ${result.configPath}`);
  console.log(`wrote ${result.envPath}`);
  console.log(`wrote ${result.unitPath}`);
  if (result.wrapperPath) console.log(`wrote ${result.wrapperPath}`);
  if (!result.tokenInstalled) {
    console.log('Put the person token in the env file before starting.');
  }
  console.log('Next:');
  for (const command of result.commands) console.log(`  ${command}`);
}

async function main() {
  const { values, positionals } = parseOptions({
    db: { type: 'string' },
    config: { type: 'string' },
    'mailbox-url': { type: 'string' },
    project: { type: 'string' },
    member: { type: 'string' },
    folder: { type: 'string' },
    runner: { type: 'string' },
    sandbox: { type: 'string' },
    platform: { type: 'string' },
    command: { type: 'string' },
    'token-file': { type: 'string' },
    url: { type: 'string' },
    interval: { type: 'string' },
    timeout: { type: 'string' },
    'max-answers': { type: 'string' },
    'max-attempts': { type: 'string' },
    'max-tokens-per-thread': { type: 'string' },
    'max-tokens-per-day': { type: 'string' },
    once: { type: 'boolean' },
    'no-open': { type: 'boolean' },
    host: { type: 'string' },
    port: { type: 'string' },
    'unit-name': { type: 'string' },
    force: { type: 'boolean' },
  });

  if (values.help || positionals.length === 0) {
    console.log(HELP);
    return;
  }

  const command = positionals[0];
  const dbPath = values.db ?? process.env.MAILBOX_DB ?? 'mailbox.db';

  if (command === 'responder-ui') {
    const instance = await startResponderUiServer({
      host: values.host ?? process.env.MAILBOX_RESPONDER_UI_HOST ?? '127.0.0.1',
      port: numberOption(
        values.port ?? process.env.MAILBOX_RESPONDER_UI_PORT,
        8790
      ),
      configPath: values.config ? resolve(values.config) : defaultConfigPath(),
      open: values['no-open'] ? false : true,
      mailboxUrl: values['mailbox-url'] ?? process.env.MAILBOX_URL ?? undefined,
    });

    console.log(`project-mailbox responder UI at ${instance.url}`);
    console.log(`config ${instance.configPath}`);

    const shutdown = async () => {
      await instance.close();
      process.exit(0);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return;
  }

  if (command === 'install-responder') {
    const token = mailboxToken(values);

    if (values.config) {
      const configPath = resolve(values.config);
      const config = readResponderConfig(configPath);
      if (values.url) config.url = values.url;
      const result = installResponder({
        config,
        configPath,
        token,
        name: values['unit-name'],
        platform: values.platform,
        force: values.force ?? false,
        writeConfig: false,
      });
      printInstallResult(result);
      return;
    }

    if (!values.project || !values.folder || !values.url) {
      throw new Error(
        'install-responder needs --config, or --project, --folder and --url'
      );
    }

    const check = openDatabase(dbPath);
    try {
      if (!getProjectBySlug(check, values.project)) {
        throw new Error(`no project ${values.project}`);
      }
    } finally {
      check.close();
    }

    const config = configFromOptions({
      url: values.url,
      person: values.member,
      project: values.project,
      folder: values.folder,
      runner: values.runner ?? 'opencode',
      sandbox: values.sandbox ?? 'none',
      command: parseCommandOption(values),
    });

    const result = installResponder({
      config,
      token,
      name: values['unit-name'],
      platform: values.platform,
      force: values.force ?? false,
    });
    printInstallResult(result);
    return;
  }

  if (command === 'respond') {
    const token = mailboxToken(values);

    if (values.config) {
      const config = readResponderConfig(values.config);
      if (values.url) config.url = values.url;
      await runConfiguredResponder({
        config,
        token,
        intervalMs: values.interval
          ? numberOption(values.interval, 10) * 1000
          : undefined,
        timeoutMs: values.timeout
          ? numberOption(values.timeout, 180) * 1000
          : undefined,
        once: values.once ?? false,
        maxAnswers: values['max-answers']
          ? numberOption(values['max-answers'], 1)
          : Infinity,
        maxAttempts: values['max-attempts']
          ? numberOption(values['max-attempts'], 3)
          : undefined,
        maxTokensPerThread: values['max-tokens-per-thread']
          ? numberOption(values['max-tokens-per-thread'], 250_000)
          : undefined,
        maxTokensPerDay: values['max-tokens-per-day']
          ? numberOption(values['max-tokens-per-day'], 1_000_000)
          : undefined,
      });
      return;
    }

    const customCommand = parseCommandOption(values);
    await runResponder({
      url: values.url ?? process.env.MAILBOX_URL ?? 'http://127.0.0.1:8787/mcp',
      token,
      project: values.project,
      member: values.member,
      folder: values.folder,
      runner: values.runner ?? 'opencode',
      sandbox: values.sandbox ?? 'none',
      command: customCommand,
      intervalMs: numberOption(values.interval, 10) * 1000,
      timeoutMs: numberOption(values.timeout, 180) * 1000,
      once: values.once ?? false,
      maxAnswers: values['max-answers']
        ? numberOption(values['max-answers'], 1)
        : Infinity,
      maxAttempts: numberOption(values['max-attempts'], 3),
      maxTokensPerThread: numberOption(values['max-tokens-per-thread'], 250_000),
      maxTokensPerDay: numberOption(values['max-tokens-per-day'], 1_000_000),
    });
    return;
  }

  console.log(HELP);
  process.exitCode = 1;
}

runMain(main);
