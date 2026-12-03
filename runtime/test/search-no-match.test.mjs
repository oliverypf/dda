import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_OUTCOME_CLASSES, classifyToolFailure, isSearchCommandNoMatch } from '../src/tool-outcome.mjs';
import { createToolRegistry } from '../src/tool-registry.mjs';

test('isSearchCommandNoMatch classifies exit code 1 with empty stderr for search CLIs only', () => {
  assert.equal(isSearchCommandNoMatch({
    toolName: 'shell.execute',
    command: 'git',
    args: ['grep', '-n', '-E', "from '@/dev/null'"],
    exitCode: 1,
    stderr: ''
  }), true);

  assert.equal(isSearchCommandNoMatch({
    toolName: 'shell.execute',
    command: 'C:\\Program Files\\Git\\cmd\\git.exe',
    args: ['-C', 'runtime', '--no-pager', 'grep', 'needle'],
    exitCode: 1,
    stderr: '   '
  }), true);

  for (const cmd of ['grep', 'rg', 'findstr.exe', '/usr/bin/egrep']) {
    assert.equal(isSearchCommandNoMatch({
      toolName: 'shell.execute',
      command: cmd,
      args: ['pattern'],
      exitCode: 1,
      stderr: ''
    }), true, `expected ${cmd} exit 1 to be a search no-match`);
  }

  // Real errors, non-search commands, and test.execute stay hard failures.
  assert.equal(isSearchCommandNoMatch({
    toolName: 'shell.execute',
    command: 'git',
    args: ['grep', '[invalid'],
    exitCode: 1,
    stderr: 'fatal: invalid regex'
  }), false);
  assert.equal(isSearchCommandNoMatch({
    toolName: 'shell.execute',
    command: 'git',
    args: ['grep', 'needle'],
    exitCode: 128,
    stderr: ''
  }), false);
  assert.equal(isSearchCommandNoMatch({
    toolName: 'shell.execute',
    command: 'git',
    args: ['diff', '--quiet'],
    exitCode: 1,
    stderr: ''
  }), false);
  assert.equal(isSearchCommandNoMatch({
    toolName: 'test.execute',
    command: 'grep',
    args: ['needle'],
    exitCode: 1,
    stderr: ''
  }), false);
  assert.equal(isSearchCommandNoMatch({
    toolName: 'shell.execute',
    command: 'rg',
    args: ['needle'],
    exitCode: 1,
    timedOut: true,
    stderr: ''
  }), false);

  assert.equal(classifyToolFailure({ errorCode: 'SEARCH_NO_MATCH' }), TOOL_OUTCOME_CLASSES.EXPECTED_MISS);
});

test('ToolRegistry tags zero-match git grep summary as SEARCH_NO_MATCH / EXPECTED_MISS', async () => {
  const summaries = [];
  const registry = createToolRegistry({
    allowSideEffects: true,
    onInvocation: (summary) => { summaries.push(summary); }
  });
  registry.register({
    name: 'shell.execute',
    description: 'run command',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        args: { type: 'array', items: { type: 'string' } }
      },
      required: ['command'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        exitCode: { type: 'integer' },
        stdout: { type: 'string' },
        stderr: { type: 'string' }
      },
      required: ['ok', 'exitCode', 'stdout', 'stderr'],
      additionalProperties: false
    },
    handler: async (input) => {
      if (input.args?.[0] === 'grep' && input.args?.[1] === 'miss') {
        return { ok: false, exitCode: 1, stdout: '', stderr: '' };
      }
      return { ok: false, exitCode: 1, stdout: '', stderr: 'fatal: error' };
    }
  });

  await registry.invoke('shell.execute', { command: 'git', args: ['grep', 'miss'] });
  await registry.invoke('shell.execute', { command: 'git', args: ['grep', 'broken'] });

  assert.equal(summaries.length, 2);
  assert.equal(summaries[0].ok, false);
  assert.equal(summaries[0].exitCode, 1);
  assert.equal(summaries[0].errorCode, 'SEARCH_NO_MATCH');
  assert.equal(summaries[0].outcomeClass, 'EXPECTED_MISS');
  assert.equal(summaries[0].outputTail, undefined);

  assert.equal(summaries[1].ok, false);
  assert.equal(summaries[1].errorCode, undefined);
  assert.equal(summaries[1].outcomeClass, undefined);
  assert.match(summaries[1].outputTail ?? '', /fatal: error/);
});
