// Governed council.* CRUD agent tools and host `dda council` CLI handler.
// Custom Expert Councils are persisted as strict JSON definitions inside DDA's
// governed data directory (<dataDir>/councils/<id>.json) and can be convened
// directly via `council.convene({ preset: "<id>", topic })` or activated by
// trigger phrases / `$<id>`.

import { readFile } from 'node:fs/promises';
import { CAPABILITIES, SAFETY_ERROR_CODES, SafetyError } from './runtime-safety-monitor.mjs';
import { COUNCIL_PRESETS, COUNCIL_PRESET_NAMES } from './expert-council.mjs';
import {
  COUNCIL_MODEL_DIVERSITY_MODES,
  COUNCIL_MODEL_TIERS,
  CouncilStoreError,
  MAX_COUNCIL_DESCRIPTION_CHARS,
  MAX_COUNCIL_EXPERTS,
  MAX_COUNCIL_MATCHES,
  MAX_COUNCIL_MATCH_TERM_CHARS,
  MAX_COUNCIL_NAME_CHARS,
  MIN_COUNCIL_EXPERTS,
  USER_COUNCILS_PLUGIN_ID,
  createUserCouncil,
  deleteUserCouncil,
  getUserCouncil,
  listUserCouncils,
  updateUserCouncil
} from './council-store.mjs';
import { arg, argValue, currentArgs, hasFlag } from './host/cli-args-and-commands.mjs';
import { resolveStoreFile } from './platform/paths.mjs';

export const defaultCouncilsDir = () => resolveStoreFile('councils');

export function listBuiltinCouncils() {
  return COUNCIL_PRESET_NAMES.map((id) => {
    const preset = COUNCIL_PRESETS[id];
    return {
      id: preset.id,
      ref: `builtin-councils:${preset.id}`,
      name: preset.label,
      description: preset.description,
      source: 'builtin',
      enabled: true,
      matches: [],
      rounds: 2,
      modelDiversity: 'auto',
      experts: preset.experts.map((expert) => ({
        id: expert.id,
        name: expert.name,
        role: expert.role,
        lens: expert.lens
      }))
    };
  });
}

const findBuiltinCouncil = (query) => {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return undefined;
  return listBuiltinCouncils().find((item) => item.id === needle || item.ref.toLowerCase() === needle);
};

const stripUserPrefix = (rawId) => {
  const trimmed = String(rawId ?? '').trim();
  const prefix = `${USER_COUNCILS_PLUGIN_ID}:`;
  return trimmed.toLowerCase().startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
};

const toCouncilSummary = (council) => ({
  id: council.id,
  ref: council.ref,
  name: council.name,
  description: council.description,
  source: council.source,
  enabled: council.enabled !== false,
  matches: [...(council.matches ?? [])],
  rounds: council.rounds ?? 2,
  modelDiversity: council.modelDiversity ?? 'auto',
  ...(council.modelIds?.length ? { modelIds: [...council.modelIds] } : {}),
  ...(council.chairModelId ? { chairModelId: council.chairModelId } : {}),
  ...(council.chairModelTier ? { chairModelTier: council.chairModelTier } : {}),
  expertCount: Array.isArray(council.experts) ? council.experts.length : 0,
  experts: (council.experts ?? []).map((expert) => ({
    id: expert.id,
    name: expert.name,
    role: expert.role,
    lens: expert.lens,
    ...(expert.modelId ? { modelId: expert.modelId } : {}),
    ...(expert.modelTier ? { modelTier: expert.modelTier } : {}),
    ...(expert.focusPaths?.length ? { focusPaths: [...expert.focusPaths] } : {})
  })),
  ...(council.path ? { path: council.path } : {}),
  ...(council.contentDigest ? { contentDigest: council.contentDigest } : {}),
  ...(Number.isFinite(council.bytes) ? { bytes: council.bytes } : {}),
  ...(Number.isFinite(council.createdAtMs) ? { createdAtMs: council.createdAtMs } : {}),
  ...(Number.isFinite(council.updatedAtMs) ? { updatedAtMs: council.updatedAtMs } : {})
});

const expertInputItemSchema = {
  type: 'object',
  required: ['name', 'lens'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,28}$' },
    name: { type: 'string', minLength: 1, maxLength: 64 },
    role: { type: 'string', minLength: 1, maxLength: 80 },
    lens: { type: 'string', minLength: 1, maxLength: 1200 },
    modelId: { type: 'string', minLength: 1, maxLength: 120 },
    modelTier: { type: 'string', enum: [...COUNCIL_MODEL_TIERS] },
    focusPaths: {
      type: 'array',
      maxItems: 12,
      items: { type: 'string', minLength: 1, maxLength: 300 }
    }
  }
};

export const COUNCIL_LIST_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    source: { type: 'string', enum: ['all', 'user', 'builtin'] },
    includeDisabled: { type: 'boolean' }
  }
});

export const COUNCIL_GET_SCHEMA = Object.freeze({
  type: 'object',
  required: ['id'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', minLength: 2, maxLength: 160 }
  }
});

export const COUNCIL_CREATE_SCHEMA = Object.freeze({
  type: 'object',
  required: ['name', 'description', 'experts'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', minLength: 2, maxLength: 64, pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$' },
    name: { type: 'string', minLength: 1, maxLength: MAX_COUNCIL_NAME_CHARS },
    description: { type: 'string', minLength: 1, maxLength: MAX_COUNCIL_DESCRIPTION_CHARS },
    experts: {
      type: 'array',
      minItems: MIN_COUNCIL_EXPERTS,
      maxItems: MAX_COUNCIL_EXPERTS,
      items: expertInputItemSchema
    },
    matches: {
      type: 'array',
      maxItems: MAX_COUNCIL_MATCHES,
      items: { type: 'string', minLength: 2, maxLength: MAX_COUNCIL_MATCH_TERM_CHARS }
    },
    rounds: { type: 'integer', minimum: 1, maximum: 2 },
    modelDiversity: { type: 'string', enum: [...COUNCIL_MODEL_DIVERSITY_MODES] },
    modelIds: {
      type: 'array',
      maxItems: MAX_COUNCIL_EXPERTS,
      items: { type: 'string', minLength: 1, maxLength: 120 }
    },
    chairModelId: { type: 'string', minLength: 1, maxLength: 120 },
    chairModelTier: { type: 'string', enum: [...COUNCIL_MODEL_TIERS] },
    enabled: { type: 'boolean' },
    overwrite: { type: 'boolean' }
  }
});

export const COUNCIL_UPDATE_SCHEMA = Object.freeze({
  type: 'object',
  required: ['id'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', minLength: 2, maxLength: 160 },
    name: { type: 'string', minLength: 1, maxLength: MAX_COUNCIL_NAME_CHARS },
    description: { type: 'string', minLength: 1, maxLength: MAX_COUNCIL_DESCRIPTION_CHARS },
    experts: {
      type: 'array',
      minItems: MIN_COUNCIL_EXPERTS,
      maxItems: MAX_COUNCIL_EXPERTS,
      items: expertInputItemSchema
    },
    matches: {
      type: 'array',
      maxItems: MAX_COUNCIL_MATCHES,
      items: { type: 'string', minLength: 2, maxLength: MAX_COUNCIL_MATCH_TERM_CHARS }
    },
    rounds: { type: 'integer', minimum: 1, maximum: 2 },
    modelDiversity: { type: 'string', enum: [...COUNCIL_MODEL_DIVERSITY_MODES] },
    modelIds: {
      type: 'array',
      maxItems: MAX_COUNCIL_EXPERTS,
      items: { type: 'string', minLength: 1, maxLength: 120 }
    },
    chairModelId: { type: 'string', maxLength: 120 },
    chairModelTier: { type: 'string', enum: [...COUNCIL_MODEL_TIERS] },
    enabled: { type: 'boolean' }
  }
});

export const COUNCIL_DELETE_SCHEMA = Object.freeze({
  type: 'object',
  required: ['id'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', minLength: 2, maxLength: 160 }
  }
});

async function withCouncilWriteLease({
  leaseProvider,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed,
  leaseRequest,
  context,
  execute
}) {
  const getLease = typeof leaseProvider === 'function' ? leaseProvider : () => undefined;
  let lease;
  let effectStarted = false;
  try {
    lease = await getLease({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, context });
    if (typeof leaseProvider === 'function' && !lease) {
      throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED);
    }
    await onLeaseStarted?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, context });
    effectStarted = true;
    const result = await execute(lease);
    await onLeaseConsumed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, result, context });
    return result;
  } catch (error) {
    if (effectStarted) {
      await onLeaseFailed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, error, context });
    }
    throw error;
  }
}

export function registerCouncilManagementTools(registry, {
  councilsDir = defaultCouncilsDir(),
  leaseProvider,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed
} = {}) {
  const available = typeof leaseProvider?.canLease === 'function'
    ? leaseProvider.canLease(CAPABILITIES.WRITE_FILE)
    : true;

  registry.register({
    name: 'council.list',
    description: 'List available Expert Councils (both user-created persistent custom councils and DDA built-in presets).',
    inputSchema: COUNCIL_LIST_SCHEMA,
    readOnly: true,
    metadata: { actionClass: 'READ_ONLY', available: true },
    handler: async (input = {}) => {
      const source = input.source ?? 'all';
      const includeDisabled = input.includeDisabled !== false;
      const userCouncils = source === 'builtin'
        ? []
        : (await listUserCouncils(councilsDir, { includeDisabled })).map(toCouncilSummary);
      const builtinCouncils = source === 'user'
        ? []
        : listBuiltinCouncils().map(toCouncilSummary);
      const combined = [...userCouncils, ...builtinCouncils];
      return {
        ok: true,
        councils: combined,
        counts: {
          total: combined.length,
          user: userCouncils.length,
          builtin: builtinCouncils.length,
          enabled: combined.filter((item) => item.enabled !== false).length
        }
      };
    }
  });

  registry.register({
    name: 'council.get',
    description: 'Read the full definition (experts, lenses, trigger matches, rounds, model diversity) of a saved custom or built-in Expert Council by id.',
    inputSchema: COUNCIL_GET_SCHEMA,
    readOnly: true,
    metadata: { actionClass: 'READ_ONLY', available: true },
    handler: async (input) => {
      const rawId = String(input?.id ?? '').trim();
      const userCandidate = stripUserPrefix(rawId);
      let userCouncil;
      try {
        userCouncil = await getUserCouncil(councilsDir, userCandidate);
      } catch (error) {
        if (!(error instanceof CouncilStoreError && ['COUNCIL_ID_INVALID', 'COUNCIL_ID_RESERVED'].includes(error.code))) {
          throw error;
        }
      }
      if (userCouncil) {
        return {
          ok: true,
          council: toCouncilSummary(userCouncil)
        };
      }
      const builtin = findBuiltinCouncil(rawId);
      if (builtin) {
        return {
          ok: true,
          council: toCouncilSummary(builtin)
        };
      }
      throw new CouncilStoreError('COUNCIL_NOT_FOUND', `council "${rawId}" not found`);
    }
  });

  registry.register({
    name: 'council.create',
    description: 'Create and persist a reusable custom Expert Council (2-5 specialist roles, lenses, optional trigger matches, rounds, and model diversity) in DDA\'s governed councils library so it can be reused anytime via council.convene({ preset: "<id>" }) or $<id>.',
    inputSchema: COUNCIL_CREATE_SCHEMA,
    readOnly: false,
    metadata: { actionClass: 'CONTROLLED', capability: CAPABILITIES.WRITE_FILE, available },
    handler: async (input, context) => {
      const leaseRequest = {
        path: `dda-councils/${String(input?.id ?? input?.name ?? 'council').slice(0, 64)}.json`,
        operation: 'council.create',
        name: input?.name
      };
      return withCouncilWriteLease({
        leaseProvider,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async () => {
          const { council, overwritten } = await createUserCouncil(councilsDir, input, {
            overwrite: input?.overwrite === true
          });
          return {
            ok: true,
            overwritten,
            council: toCouncilSummary(council)
          };
        }
      });
    }
  });

  registry.register({
    name: 'council.update',
    description: 'Update an existing user-created Expert Council (name, description, experts, matches, rounds, modelDiversity, modelIds, chairModelId, or enabled state).',
    inputSchema: COUNCIL_UPDATE_SCHEMA,
    readOnly: false,
    metadata: { actionClass: 'CONTROLLED', capability: CAPABILITIES.WRITE_FILE, available },
    handler: async (input, context) => {
      const targetId = stripUserPrefix(input?.id);
      const leaseRequest = {
        path: `dda-councils/${targetId.slice(0, 64)}.json`,
        operation: 'council.update',
        id: targetId
      };
      return withCouncilWriteLease({
        leaseProvider,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async () => {
          const { id: _ignored, ...patch } = input ?? {};
          const { council } = await updateUserCouncil(councilsDir, targetId, patch);
          return {
            ok: true,
            council: toCouncilSummary(council)
          };
        }
      });
    }
  });

  registry.register({
    name: 'council.delete',
    description: 'Delete a user-created custom Expert Council from DDA\'s governed councils library. Built-in presets cannot be deleted.',
    inputSchema: COUNCIL_DELETE_SCHEMA,
    readOnly: false,
    metadata: { actionClass: 'CONTROLLED', capability: CAPABILITIES.WRITE_FILE, available },
    handler: async (input, context) => {
      const targetId = stripUserPrefix(input?.id);
      const leaseRequest = {
        path: `dda-councils/${targetId.slice(0, 64)}.json`,
        operation: 'council.delete',
        id: targetId
      };
      return withCouncilWriteLease({
        leaseProvider,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async () => {
          const removed = await deleteUserCouncil(councilsDir, targetId);
          return {
            ok: true,
            deleted: true,
            council: toCouncilSummary(removed.council)
          };
        }
      });
    }
  });
}

const parseListArg = (raw) => {
  if (raw === undefined) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      throw new CouncilStoreError('COUNCIL_ARGUMENT_INVALID', 'expected valid JSON array or comma-separated list');
    }
  }
  return trimmed.split(/[,，;\n]+/u).map((item) => item.trim()).filter(Boolean);
};

const parseBoolArg = (raw) => {
  if (raw === undefined) return undefined;
  const lower = String(raw).trim().toLowerCase();
  if (['true', '1', 'yes'].includes(lower)) return true;
  if (['false', '0', 'no'].includes(lower)) return false;
  throw new CouncilStoreError('COUNCIL_ARGUMENT_INVALID', `invalid boolean value "${raw}"`);
};

const parseExpertsArg = async () => {
  const filePath = argValue('--experts-file');
  const raw = filePath ? await readFile(filePath, 'utf8') : argValue('--experts');
  if (raw === undefined) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new CouncilStoreError('COUNCIL_EXPERTS_INVALID', '--experts must be a JSON array');
    }
    return parsed;
  } catch (error) {
    if (error instanceof CouncilStoreError) throw error;
    throw new CouncilStoreError('COUNCIL_EXPERTS_INVALID', 'invalid JSON for --experts');
  }
};

const resolveCouncilOperation = () => {
  const explicit = argValue('--operation');
  if (explicit) return explicit.trim().toLowerCase();
  const positional = currentArgs()[1];
  if (positional && !positional.startsWith('-')) return positional.trim().toLowerCase();
  return 'list';
};

export async function runCouncilCommand() {
  const councilsDir = arg('--councils-dir', process.env.DDA_COUNCILS_DIR ?? defaultCouncilsDir());
  const operation = resolveCouncilOperation();

  if (operation === 'list') {
    const source = (argValue('--source') ?? 'all').trim().toLowerCase();
    if (!['all', 'user', 'builtin'].includes(source)) {
      throw new CouncilStoreError('COUNCIL_SOURCE_INVALID', 'source must be all, user, or builtin');
    }
    const includeDisabled = parseBoolArg(argValue('--include-disabled')) ?? true;
    const userCouncils = source === 'builtin'
      ? []
      : (await listUserCouncils(councilsDir, { includeDisabled })).map(toCouncilSummary);
    const builtinCouncils = source === 'user'
      ? []
      : listBuiltinCouncils().map(toCouncilSummary);
    const councils = [...userCouncils, ...builtinCouncils];
    return {
      ok: true,
      councilsDir,
      councils,
      counts: {
        total: councils.length,
        user: userCouncils.length,
        builtin: builtinCouncils.length,
        enabled: councils.filter((item) => item.enabled !== false).length
      }
    };
  }

  if (operation === 'get') {
    const rawId = argValue('--council-id') ?? argValue('--id');
    if (!rawId) throw new CouncilStoreError('COUNCIL_ID_REQUIRED', 'missing --council-id');
    const userCandidate = stripUserPrefix(rawId);
    let userCouncil;
    try {
      userCouncil = await getUserCouncil(councilsDir, userCandidate);
    } catch (error) {
      if (!(error instanceof CouncilStoreError && ['COUNCIL_ID_INVALID', 'COUNCIL_ID_RESERVED'].includes(error.code))) {
        throw error;
      }
    }
    if (userCouncil) {
      return { ok: true, council: toCouncilSummary(userCouncil) };
    }
    const builtin = findBuiltinCouncil(rawId);
    if (builtin) {
      return { ok: true, council: toCouncilSummary(builtin) };
    }
    throw new CouncilStoreError('COUNCIL_NOT_FOUND', `council "${rawId}" not found`);
  }

  if (operation === 'create') {
    const experts = await parseExpertsArg();
    const overwrite = hasFlag('--overwrite') || parseBoolArg(argValue('--overwrite')) === true;
    const enabled = hasFlag('--disabled') ? false : parseBoolArg(argValue('--enabled'));
    const roundsRaw = argValue('--rounds');
    const { council, overwritten } = await createUserCouncil(councilsDir, {
      id: argValue('--council-id') ?? argValue('--id'),
      name: argValue('--name'),
      description: argValue('--description'),
      experts,
      matches: parseListArg(argValue('--matches')),
      ...(roundsRaw !== undefined ? { rounds: Number(roundsRaw) } : {}),
      ...(argValue('--model-diversity') !== undefined ? { modelDiversity: argValue('--model-diversity') } : {}),
      ...(argValue('--model-ids') !== undefined ? { modelIds: parseListArg(argValue('--model-ids')) } : {}),
      ...(argValue('--chair-model-id') !== undefined ? { chairModelId: argValue('--chair-model-id') } : {}),
      ...(argValue('--chair-model-tier') !== undefined ? { chairModelTier: argValue('--chair-model-tier') } : {}),
      ...(enabled !== undefined ? { enabled } : {})
    }, { overwrite });
    return {
      ok: true,
      overwritten,
      council: toCouncilSummary(council)
    };
  }

  if (operation === 'update') {
    const rawId = argValue('--council-id') ?? argValue('--id');
    if (!rawId) throw new CouncilStoreError('COUNCIL_ID_REQUIRED', 'missing --council-id');
    const experts = await parseExpertsArg();
    const enabled = hasFlag('--disabled') ? false : parseBoolArg(argValue('--enabled'));
    const roundsRaw = argValue('--rounds');
    const patch = {
      ...(argValue('--name') !== undefined ? { name: argValue('--name') } : {}),
      ...(argValue('--description') !== undefined ? { description: argValue('--description') } : {}),
      ...(experts !== undefined ? { experts } : {}),
      ...(argValue('--matches') !== undefined ? { matches: parseListArg(argValue('--matches')) } : {}),
      ...(roundsRaw !== undefined ? { rounds: Number(roundsRaw) } : {}),
      ...(argValue('--model-diversity') !== undefined ? { modelDiversity: argValue('--model-diversity') } : {}),
      ...(argValue('--model-ids') !== undefined ? { modelIds: parseListArg(argValue('--model-ids')) } : {}),
      ...(argValue('--chair-model-id') !== undefined ? { chairModelId: argValue('--chair-model-id') } : {}),
      ...(argValue('--chair-model-tier') !== undefined ? { chairModelTier: argValue('--chair-model-tier') } : {}),
      ...(enabled !== undefined ? { enabled } : {})
    };
    const { council } = await updateUserCouncil(councilsDir, stripUserPrefix(rawId), patch);
    return {
      ok: true,
      council: toCouncilSummary(council)
    };
  }

  if (operation === 'delete') {
    const rawId = argValue('--council-id') ?? argValue('--id');
    if (!rawId) throw new CouncilStoreError('COUNCIL_ID_REQUIRED', 'missing --council-id');
    const removed = await deleteUserCouncil(councilsDir, stripUserPrefix(rawId));
    return {
      ok: true,
      deleted: true,
      council: toCouncilSummary(removed.council)
    };
  }

  throw new CouncilStoreError('COUNCIL_OPERATION_UNSUPPORTED', `unsupported council operation "${operation}"`);
}
