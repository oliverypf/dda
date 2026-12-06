// Host `dda connector` command handler and runtime prompt guidance for DDA connectors.
// Connectors live in `<configDir>/connectors.json` with credentials isolated in
// `<configDir>/connector-secrets.json` or referenced via `env:<VAR>`.

import { arg, argValue, currentArgs, hasFlag } from './host/cli-args-and-commands.mjs';
import {
  CONNECTOR_TEMPLATES,
  ConnectorStoreError,
  createConnector,
  defaultConnectorSecretsPath,
  defaultConnectorsConfigPath,
  deleteConnector,
  deleteConnectorSecret,
  getConnector,
  listConnectors,
  loadConnectorSecrets,
  loadConnectorsConfig,
  setConnectorSecret,
  updateConnector,
  validateConnectorId
} from './connector-store.mjs';
import { testConnectorConnection } from './connector-host.mjs';

const parseJsonArg = (raw, fieldName) => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `${fieldName} must be valid JSON`);
  }
};

const parseBooleanFlag = (raw) => {
  if (raw === undefined) return undefined;
  const text = String(raw).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(text)) return true;
  if (['false', '0', 'no', 'off'].includes(text)) return false;
  throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `invalid boolean "${raw}"`);
};

const parseStringArrayArg = (raw, fieldName) => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const trimmed = String(raw).trim();
  if (trimmed.startsWith('[')) {
    const parsed = parseJsonArg(trimmed, fieldName);
    if (!Array.isArray(parsed)) throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', `${fieldName} must be an array`);
    return parsed.map((item) => String(item));
  }
  return trimmed.split(',').map((item) => item.trim()).filter(Boolean);
};

const resolveOperation = () => {
  const explicit = argValue('--operation');
  if (explicit) return explicit.trim().toLowerCase();
  const positional = currentArgs().find((token) => !token.startsWith('-'));
  return (positional ?? 'list').trim().toLowerCase();
};

const resolveConnectorPaths = () => {
  const configPath = arg('--connectors-config', '') || defaultConnectorsConfigPath();
  const secretsPath = defaultConnectorSecretsPath();
  return { configPath, secretsPath };
};

const buildDraftFromFlags = (base = {}) => {
  const draft = structuredClone(base);
  const jsonPayload = argValue('--config-json');
  if (jsonPayload) {
    const parsed = parseJsonArg(jsonPayload, '--config-json');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ConnectorStoreError('CONNECTOR_CONFIG_INVALID', '--config-json must be an object');
    }
    Object.assign(draft, parsed);
  }
  const connectorId = argValue('--connector-id');
  if (connectorId !== undefined) draft.id = connectorId;
  const name = argValue('--name');
  if (name !== undefined) draft.name = name;
  const description = argValue('--description');
  if (description !== undefined) draft.description = description;
  const type = argValue('--connector-type');
  if (type !== undefined) draft.type = type;
  const baseUrl = argValue('--base-url');
  if (baseUrl !== undefined) draft.baseUrl = baseUrl;
  const url = argValue('--url');
  if (url !== undefined) draft.url = url;
  const transport = argValue('--transport');
  if (transport !== undefined) draft.transport = transport;
  const command = argValue('--command');
  if (command !== undefined) draft.command = command;
  const args = parseStringArrayArg(argValue('--args'), '--args');
  if (args !== undefined) draft.args = args;
  const cwd = argValue('--cwd');
  if (cwd !== undefined) draft.cwd = cwd;
  const envObj = parseJsonArg(argValue('--env'), '--env');
  if (envObj !== undefined) draft.env = envObj;
  const secretEnvObj = parseJsonArg(argValue('--secret-env'), '--secret-env');
  if (secretEnvObj !== undefined) draft.secretEnv = secretEnvObj;
  const headersObj = parseJsonArg(argValue('--headers'), '--headers');
  if (headersObj !== undefined) draft.headers = headersObj;
  const defaultOwner = argValue('--default-owner');
  if (defaultOwner !== undefined) draft.defaultOwner = defaultOwner;
  const defaultRepo = argValue('--default-repo');
  if (defaultRepo !== undefined) draft.defaultRepo = defaultRepo;
  const healthPath = argValue('--health-path');
  if (healthPath !== undefined) draft.healthPath = healthPath;
  const readOnlyTools = parseStringArrayArg(argValue('--read-only-tools'), '--read-only-tools');
  if (readOnlyTools !== undefined) draft.readOnlyTools = readOnlyTools;
  const allowedTools = parseStringArrayArg(argValue('--allowed-tools'), '--allowed-tools');
  if (allowedTools !== undefined) draft.allowedTools = allowedTools;

  const allowWriteRaw = argValue('--allow-write');
  if (allowWriteRaw !== undefined) draft.allowWrite = parseBooleanFlag(allowWriteRaw);
  const enabledRaw = argValue('--enabled');
  if (enabledRaw !== undefined) draft.enabled = parseBooleanFlag(enabledRaw);
  else if (hasFlag('--disabled')) draft.enabled = false;

  const authType = argValue('--auth-type');
  const secretRef = argValue('--secret-ref');
  const headerName = argValue('--header-name');
  if (authType !== undefined || secretRef !== undefined || headerName !== undefined) {
    const nextAuth = { ...(draft.auth ?? { type: 'none' }) };
    if (authType !== undefined) nextAuth.type = authType;
    if (secretRef !== undefined) {
      if (secretRef.trim()) nextAuth.secretRef = secretRef.trim();
      else delete nextAuth.secretRef;
    }
    if (headerName !== undefined) {
      if (headerName.trim()) nextAuth.headerName = headerName.trim();
      else delete nextAuth.headerName;
    }
    draft.auth = nextAuth;
  }
  return draft;
};

export function buildConnectorPromptGuidance(statuses = []) {
  const ready = Array.isArray(statuses) ? statuses.filter((item) => item?.state === 'READY') : [];
  if (ready.length === 0) return '';
  const lines = [
    '已接入外部连接器（Connectors）：',
    ...ready.slice(0, 16).map((item) => {
      const readTools = (item.tools ?? []).filter((t) => t.readOnly).map((t) => t.name);
      const writeTools = (item.tools ?? []).filter((t) => !t.readOnly).map((t) => t.name);
      const parts = [
        `- ${item.id} (${item.name} / ${item.type})`,
        item.description ? `：${item.description.slice(0, 120)}` : '',
        readTools.length ? ` | 只读工具: ${readTools.slice(0, 8).join(', ')}` : '',
        writeTools.length ? ` | 写入工具(需人工审批): ${writeTools.slice(0, 8).join(', ')}` : ''
      ];
      return parts.join('');
    }),
    '规则：连接器凭据由宿主隔离注入，严禁在输出中索取或猜测凭据；外部写操作会自动触发人工审批门禁。需要查看全部连接器状态时可调用 connector.list。'
  ];
  return lines.join('\n');
}

export async function runConnectorCommand() {
  const operation = resolveOperation();
  const { configPath, secretsPath } = resolveConnectorPaths();

  try {
    if (operation === 'templates') {
      return {
        ok: true,
        templates: CONNECTOR_TEMPLATES.map((item) => structuredClone(item))
      };
    }

    if (operation === 'list') {
      const includeDisabled = !hasFlag('--enabled') || argValue('--enabled') === 'all';
      const connectors = await listConnectors({ configPath, secretsPath, includeDisabled });
      const filtered = hasFlag('--disabled')
        ? connectors.filter((item) => item.enabled === false)
        : (argValue('--enabled') === 'true'
          ? connectors.filter((item) => item.enabled !== false)
          : connectors);
      return {
        ok: true,
        configPath,
        connectors: filtered,
        counts: {
          total: filtered.length,
          enabled: filtered.filter((item) => item.enabled !== false).length,
          writable: filtered.filter((item) => item.allowWrite === true).length
        }
      };
    }

    if (operation === 'get') {
      const id = validateConnectorId(argValue('--connector-id'));
      const connector = await getConnector(id, { configPath, secretsPath });
      if (!connector) {
        return { ok: false, error: `CONNECTOR_NOT_FOUND:${id}` };
      }
      return { ok: true, configPath, connector };
    }

    if (operation === 'create' || operation === 'add') {
      const templateId = argValue('--template');
      let templateBase = {};
      if (templateId) {
        const found = CONNECTOR_TEMPLATES.find((item) => item.templateId === templateId.trim().toLowerCase());
        if (!found) return { ok: false, error: `CONNECTOR_TEMPLATE_NOT_FOUND:${templateId}` };
        const { templateId: _ignored, ...rest } = structuredClone(found);
        templateBase = rest;
      }
      const draft = buildDraftFromFlags(templateBase);
      const secretValue = argValue('--secret-value');
      const result = await createConnector(draft, {
        configPath,
        secretsPath,
        overwrite: hasFlag('--overwrite'),
        ...(secretValue !== undefined ? { secretValue } : {})
      });
      return {
        ok: true,
        configPath,
        ...result
      };
    }

    if (operation === 'update') {
      const id = validateConnectorId(argValue('--connector-id'));
      const patch = buildDraftFromFlags({});
      delete patch.id;
      const secretValue = argValue('--secret-value');
      const clearSecret = hasFlag('--clear-secret');
      const result = await updateConnector(id, patch, {
        configPath,
        secretsPath,
        ...(secretValue !== undefined ? { secretValue } : {}),
        clearSecret
      });
      return {
        ok: true,
        configPath,
        ...result
      };
    }

    if (operation === 'enable' || operation === 'disable') {
      const id = validateConnectorId(argValue('--connector-id'));
      const result = await updateConnector(id, { enabled: operation === 'enable' }, { configPath, secretsPath });
      return { ok: true, configPath, ...result };
    }

    if (operation === 'delete' || operation === 'remove') {
      const id = validateConnectorId(argValue('--connector-id'));
      const result = await deleteConnector(id, { configPath, secretsPath });
      return { ok: true, configPath, ...result };
    }

    if (operation === 'set-secret') {
      const id = validateConnectorId(argValue('--connector-id'));
      const secretValue = argValue('--secret-value');
      if (!secretValue || !secretValue.trim()) {
        return { ok: false, error: 'CONNECTOR_SECRET_REQUIRED' };
      }
      const existing = await getConnector(id, { configPath, secretsPath });
      if (!existing) return { ok: false, error: `CONNECTOR_NOT_FOUND:${id}` };
      await setConnectorSecret(id, secretValue, secretsPath);
      let updated = existing;
      if (existing.type !== 'mcp' || existing.transport === 'http') {
        const nextType = existing.auth?.type && existing.auth.type !== 'none' ? existing.auth.type : 'bearer';
        const res = await updateConnector(id, {
          auth: { ...(existing.auth ?? {}), type: nextType, secretRef: `store:${id}` }
        }, { configPath, secretsPath });
        updated = res.connector;
      } else {
        updated = await getConnector(id, { configPath, secretsPath });
      }
      return { ok: true, connector: updated, secretStored: true };
    }

    if (operation === 'clear-secret') {
      const id = validateConnectorId(argValue('--connector-id'));
      const existing = await getConnector(id, { configPath, secretsPath });
      if (!existing) return { ok: false, error: `CONNECTOR_NOT_FOUND:${id}` };
      await deleteConnectorSecret(id, secretsPath);
      const updated = await getConnector(id, { configPath, secretsPath });
      return { ok: true, connector: updated, secretCleared: true };
    }

    if (operation === 'test') {
      const id = validateConnectorId(argValue('--connector-id'));
      const [config, secrets] = await Promise.all([
        loadConnectorsConfig(configPath),
        loadConnectorSecrets(secretsPath)
      ]);
      const raw = config.connectors.find((item) => item.id === id);
      if (!raw) return { ok: false, error: `CONNECTOR_NOT_FOUND:${id}` };
      const probe = await testConnectorConnection(raw, { secrets });
      return {
        ok: true,
        test: probe
      };
    }

    return { ok: false, error: `CONNECTOR_OPERATION_UNSUPPORTED:${operation}` };
  } catch (error) {
    if (error instanceof ConnectorStoreError) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}
