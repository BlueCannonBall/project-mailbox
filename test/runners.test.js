import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildInvocation } from '../src/responder.js';

test('buildInvocation builds Codex, Antigravity, OpenCode and Claude commands', () => {
  const codex = buildInvocation({
    runner: 'codex',
    prompt: 'hello',
    folder: '/tmp/project',
    model: 'gpt-6-luna',
  });
  assert.equal(codex.command, 'codex');
  assert.ok(codex.args.includes('exec'));
  assert.ok(codex.args.includes('--json'));
  assert.ok(codex.args.includes('--ignore-user-config'));
  assert.ok(codex.args.includes('--sandbox'));
  assert.ok(codex.args.includes('read-only'));
  assert.ok(codex.args.includes('-C'));
  assert.ok(codex.args.includes('/tmp/project'));
  assert.ok(codex.args.includes('-m'));
  assert.ok(codex.args.includes('gpt-6-luna'));
  assert.ok(codex.args.some((arg) => arg.includes('mcp_servers.project_files')));
  assert.equal(codex.args.at(-1), 'hello');

  const agy = buildInvocation({
    runner: 'antigravity',
    prompt: 'hello',
    folder: '/tmp/project',
  });
  assert.equal(agy.command, 'agy');
  assert.ok(agy.args.includes('--output-format'));
  assert.ok(agy.args.includes('json'));
  assert.ok(agy.args.includes('--sandbox'));
  assert.ok(agy.args.includes('--add-dir'));
  assert.ok(agy.args.includes('/tmp/project'));
  assert.equal(agy.args.at(-1), '--print=hello');

  const opencode = buildInvocation({ runner: 'opencode', prompt: 'hello' });
  assert.equal(opencode.command, 'opencode');
  assert.equal(opencode.args.at(-1), 'hello');

  const claude = buildInvocation({ runner: 'claude', prompt: 'hello' });
  assert.equal(claude.command, 'claude');
  assert.equal(claude.args.at(-1), 'hello');
});

test('runner parsers extract text and token usage', () => {
  const codexSample = [
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'OK' } }),
    JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 10, output_tokens: 2, reasoning_output_tokens: 1 },
    }),
  ].join('\n');
  const codex = buildInvocation({ runner: 'codex', prompt: 'x', folder: '/tmp' }).parse(
    codexSample,
    'x'
  );
  assert.equal(codex.text, 'OK');
  assert.equal(codex.inputTokens, 10);
  assert.equal(codex.outputTokens, 3);

  const agySample = JSON.stringify({
    response: 'OK\n',
    usage: { input_tokens: 10, output_tokens: 2, thinking_tokens: 1 },
  });
  const agy = buildInvocation({ runner: 'antigravity', prompt: 'x', folder: '/tmp' }).parse(
    agySample,
    'x'
  );
  assert.equal(agy.text, 'OK');
  assert.equal(agy.inputTokens, 10);
  assert.equal(agy.outputTokens, 3);

  const opencodeSample = [
    JSON.stringify({ type: 'text', part: { type: 'text', text: 'OK' } }),
    JSON.stringify({
      type: 'step_finish',
      part: { tokens: { input: 10, output: 2, reasoning: 1 } },
    }),
  ].join('\n');
  const opencode = buildInvocation({ runner: 'opencode', prompt: 'x' }).parse(
    opencodeSample,
    'x'
  );
  assert.equal(opencode.text, 'OK');
  assert.equal(opencode.inputTokens, 10);
  assert.equal(opencode.outputTokens, 3);

  const claudeSample = JSON.stringify({
    result: 'OK',
    usage: { input_tokens: 10, output_tokens: 2 },
  });
  const claude = buildInvocation({ runner: 'claude', prompt: 'x' }).parse(claudeSample, 'x');
  assert.equal(claude.text, 'OK');
  assert.equal(claude.inputTokens, 10);
  assert.equal(claude.outputTokens, 2);
});
