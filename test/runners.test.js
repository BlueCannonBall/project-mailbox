import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAcpCommand, decidePermission } from '../src/acp-runner.js';
import { buildInvocation } from '../src/responder.js';

test('buildAcpCommand selects the ACP server for each harness', () => {
  assert.deepEqual(buildAcpCommand({ runner: 'opencode' }), {
    command: 'opencode',
    args: ['acp'],
  });
  assert.deepEqual(buildAcpCommand({ runner: 'claude' }), {
    command: 'claude-agent-acp',
    args: [],
  });
  assert.deepEqual(buildAcpCommand({ runner: 'hermes' }), {
    command: 'hermes',
    args: ['acp'],
  });
  assert.deepEqual(buildAcpCommand({ runner: 'grok' }), {
    command: 'grok',
    args: ['agent', 'stdio'],
  });
  assert.deepEqual(buildAcpCommand({ runner: 'codex' }), {
    command: 'codex-acp',
    args: [],
  });
  assert.deepEqual(buildAcpCommand({ runner: 'antigravity' }), {
    command: 'agy',
    args: ['acp'],
  });
  assert.deepEqual(
    buildAcpCommand({ runner: 'command', command: ['my-acp', '--flag'] }),
    { command: 'my-acp', args: ['--flag'] }
  );
  assert.throws(() => buildAcpCommand({ runner: 'nope' }), /unknown ACP runner/);
});

test('buildInvocation still supports the plain command escape hatch', () => {
  const invocation = buildInvocation({ command: ['node', '-e', 'x'], prompt: 'hello' });
  assert.equal(invocation.command, 'node');
  assert.deepEqual(invocation.args, ['-e', 'x', 'hello']);
  assert.equal(invocation.parse('answer', 'hello').text, 'answer');
});

test('decidePermission allows read only tools and denies the rest', () => {
  const allowOption = { optionId: 'allow', kind: 'allow_once' };
  const rejectOption = { optionId: 'reject', kind: 'reject_once' };

  for (const kind of ['read', 'search', 'think']) {
    assert.deepEqual(
      decidePermission({
        toolCall: { kind },
        options: [allowOption, rejectOption],
      }),
      { outcome: 'selected', optionId: 'allow' }
    );
  }

  for (const kind of ['edit', 'delete', 'move', 'execute', 'fetch', 'switch_mode', 'other']) {
    assert.deepEqual(
      decidePermission({
        toolCall: { kind },
        options: [allowOption, rejectOption],
      }),
      { outcome: 'selected', optionId: 'reject' }
    );
  }

  assert.deepEqual(
    decidePermission({
      toolCall: { kind: 'execute' },
      options: [],
    }),
    { outcome: 'cancelled' }
  );
});
