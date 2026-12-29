/**
 * Provider-neutral registry for tools that are safe to expose to the runtime.
 *
 * A tool is deliberately just a name, JSON schemas and a function.  The
 * registry does not know which model/provider requested the call and never
 * exposes the function through list(); callers only receive immutable
 * metadata.  Definitions are read-only by construction: an explicitly
 * writable definition is rejected at registration time.
 */

import { formatProcessFailureSummary, processFailureOutputTail } from './process-output-tail.mjs';
import { buildTestProcessReceipt } from './decision/build-test-verification.mjs';
import { MAX_BOUNDED_OUTPUT } from './runtime-safety-monitor.mjs';
import { createHash } from 'node:crypto';
import { cordisPlugin } from './plugins/cordis-plugin.mjs';
import { BINARY_INSPECTION_DESCRIPTION } from './binary-inspection-contract.mjs';
import { TOOL_OUTCOME_CLASSES, classifyToolFailure, isSearchCommandNoMatch } from './tool-outcome.mjs';

const OBJECT_TAG = '[object Object]';
const MAX_SCHEMA_DEPTH = 24;
const MAX_SCHEMA_NODES = 8192;
const DEFAULT_MAX_OUTPUT_BYTES = MAX_BOUNDED_OUTPUT;
const DEFAULT_MAX_OUTPUT_CHARS = MAX_BOUNDED_OUTPUT;

const SUPPORTED_SCHEMA_KEYS = new Set([
  '$schema',
  'title',
  'description',
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
  'minLength',
  'maxLength',
  'pattern',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
  'anyOf',
  'oneOf',
  'allOf'
]);

const JSON_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const DEFINITION_KEYS = new Set([
  'name',
  'id',
  'description',
  'inputSchema',
  'promptSchema',
  'outputSchema',
  'normalizeInput',
  'handler',
  'invoke',
  'execute',
  'readOnly',
  'metadata'
]);

export const TOOL_ERROR_CODES = Object.freeze({
  INVALID_DEFINITION: 'TOOL_INVALID_DEFINITION',
  INVALID_NAME: 'TOOL_INVALID_NAME',
  DUPLICATE: 'TOOL_DUPLICATE',
  NOT_FOUND: 'TOOL_NOT_FOUND',
  INVALID_SCHEMA: 'TOOL_INVALID_SCHEMA',
  UNSUPPORTED_SCHEMA: 'TOOL_UNSUPPORTED_SCHEMA',
  NON_STRICT_SCHEMA: 'TOOL_SCHEMA_NOT_STRICT',
  INVALID_INPUT: 'TOOL_INVALID_INPUT',
  INVALID_OUTPUT: 'TOOL_INVALID_OUTPUT',
  OUTPUT_TOO_LARGE: 'TOOL_OUTPUT_TOO_LARGE',
  OUTPUT_AFTER_EFFECT: 'TOOL_OUTPUT_AFTER_EFFECT',
  HANDLER_FAILED: 'TOOL_HANDLER_FAILED'
});

const isObject = (value) => value !== null && typeof value === 'object';

const isPlainObject = (value) => isObject(value)
  && Object.prototype.toString.call(value) === OBJECT_TAG
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

const isSafePropertyName = (name) => name !== '__proto__' && name !== 'prototype' && name !== 'constructor';

const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

const ownKeys = (value) => Object.keys(value);

const pathJoin = (path, key) => path ? `${path}.${key}` : key;

const clone = (value, code, message) => {
  try {
    return structuredClone(value);
  } catch {
    throw new ToolRegistryError(code, message);
  }
};

const freeze = (value, seen = new WeakSet()) => {
  if (!isObject(value) || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) freeze(child, seen);
  return Object.freeze(value);
};

const formatSafeDiagKey = (key) => {
  const clean = String(key ?? '').replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ').slice(0, 64);
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(clean) ? `.${clean}` : `[${JSON.stringify(clean)}]`;
};

export const findFirstInvalidJsonIssue = (value, path = '$', seen = new WeakSet()) => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return null;
  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? null
      : { path, valueType: 'number', reason: Number.isNaN(value) ? 'NaN' : 'non-finite number' };
  }
  if (typeof value !== 'object') {
    return { path, valueType: typeof value, reason: `unsupported type ${typeof value}` };
  }
  if (seen.has(value)) {
    return { path, valueType: Array.isArray(value) ? 'array' : 'object', reason: 'circular reference' };
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (!(i in value)) {
        seen.delete(value);
        return { path: `${path}[${i}]`, valueType: 'undefined', reason: 'sparse array hole' };
      }
      const childIssue = findFirstInvalidJsonIssue(value[i], `${path}[${i}]`, seen);
      if (childIssue) {
        seen.delete(value);
        return childIssue;
      }
    }
    seen.delete(value);
    return null;
  }
  if (!isPlainObject(value)) {
    seen.delete(value);
    const rawCtor = value?.constructor?.name;
    const ctorName = typeof rawCtor === 'string' && /^[A-Za-z0-9_$]{1,64}$/u.test(rawCtor)
      ? rawCtor
      : 'NonPlainObject';
    return { path, valueType: ctorName, reason: `non-plain object (${ctorName})` };
  }
  for (const key of ownKeys(value)) {
    const childPath = `${path}${formatSafeDiagKey(key)}`;
    if (!isSafePropertyName(key)) {
      seen.delete(value);
      return { path: childPath, valueType: 'unsafe_key', reason: `unsafe property name ${key}` };
    }
    const childIssue = findFirstInvalidJsonIssue(value[key], childPath, seen);
    if (childIssue) {
      seen.delete(value);
      return childIssue;
    }
  }
  seen.delete(value);
  return null;
};

const isJsonValue = (value) => findFirstInvalidJsonIssue(value) === null;

const jsonEqual = (left, right) => {
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
};

const safeInvocationErrorMessage = (error) => {
  const raw = error instanceof Error ? error.message : '';
  const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{1,96}$/.test(error.code)
    ? error.code
    : typeof raw === 'string' ? raw.match(/^([A-Z][A-Z0-9_]{1,96})(?::|$)/)?.[1] : undefined;
  if (!code || !/^(?:TOOL|WORKSPACE|SAFETY|EXECUTOR|BROWSER|SKILL|COUNCIL|SCHEDULE|SCOPE)_[A-Z0-9_]+$/u.test(code)) return undefined;
  const message = raw.startsWith(`${code}:`) ? raw.slice(code.length + 1) : raw;
  const normalized = message.replace(/[\u0000-\u001f\u007f\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 640);
  return normalized || undefined;
};

const safeInvocationErrorCode = (error) => {
  const raw = error instanceof Error ? error.message : '';
  const candidate = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{1,96}$/u.test(error.code)
    ? error.code
    : raw.match(/^([A-Z][A-Z0-9_]{1,96})(?::|$)/u)?.[1];
  return candidate ?? 'TOOL_ERROR';
};

const canonicalJson = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};

const digest = (value) => `sha256:${createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')}`;

const schemaError = (code, path, message) => {
  throw new ToolRegistryError(code, `${path}: ${message}`, { path });
};

const assertFiniteInteger = (value, path, name, { minimum = 0 } = {}) => {
  if (!Number.isInteger(value) || value < minimum) schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, path, `${name} must be an integer >= ${minimum}`);
};

/**
 * Validate and normalize the small JSON Schema dialect used by tools.  The
 * normalization makes object schemas strict by default; explicitly setting
 * additionalProperties to true is rejected because it defeats the registry's
 * input boundary.
 */
const normalizeSchema = (schema, path = 'schema', state = { depth: 0, nodes: 0 }) => {
  if (!isPlainObject(schema)) schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, path, 'schema must be an object');
  state.nodes += 1;
  if (state.nodes > MAX_SCHEMA_NODES) schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, path, 'schema is too large');
  if (state.depth > MAX_SCHEMA_DEPTH) schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, path, 'schema is too deep');

  for (const key of ownKeys(schema)) {
    if (!SUPPORTED_SCHEMA_KEYS.has(key)) schemaError(TOOL_ERROR_CODES.UNSUPPORTED_SCHEMA, pathJoin(path, key), 'unsupported keyword');
    if (!isSafePropertyName(key)) schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, key), 'unsafe keyword');
  }

  const output = {};
  if (hasOwn(schema, '$schema')) {
    if (typeof schema.$schema !== 'string' || schema.$schema.length > 256) schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, path, '$schema must be a short string');
    output.$schema = schema.$schema;
  }
  for (const key of ['title', 'description']) {
    if (hasOwn(schema, key)) {
      if (typeof schema[key] !== 'string' || schema[key].length > 4096) schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, key), `${key} must be a string`);
      output[key] = schema[key];
    }
  }

  if (hasOwn(schema, 'type')) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.length || types.some((type) => typeof type !== 'string' || !JSON_TYPES.has(type))) {
      schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, 'type'), 'type must be a JSON type or list of JSON types');
    }
    output.type = Array.isArray(schema.type) ? [...schema.type] : schema.type;
  }

  if (hasOwn(schema, 'properties')) {
    if (!isPlainObject(schema.properties)) schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, 'properties'), 'properties must be an object');
    const properties = {};
    for (const [key, child] of Object.entries(schema.properties)) {
      if (!isSafePropertyName(key)) schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, `properties.${key}`), 'unsafe property name');
      const childState = { depth: state.depth + 1, nodes: state.nodes };
      properties[key] = normalizeSchema(child, pathJoin(path, `properties.${key}`), childState);
      state.nodes = childState.nodes;
    }
    output.properties = properties;
  }

  if (hasOwn(schema, 'required')) {
    if (!Array.isArray(schema.required) || schema.required.some((key) => typeof key !== 'string' || !isSafePropertyName(key))) {
      schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, 'required'), 'required must be a list of safe property names');
    }
    if (new Set(schema.required).size !== schema.required.length) schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, 'required'), 'required contains duplicates');
    if (schema.properties && schema.required.some((key) => !hasOwn(schema.properties, key))) {
      schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, 'required'), 'required property is not declared');
    }
    output.required = [...schema.required];
  }

  if (hasOwn(schema, 'additionalProperties')) {
    if (schema.additionalProperties !== false) schemaError(TOOL_ERROR_CODES.NON_STRICT_SCHEMA, pathJoin(path, 'additionalProperties'), 'must be false');
    output.additionalProperties = false;
  } else if (schema.type === 'object' || (Array.isArray(schema.type) && schema.type.includes('object')) || hasOwn(schema, 'properties')) {
    output.additionalProperties = false;
  }

  if (hasOwn(schema, 'items')) {
    if (Array.isArray(schema.items)) schemaError(TOOL_ERROR_CODES.UNSUPPORTED_SCHEMA, pathJoin(path, 'items'), 'tuple schemas are unsupported');
    const childState = { depth: state.depth + 1, nodes: state.nodes };
    output.items = normalizeSchema(schema.items, pathJoin(path, 'items'), childState);
    state.nodes = childState.nodes;
  }

  if (hasOwn(schema, 'enum')) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0 || !schema.enum.every((value) => isJsonValue(value))) {
      schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, 'enum'), 'enum must be a non-empty JSON value list');
    }
    output.enum = clone(schema.enum, TOOL_ERROR_CODES.INVALID_SCHEMA, 'enum cannot be cloned');
  }
  if (hasOwn(schema, 'const')) {
    if (!isJsonValue(schema.const)) schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, 'const'), 'const must be a JSON value');
    output.const = clone(schema.const, TOOL_ERROR_CODES.INVALID_SCHEMA, 'const cannot be cloned');
  }

  const integerKeywords = [
    ['minLength', 0], ['maxLength', 0], ['minItems', 0], ['maxItems', 0],
    ['minProperties', 0], ['maxProperties', 0]
  ];
  for (const [key, minimum] of integerKeywords) {
    if (hasOwn(schema, key)) {
      assertFiniteInteger(schema[key], pathJoin(path, key), key, { minimum });
      output[key] = schema[key];
    }
  }
  for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf']) {
    if (hasOwn(schema, key)) {
      if (typeof schema[key] !== 'number' || !Number.isFinite(schema[key]) || (key === 'multipleOf' && schema[key] <= 0)) {
        schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, key), `${key} must be a finite number`);
      }
      output[key] = schema[key];
    }
  }
  if (hasOwn(schema, 'pattern')) {
    if (typeof schema.pattern !== 'string' || schema.pattern.length > 1024) schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, 'pattern'), 'pattern must be a short string');
    try { new RegExp(schema.pattern); } catch { schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, 'pattern'), 'pattern is invalid'); }
    output.pattern = schema.pattern;
  }
  if (hasOwn(schema, 'uniqueItems')) {
    if (typeof schema.uniqueItems !== 'boolean') schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, 'uniqueItems'), 'uniqueItems must be boolean');
    output.uniqueItems = schema.uniqueItems;
  }

  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    if (hasOwn(schema, key)) {
      if (!Array.isArray(schema[key]) || schema[key].length === 0) schemaError(TOOL_ERROR_CODES.INVALID_SCHEMA, pathJoin(path, key), `${key} must be a non-empty list`);
      const childState = { depth: state.depth + 1, nodes: state.nodes };
      output[key] = schema[key].map((child, index) => normalizeSchema(child, pathJoin(path, `${key}.${index}`), childState));
      state.nodes = childState.nodes;
    }
  }

  return output;
};

const typeMatches = (value, type) => {
  switch (type) {
    case 'object': return isPlainObject(value);
    case 'array': return Array.isArray(value);
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    default: return true;
  }
};

const summarizeBranchErrors = (value, branches, errors, path) => {
  const matchedTypeErrors = [];
  for (let index = 0; index < branches.length; index += 1) {
    const branch = branches[index];
    const error = errors[index];
    if (!error) continue;
    if (hasOwn(branch, 'type')) {
      const types = Array.isArray(branch.type) ? branch.type : [branch.type];
      if (types.some((type) => typeMatches(value, type))) {
        matchedTypeErrors.push(error);
      }
    } else if (!error.startsWith(`${path} must be `)) {
      matchedTypeErrors.push(error);
    }
  }
  const chosen = matchedTypeErrors.length > 0 ? matchedTypeErrors : errors.filter(Boolean);
  return [...new Set(chosen)].slice(0, 3).join('; ');
};

const formatAllowedEnum = (items) => {
  if (!Array.isArray(items) || items.length === 0 || items.length > 16) return '';
  if (!items.every((item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')) return '';
  const rendered = items.join(', ');
  return rendered.length <= 180 ? ` (allowed: ${rendered})` : '';
};

const describeJsonValueType = (value, expectedTypes = []) => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number' && !Number.isInteger(value) && expectedTypes.includes('integer') && !expectedTypes.includes('number')) {
    return 'non-integer number';
  }
  return typeof value;
};

const validateValue = (value, schema, path = 'input') => {
  if (hasOwn(schema, 'type')) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => typeMatches(value, type))) {
      return `${path} must be ${types.join(' or ')} (received ${describeJsonValueType(value, types)})`;
    }
  }
  if (hasOwn(schema, 'const') && !jsonEqual(value, schema.const)) return `${path} must equal const`; 
  if (hasOwn(schema, 'enum') && !schema.enum.some((item) => jsonEqual(value, item))) {
    return `${path} is not an allowed value${formatAllowedEnum(schema.enum)}`;
  }

  if (typeof value === 'string') {
    if (hasOwn(schema, 'minLength') && value.length < schema.minLength) return `${path} is shorter than ${schema.minLength} (length ${value.length})`;
    if (hasOwn(schema, 'maxLength') && value.length > schema.maxLength) return `${path} is longer than ${schema.maxLength} (length ${value.length})`;
    if (hasOwn(schema, 'pattern') && !new RegExp(schema.pattern).test(value)) return `${path} does not match pattern`;
  }
  if (typeof value === 'number') {
    if (hasOwn(schema, 'minimum') && value < schema.minimum) return `${path} (${value}) is below minimum (${schema.minimum})`;
    if (hasOwn(schema, 'maximum') && value > schema.maximum) return `${path} (${value}) is above maximum (${schema.maximum})`;
    if (hasOwn(schema, 'exclusiveMinimum') && value <= schema.exclusiveMinimum) return `${path} is not above exclusiveMinimum`;
    if (hasOwn(schema, 'exclusiveMaximum') && value >= schema.exclusiveMaximum) return `${path} is not below exclusiveMaximum`;
    if (hasOwn(schema, 'multipleOf') && Math.abs(value / schema.multipleOf - Math.round(value / schema.multipleOf)) > Number.EPSILON * 10) return `${path} is not a multipleOf value`;
  }
  if (Array.isArray(value)) {
    if (hasOwn(schema, 'minItems') && value.length < schema.minItems) return `${path} has too few items (${value.length}, min ${schema.minItems})`;
    if (hasOwn(schema, 'maxItems') && value.length > schema.maxItems) return `${path} has too many items (${value.length}, max ${schema.maxItems})`;
    if (schema.uniqueItems) {
      for (let index = 0; index < value.length; index += 1) {
        if (value.slice(index + 1).some((item) => jsonEqual(item, value[index]))) return `${path} must contain unique items`;
      }
    }
    if (schema.items) {
      for (let index = 0; index < value.length; index += 1) {
        const error = validateValue(value[index], schema.items, `${path}[${index}]`);
        if (error) return error;
      }
    }
  }
  if (isPlainObject(value)) {
    const keys = ownKeys(value);
    if (hasOwn(schema, 'minProperties') && keys.length < schema.minProperties) return `${path} has too few properties (${keys.length}, min ${schema.minProperties})`;
    if (hasOwn(schema, 'maxProperties') && keys.length > schema.maxProperties) return `${path} has too many properties (${keys.length}, max ${schema.maxProperties})`;
    for (const key of schema.required ?? []) {
      if (!hasOwn(value, key)) return `${path}.${key} is required`;
    }
    const properties = schema.properties ?? {};
    if (schema.additionalProperties === false) {
      const unknown = keys.find((key) => !hasOwn(properties, key));
      if (unknown !== undefined) return `${path}.${unknown} is not allowed`;
    }
    for (const [key, childSchema] of Object.entries(properties)) {
      if (hasOwn(value, key)) {
        const error = validateValue(value[key], childSchema, `${path}.${key}`);
        if (error) return error;
      }
    }
  }

  for (const key of ['allOf', 'anyOf', 'oneOf']) {
    if (!schema[key]) continue;
    const branchErrors = schema[key].map((child) => validateValue(value, child, path));
    const matches = branchErrors.filter((error) => !error).length;
    if (key === 'allOf' && matches !== schema[key].length) {
      const firstError = branchErrors.find(Boolean);
      return firstError ? `${path} does not satisfy allOf (${firstError})` : `${path} does not satisfy allOf`;
    }
    if (key === 'anyOf' && matches === 0) {
      const detail = summarizeBranchErrors(value, schema[key], branchErrors, path);
      return detail ? `${path} does not satisfy anyOf (${detail})` : `${path} does not satisfy anyOf`;
    }
    if (key === 'oneOf' && matches !== 1) {
      if (matches === 0) {
        const detail = summarizeBranchErrors(value, schema[key], branchErrors, path);
        return detail ? `${path} does not satisfy oneOf (${detail})` : `${path} does not satisfy oneOf`;
      }
      return `${path} does not satisfy oneOf (matched ${matches} schemas)`;
    }
  }
  return null;
};

const mergeSchemaAllOf = (schema) => {
  if (!isPlainObject(schema) || !Array.isArray(schema.allOf) || schema.allOf.length === 0) return schema;
  const properties = { ...(isPlainObject(schema.properties) ? schema.properties : {}) };
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  for (const branch of schema.allOf) {
    if (!isPlainObject(branch)) continue;
    if (isPlainObject(branch.properties)) Object.assign(properties, branch.properties);
    if (Array.isArray(branch.required)) branch.required.forEach((key) => required.add(key));
  }
  return {
    ...schema,
    ...(ownKeys(properties).length > 0 ? { type: schema.type ?? 'object', properties } : {}),
    ...(required.size > 0 ? { required: [...required] } : {})
  };
};

const pickObjectBranch = (schema, hintKey) => {
  if (!isPlainObject(schema)) return null;
  const resolved = mergeSchemaAllOf(schema);
  if (isPlainObject(resolved.properties)) return resolved;
  for (const key of ['anyOf', 'oneOf']) {
    if (!Array.isArray(resolved[key])) continue;
    const branches = resolved[key]
      .map((branch) => mergeSchemaAllOf(branch))
      .filter((branch) => isPlainObject(branch) && isPlainObject(branch.properties));
    if (!branches.length) continue;
    if (hintKey) {
      const matched = branches.find((branch) => hasOwn(branch.properties, hintKey));
      if (matched) return matched;
    }
    return branches[0];
  }
  return null;
};

const synthesizeMinimalSchemaExample = (rawSchema, depth = 0, maxDepth = 2) => {
  if (!isPlainObject(rawSchema)) return '<value>';
  const schema = mergeSchemaAllOf(rawSchema);
  if (hasOwn(schema, 'const')) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum.find((item) => item !== 'none') ?? schema.enum[0];
  }
  for (const unionKey of ['anyOf', 'oneOf']) {
    if (Array.isArray(schema[unionKey]) && schema[unionKey].length > 0) {
      const nonNull = schema[unionKey].filter((branch) => isPlainObject(branch) && branch.type !== 'null');
      const preferred = nonNull.find((branch) => isPlainObject(branch.properties))
        ?? nonNull.find((branch) => branch.type === 'array' || isPlainObject(branch.items))
        ?? nonNull[0]
        ?? schema[unionKey][0];
      return synthesizeMinimalSchemaExample(preferred, depth, maxDepth);
    }
  }
  const types = Array.isArray(schema.type) ? schema.type : (schema.type ? [schema.type] : []);
  const primary = types.find((type) => type !== 'null')
    ?? (isPlainObject(schema.properties) ? 'object' : isPlainObject(schema.items) ? 'array' : undefined);
  if (primary === 'object' || isPlainObject(schema.properties)) {
    if (!isPlainObject(schema.properties) || depth >= maxDepth) return {};
    const required = Array.isArray(schema.required) ? schema.required.filter((key) => hasOwn(schema.properties, key)) : [];
    const fallbackKeys = ownKeys(schema.properties)
      .filter((key) => !(key === 'type' && hasOwn(schema.properties, 'kind')))
      .slice(0, 2);
    const keys = required.length > 0 ? required : fallbackKeys;
    const out = {};
    for (const key of keys) {
      out[key] = synthesizeMinimalSchemaExample(schema.properties[key], depth + 1, maxDepth);
    }
    return out;
  }
  if (primary === 'array' || isPlainObject(schema.items)) {
    if (depth >= maxDepth || !isPlainObject(schema.items)) return [];
    return [synthesizeMinimalSchemaExample(schema.items, depth + 1, maxDepth)];
  }
  if (primary === 'integer') return typeof schema.minimum === 'number' && Number.isFinite(schema.minimum) ? Math.ceil(schema.minimum) : 1;
  if (primary === 'number') return typeof schema.minimum === 'number' && Number.isFinite(schema.minimum) ? schema.minimum : 0;
  if (primary === 'boolean') return true;
  if (primary === 'null') return null;
  if (primary === 'string') return '<string>';
  return '<value>';
};

const describeSchemaFailureDetails = (rootSchema, errorPath) => {
  if (!isPlainObject(rootSchema)) return {};
  const tokens = [];
  if (typeof errorPath === 'string' && errorPath.startsWith('input')) {
    const rest = errorPath.slice('input'.length);
    for (const match of rest.matchAll(/\.([A-Za-z0-9_$]+)|\[(\d+)\]/gu)) {
      if (match[1] !== undefined) tokens.push({ kind: 'prop', key: match[1] });
      else if (match[2] !== undefined) tokens.push({ kind: 'index', index: match[2] });
    }
  }
  let node = rootSchema;
  let objectNode = pickObjectBranch(rootSchema);
  let objectPath = 'input';
  let currentPath = 'input';
  for (const token of tokens) {
    if (token.kind === 'index') {
      const resolved = mergeSchemaAllOf(node);
      const itemSchema = isPlainObject(resolved?.items) ? resolved.items : null;
      if (!itemSchema) break;
      node = itemSchema;
      currentPath += `[${token.index}]`;
      const itemObj = pickObjectBranch(itemSchema);
      if (itemObj) {
        objectNode = itemObj;
        objectPath = currentPath;
      }
    } else {
      const candidateObj = pickObjectBranch(node, token.key);
      if (candidateObj?.properties && hasOwn(candidateObj.properties, token.key)) {
        objectNode = candidateObj;
        objectPath = currentPath;
        node = candidateObj.properties[token.key];
        currentPath += `.${token.key}`;
        const childObj = pickObjectBranch(node);
        if (childObj) {
          objectNode = childObj;
          objectPath = currentPath;
        }
      } else {
        if (candidateObj) {
          objectNode = candidateObj;
          objectPath = currentPath;
        }
        break;
      }
    }
  }
  const resolvedExactTarget = Boolean(tokens.length > 0 && currentPath === errorPath);
  if (resolvedExactTarget && isPlainObject(node)) {
    const unionList = Array.isArray(node.anyOf) ? node.anyOf : (Array.isArray(node.oneOf) ? node.oneOf : null);
    const nonNullUnion = unionList ? unionList.filter((branch) => isPlainObject(branch) && branch.type !== 'null') : [];
    const isMultiTypeUnion = nonNullUnion.length > 1 && !nonNullUnion.every((branch) => isPlainObject(branch.properties));
    if (isMultiTypeUnion || !pickObjectBranch(node)) {
      const minimalExample = synthesizeMinimalSchemaExample(node);
      return {
        targetPath: currentPath,
        ...(minimalExample !== undefined ? { minimalExample } : {})
      };
    }
  }
  const targetObj = objectNode ?? pickObjectBranch(rootSchema);
  if (!targetObj?.properties) return {};
  const allowedKeys = ownKeys(targetObj.properties).slice(0, 64);
  const requiredKeys = Array.isArray(targetObj.required)
    ? targetObj.required.filter((key) => hasOwn(targetObj.properties, key))
    : [];
  const minimalExample = synthesizeMinimalSchemaExample(targetObj);
  return {
    ...(objectPath && objectPath !== 'input' ? { targetPath: objectPath } : {}),
    ...(requiredKeys.length > 0 ? { requiredKeys } : {}),
    allowedKeys,
    ...(minimalExample !== undefined ? { minimalExample } : {})
  };
};

export class ToolRegistryError extends Error {
  constructor(code, message = '', details = undefined) {
    super(message ? `${code}:${message}` : code);
    this.name = 'ToolRegistryError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const fail = (code, message, details) => { throw new ToolRegistryError(code, message, details); };

const normalizeDefinition = (definition) => {
  if (!isPlainObject(definition)) fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'definition must be an object');
  for (const key of ownKeys(definition)) {
    if (!DEFINITION_KEYS.has(key)) fail(TOOL_ERROR_CODES.INVALID_DEFINITION, `unknown field ${key}`, { field: key });
  }
  const name = definition.name ?? definition.id;
  if (typeof name !== 'string' || name.length < 1 || name.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(name)) {
    fail(TOOL_ERROR_CODES.INVALID_NAME, 'name must be 1-128 non-whitespace characters', { name });
  }
  if (hasOwn(definition, 'name') && hasOwn(definition, 'id') && definition.name !== definition.id) {
    fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'name and id must match');
  }
  if (hasOwn(definition, 'description') && (typeof definition.description !== 'string' || definition.description.length > 4096)) {
    fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'description must be at most 4096 characters');
  }
  if (hasOwn(definition, 'readOnly') && typeof definition.readOnly !== 'boolean') {
    fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'readOnly must be boolean');
  }
  const handlers = ['handler', 'invoke', 'execute'].filter((key) => typeof definition[key] === 'function');
  if (handlers.length !== 1) fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'exactly one handler/invoke/execute function is required');
  for (const key of ['handler', 'invoke', 'execute']) {
    if (hasOwn(definition, key) && typeof definition[key] !== 'function') fail(TOOL_ERROR_CODES.INVALID_DEFINITION, `${key} must be a function`);
  }
  const inputSchema = normalizeSchema(definition.inputSchema ?? {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false
  }, 'inputSchema');
  if (!inputSchema.type || (Array.isArray(inputSchema.type) ? !inputSchema.type.includes('object') : inputSchema.type !== 'object')) {
    fail(TOOL_ERROR_CODES.INVALID_SCHEMA, 'inputSchema root must include object type');
  }
  let promptSchema;
  if (definition.promptSchema !== undefined) {
    if (!isPlainObject(definition.promptSchema) || !isJsonValue(definition.promptSchema)) {
      fail(TOOL_ERROR_CODES.INVALID_SCHEMA, 'promptSchema must be a JSON object');
    }
    const rootTypes = Array.isArray(definition.promptSchema.type) ? definition.promptSchema.type : [definition.promptSchema.type];
    if (!rootTypes.includes('object')) {
      fail(TOOL_ERROR_CODES.INVALID_SCHEMA, 'promptSchema root must include object type');
    }
    promptSchema = clone(definition.promptSchema, TOOL_ERROR_CODES.INVALID_SCHEMA, 'promptSchema cannot be cloned');
  }
  const outputSchema = definition.outputSchema === undefined ? undefined : normalizeSchema(definition.outputSchema, 'outputSchema');
  if (hasOwn(definition, 'normalizeInput') && definition.normalizeInput !== undefined && typeof definition.normalizeInput !== 'function') {
    fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'normalizeInput must be a function');
  }
  if (hasOwn(definition, 'metadata') && (!isPlainObject(definition.metadata) || !isJsonValue(definition.metadata))) {
    fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'metadata must be a JSON object');
  }
  return {
    name,
    description: definition.description ?? '',
    inputSchema,
    ...(promptSchema === undefined ? {} : { promptSchema }),
    ...(outputSchema === undefined ? {} : { outputSchema }),
    readOnly: definition.readOnly !== false,
    ...(definition.metadata === undefined ? {} : { metadata: clone(definition.metadata, TOOL_ERROR_CODES.INVALID_DEFINITION, 'metadata cannot be cloned') }),
    ...(typeof definition.normalizeInput === 'function' ? { normalizeInput: definition.normalizeInput } : {}),
    handler: definition[handlers[0]]
  };
};

const publicDefinition = (definition) => {
  const result = {
    name: definition.name,
    description: definition.description,
    inputSchema: clone(definition.inputSchema, TOOL_ERROR_CODES.INVALID_DEFINITION, 'schema cannot be cloned'),
    ...(definition.promptSchema === undefined ? {} : { promptSchema: clone(definition.promptSchema, TOOL_ERROR_CODES.INVALID_DEFINITION, 'promptSchema cannot be cloned') }),
    ...(definition.outputSchema === undefined ? {} : { outputSchema: clone(definition.outputSchema, TOOL_ERROR_CODES.INVALID_DEFINITION, 'schema cannot be cloned') }),
    readOnly: definition.readOnly,
    ...(definition.metadata === undefined ? {} : { metadata: clone(definition.metadata, TOOL_ERROR_CODES.INVALID_DEFINITION, 'metadata cannot be cloned') })
  };
  return freeze(result);
};

export class ToolRegistry {
  #tools = new Map();
  #maxOutputBytes;
  #maxOutputChars;
  #onInvocation;
  #allowSideEffects;
  #strictInvocationPersistence;
  #hiddenPredicates = [];

  constructor(options = {}) {
    if (!isPlainObject(options)) fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'options must be an object');
    const maxSize = options.maxOutputSize ?? options.maxOutputBytes;
    this.#maxOutputBytes = maxSize === undefined ? DEFAULT_MAX_OUTPUT_BYTES : maxSize;
    this.#maxOutputChars = options.maxOutputChars === undefined ? DEFAULT_MAX_OUTPUT_CHARS : options.maxOutputChars;
    this.#allowSideEffects = options.allowSideEffects === true;
    this.#strictInvocationPersistence = options.strictInvocationPersistence === true;
    if (!Number.isInteger(this.#maxOutputBytes) || this.#maxOutputBytes < 1) fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'maxOutputBytes must be a positive integer');
    if (!Number.isInteger(this.#maxOutputChars) || this.#maxOutputChars < 1) fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'maxOutputChars must be a positive integer');
    this.#onInvocation = options.onInvocation;
    if (this.#onInvocation !== undefined && typeof this.#onInvocation !== 'function') fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'onInvocation must be a function');
    const unknown = ownKeys(options).find((key) => !['maxOutputSize', 'maxOutputBytes', 'maxOutputChars', 'onInvocation', 'allowSideEffects', 'strictInvocationPersistence'].includes(key));
    if (unknown) fail(TOOL_ERROR_CODES.INVALID_DEFINITION, `unknown option ${unknown}`, { field: unknown });
  }

  register(definition) {
    const normalized = normalizeDefinition(definition);
    if (!normalized.readOnly && !this.#allowSideEffects) {
      fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'side-effect tools require allowSideEffects');
    }
    if (this.#tools.has(normalized.name)) fail(TOOL_ERROR_CODES.DUPLICATE, normalized.name, { name: normalized.name });
    this.#tools.set(normalized.name, normalized);
    return publicDefinition(normalized);
  }

  /**
   * Hide tools from the model-facing surface. A hidden tool is omitted from
   * list() and refused by invoke() with TOOL_NOT_FOUND, so a model cannot see
   * or call it; only the host can still reach it through invokeInternal().
   * The predicate is re-evaluated on every call so tools registered later
   * (plugins, MCP, browser) are covered too. Hiding never un-hides.
   */
  hide(predicate) {
    if (typeof predicate !== 'function') fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'hide predicate must be a function');
    this.#hiddenPredicates.push(predicate);
  }

  isHidden(name) {
    const tool = typeof name === 'string' ? this.#tools.get(name) : undefined;
    if (!tool) return false;
    const definition = publicDefinition(tool);
    return this.#hiddenPredicates.some((predicate) => {
      try { return predicate(definition) === true; } catch { return true; }
    });
  }

  list() {
    return [...this.#tools.values()].filter((tool) => !this.isHidden(tool.name)).map(publicDefinition);
  }

  async invoke(name, input = {}, context = undefined) {
    return this.#invoke(name, input, context, { allowHidden: false });
  }

  /** Host-only path that may reach hidden tools. Never hand this to a model. */
  async invokeInternal(name, input = {}, context = undefined) {
    return this.#invoke(name, input, context, { allowHidden: true });
  }

  async #invoke(name, input = {}, context = undefined, { allowHidden = false } = {}) {
    const startedAt = Date.now();
    const suppressOnInvocation = context?.suppressOnInvocation === true;
    const handlerContext = context && typeof context === 'object' && 'suppressOnInvocation' in context
      ? (() => {
          const { suppressOnInvocation: _ignored, ...rest } = context;
          return rest;
        })()
      : context;
    let inputDigest;
    let invocationCallbackFailed = false;
    try {
      if (typeof name !== 'string' || !this.#tools.has(name)) fail(TOOL_ERROR_CODES.NOT_FOUND, String(name), { name });
      if (!allowHidden && this.isHidden(name)) fail(TOOL_ERROR_CODES.NOT_FOUND, String(name), { name, hidden: true });
      const tool = this.#tools.get(name);
      const safeInput = clone(input, TOOL_ERROR_CODES.INVALID_INPUT, 'input must be cloneable');
      if (!isJsonValue(safeInput)) fail(TOOL_ERROR_CODES.INVALID_INPUT, 'input must be JSON data');
      inputDigest = digest(safeInput);
      const effectiveInput = typeof tool.normalizeInput === 'function'
        ? clone(tool.normalizeInput(safeInput), TOOL_ERROR_CODES.INVALID_INPUT, 'normalized input must be cloneable')
        : safeInput;
      if (!isJsonValue(effectiveInput)) fail(TOOL_ERROR_CODES.INVALID_INPUT, 'input must be JSON data');
      const inputError = validateValue(effectiveInput, tool.inputSchema, 'input');
      if (inputError) {
        const path = inputError.split(' ')[0];
        const schemaDetails = describeSchemaFailureDetails(tool.inputSchema, path);
        fail(TOOL_ERROR_CODES.INVALID_INPUT, inputError, { name, path, ...schemaDetails });
      }

      let value;
      try {
        value = await tool.handler(effectiveInput, handlerContext);
      } catch (error) {
        if (error instanceof ToolRegistryError) throw error;
        // Preserve structured probe/domain codes (WORKSPACE_*, EXCERPT_*, SAFETY_*, …).
        // Collapsing them to TOOL_HANDLER_FAILED hid recoverable focus/path misses
        // and let task-runner hard-stop on TOOL_REPEATED_FAILURE (freeze-harness-t1-green-r1 §1.1).
        const fromCode = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{1,96}$/.test(error.code)
          ? error.code
          : undefined;
        const fromMessage = typeof error?.message === 'string'
          ? error.message.match(/^([A-Z][A-Z0-9_]{1,96})(?::|$)/)?.[1]
          : undefined;
        const code = fromCode ?? fromMessage;
        const details = isPlainObject(error?.details) ? error.details : undefined;
        if (code) {
          const rawMsg = typeof error?.message === 'string' ? error.message : '';
          const causeCode = typeof error?.causeCode === 'string' && /^[A-Z0-9_]{2,64}$/u.test(error.causeCode.trim())
            ? error.causeCode.trim()
            : typeof error?.cause?.code === 'string' && /^[A-Z0-9_]{2,64}$/u.test(error.cause.code.trim())
              ? error.cause.code.trim()
              : undefined;
          const detailMsg = rawMsg.startsWith(`${code}:`)
            ? rawMsg.slice(code.length + 1)
            : rawMsg.includes(':')
              ? rawMsg.slice(rawMsg.indexOf(':') + 1)
              : (causeCode ?? '');
          const wrapped = new ToolRegistryError(code, detailMsg, details);
          if (causeCode) wrapped.causeCode = causeCode;
          if (error?.timedOut === true) wrapped.timedOut = true;
          if (Number.isInteger(error?.timeoutMs) && error.timeoutMs >= 1) wrapped.timeoutMs = error.timeoutMs;
          throw wrapped;
        }
        throw new ToolRegistryError(TOOL_ERROR_CODES.HANDLER_FAILED, 'handler failed', { name });
      }
      const failAfterEffect = (code, message, details = {}) => {
        if (tool.readOnly === false && (code === TOOL_ERROR_CODES.INVALID_OUTPUT || code === TOOL_ERROR_CODES.OUTPUT_TOO_LARGE)) {
          fail(TOOL_ERROR_CODES.OUTPUT_AFTER_EFFECT, message, { name, cause: code, ...(details.path ? { path: details.path } : {}) });
        }
        fail(code, message, { name, ...details });
      };
      const invalidJson = findFirstInvalidJsonIssue(value);
      if (invalidJson) {
        failAfterEffect(
          TOOL_ERROR_CODES.INVALID_OUTPUT,
          `output must be JSON data (at ${invalidJson.path}: ${invalidJson.reason})`,
          { path: invalidJson.path, valueType: invalidJson.valueType, reason: invalidJson.reason }
        );
      }
      let serialized;
      try {
        serialized = JSON.stringify(value);
      } catch {
        failAfterEffect(TOOL_ERROR_CODES.INVALID_OUTPUT, 'output is not serializable');
      }
      const bytes = Buffer.byteLength(serialized, 'utf8');
      if (bytes > this.#maxOutputBytes || serialized.length > this.#maxOutputChars) {
        failAfterEffect(TOOL_ERROR_CODES.OUTPUT_TOO_LARGE, 'output exceeds configured limit', {
          bytes,
          chars: serialized.length,
          maxBytes: this.#maxOutputBytes,
          maxChars: this.#maxOutputChars
        });
      }
      if (tool.outputSchema) {
        const outputError = validateValue(value, tool.outputSchema, 'output');
        if (outputError) failAfterEffect(TOOL_ERROR_CODES.INVALID_OUTPUT, outputError, { path: outputError.split(' ')[0] });
      }
      let result;
      try {
        result = clone(value, TOOL_ERROR_CODES.INVALID_OUTPUT, 'output cannot be cloned');
      } catch (error) {
        if (error instanceof ToolRegistryError && tool.readOnly === false
          && error.code === TOOL_ERROR_CODES.INVALID_OUTPUT) {
          fail(TOOL_ERROR_CODES.OUTPUT_AFTER_EFFECT, error.message.includes(':') ? error.message.slice(error.code.length + 1) : error.message,
            { name, cause: TOOL_ERROR_CODES.INVALID_OUTPUT });
        }
        throw error;
      }
      if (this.#onInvocation && !suppressOnInvocation) {
        // A valid result with ok:false (e.g. a timed-out process) is an
        // operation failure — never record it as a successful invocation.
        const processTool = ['shell.execute', 'test.execute'].includes(name);
        const searchNoMatch = processTool && value?.ok === false && isSearchCommandNoMatch({
          toolName: name,
          command: safeInput?.command,
          args: safeInput?.args,
          exitCode: value?.exitCode,
          timedOut: value?.timedOut,
          aborted: value?.aborted,
          stderr: value?.stderr
        });
        const outputTail = processTool && value?.ok === false && !searchNoMatch
          ? processFailureOutputTail(value)
          : '';
        const processFailureReceipt = processTool && value?.ok === false && !searchNoMatch
          ? buildTestProcessReceipt({
              tool: name,
              request: safeInput,
              output: value,
              startedAtMs: startedAt,
              endedAtMs: Date.now(),
              outputDigest: digest(value)
            })
          : undefined;
        const failureSummary = processTool && value?.ok === false && !searchNoMatch
          ? formatProcessFailureSummary(value, processFailureReceipt ?? {})
          : '';
        const valueErrorCode = value?.ok === false && typeof value?.errorCode === 'string' && /^[A-Z][A-Z0-9_]{1,96}$/u.test(value.errorCode)
          ? value.errorCode
          : undefined;
        const resolvedErrorCode = searchNoMatch ? 'SEARCH_NO_MATCH' : valueErrorCode;
        const resolvedOutcomeClass = searchNoMatch
          ? TOOL_OUTCOME_CLASSES.EXPECTED_MISS
          : value?.ok === false
            ? (typeof value?.outcomeClass === 'string' && value.outcomeClass
                ? value.outcomeClass
                : (resolvedErrorCode ? classifyToolFailure({ errorCode: resolvedErrorCode }) : undefined))
            : undefined;
        const valueMessage = value?.ok === false && typeof value?.message === 'string' && value.message.trim()
          ? value.message.trim().slice(0, 400)
          : undefined;
        const valueNextAction = value?.ok === false && typeof value?.nextAction === 'string' && value.nextAction.trim()
          ? value.nextAction.trim().slice(0, 120)
          : undefined;
        const valueHttpStatus = value?.ok === false && Number.isInteger(value?.status) && value.status >= 100 && value.status <= 599
          ? value.status
          : undefined;
        const valueReason = value?.ok === false && typeof value?.reason === 'string' && value.reason.trim()
          ? value.reason.trim().slice(0, 200)
          : undefined;
        const valueCauseCode = value?.ok === false && typeof value?.causeCode === 'string' && /^[A-Z0-9_]{2,64}$/u.test(value.causeCode.trim())
          ? value.causeCode.trim()
          : undefined;
        const summary = Object.freeze({
          name,
          ok: value?.ok === false ? false : true,
          inputDigest,
          outputDigest: digest(value),
          outputBytes: bytes,
          outputChars: serialized.length,
          ...(processTool && typeof safeInput?.command === 'string' && safeInput.command
            ? { command: safeInput.command.slice(0, 500) } : {}),
          ...(processTool && Array.isArray(safeInput?.args)
            ? { args: safeInput.args.slice(0, 64).map((part) => String(part).slice(0, 300)) } : {}),
          ...(processTool && typeof safeInput?.cwd === 'string' && safeInput.cwd
            ? { cwd: safeInput.cwd.slice(0, 300) } : {}),
          ...(typeof safeInput?.path === 'string' && safeInput.path ? { path: safeInput.path.slice(0, 512) } : {}),
          ...networkSummaryFields(name, safeInput),
          ...(resolvedErrorCode ? { errorCode: resolvedErrorCode } : {}),
          ...(valueCauseCode ? { causeCode: valueCauseCode } : {}),
          ...(resolvedOutcomeClass ? { outcomeClass: resolvedOutcomeClass } : {}),
          ...(valueMessage ? { message: valueMessage } : {}),
          ...(valueNextAction ? { nextAction: valueNextAction } : {}),
          ...(valueHttpStatus !== undefined ? { httpStatus: valueHttpStatus } : {}),
          ...(valueReason ? { reason: valueReason } : {}),
          ...(failureSummary ? { failureSummary } : {}),
          ...(outputTail ? { outputTail } : {}),
          ...(value?.timedOut === true ? { timedOut: true } : {}),
          ...(value?.aborted === true ? { aborted: true } : {}),
          ...(value?.circuitBroken === true ? { circuitBroken: true } : {}),
          ...(Number.isInteger(value?.consecutiveFailures) && value.consecutiveFailures >= 1
            ? { consecutiveFailures: value.consecutiveFailures } : {}),
          ...(Number.isInteger(value?.timeoutMs) && value.timeoutMs >= 1 ? { timeoutMs: value.timeoutMs } : {}),
          ...(Number.isInteger(value?.exitCode) ? { exitCode: value.exitCode } : {}),
          ...(Number.isInteger(value?.processDurationMs) && value.processDurationMs >= 0 ? { processDurationMs: value.processDurationMs } : {}),
          ...(typeof handlerContext?.toolCallId === 'string' && /^[A-Za-z0-9._:/-]{1,160}$/u.test(handlerContext.toolCallId.trim())
            ? { toolCallId: handlerContext.toolCallId.trim() } : {}),
          ...(Number.isInteger(value?.httpDurationMs) && value.httpDurationMs >= 0 ? { httpDurationMs: value.httpDurationMs } : {}),
          ...(Number.isInteger(value?.redirectHops) && value.redirectHops >= 1 ? { redirectHops: value.redirectHops } : {}),
          durationMs: Math.max(0, Date.now() - startedAt)
        });
        try { await this.#onInvocation(summary); } catch (error) {
          invocationCallbackFailed = true;
          if (this.#strictInvocationPersistence) throw new ToolRegistryError('TOOL_INVOCATION_PERSIST_FAILED', 'invocation persistence failed', { name });
        }
      }
      return result;
    } catch (error) {
      if (this.#onInvocation && !invocationCallbackFailed && !suppressOnInvocation) {
        const processTool = ['shell.execute', 'test.execute'].includes(name);
        const errorCauseCode = typeof error?.causeCode === 'string' && /^[A-Z0-9_]{2,64}$/u.test(error.causeCode.trim())
          ? error.causeCode.trim()
          : typeof error?.cause?.code === 'string' && /^[A-Z0-9_]{2,64}$/u.test(error.cause.code.trim())
            ? error.cause.code.trim()
            : undefined;
        const summary = Object.freeze({
          name: typeof name === 'string' ? name : String(name),
          ok: false,
          ...(inputDigest ? { inputDigest } : {}),
          ...(processTool && typeof input?.command === 'string' && input.command
            ? { command: input.command.slice(0, 500) } : {}),
          ...(processTool && Array.isArray(input?.args)
            ? { args: input.args.slice(0, 64).map((part) => String(part).slice(0, 300)) } : {}),
          ...(processTool && typeof input?.cwd === 'string' && input.cwd
            ? { cwd: input.cwd.slice(0, 300) } : {}),
          ...(typeof input?.path === 'string' && input.path ? { path: input.path.slice(0, 512) } : {}),
          ...networkSummaryFields(name, input),
          errorCode: safeInvocationErrorCode(error),
          ...(errorCauseCode ? { causeCode: errorCauseCode } : {}),
          ...(error?.timedOut === true ? { timedOut: true } : {}),
          ...(Number.isInteger(error?.timeoutMs) && error.timeoutMs >= 1 ? { timeoutMs: error.timeoutMs } : {}),
          ...(safeInvocationErrorMessage(error) ? { message: safeInvocationErrorMessage(error) } : {}),
          ...(typeof error?.details?.path === 'string' ? { path: error.details.path.slice(0, 512) } : {}),
          outcomeClass: classifyToolFailure({ errorCode: safeInvocationErrorCode(error) }),
          durationMs: Math.max(0, Date.now() - startedAt)
        });
        try { await this.#onInvocation(summary); } catch (callbackError) {
          if (this.#strictInvocationPersistence) throw new ToolRegistryError('TOOL_INVOCATION_PERSIST_FAILED', 'invocation persistence failed', { name: summary.name });
        }
      }
      throw error;
    }
  }

  call(name, input = {}) {
    return this.invoke(name, input);
  }

  has(name) {
    return typeof name === 'string' && this.#tools.has(name);
  }
}

const networkSummaryFields = (name, input) => {
  if (!input || typeof input !== 'object') return {};
  if (name === 'network.request') {
    const host = typeof input.host === 'string' && input.host.trim() ? input.host.trim().slice(0, 253) : '';
    if (!host) return {};
    const scheme = typeof input.scheme === 'string' && input.scheme.trim() ? input.scheme.trim().slice(0, 16) : 'https';
    const port = Number.isInteger(input.port) && input.port >= 1 && input.port <= 65535 ? input.port : undefined;
    const method = typeof input.method === 'string' && input.method.trim() ? input.method.trim().toUpperCase().slice(0, 16) : 'GET';
    const rawPath = typeof input.path === 'string' && input.path.trim() ? input.path.trim().slice(0, 2048) : '/';
    const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    return {
      host,
      ...(port ? { port } : {}),
      scheme,
      method,
      path: normalizedPath,
      url: `${scheme}://${host}${port ? `:${port}` : ''}${normalizedPath}`.slice(0, 2048)
    };
  }
  if ((name === 'web.fetch' || name === 'browser.open') && typeof input.url === 'string' && input.url.trim()) {
    return { url: input.url.trim().slice(0, 2048) };
  }
  if (name === 'web.search' && typeof input.query === 'string' && input.query.trim()) {
    return {
      query: input.query.trim().slice(0, 240),
      ...(typeof input.engine === 'string' && input.engine.trim() ? { engine: input.engine.trim().slice(0, 40) } : {})
    };
  }
  if (name === 'browser.interact') {
    const browserAction = [input.action, input.ref || input.selector || input.text || input.key]
      .filter((part) => typeof part === 'string' && part.trim())
      .join(' ')
      .trim()
      .slice(0, 160);
    return browserAction ? { browserAction } : {};
  }
  return {};
};

export const createToolRegistry = (options) => new ToolRegistry(options);

export const registerReadonlyWorkspaceTools = (registry, workspace) => {
  if (!(registry instanceof ToolRegistry)) fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'registry must be a ToolRegistry');
  if (!workspace || typeof workspace.list !== 'function' || typeof workspace.read !== 'function') {
    fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'workspace must expose list() and read()');
  }
  registry.register({
    name: 'workspace.list',
    description: 'List visible entries in a directory. An empty path selects the workspace root. Generated or cache directories such as node_modules, target, target-*, and dist are included when they exist, with contentsOmitted:true. That flag means the directory is present and its children were not expanded; it does not mean the directory is missing. Call list on that exact path to see its children.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', maxLength: 512 }
      },
      required: [],
      additionalProperties: false
    },
    handler: ({ path = '' }) => workspace.list(path)
  });
  registry.register({
    name: 'workspace.read',
    description: 'Read a bounded text window. For larger results, use offsetChars to read the next window.'
      + (typeof workspace.readLines === 'function' ? ' Pass startLine (and optional endLine) to read 1-based line-numbered lines, which pairs directly with workspace.grep line numbers.' : '')
      + (typeof workspace.readForInspection === 'function' ? ' For a .pptx, read the file directly to obtain its SHA-256 digest, slide and ZIP entry counts, and searchable slide text excerpts.' : '')
      + (typeof workspace.readMatching === 'function' ? ' To locate a named function or known text, pass findText (literal, not regex) and a small maxChars instead of scanning every page. Returns found and the actual offsetChars of the first match at or after the requested offset. Continue from returned offsetChars + content.length; a missing match returns found:false and empty content.' : ''),
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 512 },
        maxChars: { type: 'integer', minimum: 1, maximum: 32768 },
        offsetChars: { type: 'integer', minimum: 0 },
        ...(typeof workspace.readLines === 'function' ? {
          startLine: { type: 'integer', minimum: 1 },
          endLine: { type: 'integer', minimum: 1 }
        } : {}),
        ...(typeof workspace.readMatching === 'function' ? { findText: { type: 'string', minLength: 1, maxLength: 512 } } : {})
      },
      required: ['path'],
      additionalProperties: false
    },
    handler: ({ path, maxChars = 32768, offsetChars = 0, startLine, endLine, findText }) => {
      if ((startLine !== undefined || endLine !== undefined) && typeof workspace.readLines === 'function') {
        return workspace.readLines(path, startLine ?? 1, endLine, maxChars);
      }
      if (typeof workspace.readForInspection === 'function') return workspace.readForInspection(path, maxChars, offsetChars, findText);
      return findText === undefined ? workspace.read(path, maxChars, offsetChars) : workspace.readMatching(path, findText, maxChars, offsetChars);
    }
  });
  if (typeof workspace.readMany === 'function') registry.register({
    name: 'workspace.read_many',
    description: 'Read bounded text windows from up to 10 files (or line-ranged items with startLine/endLine) in a single round after workspace.find, workspace.grep, or workspace.symbols to eliminate multi-round latency. Total batch output is bounded to 24000 characters; missing or binary files report inline errorCode without aborting valid files.',
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    inputSchema: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: { type: 'string', minLength: 1, maxLength: 512 }
        },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', minLength: 1, maxLength: 512 },
              startLine: { type: 'integer', minimum: 1 },
              endLine: { type: 'integer', minimum: 1 },
              maxChars: { type: 'integer', minimum: 200, maximum: 16384 }
            },
            required: ['path'],
            additionalProperties: false
          }
        },
        maxCharsPerFile: { type: 'integer', minimum: 200, maximum: 16384 },
        includeLineNumbers: { type: 'boolean' }
      },
      required: [],
      additionalProperties: false
    },
    handler: (input) => workspace.readMany(input)
  });
  if (typeof workspace.grep === 'function') registry.register({
    name: 'workspace.grep',
    description: 'Search one literal/regex query or multiple terms (queries array, up to 8 terms in a single scan) across files or inside a single file, returning matching paths, 1-based line numbers, line text, optional contextLines (0-20), and queryCounts when multi-term. Ranks implementation source directories ahead of tests, docs, and HTML/Markdown artifacts, and automatically skips node_modules, .git, .codex-tmp, dist, target, and binary files. Prefer this over guessing findText when locating symbols, CSS classes, or strings.',
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 512 },
        queries: {
          type: 'array',
          minItems: 1,
          maxItems: 8,
          items: { type: 'string', minLength: 1, maxLength: 256 },
          description: 'Optional list of 1-8 search terms to match in one pass instead of serializing multiple workspace.grep calls.'
        },
        path: { type: 'string', maxLength: 512 },
        isRegex: { type: 'boolean' },
        caseSensitive: { type: 'boolean' },
        glob: { type: 'string', maxLength: 256 },
        maxMatches: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum number of matching lines to return (1-100).' },
        contextLines: { type: 'integer', minimum: 0, maximum: 20, description: 'Number of context lines before and after each match (0-20).' }
      },
      required: ['query'],
      additionalProperties: false
    },
    normalizeInput: (raw) => {
      if (raw && typeof raw === 'object' && !Array.isArray(raw)
        && raw.query === undefined
        && Array.isArray(raw.queries) && raw.queries.length > 0
        && typeof raw.queries[0] === 'string') {
        return { ...raw, query: raw.queries[0] };
      }
      return raw;
    },
    handler: (input) => workspace.grep(input)
  });
  if (typeof workspace.find === 'function') registry.register({
    name: 'workspace.find',
    description: 'Recursively find files or directories in the workspace by filename substring or glob pattern (for example "*.ts", "styles.css", or "src/**/main.*"). Automatically skips node_modules, .git, .codex-tmp, dist, and target.',
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', maxLength: 256 },
        path: { type: 'string', maxLength: 512 },
        maxResults: { type: 'integer', minimum: 1, maximum: 200 }
      },
      required: [],
      additionalProperties: false
    },
    handler: (input) => workspace.find(input)
  });
  if (typeof workspace.inspectBinary === 'function') registry.register({
    name: 'workspace.inspect_binary',
    description: BINARY_INSPECTION_DESCRIPTION,
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    inputSchema: { type: 'object', properties: { path: { type: 'string', minLength: 1, maxLength: 512 } }, required: ['path'], additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: {
        schemaVersion: { type: 'string' }, path: { type: 'string' }, format: { type: 'string' },
        sizeBytes: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }, mz: { type: 'string' }, peSignature: { type: 'string' },
        peOffset: { type: 'integer', minimum: 0 }, optionalHeaderMagic: { type: 'integer' },
        bits: { type: 'integer' }, machineCode: { type: 'integer', minimum: 0 }, machineHex: { type: 'string' },
        architecture: { type: 'string' }, dll: { type: 'boolean' },
        executable: { type: 'boolean' }, characteristicsCode: { type: 'integer', minimum: 0, maximum: 65535 },
        subsystemCode: { type: 'integer', minimum: 0 }, subsystem: { type: 'string' },
        sectionCount: { type: 'integer', minimum: 0 }
      },
      required: ['schemaVersion', 'path', 'format', 'sizeBytes', 'mz', 'peSignature', 'peOffset', 'optionalHeaderMagic', 'bits', 'machineCode', 'machineHex', 'architecture', 'dll', 'subsystemCode', 'subsystem', 'sectionCount', 'executable', 'characteristicsCode'],
      additionalProperties: false
    },
    handler: ({ path }) => workspace.inspectBinary(path)
  });
  if (typeof workspace.outline === 'function') registry.register({
    name: 'workspace.outline',
    description: 'Extract a compact code outline (language, total line count, functions/classes/methods/structs/exports with 1-based line ranges and signatures, plus imports with resolved in-workspace paths) for one source or markdown file without reading the entire body. Use this before reading large unfamiliar files.',
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 512 },
        maxSymbols: { type: 'integer', minimum: 1, maximum: 160 }
      },
      required: ['path'],
      additionalProperties: false
    },
    handler: ({ path, maxSymbols = 100 }) => workspace.outline({ path, maxSymbols })
  });
  if (typeof workspace.symbols === 'function') registry.register({
    name: 'workspace.symbols',
    description: 'Search structured symbol definitions (functions, classes, methods, interfaces, types, enums, structs, variables) either inside one file (pass path) or across the entire workspace/directory (omit path or pass a directory with a non-empty query). Ranks exact exported implementation definitions ahead of substring/test matches.',
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', maxLength: 512 },
        query: { type: 'string', minLength: 1, maxLength: 256 },
        kind: { type: 'string', enum: ['all', 'function', 'class', 'method', 'interface', 'type', 'enum', 'struct', 'variable'] },
        maxSymbols: { type: 'integer', minimum: 1, maximum: 160 }
      },
      required: [],
      additionalProperties: false
    },
    handler: (input = {}) => workspace.symbols(input)
  });
  if (typeof workspace.readMatching === 'function' || typeof workspace.focusSymbol === 'function') registry.register({
    name: 'workspace.focus',
    description: 'Extract current source data around either a named symbol definition (pass `symbol`, returning 1-based line-numbered definition range plus the file symbol outline—preferred when a name appears at both definition and call sites) OR one unique literal locator (pass `findText`). Returns the full-file SHA-256 digest and bounded untrusted source data. A missing or ambiguous locator returns found:false with errorCode, matchCount, nextAction, and (when ambiguous) symbolDefinitions when matched. The digest can be used as expectedDigest for a subsequent file patch/write.',
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 512 },
        findText: { type: 'string', minLength: 1, maxLength: 512 },
        ...(typeof workspace.focusSymbol === 'function' ? {
          symbol: { type: 'string', minLength: 1, maxLength: 256 },
          contextLines: { type: 'integer', minimum: 3, maximum: 120 }
        } : {}),
        maxChars: { type: 'integer', minimum: 1, maximum: 6000 }
      },
      required: ['path'],
      additionalProperties: false
    },
    handler: ({ path, findText, symbol, contextLines = 20, maxChars = 2000 }) => {
      if (symbol !== undefined && typeof workspace.focusSymbol === 'function') {
        return workspace.focusSymbol(path, { symbol, findText, contextLines, maxChars });
      }
      if (findText === undefined) {
        throw new Error('TOOL_INVALID_INPUT: provide either symbol or findText');
      }
      return workspace.readMatching(path, findText, maxChars, 0, true);
    }
  });
  if (typeof workspace.gitLog === 'function') registry.register({
    name: 'workspace.git_log',
    description: 'Read-only Git history and working-tree summary for the authorized workspace repository (no shell execution or approval required). Returns branch, HEAD short hash, recent commits (date, subject, and optional per-commit file stats), optional date-bounded period summary (since/until in YYYY-MM or YYYY-MM-DD + includeSummary=true returning totalCommits, firstCommitDate, lastCommitDate, monthly commit cadence byMonth, and topAreas touched), and bounded dirty worktree status (sensitive/excluded paths omitted). Use this early when auditing current architecture, summarizing annual/yearly project deliverables, verifying whether docs lag behind recent refactors, or checking active uncommitted edits.',
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', maxLength: 512 },
        limit: { type: 'integer', minimum: 1, maximum: 30 },
        since: { type: 'string', pattern: '^\\d{4}-\\d{2}(?:-\\d{2})?$', maxLength: 16 },
        until: { type: 'string', pattern: '^\\d{4}-\\d{2}(?:-\\d{2})?$', maxLength: 16 },
        includeStats: { type: 'boolean' },
        includeStatus: { type: 'boolean' },
        includeSummary: { type: 'boolean' }
      },
      required: [],
      additionalProperties: false
    },
    handler: (input = {}) => workspace.gitLog(input)
  });
  if (typeof workspace.gitDiff === 'function') registry.register({
    name: 'workspace.git_diff',
    description: 'Read-only Git unified diff for uncommitted working-tree edits, staged index changes (staged=true), or a commit/range ref (sensitive/excluded paths omitted). Use alongside workspace.git_log to inspect exact recent or uncommitted regressions without shell execution.',
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', maxLength: 512 },
        ref: { type: 'string', maxLength: 80 },
        staged: { type: 'boolean' },
        statOnly: { type: 'boolean' },
        contextLines: { type: 'integer', minimum: 0, maximum: 15 },
        maxChars: { type: 'integer', minimum: 200, maximum: 48000 }
      },
      required: [],
      additionalProperties: false
    },
    handler: (input = {}) => workspace.gitDiff(input)
  });
  if (typeof workspace.repoOverview === 'function') registry.register({
    name: 'workspace.repo_overview',
    description: 'Read-only structural map of the workspace or a subdirectory in one call: returns directory counts, recursive file totals, top extensions, key entry/manifest files up to maxDepth (1-4), planning/progress/gap/roadmap/ADR docs (planningDocs when present), omitted build/cache dirs, and optional exact line counts & SHA-256 digests for up to 20 files via lineCountPaths. Prefer this over many sequential workspace.list calls when mapping live architecture, inventorying project plans/gaps for annual reviews, or verifying doc claims (such as entrypoint size or module splits).',
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', maxLength: 512 },
        maxDepth: { type: 'integer', minimum: 1, maximum: 4 },
        lineCountPaths: {
          type: 'array',
          maxItems: 20,
          items: { type: 'string', minLength: 1, maxLength: 512 }
        }
      },
      required: [],
      additionalProperties: false
    },
    handler: (input = {}) => workspace.repoOverview(input)
  });
  if (typeof workspace.impact === 'function') registry.register({
    name: 'workspace.impact',
    description: 'Analyze reverse dependencies and edit impact for one workspace file (and optional symbol) in a single read-only call: returns exportedSymbols, outgoingImports, reverse importers, ranked symbol references (definition vs import vs call_or_ref), and scored relatedTests covering the target. Run this before modifying shared modules, exported APIs, schemas, or allowlists.',
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 512 },
        symbol: { type: 'string', minLength: 1, maxLength: 256 },
        maxImporters: { type: 'integer', minimum: 1, maximum: 60 },
        maxReferences: { type: 'integer', minimum: 1, maximum: 80 },
        maxRelatedTests: { type: 'integer', minimum: 1, maximum: 30 }
      },
      required: ['path'],
      additionalProperties: false
    },
    handler: (input = {}) => workspace.impact(input)
  });
  return registry;
};

export const createReadonlyToolRegistry = (workspace, options = {}) => {
  if (workspace === undefined) return new ToolRegistry(options);
  const { registry: providedRegistry, ...registryOptions } = options;
  const registry = providedRegistry ?? new ToolRegistry({
    maxOutputBytes: MAX_BOUNDED_OUTPUT,
    maxOutputChars: MAX_BOUNDED_OUTPUT,
    ...registryOptions
  });
  return registerReadonlyWorkspaceTools(registry, workspace);
};

/** Expose a registry through Cordis without coupling tools to a provider. */
export const toolRegistryPlugin = (registry = new ToolRegistry()) => {
  if (!(registry instanceof ToolRegistry)) fail(TOOL_ERROR_CODES.INVALID_DEFINITION, 'registry must be a ToolRegistry');
  return cordisPlugin((ctx) => {
    ctx.provide('toolRegistry', registry);
  }, 'tool-registry');
};

export const validateToolInput = (input, schema) => {
  const normalized = normalizeSchema(schema, 'schema');
  const safeInput = clone(input, TOOL_ERROR_CODES.INVALID_INPUT, 'input must be cloneable');
  if (!isJsonValue(safeInput)) return { valid: false, error: 'input must be JSON data' };
  const error = validateValue(safeInput, normalized, 'input');
  if (!error) return { valid: true };
  const path = error.split(' ')[0];
  return { valid: false, error, ...describeSchemaFailureDetails(normalized, path) };
};
