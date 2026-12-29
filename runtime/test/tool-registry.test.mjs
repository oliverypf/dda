import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOOL_ERROR_CODES,
  ToolRegistry,
  ToolRegistryError,
  createReadonlyToolRegistry
} from '../src/tool-registry.mjs';

const echoDefinition = (overrides = {}) => ({
  name: 'echo',
  description: 'Returns the supplied text.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string', minLength: 1, maxLength: 20 } },
    required: ['text'],
    additionalProperties: false
  },
  outputSchema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false
  },
  readOnly: true,
  handler: ({ text }) => ({ text }),
  ...overrides
});

test('registers read-only tools and lists immutable provider-neutral metadata', () => {
  const registry = createReadonlyToolRegistry();
  const listed = registry.register(echoDefinition());
  assert.deepEqual(listed, registry.list()[0]);
  assert.equal(listed.readOnly, true);
  assert.equal('handler' in listed, false);
  assert.throws(() => { listed.name = 'changed'; }, TypeError);
  assert.throws(() => registry.register(echoDefinition()), (error) => {
    assert.ok(error instanceof ToolRegistryError);
    assert.equal(error.code, TOOL_ERROR_CODES.DUPLICATE);
    return true;
  });
  assert.throws(() => registry.register({ ...echoDefinition(), name: 'write', readOnly: false }), /TOOL_INVALID_DEFINITION/);
});

test('validates input schema and invokes sync or async handlers', async () => {
  const registry = new ToolRegistry();
  registry.register(echoDefinition({ handler: async ({ text }) => ({ text: text.toUpperCase() }) }));
  assert.deepEqual(await registry.invoke('echo', { text: 'hello' }), { text: 'HELLO' });
  assert.deepEqual(await registry.call('echo', { text: 'ok' }), { text: 'OK' });
  await assert.rejects(registry.invoke('echo', {}), /TOOL_INVALID_INPUT/);
  await assert.rejects(registry.invoke('echo', { text: 'ok', extra: true }), /TOOL_INVALID_INPUT/);
  await assert.rejects(registry.invoke('missing', {}), /TOOL_NOT_FOUND/);
});

test('rejects unsupported or non-strict schemas at registration', () => {
  const registry = new ToolRegistry();
  assert.throws(() => registry.register(echoDefinition({ inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: true
  } })), /TOOL_SCHEMA_NOT_STRICT/);
  assert.throws(() => registry.register(echoDefinition({ inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: false,
    unknownKeyword: true
  } })), /TOOL_UNSUPPORTED_SCHEMA/);
});

test('enforces output schema and serialized output bounds', async () => {
  const registry = new ToolRegistry({ maxOutputBytes: 24, maxOutputChars: 24 });
  registry.register(echoDefinition({ name: 'large', handler: () => ({ text: 'x'.repeat(40) }) }));
  await assert.rejects(registry.invoke('large', { text: 'ok' }), /TOOL_OUTPUT_TOO_LARGE/);

  registry.register(echoDefinition({ name: 'bad-output', handler: () => ({ wrong: true }) }));
  await assert.rejects(registry.invoke('bad-output', { text: 'ok' }), /TOOL_INVALID_OUTPUT/);

  registry.register(echoDefinition({ name: 'bad-handler', handler: () => { throw new Error('secret'); } }));
  await assert.rejects(registry.invoke('bad-handler', { text: 'ok' }), (error) => {
    assert.equal(error.code, TOOL_ERROR_CODES.HANDLER_FAILED);
    assert.match(error.message, /^TOOL_HANDLER_FAILED:/);
    assert.doesNotMatch(error.message, /secret/);
    return true;
  });
});

test('onInvocation receives only digests and summary fields', async () => {
  const summaries = [];
  const registry = new ToolRegistry({ onInvocation: (summary) => summaries.push(summary) });
  registry.register(echoDefinition());
  await registry.invoke('echo', { text: 'private input' });
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].name, 'echo');
  assert.equal(summaries[0].ok, true);
  assert.match(summaries[0].inputDigest, /^sha256:[0-9a-f]{64}$/);
  assert.match(summaries[0].outputDigest, /^sha256:[0-9a-f]{64}$/);
  assert.equal('input' in summaries[0], false);
  assert.equal('output' in summaries[0], false);
});

test('records failed invocations without raw handler or input data', async () => {
  const summaries = [];
  const registry = new ToolRegistry({ onInvocation: (summary) => summaries.push(summary) });
  registry.register(echoDefinition({ handler: () => { throw new Error('private handler detail'); } }));
  await assert.rejects(registry.invoke('echo', { text: 'private argument' }), /TOOL_HANDLER_FAILED/);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].ok, false);
  assert.equal(summaries[0].errorCode, TOOL_ERROR_CODES.HANDLER_FAILED);
  assert.equal(summaries[0].outcomeClass, 'HARD_FAILURE');
  assert.doesNotMatch(JSON.stringify(summaries[0]), /private/);
});

test('strict invocation persistence propagates audit sink failures', async () => {
  const registry = new ToolRegistry({
    strictInvocationPersistence: true,
    onInvocation: async () => { throw new Error('audit unavailable'); }
  });
  registry.register(echoDefinition());
  await assert.rejects(registry.invoke('echo', { text: 'ok' }), (error) => {
    assert.equal(error.code, 'TOOL_INVOCATION_PERSIST_FAILED');
    assert.doesNotMatch(error.message, /audit unavailable/);
    return true;
  });
});

test('creates bounded workspace tools without exposing the workspace object', async () => {
  const workspace = {
    async list(path) { return { path, entries: [] }; },
    async read(path, maxChars) { return { path, maxChars, content: 'ok' }; }
  };
  const registry = createReadonlyToolRegistry(workspace);
  assert.deepEqual(await registry.invoke('workspace.list', {}), { path: '', entries: [] });
  assert.deepEqual(await registry.invoke('workspace.read', { path: 'README.md', maxChars: 4 }), {
    path: 'README.md', maxChars: 4, content: 'ok'
  });
  assert.equal(registry.list().some((tool) => 'workspace' in tool), false);
});

test('includes actual value and schema bounds in minimum/maximum errors', async () => {
  const workspace = {
    async list(path) { return { path, entries: [] }; },
    async read(path, maxChars) { return { path, maxChars, content: 'ok' }; },
    async grep(input) { return { matches: [input.query], contextLines: input.contextLines }; }
  };
  const registry = createReadonlyToolRegistry(workspace);
  assert.deepEqual(
    await registry.invoke('workspace.grep', { query: 'foo', contextLines: 6 }),
    { matches: ['foo'], contextLines: 6 }
  );
  assert.deepEqual(
    await registry.invoke('workspace.grep', { query: 'foo', contextLines: 20 }),
    { matches: ['foo'], contextLines: 20 }
  );
  await assert.rejects(
    registry.invoke('workspace.grep', { query: 'foo', contextLines: 25 }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.contextLines \(25\) is above maximum \(20\)/);
      return true;
    }
  );
  await assert.rejects(
    registry.invoke('workspace.grep', { query: 'foo', contextLines: -1 }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.contextLines \(-1\) is below minimum \(0\)/);
      return true;
    }
  );
});

test('includes matching-branch detail in anyOf/oneOf/allOf and allowed list in enum errors without leaking raw input', async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: 'union',
    description: 'Validates anyOf and enum diagnostics.',
    inputSchema: {
      type: 'object',
      required: ['item'],
      additionalProperties: false,
      properties: {
        item: {
          anyOf: [
            { type: 'string', maxLength: 8 },
            {
              type: 'object',
              required: ['label'],
              additionalProperties: false,
              properties: {
                label: { type: 'string', maxLength: 16 },
                tone: { type: 'string', enum: ['accent', 'emerald'] }
              }
            }
          ]
        }
      }
    },
    handler: (input) => input
  });

  await assert.rejects(
    registry.invoke('union', { item: { label: 'secret-value', extraField: 'secret-extra' } }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.item does not satisfy anyOf \(input\.item\.extraField is not allowed\)/);
      assert.doesNotMatch(error.message, /secret/);
      return true;
    }
  );

  await assert.rejects(
    registry.invoke('union', { item: { label: 'ok', tone: 'secret-color' } }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.item does not satisfy anyOf \(input\.item\.tone is not an allowed value \(allowed: accent, emerald\)\)/);
      assert.doesNotMatch(error.message, /secret/);
      return true;
    }
  );

  await assert.rejects(
    registry.invoke('union', { item: 'too-long-secret-string' }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.item does not satisfy anyOf \(input\.item is longer than 8 \(length 22\)\)/);
      assert.equal(error.details?.targetPath, 'input.item');
      assert.doesNotMatch(error.message, /secret/);
      return true;
    }
  );
});

test('validateValue reports actual received type and string length without leaking secret values', async () => {
  let handlerCalls = 0;
  const registry = new ToolRegistry();
  registry.register({
    name: 'typed',
    description: 'Validates type and string length diagnostics.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        label: { type: 'string', minLength: 3, maxLength: 6 },
        count: { type: 'integer' },
        list: { type: 'array', items: { type: 'string' } },
        config: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', enum: ['none', 'terminal'] },
            type: { type: 'string', enum: ['none', 'terminal'] },
            title: { type: 'string' },
            code: {
              anyOf: [
                { type: 'string', maxLength: 10 },
                { type: 'array', items: { type: 'string' } }
              ]
            }
          }
        }
      }
    },
    handler: (input) => {
      handlerCalls += 1;
      return input;
    }
  });

  await assert.rejects(
    registry.invoke('typed', { label: 'ab' }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.label is shorter than 3 \(length 2\)/);
      assert.equal(error.details?.targetPath, 'input.label');
      assert.equal(error.details?.requiredKeys, undefined);
      assert.equal(error.details?.allowedKeys, undefined);
      assert.doesNotMatch(error.message, /ab$/);
      return true;
    }
  );

  await assert.rejects(
    registry.invoke('typed', { label: 'secret-too-long' }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.label is longer than 6 \(length 15\)/);
      assert.equal(error.details?.targetPath, 'input.label');
      assert.doesNotMatch(error.message, /secret/);
      return true;
    }
  );

  await assert.rejects(
    registry.invoke('typed', { count: 1.5 }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.count must be integer \(received non-integer number\)/);
      return true;
    }
  );

  await assert.rejects(
    registry.invoke('typed', { list: null }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.list must be array \(received null\)/);
      return true;
    }
  );

  await assert.rejects(
    registry.invoke('typed', { config: 'secret-string' }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.config must be object \(received string\)/);
      assert.equal(error.details?.targetPath, 'input.config');
      assert.deepEqual(error.details?.minimalExample, { kind: 'terminal', title: '<string>' });
      assert.doesNotMatch(error.message, /secret/);
      return true;
    }
  );

  await assert.rejects(
    registry.invoke('typed', { config: { code: 42 } }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.config\.code does not satisfy anyOf/);
      assert.match(error.message, /received number/);
      assert.equal(error.details?.targetPath, 'input.config.code');
      assert.equal(error.details?.requiredKeys, undefined);
      assert.equal(error.details?.allowedKeys, undefined);
      return true;
    }
  );

  assert.equal(handlerCalls, 0);
});

test('includes actual count and schema bounds in minItems/maxItems and minProperties/maxProperties errors', async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: 'bounded',
    description: 'Validates array and object size bounds.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        items: { type: 'array', minItems: 2, maxItems: 3, items: { type: 'string' } },
        meta: {
          type: 'object',
          minProperties: 1,
          maxProperties: 2,
          additionalProperties: false,
          properties: {
            a: { type: 'string' },
            b: { type: 'string' },
            c: { type: 'string' }
          }
        }
      }
    },
    handler: (input) => input
  });

  await assert.rejects(
    registry.invoke('bounded', { items: ['secret-one'] }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.items has too few items \(1, min 2\)/);
      assert.doesNotMatch(error.message, /secret/);
      return true;
    }
  );
  await assert.rejects(
    registry.invoke('bounded', { items: ['a', 'b', 'c', 'secret-d'] }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.items has too many items \(4, max 3\)/);
      assert.doesNotMatch(error.message, /secret/);
      return true;
    }
  );
  await assert.rejects(
    registry.invoke('bounded', { meta: {} }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.meta has too few properties \(0, min 1\)/);
      return true;
    }
  );
  await assert.rejects(
    registry.invoke('bounded', { meta: { a: '1', b: '2', c: 'secret-3' } }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.meta has too many properties \(3, max 2\)/);
      assert.doesNotMatch(error.message, /secret/);
      return true;
    }
  );
});

test('TOOL_INVALID_OUTPUT reports first invalid JSON path and type without leaking payload values', async () => {
  const summaries = [];
  const registry = new ToolRegistry({ onInvocation: (summary) => summaries.push(summary) });
  const registerRaw = (name, handler) => registry.register({
    name,
    description: `raw ${name}`,
    readOnly: true,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    handler
  });

  registerRaw('bad-undef', () => ({ ok: true, secret: 'top-secret-token', nested: { badField: undefined } }));
  await assert.rejects(registry.invoke('bad-undef', {}), (error) => {
    assert.equal(error.code, TOOL_ERROR_CODES.INVALID_OUTPUT);
    assert.match(error.message, /output must be JSON data \(at \$\.nested\.badField: unsupported type undefined\)/);
    assert.equal(error.details?.path, '$.nested.badField');
    assert.equal(error.details?.valueType, 'undefined');
    assert.doesNotMatch(error.message, /top-secret-token/);
    return true;
  });
  assert.equal(summaries.at(-1)?.path, '$.nested.badField');
  assert.doesNotMatch(JSON.stringify(summaries.at(-1)), /top-secret-token/);

  registerRaw('bad-nan', () => ({ metrics: [1, Number.NaN] }));
  await assert.rejects(registry.invoke('bad-nan', {}), (error) => {
    assert.equal(error.code, TOOL_ERROR_CODES.INVALID_OUTPUT);
    assert.match(error.message, /at \$\.metrics\[1\]: NaN/);
    assert.equal(error.details?.path, '$.metrics[1]');
    return true;
  });

  registerRaw('bad-date', () => ({ createdAt: new Date('2026-01-01T00:00:00Z') }));
  await assert.rejects(registry.invoke('bad-date', {}), (error) => {
    assert.equal(error.code, TOOL_ERROR_CODES.INVALID_OUTPUT);
    assert.match(error.message, /at \$\.createdAt: non-plain object \(Date\)/);
    assert.equal(error.details?.valueType, 'Date');
    return true;
  });

  registerRaw('bad-cycle', () => {
    const node = { label: 'secret-cycle' };
    node.self = node;
    return node;
  });
  await assert.rejects(registry.invoke('bad-cycle', {}), (error) => {
    assert.equal(error.code, TOOL_ERROR_CODES.INVALID_OUTPUT);
    assert.match(error.message, /at \$\.self: circular reference/);
    assert.doesNotMatch(error.message, /secret-cycle/);
    return true;
  });
});
