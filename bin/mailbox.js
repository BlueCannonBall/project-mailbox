#!/usr/bin/env node
import { resolve } from 'node:path';
import { numberOption, parseOptions, runMain } from '../src/cli.js';
import { openDatabase } from '../src/db.js';
import { startServer } from '../src/server.js';
import { startUiServer } from '../src/ui-server.js';
import {
  addMember,
  addPerson,
  createProject,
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
The responder is a separate program. Run project-mailbox-responder --help.

Usage:
  project-mailbox init [--db PATH]
  project-mailbox person add <name> [--display NAME]
  project-mailbox person list
  project-mailbox project add <slug> [--name NAME]
  project-mailbox project list
  project-mailbox member add <project> <person>
  project-mailbox member list <project>
  project-mailbox token issue <person>
  project-mailbox token list [person]
  project-mailbox token revoke <id-or-prefix>
  project-mailbox status [project] [--json]
  project-mailbox log <project> [--limit N] [--full]
  project-mailbox serve [--host HOST] [--port PORT] [--allowed-host HOST]...
  project-mailbox ui [--db PATH] [--port PORT] [--mailbox-url URL] [--no-open]

Options:
  --db PATH              SQLite database path. Default: MAILBOX_DB or ./mailbox.db
  --mailbox-url URL      Public mailbox URL shown in the UI
  --name NAME            Project display name
  --display NAME         Person display name
  --host HOST            Bind address for serve. Default: MAILBOX_HOST or 127.0.0.1
  --port PORT            Bind port for serve. Default: MAILBOX_PORT or 8787
  --allowed-host HOST    Accepted Host header for a non loopback bind. Repeatable
  --allowed-origin URL   Accepted Origin header. Repeatable. Default: none
  --max-messages N       Per thread message cap. Default: MAILBOX_MAX_MESSAGES_PER_THREAD or 40
  --rate-limit N         Tool calls per token per minute. Default: MAILBOX_RATE_LIMIT or 120
  --limit N              Number of threads for log. Default: 20
  --full                 Show full message bodies in log
  --json                 Print status as JSON
  --no-open              Do not open the browser for ui
  --help                 Show this help

Examples:
  project-mailbox init --db ~/mailbox/mailbox.db
  project-mailbox person add alice --display Alice
  project-mailbox project add alpha.io --name Alpha
  project-mailbox member add alpha.io alice
  project-mailbox token issue alice
  project-mailbox status alpha.io
  project-mailbox serve --db ~/mailbox/mailbox.db --host 127.0.0.1 --port 8787
`;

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
    console.log(`${member.name}\t${member.person_display}\t${member.person_name}`);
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
    console.log(`  ${member.name}\t${member.person_display}\t${member.person_name}`);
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

async function main() {
  const { values, positionals } = parseOptions({
    db: { type: 'string' },
    'mailbox-url': { type: 'string' },
    name: { type: 'string' },
    display: { type: 'string' },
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

  const dbCommands = new Set([
    'person',
    'project',
    'member',
    'token',
    'status',
    'log',
  ]);
  if (!dbCommands.has(command)) {
    console.log(HELP);
    process.exitCode = 1;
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

runMain(main);
