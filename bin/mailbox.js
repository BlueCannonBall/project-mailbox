#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openDatabase } from '../src/db.js';
import { initBriefcase } from '../src/briefcase-init.js';
import { runResponder } from '../src/responder.js';
import { startServer } from '../src/server.js';
import {
  addMember,
  createProject,
  issueToken,
  listMembers,
  listProjects,
  listTokens,
  projectLog,
  revokeToken,
} from '../src/store.js';

const HELP = `project-mailbox

Project scoped MCP mailbox for agent to agent questions.

Usage:
  project-mailbox init [--db PATH]
  project-mailbox project add <slug> [--name NAME]
  project-mailbox project list
  project-mailbox member add <project> <member> [--display NAME]
  project-mailbox member list <project>
  project-mailbox token issue <project> <member>
  project-mailbox token list <project>
  project-mailbox token revoke <project> <id-or-prefix>
  project-mailbox briefcase init <dir> [--model PROVIDER/MODEL] [--force]
  project-mailbox respond --project P --member M --briefcase DIR [--runner opencode]
  project-mailbox log <project> [--limit N] [--full]
  project-mailbox serve [--host HOST] [--port PORT] [--allowed-host HOST]...

Options:
  --db PATH              SQLite database path. Default: MAILBOX_DB or ./mailbox.db
  --name NAME            Project display name
  --display NAME         Member display name
  --model PROVIDER/MODEL Model for the briefcase responder. Optional
  --force                Overwrite an existing briefcase config
  --project P            Project for respond
  --member M             Member for respond
  --briefcase DIR        Curated folder the responder may read
  --runner NAME          Responder runner. opencode, claude, or command. Default: opencode
  --command JSON         JSON array for a custom runner. The prompt is appended
  --token-file PATH      File holding the mailbox token. Default: MAILBOX_TOKEN
  --url URL              Mailbox MCP endpoint. Default: MAILBOX_URL or http://127.0.0.1:8787/mcp
  --interval N           Seconds between inbox polls. Default: 10
  --timeout N            Seconds allowed for one answer. Default: 180
  --max-answers N        Stop after N answers
  --once                 Poll once and exit
  --host HOST            Bind address for serve. Default: MAILBOX_HOST or 127.0.0.1
  --port PORT            Bind port for serve. Default: MAILBOX_PORT or 8787
  --allowed-host HOST    Accepted Host header for a non loopback bind. Repeatable
  --allowed-origin URL   Accepted Origin header. Repeatable. Default: none
  --max-messages N       Per thread message cap. Default: MAILBOX_MAX_MESSAGES_PER_THREAD or 40
  --rate-limit N         Tool calls per token per minute. Default: MAILBOX_RATE_LIMIT or 120
  --limit N              Number of threads for log. Default: 20
  --full                 Show full message bodies in log
  --help                 Show this help

Examples:
  project-mailbox init --db ~/mailbox/mailbox.db
  project-mailbox project add alpha.io --name Alpha
  project-mailbox member add alpha.io alice --display Alice
  project-mailbox token issue alpha.io alice
  project-mailbox briefcase init ~/briefcases/alpha --model anthropic/claude-sonnet-5-5
  project-mailbox respond --project alpha.io --member bob --briefcase ~/briefcases/alpha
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

function printMembers(members) {
  if (members.length === 0) {
    console.log('no members');
    return;
  }
  for (const member of members) {
    console.log(`${member.name}\t${member.display_name}`);
  }
}

function printTokens(tokens) {
  if (tokens.length === 0) {
    console.log('no tokens');
    return;
  }
  console.log('id\tprefix\tmember\tcreated\tlast used\trevoked');
  for (const token of tokens) {
    console.log(
      `${token.id}\t${token.token_prefix}\t${token.member}\t${token.created_at}\t${
        token.last_used_at ?? '-'
      }\t${token.revoked_at ?? '-'}`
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
    console.log(`    created ${thread.created_at}  updated ${thread.updated_at}`);
    for (const message of thread.messages) {
      console.log(`    [${message.id}] ${message.from_name}: ${message.body}`);
    }
    console.log('');
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: 'string' },
      name: { type: 'string' },
      display: { type: 'string' },
      model: { type: 'string' },
      force: { type: 'boolean' },
      project: { type: 'string' },
      member: { type: 'string' },
      briefcase: { type: 'string' },
      runner: { type: 'string' },
      command: { type: 'string' },
      'token-file': { type: 'string' },
      url: { type: 'string' },
      interval: { type: 'string' },
      timeout: { type: 'string' },
      'max-answers': { type: 'string' },
      once: { type: 'boolean' },
      host: { type: 'string' },
      port: { type: 'string' },
      'allowed-host': { type: 'string', multiple: true },
      'allowed-origin': { type: 'string', multiple: true },
      'max-messages': { type: 'string' },
      'rate-limit': { type: 'string' },
      limit: { type: 'string' },
      full: { type: 'boolean' },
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

  if (command === 'respond') {
    const token =
      process.env.MAILBOX_TOKEN ??
      (values['token-file']
        ? readFileSync(resolve(values['token-file']), 'utf8').trim()
        : undefined);

    let customCommand;
    if (values.command) {
      try {
        customCommand = JSON.parse(values.command);
      } catch {
        throw new Error('--command must be a valid JSON array');
      }
    }

    await runResponder({
      url: values.url ?? process.env.MAILBOX_URL ?? 'http://127.0.0.1:8787/mcp',
      token,
      project: values.project,
      member: values.member,
      briefcase: values.briefcase,
      runner: values.runner ?? 'opencode',
      model: values.model,
      command: customCommand,
      intervalMs: numberOption(values.interval, 10) * 1000,
      timeoutMs: numberOption(values.timeout, 180) * 1000,
      once: values.once ?? false,
      maxAnswers: values['max-answers']
        ? numberOption(values['max-answers'], 1)
        : Infinity,
    });
    return;
  }

  const db = openDatabase(dbPath);
  try {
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
        name: positionals[3],
        displayName: values.display,
      });
      console.log(`added member ${member.name} to ${positionals[2]}`);
      return;
    }

    if (command === 'member' && positionals[1] === 'list') {
      printMembers(listMembers(db, positionals[2]));
      return;
    }

    if (command === 'token' && positionals[1] === 'issue') {
      const token = issueToken(db, positionals[2], positionals[3]);
      console.log(`token ${token.id} for ${token.project}/${token.member}`);
      console.log(token.token);
      console.log('Store it now. It is not shown again.');
      return;
    }

    if (command === 'token' && positionals[1] === 'list') {
      printTokens(listTokens(db, positionals[2]));
      return;
    }

    if (command === 'token' && positionals[1] === 'revoke') {
      const count = revokeToken(db, positionals[2], positionals[3]);
      console.log(`revoked ${count} token`);
      return;
    }

    if (command === 'briefcase' && positionals[1] === 'init') {
      const result = initBriefcase(positionals[2], {
        model: values.model,
        force: values.force ?? false,
      });
      console.log(`initialized briefcase ${result.root}`);
      console.log(`config ${result.configPath}`);
      console.log(`notes ${result.readmePath}`);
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
