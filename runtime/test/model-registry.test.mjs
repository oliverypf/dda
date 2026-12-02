import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { ModelRegistry } from '../src/model-registry.mjs';

const model = (modelId, patch = {}) => ({
  modelId,
  provider: 'openai',
  protocol: 'responses',
  model: modelId,
  capabilities: ['model.invoke.stream', 'tool.calls'],
  ...patch
});

test('model registry selects healthy, capable, and allowlisted candidates', () => {
  const registry = new ModelRegistry({ idFactory: () => 'fixed' });
  registry.register(model('expensive', { costPer1kTokens: 2, latencyMs: 100 }));
  registry.register(model('cheap', { costPer1kTokens: 0.2, latencyMs: 200 }));
  registry.register(model('broken', { state: 'QUARANTINED' }));
  const selection = registry.select({ role: 'planner', allowedModelIds: ['expensive', 'cheap', 'broken'] });
  assert.equal(selection.status, 'SELECTED');
  assert.equal(selection.selected.model.modelId, 'cheap');
  assert.ok(selection.rejected.some((item) => item.modelId === 'broken'));
});

test('model registry changes commit Harness facts before cache updates', async () => {
  const eventStore = createHarnessEventStore();
  await eventStore.load();
  const registry = new ModelRegistry({ eventStore, now: () => 100, idFactory: () => 'model' });
  const registered = await registry.registerDurably({ modelId: 'fixture/model', provider: 'compatible', protocol: 'responses', model: 'fixture' });
  await registry.updateDurably(registered.modelId, { state: 'DEGRADED' });
  const events = await eventStore.list({ runId: 'model-registry' });
  assert.deepEqual(events.map((event) => event.kind), ['ModelRegistryRecordCommitted', 'ModelRegistryRecordUpdated']);
  assert.equal(registry.get(registered.modelId).state, 'DEGRADED');
});

test('model registry reads durable records from Harness without a JSON cache', async () => {
  const eventStore = createHarnessEventStore();
  const writer = new ModelRegistry({ eventStore, now: () => 100, idFactory: () => 'durable' });
  await writer.registerDurably({ modelId: 'fixture/projection', provider: 'compatible', protocol: 'responses', model: 'fixture' });
  const reader = new ModelRegistry({ eventStore });
  await reader.load();
  assert.equal(reader.get('fixture/projection').model, 'fixture');
});

test('model registry rejects a non-committed receipt before exposing the model', async () => {
  const registry = new ModelRegistry({ eventStore: { append: async () => ({ receipt: { status: 'PENDING', eventIds: [] } }) } });
  await assert.rejects(
    registry.registerDurably({ modelId: 'fixture/uncommitted', provider: 'compatible', protocol: 'responses', model: 'fixture' }),
    /DURABLE_COMMIT_REQUIRED/
  );
  assert.equal(registry.get('fixture/uncommitted'), undefined);
});

test('model registry persists records without credentials and rejects tampering', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hmcodex-model-registry-'));
  const storagePath = join(directory, 'models.json');
  const registry = new ModelRegistry({ storagePath });
  registry.register(model('persisted', { apiKeyEnv: 'OPENAI_API_KEY' }));
  await registry.flush();
  const restored = new ModelRegistry({ storagePath });
  await restored.load();
  assert.equal(restored.get('persisted').model, 'persisted');
  assert.doesNotMatch(await readFile(storagePath, 'utf8'), /sk-[A-Za-z0-9]|password|secret/i);
  const disk = JSON.parse(await readFile(storagePath, 'utf8'));
  disk.models[0].model = 'tampered';
  await import('node:fs/promises').then(({ writeFile }) => writeFile(storagePath, JSON.stringify(disk)));
  await assert.rejects(() => new ModelRegistry({ storagePath }).load(), /MODEL_REGISTRY_INVALID/);
});
