import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import {
  client as clientV1,
  methods as methodsV1,
  ndJsonStream as ndJsonStreamV1,
} from '@agentclientprotocol/sdk';
import {
  client as clientV2,
  methods as methodsV2,
  ndJsonStream as ndJsonStreamV2,
} from '@agentclientprotocol/sdk/experimental/v2';

const ACP_COMMANDS = {
  opencode: ['opencode', 'acp'],
  claude: ['claude-agent-acp'],
  hermes: ['hermes', 'acp'],
  grok: ['grok', 'agent', 'stdio'],
  codex: ['codex-acp'],
  antigravity: ['agy', 'acp'],
  agy: ['agy', 'acp'],
};

const READ_ONLY_KINDS = new Set(['read', 'search', 'think']);

export function buildAcpCommand({ runner, command }) {
  if (runner === 'command') {
    if (!Array.isArray(command) || command.length === 0) {
      throw new Error('--command must be a non empty JSON array');
    }
    return { command: command[0], args: command.slice(1) };
  }

  const entry = ACP_COMMANDS[runner];
  if (!entry) throw new Error(`unknown ACP runner ${runner}`);
  return { command: entry[0], args: entry.slice(1) };
}

export function decidePermission(params) {
  const kind = params.toolCall?.kind;
  const allowed = READ_ONLY_KINDS.has(kind);
  const wanted = allowed ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always'];
  const option = params.options?.find((item) => wanted.includes(item.kind));
  return option
    ? { outcome: 'selected', optionId: option.optionId }
    : { outcome: 'cancelled' };
}

function startServer({ command, args, processCwd, env }) {
  const childEnv = { ...env };
  delete childEnv.MAILBOX_TOKEN;

  const child = spawn(command, args, {
    cwd: processCwd,
    env: childEnv,
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  if (!child.stdin || !child.stdout) {
    child.kill('SIGKILL');
    throw new Error(`failed to start ACP server ${command}`);
  }

  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  return { child, stderr: () => stderr };
}

function startTimeout(child, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(
        new Error(`ACP runner timed out after ${Math.round(timeoutMs / 1000)} seconds`)
      );
    }, timeoutMs);
  });
  return { timeout, clear: () => clearTimeout(timer) };
}

function usageOf(response) {
  const usage = response.usage ?? {};
  return {
    inputTokens: Number(usage.inputTokens) || 0,
    outputTokens:
      (Number(usage.outputTokens) || 0) + (Number(usage.thoughtTokens) || 0),
  };
}

function failure(error, stderr, promptStarted) {
  const message = error instanceof Error ? error.message : String(error);
  const detail = stderr.trim() ? `: ${stderr.trim().slice(-800)}` : '';
  const wrapped = new Error(`${message}${detail}`);
  wrapped.promptStarted = promptStarted;
  return wrapped;
}

async function attemptV1({
  command,
  args,
  processCwd,
  sessionCwd,
  prompt,
  timeoutMs,
  env,
}) {
  const { child, stderr } = startServer({ command, args, processCwd, env });
  const stream = ndJsonStreamV1(
    Writable.toWeb(child.stdin),
    Readable.toWeb(child.stdout)
  );
  const app = clientV1({ name: 'project-mailbox-responder' }).onRequest(
    methodsV1.client.session.requestPermission,
    ({ params }) => decidePermission(params)
  );
  const { timeout, clear } = startTimeout(child, timeoutMs);
  let promptStarted = false;

  try {
    return await Promise.race([
      app.connectWith(stream, async (ctx) => {
        const session = await ctx.buildSession(sessionCwd).start();
        promptStarted = true;
        const promptPromise = session.prompt(prompt);
        const text = await session.readText();
        const response = await promptPromise;

        let sessionDeleted = false;
        try {
          await ctx.request(methodsV1.agent.session.delete, {
            sessionId: session.sessionId,
          });
          sessionDeleted = true;
        } catch {
          // Not every ACP server implements session/delete.
        }
        session.dispose();

        return {
          text: text.trim(),
          ...usageOf(response),
          sessionDeleted,
        };
      }),
      timeout,
    ]);
  } catch (error) {
    throw failure(error, stderr(), promptStarted);
  } finally {
    clear();
    child.kill('SIGTERM');
  }
}

async function readV2Session(session, prompt) {
  const promptPromise = session.prompt(prompt);
  const messages = new Map();
  let used = 0;

  while (true) {
    const message = await session.nextUpdate();
    if (message.kind === 'stop') break;
    const update = message.update;

    if (
      update.sessionUpdate === 'agent_message_chunk' &&
      update.content?.type === 'text'
    ) {
      messages.set(
        update.messageId,
        (messages.get(update.messageId) ?? '') + update.content.text
      );
    } else if (update.sessionUpdate === 'agent_message') {
      const text = (update.content ?? [])
        .filter((item) => item.type === 'text')
        .map((item) => item.text)
        .join('');
      messages.set(update.messageId, text);
    } else if (update.sessionUpdate === 'usage_update') {
      used = Math.max(used, Number(update.used) || 0);
    }
  }

  const response = await promptPromise;
  return {
    text: [...messages.values()].join('').trim(),
    used,
    response,
  };
}

async function attemptV2({
  command,
  args,
  processCwd,
  sessionCwd,
  prompt,
  timeoutMs,
  env,
}) {
  const { child, stderr } = startServer({ command, args, processCwd, env });
  const stream = ndJsonStreamV2(
    Writable.toWeb(child.stdin),
    Readable.toWeb(child.stdout)
  );
  const app = clientV2({ name: 'project-mailbox-responder' }).onRequest(
    methodsV2.client.session.requestPermission,
    ({ params }) => decidePermission(params)
  );
  const { timeout, clear } = startTimeout(child, timeoutMs);
  let promptStarted = false;

  try {
    return await Promise.race([
      app.connectWith(stream, async (ctx) => {
        await ctx.request(methodsV2.agent.initialize, {
          protocolVersion: 2,
          info: { name: 'project-mailbox-responder', version: '0.2.0' },
        });
        const session = await ctx.buildSession(sessionCwd).start();
        promptStarted = true;
        const { text, used, response } = await readV2Session(session, prompt);

        let sessionDeleted = false;
        try {
          await ctx.request(methodsV2.agent.session.delete, {
            sessionId: session.sessionId,
          });
          sessionDeleted = true;
        } catch {
          // Not every ACP server implements session/delete.
        }
        session.dispose();

        const usage = response.usage ?? {};
        return {
          text,
          inputTokens: Number(usage.inputTokens) || used,
          outputTokens:
            (Number(usage.outputTokens) || 0) + (Number(usage.thoughtTokens) || 0),
          sessionDeleted,
        };
      }),
      timeout,
    ]);
  } catch (error) {
    throw failure(error, stderr(), promptStarted);
  } finally {
    clear();
    child.kill('SIGTERM');
  }
}

export async function runAcp(options) {
  try {
    return await attemptV1(options);
  } catch (error) {
    const protocolError = /invalid request|method not found|protocol/i.test(
      error.message
    );
    if (error.promptStarted || !protocolError) throw error;

    try {
      return await attemptV2(options);
    } catch (v2Error) {
      throw new Error(`v1: ${error.message}; v2: ${v2Error.message}`);
    }
  }
}
