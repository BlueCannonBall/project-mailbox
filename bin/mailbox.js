#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openDatabase } from '../src/db.js';
import { installResponder } from '../src/install-responder.js';
import { runConfiguredResponder, runResponder } from '../src/responder.js';
import { startServer } from '../src/server.js';
import { startUiServer } from '../src/ui-server.js';
import { startResponderUiServer } from '../src/responder-ui-server.js';
import {
  configFromOptions,
  defaultConfigPath,
  readResponderConfig,
} from '../src/config.js';
import {
  addMember,
  addPerson,
  createProject,
  getProjectBySlug,
  issueToken,
  listMembers,
  listPeople,
  listProjects,
  listTokens,
  projectLog,
  revokeToken,
  status,
} from '../src/store.js';

const HELP = `project-mailbox

Project scoped MCP mailbox for agent to agent questions.

Usage:
  project-mailbox init [--db PATH]
  project-mailbox person add <name> [--display NAME]
  project-mailbox person list
  project-mailbox project add <slug> [--name NAME]
  project-mailbox project list
  project-mailbox member add <project> <person> [--display NAME]
  project-mailbox member list <project>
  project-mailbox token issue <person>
  project-mailbox token list [person]
  project-mailbox token revoke <id-or-prefix>
  project-mailbox respond --config PATH
  project-mailbox respond --project P [--member M] --folder DIR [--runner opencode]
  project-mailbox install-responder --config PATH
  project-mailbox install-responder --project P --folder DIR --url URL [--runner opencode]
  project-mailbox status [project] [--json]
  project-mailbox log <project> [--limit N] [--full]
  project-mailbox serve [--host HOST] [--port PORT] [--allowed-host HOST]...
  project-mailbox ui [--db PATH] [--port PORT] [--mailbox-url URL] [--no-open]
  project-mailbox responder-ui [--config PATH] [--port PORT] [--mailbox-url URL] [--no-open]

Options:
  --db PATH              SQLite database path. Default: MAILBOX_DB or ./mailbox.db
  --config PATH          Responder config file. Default: ~/.config/project-mailbox/responder.json
  --mailbox-url URL      Public mailbox URL shown in the UI
  --name NAME            Project display name
  --display NAME         Person or member display name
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
  --host HOST            Bind address for serve. Default: MAILBOX_HOST or 127.0.0.1
  --port PORT            Bind port for serve. Default: MAILBOX_PORT or 8787
  --allowed-host HOST    Accepted Host header for a non loopback bind. Repeatable
  --allowed-origin URL   Accepted Origin header. Repeatable. Default: none
  --max-messages N       Per thread message cap. Default: MAILBOX_MAX_MESSAGES_PER_THREAD or 40
  --rate-limit N         Tool calls per token per minute. Default: MAILBOX_RATE_LIMIT or 120
  --limit N              Number of threads for log. Default: 20
  --full                 Show full message bodies in log
  --json                 Print status as JSON
  --help                 Show this help

Examples:
  project-mailbox init --db ~/mailbox/mailbox.db
  project-mailbox person add alice --display Alice
  project-mailbox project add alpha.io --name Alpha
  project-mailbox member add alpha.io alice --display Alice
  project-mailbox token issue alice
  project-mailbox respond --project alpha.io --folder ~/code/alpha.io
  project-mailbox install-responder --project alpha.io --folder ~/code/alpha.io --url https://mailbox.example.com/mcp
  project-mailbox status alpha.io
  project-mailbox serve --db ~/mailbox/mailbox.db --host 127.0.0.1 --port 8787
`;

function numberOption(value, fallback) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`expected a positive number, got ${value}`);
  }
  return parsed;
}

function printProjects(projects) {
  if (projects.length === 0) {
    console.log('no projects');
    return;
  }
  for (const project of projects) {
    console.log(`${project.slug}\t${project.name}`);
  }
}

function printPeople(people) {
  if (people.length === 0) {
    console.log('no people');
    return;
  }
  for (const person of people) {
    console.log(`${person.name}\t${person.display_name}`);
  }
}

function printMembers(members) {
  if (members.length === 0) {
    console.log('no members');
    return;
  }
  for (const member of members) {
    console.log(`${member.name}\t${member.display_name}\t${member.person_name}`);
  }
}

function printTokens(tokens) {
  if (tokens.length === 0) {
    console.log('no tokens');
    return;
  }
  console.log('id\tprefix\tperson\tcreated\tlast used\trevoked');
  for (const token of tokens) {
    console.log(
      `${token.id}\t${token.token_prefix}\t${token.person}\t${token.created_at}\t${
        token.last_used_at ?? '-'
      }\t${token.revoked_at ?? '-'}`
    );
  }
}

function printStatus(result) {
  if (result.projects) {
    console.log(`people\t${result.people}`);
    for (const project of result.projects) {
      console.log(
        `${project.slug}\t${project.name}\t${project.members} members\t${project.open_threads} open\t${project.waiting_threads} waiting`
      );
    }
    return;
  }

  console.log(`project ${result.project} (${result.name})`);
  console.log('members');
  for (const member of result.members) {
    console.log(`  ${member.name}\t${member.display_name}\t${member.person_name}`);
  }
  console.log('threads');
  if (result.threads.length === 0) {
    console.log('  none');
    return;
  }
  for (const thread of result.threads) {
    console.log(`  #${thread.id} [${thread.status}] ${thread.subject}`);
    console.log(
      `      ${thread.created_by} -> ${thread.recipient ?? 'unknown'}  next ${
        thread.next_member ?? 'unknown'
      }${thread.waiting_for ? `  waiting for ${thread.waiting_for}` : ''}`
    );
  }
}

function printLog(threads) {
  if (threads.length === 0) {
    console.log('no threads');
    return;
  }
  for (const thread of threads) {
    console.log(`#${thread.id} [${thread.status}] ${thread.subject}`);
    console.log(
      `    ${thread.created_by_name} -> ${thread.recipient_name ?? 'unknown'}  next ${
        thread.next_member_name ?? 'unknown'
      }`
    );
    console.log(`    created ${thread.created_at}  updated ${thread.updated_at}`);
    for (const message of thread.messages) {
      console.log(`    [${message.id}] ${message.from_name}: ${message.body}`);
    }
    console.log('');
  }
}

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
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: 'string' },
      config: { type: 'string' },
      'mailbox-url': { type: 'string' },
      name: { type: 'string' },
      display: { type: 'string' },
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
      'allowed-host': { type: 'string', multiple: true },
      'allowed-origin': { type: 'string', multiple: true },
      'max-messages': { type: 'string' },
      'rate-limit': { type: 'string' },
      limit: { type: 'string' },
      full: { type: 'boolean' },
      json: { type: 'boolean' },
      'unit-name': { type: 'string' },
      help: { type: 'boolean' },
    },
  });

  if (values.help || positionals.length === 0) {
    console.log(HELP);
    return;
  }

  const command = positionals[0];
  const dbPath = values.db ?? process.env.MAILBOX_DB ?? 'mailbox.db';

  if (command === 'serve') {
    const instance = await startServer({
      dbPath,
      host: values.host ?? process.env.MAILBOX_HOST ?? '127.0.0.1',
      port: numberOption(values.port ?? process.env.MAILBOX_PORT, 8787),
      allowedHosts: values['allowed-host'] ?? [],
      allowedOrigins: values['allowed-origin'] ?? [],
      maxMessagesPerThread: numberOption(
        values['max-messages'] ?? process.env.MAILBOX_MAX_MESSAGES_PER_THREAD,
        40
      ),
      rateLimit: numberOption(values['rate-limit'] ?? process.env.MAILBOX_RATE_LIMIT, 120),
    });

    console.log(`project-mailbox listening at ${instance.url}`);
    console.log(`MCP endpoint ${instance.url}/mcp`);
    console.log(`database ${resolve(dbPath)}`);

    const shutdown = async () => {
      console.log('shutting down');
      await instance.close();
      process.exit(0);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return;
  }

  if (command === 'init') {
    const db = openDatabase(dbPath);
    db.close();
    console.log(`initialized ${resolve(dbPath)}`);
    return;
  }

  if (command === 'ui') {
    const instance = await startUiServer({
      dbPath,
      host: values.host ?? process.env.MAILBOX_UI_HOST ?? '127.0.0.1',
      port: numberOption(values.port ?? process.env.MAILBOX_UI_PORT, 8788),
      open: values['no-open'] ? false : true,
      mailboxUrl: values['mailbox-url'] ?? process.env.MAILBOX_URL ?? undefined,
    });

    console.log(`project-mailbox UI at ${instance.url}`);
    console.log(`database ${resolve(dbPath)}`);

    const shutdown = async () => {
      await instance.close();
      process.exit(0);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return;
  }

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

  const db = openDatabase(dbPath);
  try {
    if (command === 'person' && positionals[1] === 'add') {
      const person = addPerson(db, {
        name: positionals[2],
        displayName: values.display,
      });
      console.log(`added person ${person.name} (${person.display_name})`);
      return;
    }

    if (command === 'person' && positionals[1] === 'list') {
      printPeople(listPeople(db));
      return;
    }

    if (command === 'project' && positionals[1] === 'add') {
      const project = createProject(db, {
        slug: positionals[2],
        name: values.name,
      });
      console.log(`added project ${project.slug} (${project.name})`);
      return;
    }

    if (command === 'project' && positionals[1] === 'list') {
      printProjects(listProjects(db));
      return;
    }

    if (command === 'member' && positionals[1] === 'add') {
      const member = addMember(db, positionals[2], {
        personName: positionals[3],
        displayName: values.display,
      });
      console.log(`added ${member.person_name} to ${positionals[2]} as ${member.name}`);
      return;
    }

    if (command === 'member' && positionals[1] === 'list') {
      printMembers(listMembers(db, positionals[2]));
      return;
    }

    if (command === 'token' && positionals[1] === 'issue') {
      const token = issueToken(db, positionals[2]);
      console.log(`token ${token.id} for ${token.person}`);
      console.log(token.token);
      console.log('Store it now. It is not shown again.');
      console.log('This key works in every project the person belongs to.');
      return;
    }

    if (command === 'token' && positionals[1] === 'list') {
      printTokens(listTokens(db, positionals[2]));
      return;
    }

    if (command === 'token' && positionals[1] === 'revoke') {
      const count = revokeToken(db, positionals[2]);
      console.log(`revoked ${count} token`);
      return;
    }

    if (command === 'status') {
      const result = status(db, positionals[1]);
      if (values.json) console.log(JSON.stringify(result, null, 2));
      else printStatus(result);
      return;
    }

    if (command === 'log') {
      printLog(
        projectLog(db, positionals[1], {
          limit: numberOption(values.limit, 20),
          full: values.full ?? false,
        })
      );
      return;
    }

    console.log(HELP);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(`error: ${error.message}`);
  process.exit(1);
});
