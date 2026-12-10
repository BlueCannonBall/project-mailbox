import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { client, methods, ndJsonStream } from '@agentclientprotocol/sdk';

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

export async function runAcp({
  command,
  args,
  processCwd,
  sessionCwd,
  prompt,
  timeoutMs,
  env,
}) {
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

  const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
  const app = client({ name: 'project-mailbox-responder' }).onRequest(
    methods.client.session.requestPermission,
    ({ params }) => decidePermission(params)
  );

  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`ACP runner timed out after ${Math.round(timeoutMs / 1000)} seconds`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      app.connectWith(stream, async (ctx) => {
        const session = await ctx.buildSession(sessionCwd).start();
        const promptPromise = session.prompt(prompt);
        const text = await session.readText();
        const response = await promptPromise;

        let sessionDeleted = false;
        try {
          await ctx.request(methods.agent.session.delete, {
            sessionId: session.sessionId,
          });
          sessionDeleted = true;
        } catch {
          // Not every ACP server implements session/delete.
        }
        session.dispose();

        const usage = response.usage ?? {};
        return {
          text: text.trim(),
          inputTokens: Number(usage.inputTokens) || 0,
          outputTokens:
            (Number(usage.outputTokens) || 0) + (Number(usage.thoughtTokens) || 0),
          sessionDeleted,
        };
      }),
      timeout,
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const detail = stderr.trim() ? `: ${stderr.trim().slice(-800)}` : '';
    throw new Error(`${message}${detail}`);
  } finally {
    clearTimeout(timer);
    child.kill('SIGTERM');
  }
}
