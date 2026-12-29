import type {
  RuntimeConnectorAuthType,
  RuntimeConnectorRecord,
  RuntimeConnectorTemplate,
  RuntimeConnectorTestResult,
  RuntimeConnectorType
} from '../domain/models';
import { renderEmbeddedWechatConnectorCard, type WechatPanelState } from './wechat-panel';

export interface ConnectorEditorDraft {
  mode: 'create' | 'edit';
  originalId?: string;
  id: string;
  name: string;
  description: string;
  type: RuntimeConnectorType;
  enabled: boolean;
  allowWrite: boolean;
  baseUrl: string;
  defaultOwner: string;
  defaultRepo: string;
  healthPath: string;
  transport: 'stdio' | 'http';
  url: string;
  command: string;
  argsText: string;
  cwd: string;
  secretEnvText: string;
  readOnlyToolsText: string;
  authType: RuntimeConnectorAuthType;
  authSource: 'env' | 'store';
  envVarName: string;
  headerName: string;
  secretValue: string;
  hasStoredSecret: boolean;
}

export interface ConnectorsPanelState {
  native: boolean;
  loading: boolean;
  saving: boolean;
  testingId?: string;
  configPath?: string;
  error?: string;
  notice?: string;
  connectors: RuntimeConnectorRecord[];
  templates: RuntimeConnectorTemplate[];
  testResults: Record<string, RuntimeConnectorTestResult>;
  editor?: ConnectorEditorDraft;
  wechat?: WechatPanelState;
}

const escapeHtml = (value: unknown): string => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const parseSecretRefMeta = (secretRef?: string): { source: 'env' | 'store'; envVarName: string } => {
  if (typeof secretRef === 'string' && secretRef.startsWith('store:')) {
    return { source: 'store', envVarName: '' };
  }
  if (typeof secretRef === 'string' && secretRef.startsWith('env:')) {
    return { source: 'env', envVarName: secretRef.slice('env:'.length) };
  }
  return { source: 'env', envVarName: '' };
};

export const createEmptyConnectorDraft = (type: RuntimeConnectorType = 'github'): ConnectorEditorDraft => ({
  mode: 'create',
  id: type === 'github' ? 'github' : type === 'http' ? 'rest-api' : 'custom-mcp',
  name: type === 'github' ? 'GitHub' : type === 'http' ? '通用 HTTP 连接器' : '自定义 MCP 连接器',
  description: '',
  type,
  enabled: true,
  allowWrite: false,
  baseUrl: type === 'github' ? 'https://api.github.com' : 'https://api.example.com',
  defaultOwner: '',
  defaultRepo: '',
  healthPath: '',
  transport: 'http',
  url: 'https://mcp.example.com/mcp',
  command: 'npx',
  argsText: '-y\n@modelcontextprotocol/server-everything',
  cwd: '',
  secretEnvText: '',
  readOnlyToolsText: '',
  authType: type === 'github' ? 'bearer' : 'none',
  authSource: 'env',
  envVarName: type === 'github' ? 'GITHUB_TOKEN' : '',
  headerName: 'X-API-Key',
  secretValue: '',
  hasStoredSecret: false
});

export const createDraftFromTemplate = (template: RuntimeConnectorTemplate): ConnectorEditorDraft => {
  const secretMeta = parseSecretRefMeta(template.auth?.secretRef);
  return {
    mode: 'create',
    id: template.id,
    name: template.name,
    description: template.description,
    type: template.type,
    enabled: true,
    allowWrite: template.allowWrite === true,
    baseUrl: template.baseUrl ?? 'https://api.example.com',
    defaultOwner: template.defaultOwner ?? '',
    defaultRepo: template.defaultRepo ?? '',
    healthPath: template.healthPath ?? '',
    transport: template.transport ?? 'http',
    url: template.url ?? 'https://mcp.example.com/mcp',
    command: template.command ?? 'npx',
    argsText: Array.isArray(template.args) ? template.args.join('\n') : '',
    cwd: '',
    secretEnvText: '',
    readOnlyToolsText: Array.isArray(template.readOnlyTools) ? template.readOnlyTools.join(', ') : '',
    authType: template.auth?.type ?? 'none',
    authSource: secretMeta.source,
    envVarName: secretMeta.envVarName,
    headerName: template.auth?.headerName ?? 'X-API-Key',
    secretValue: '',
    hasStoredSecret: false
  };
};

export const createDraftFromRecord = (record: RuntimeConnectorRecord): ConnectorEditorDraft => {
  const secretMeta = parseSecretRefMeta(record.auth?.secretRef);
  const secretEnvLines = record.secretEnv && Object.keys(record.secretEnv).length > 0
    ? JSON.stringify(record.secretEnv, null, 2)
    : '';
  return {
    mode: 'edit',
    originalId: record.id,
    id: record.id,
    name: record.name,
    description: record.description ?? '',
    type: record.type,
    enabled: record.enabled !== false,
    allowWrite: record.allowWrite === true,
    baseUrl: record.baseUrl ?? 'https://api.example.com',
    defaultOwner: record.defaultOwner ?? '',
    defaultRepo: record.defaultRepo ?? '',
    healthPath: record.healthPath ?? '',
    transport: record.transport ?? 'http',
    url: record.url ?? 'https://mcp.example.com/mcp',
    command: record.command ?? '',
    argsText: Array.isArray(record.args) ? record.args.join('\n') : '',
    cwd: record.cwd ?? '',
    secretEnvText: secretEnvLines,
    readOnlyToolsText: Array.isArray(record.readOnlyTools) ? record.readOnlyTools.join(', ') : '',
    authType: record.auth?.type ?? 'none',
    authSource: secretMeta.source,
    envVarName: secretMeta.envVarName,
    headerName: record.auth?.headerName ?? 'X-API-Key',
    secretValue: '',
    hasStoredSecret: secretMeta.source === 'store' && record.hasSecret === true
  };
};

export const buildConnectorPayloadFromDraft = (draft: ConnectorEditorDraft): {
  config: Record<string, unknown>;
  secretValue?: string;
} => {
  const id = draft.id.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,47}$/u.test(id)) {
    throw new Error('连接器 ID 仅允许小写字母、数字、点、下划线和连字符（1-48 字符）');
  }
  const base: Record<string, unknown> = {
    id,
    name: draft.name.trim() || id,
    description: draft.description.trim(),
    type: draft.type,
    enabled: draft.enabled,
    allowWrite: draft.allowWrite
  };

  const buildAuth = (): { auth: Record<string, unknown>; secretValue?: string } => {
    if (draft.authType === 'none') {
      return { auth: { type: 'none' } };
    }
    const auth: Record<string, unknown> = { type: draft.authType };
    if (draft.authType === 'header') {
      const headerName = draft.headerName.trim();
      if (!headerName) throw new Error('自定义 Header 认证必须填写 Header 名称');
      auth.headerName = headerName;
    }
    if (draft.authSource === 'store') {
      auth.secretRef = `store:${id}`;
      const secretValue = draft.secretValue.trim() || undefined;
      return { auth, ...(secretValue ? { secretValue } : {}) };
    }
    const envName = draft.envVarName.trim();
    if (envName) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(envName)) {
        throw new Error('环境变量名称格式无效（例如 GITHUB_TOKEN）');
      }
      auth.secretRef = `env:${envName}`;
    }
    return { auth };
  };

  if (draft.type === 'github') {
    const { auth, secretValue } = buildAuth();
    return {
      config: {
        ...base,
        baseUrl: draft.baseUrl.trim() || 'https://api.github.com',
        ...(draft.defaultOwner.trim() ? { defaultOwner: draft.defaultOwner.trim() } : {}),
        ...(draft.defaultRepo.trim() ? { defaultRepo: draft.defaultRepo.trim() } : {}),
        auth
      },
      ...(secretValue ? { secretValue } : {})
    };
  }

  if (draft.type === 'http') {
    const { auth, secretValue } = buildAuth();
    if (!draft.baseUrl.trim()) throw new Error('HTTP 连接器必须填写 Base URL');
    return {
      config: {
        ...base,
        baseUrl: draft.baseUrl.trim(),
        ...(draft.healthPath.trim() ? { healthPath: draft.healthPath.trim() } : {}),
        auth
      },
      ...(secretValue ? { secretValue } : {})
    };
  }

  // mcp
  const readOnlyTools = draft.readOnlyToolsText
    .split(/[,\n]/u)
    .map((item) => item.trim())
    .filter(Boolean);

  if (draft.transport === 'stdio') {
    const command = draft.command.trim();
    if (!command) throw new Error('本地 MCP 连接器必须填写启动命令');
    const args = draft.argsText
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean);
    let secretEnv: Record<string, string> | undefined;
    if (draft.secretEnvText.trim()) {
      try {
        const parsed = JSON.parse(draft.secretEnvText.trim());
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('invalid');
        }
        secretEnv = parsed as Record<string, string>;
      } catch {
        throw new Error('凭据环境变量映射必须是合法 JSON 对象，例如 {"TOKEN":"env:MY_TOKEN"}');
      }
    }
    return {
      config: {
        ...base,
        transport: 'stdio',
        command,
        args,
        ...(draft.cwd.trim() ? { cwd: draft.cwd.trim() } : {}),
        ...(secretEnv && Object.keys(secretEnv).length > 0 ? { secretEnv } : {}),
        readOnlyTools
      }
    };
  }

  const { auth, secretValue } = buildAuth();
  if (!draft.url.trim()) throw new Error('远程 MCP 连接器必须填写 MCP URL');
  return {
    config: {
      ...base,
      transport: 'http',
      url: draft.url.trim(),
      auth,
      readOnlyTools
    },
    ...(secretValue ? { secretValue } : {})
  };
};

const connectorTypeLabel = (connector: Pick<RuntimeConnectorRecord, 'type' | 'transport'>): string => {
  if (connector.type === 'wechat') return '个人微信 (iLink)';
  if (connector.type === 'github') return 'GitHub';
  if (connector.type === 'http') return 'HTTP / Webhook';
  return connector.transport === 'stdio' ? 'MCP (Stdio)' : 'MCP (HTTP)';
};

const secretStatusBadge = (connector: RuntimeConnectorRecord): string => {
  if (connector.secretStatus === 'configured') return '<span class="connector-pill connector-pill-ok">凭据已就绪</span>';
  if (connector.secretStatus === 'missing') return '<span class="connector-pill connector-pill-warn">缺少凭据</span>';
  return '<span class="connector-pill">无需认证</span>';
};

const renderConnectorTestBanner = (result?: RuntimeConnectorTestResult): string => {
  if (!result) return '';
  const toolPreview = Array.isArray(result.tools) && result.tools.length > 0
    ? `<div class="connector-test-tools">${result.tools.slice(0, 8).map((tool) => `<span class="connector-pill ${tool.readOnly ? '' : 'connector-pill-warn'}">${escapeHtml(tool.name)} · ${tool.readOnly ? '只读' : '写入'}</span>`).join('')}${result.tools.length > 8 ? `<span class="connector-pill">+${result.tools.length - 8}</span>` : ''}</div>`
    : '';
  return `<div class="connector-test-result ${result.ok ? 'connector-test-ok' : 'connector-test-error'}" role="status">
    <div><strong>${result.ok ? '连接成功' : '连接失败'}</strong> · ${escapeHtml(result.summary)} <span>(${result.latencyMs}ms)</span></div>
    ${result.error ? `<p>${escapeHtml(result.error)}</p>` : ''}
    ${toolPreview}
  </div>`;
};

const renderConnectorEditor = (editor: ConnectorEditorDraft, saving: boolean, native: boolean): string => {
  const isMcpStdio = editor.type === 'mcp' && editor.transport === 'stdio';
  const showAuth = !isMcpStdio;
  const showAuthDetails = showAuth && editor.authType !== 'none';
  return `<div class="settings-card connector-editor" data-connector-editor>
    <div class="connector-editor-head">
      <strong>${editor.mode === 'create' ? '新建连接器' : `编辑连接器 · ${escapeHtml(editor.originalId ?? editor.id)}`}</strong>
      <button type="button" class="secondary-button" data-action="connector-cancel" ${saving ? 'disabled' : ''}>取消</button>
    </div>
    <div class="settings-grid">
      <label class="settings-field">
        <span>连接器 ID</span>
        <input name="connectorId" data-connector-field="id" value="${escapeHtml(editor.id)}" ${editor.mode === 'edit' ? 'readonly' : ''} maxlength="48" placeholder="例如 github、feishu-bot、docs-mcp" spellcheck="false">
      </label>
      <label class="settings-field">
        <span>类型</span>
        <select name="connectorType" data-connector-field="type" ${editor.mode === 'edit' ? 'disabled' : ''}>
          <option value="github" ${editor.type === 'github' ? 'selected' : ''}>GitHub 原生连接器</option>
          <option value="http" ${editor.type === 'http' ? 'selected' : ''}>通用 HTTP / REST / Webhook</option>
          <option value="mcp" ${editor.type === 'mcp' ? 'selected' : ''}>MCP 连接器（HTTP / Stdio）</option>
        </select>
      </label>
    </div>
    <div class="settings-grid">
      <label class="settings-field">
        <span>显示名称</span>
        <input name="connectorName" data-connector-field="name" value="${escapeHtml(editor.name)}" maxlength="80" placeholder="例如 团队 GitHub">
      </label>
      <label class="settings-field">
        <span>写操作权限</span>
        <select name="connectorAllowWrite" data-connector-field="allowWrite">
          <option value="false" ${!editor.allowWrite ? 'selected' : ''}>仅只读（不暴露外部写工具）</option>
          <option value="true" ${editor.allowWrite ? 'selected' : ''}>允许写操作（每次写入前需人工审批）</option>
        </select>
      </label>
    </div>
    <label class="settings-field">
      <span>用途说明（可选）</span>
      <input name="connectorDescription" data-connector-field="description" value="${escapeHtml(editor.description)}" maxlength="400" placeholder="向助手说明这个连接器用来查什么或发什么">
    </label>

    ${editor.type === 'github' ? `
      <label class="settings-field">
        <span>GitHub API Base URL</span>
        <input name="connectorBaseUrl" data-connector-field="baseUrl" value="${escapeHtml(editor.baseUrl)}" maxlength="2000" placeholder="https://api.github.com" spellcheck="false">
      </label>
      <div class="settings-grid">
        <label class="settings-field">
          <span>默认 Owner / 组织（可选）</span>
          <input name="connectorDefaultOwner" data-connector-field="defaultOwner" value="${escapeHtml(editor.defaultOwner)}" maxlength="100" placeholder="例如 octocat" spellcheck="false">
        </label>
        <label class="settings-field">
          <span>默认仓库名（可选）</span>
          <input name="connectorDefaultRepo" data-connector-field="defaultRepo" value="${escapeHtml(editor.defaultRepo)}" maxlength="100" placeholder="例如 hello-world" spellcheck="false">
        </label>
      </div>
    ` : ''}

    ${editor.type === 'http' ? `
      <label class="settings-field">
        <span>Base URL（仅允许公开 HTTP/HTTPS 地址）</span>
        <input name="connectorBaseUrl" data-connector-field="baseUrl" value="${escapeHtml(editor.baseUrl)}" maxlength="2000" placeholder="https://api.example.com" spellcheck="false">
      </label>
      <label class="settings-field">
        <span>健康检查路径（可选，如 /health）</span>
        <input name="connectorHealthPath" data-connector-field="healthPath" value="${escapeHtml(editor.healthPath)}" maxlength="512" placeholder="/health" spellcheck="false">
      </label>
    ` : ''}

    ${editor.type === 'mcp' ? `
      <div class="settings-grid">
        <label class="settings-field">
          <span>MCP 传输协议</span>
          <select name="connectorTransport" data-connector-field="transport">
            <option value="http" ${editor.transport === 'http' ? 'selected' : ''}>Streamable HTTP（远程服务）</option>
            <option value="stdio" ${editor.transport === 'stdio' ? 'selected' : ''}>Stdio（本地子进程）</option>
          </select>
        </label>
        <label class="settings-field">
          <span>显式只读工具名（逗号分隔，可选）</span>
          <input name="connectorReadOnlyTools" data-connector-field="readOnlyToolsText" value="${escapeHtml(editor.readOnlyToolsText)}" maxlength="1000" placeholder="例如 search_docs, get_page" spellcheck="false">
        </label>
      </div>
      ${editor.transport === 'http' ? `
        <label class="settings-field">
          <span>MCP Endpoint URL</span>
          <input name="connectorUrl" data-connector-field="url" value="${escapeHtml(editor.url)}" maxlength="2000" placeholder="https://mcp.example.com/mcp" spellcheck="false">
        </label>
      ` : `
        <div class="settings-grid">
          <label class="settings-field">
            <span>启动命令</span>
            <input name="connectorCommand" data-connector-field="command" value="${escapeHtml(editor.command)}" maxlength="512" placeholder="例如 npx 或 node" spellcheck="false">
          </label>
          <label class="settings-field">
            <span>工作目录（可选）</span>
            <input name="connectorCwd" data-connector-field="cwd" value="${escapeHtml(editor.cwd)}" maxlength="512" placeholder="留空使用默认目录" spellcheck="false">
          </label>
        </div>
        <label class="settings-field settings-field-multiline">
          <span>命令参数（每行一个参数）</span>
          <textarea name="connectorArgs" data-connector-field="argsText" rows="3" placeholder="-y&#10;@modelcontextprotocol/server-everything" spellcheck="false">${escapeHtml(editor.argsText)}</textarea>
        </label>
        <label class="settings-field settings-field-multiline">
          <span>凭据环境变量映射 JSON（可选，不存明文）</span>
          <textarea name="connectorSecretEnv" data-connector-field="secretEnvText" rows="2" placeholder='{"GITHUB_PERSONAL_ACCESS_TOKEN":"env:GITHUB_TOKEN"}' spellcheck="false">${escapeHtml(editor.secretEnvText)}</textarea>
        </label>
      `}
    ` : ''}

    ${showAuth ? `
      <div class="settings-divider"></div>
      <div class="settings-grid">
        <label class="settings-field">
          <span>认证方式</span>
          <select name="connectorAuthType" data-connector-field="authType">
            <option value="none" ${editor.authType === 'none' ? 'selected' : ''}>无需认证</option>
            <option value="bearer" ${editor.authType === 'bearer' ? 'selected' : ''}>Bearer Token</option>
            <option value="header" ${editor.authType === 'header' ? 'selected' : ''}>自定义请求头（API Key）</option>
            <option value="basic" ${editor.authType === 'basic' ? 'selected' : ''}>Basic 认证</option>
          </select>
        </label>
        ${showAuthDetails ? `
          <label class="settings-field">
            <span>凭据来源</span>
            <select name="connectorAuthSource" data-connector-field="authSource">
              <option value="env" ${editor.authSource === 'env' ? 'selected' : ''}>引用环境变量（env:VAR）</option>
              <option value="store" ${editor.authSource === 'store' ? 'selected' : ''}>本机隔离凭据存储</option>
            </select>
          </label>
        ` : '<div></div>'}
      </div>
      ${showAuthDetails && editor.authType === 'header' ? `
        <label class="settings-field">
          <span>认证 Header 名称</span>
          <input name="connectorHeaderName" data-connector-field="headerName" value="${escapeHtml(editor.headerName)}" maxlength="120" placeholder="例如 X-API-Key" spellcheck="false">
        </label>
      ` : ''}
      ${showAuthDetails && editor.authSource === 'env' ? `
        <label class="settings-field">
          <span>凭据环境变量名</span>
          <input name="connectorEnvVarName" data-connector-field="envVarName" value="${escapeHtml(editor.envVarName)}" maxlength="128" placeholder="例如 GITHUB_TOKEN" spellcheck="false">
        </label>
      ` : ''}
      ${showAuthDetails && editor.authSource === 'store' ? `
        <label class="settings-field">
          <span>本机凭据值${editor.hasStoredSecret ? '（已保存；留空保持不变）' : ''}</span>
          <input name="connectorSecretValue" type="password" data-connector-field="secretValue" value="${escapeHtml(editor.secretValue)}" maxlength="4096" placeholder="${editor.hasStoredSecret ? '留空保持已存凭据，输入新值可覆盖' : '输入 Token 或 API Key（隔离存储，不进模型上下文）'}" autocomplete="off">
        </label>
      ` : ''}
    ` : ''}

    <div class="connector-editor-actions">
      <button type="button" class="send-button" data-action="connector-save" ${saving || !native ? 'disabled' : ''}>${saving ? '保存中…' : '保存连接器'}</button>
      <button type="button" class="secondary-button" data-action="connector-cancel" ${saving ? 'disabled' : ''}>取消</button>
    </div>
  </div>`;
};

export const renderSettingsConnectorsPanel = (state: ConnectorsPanelState): string => {
  const enabledCount = state.connectors.filter((item) => item.enabled !== false).length;
  return `<section class="settings-group" id="settings-panel-connectors" data-settings-panel="connectors" aria-label="连接器">
    <div class="connector-panel-head">
      <div>
        <h3>已配置连接器（${enabledCount}/${state.connectors.length} 启用）</h3>
      </div>
      <div class="connector-panel-actions">
        <button type="button" class="secondary-button" data-action="connector-refresh" ${state.loading || !state.native ? 'disabled' : ''}>刷新</button>
        <button type="button" class="send-button" data-action="connector-new" ${state.saving ? 'disabled' : ''}>新建连接器</button>
      </div>
    </div>

    ${state.error ? `<div class="settings-message settings-message-error" role="alert">${escapeHtml(state.error)}</div>` : ''}
    ${state.notice ? `<div class="settings-message settings-message-success" role="status">${escapeHtml(state.notice)}</div>` : ''}

    ${state.editor ? renderConnectorEditor(state.editor, state.saving, state.native) : ''}

    ${state.wechat ? `<div class="connector-list">${renderEmbeddedWechatConnectorCard(state.wechat)}</div>` : ''}

    ${state.loading
      ? '<div class="settings-loading"><i data-lucide="loader-circle" class="spin"></i><span>正在读取连接器配置…</span></div>'
      : state.connectors.length === 0
        ? `<div class="settings-card connector-empty">
            <p>还没有配置其他外部连接器。可以从下方模板快速添加 GitHub、REST/Webhook 或 MCP 连接器。</p>
          </div>`
        : `<div class="connector-list">${state.connectors.map((connector) => {
          const isTesting = state.testingId === connector.id;
          const endpoint = connector.type === 'mcp'
            ? (connector.transport === 'stdio' ? `${connector.command ?? ''} ${(connector.args ?? []).join(' ')}`.trim() : (connector.url ?? ''))
            : (connector.baseUrl ?? '');
          return `<article class="settings-card connector-card ${connector.enabled === false ? 'connector-card-disabled' : ''}" data-connector-id="${escapeHtml(connector.id)}">
            <div class="connector-card-top">
              <div class="connector-card-title">
                <strong>${escapeHtml(connector.name)}</strong>
                <span class="connector-id-tag">${escapeHtml(connector.id)}</span>
                <span class="connector-pill">${escapeHtml(connectorTypeLabel(connector))}</span>
                <span class="connector-pill ${connector.enabled === false ? '' : 'connector-pill-ok'}">${connector.enabled === false ? '已停用' : '已启用'}</span>
                <span class="connector-pill ${connector.allowWrite ? 'connector-pill-warn' : ''}">${connector.allowWrite ? '读 + 写(需审批)' : '仅只读'}</span>
                ${secretStatusBadge(connector)}
              </div>
              <div class="connector-card-actions">
                <button type="button" class="secondary-button" data-action="connector-test" data-connector-id="${escapeHtml(connector.id)}" ${isTesting || !state.native ? 'disabled' : ''}>${isTesting ? '测试中…' : '测试连接'}</button>
                <button type="button" class="secondary-button" data-action="connector-toggle" data-connector-id="${escapeHtml(connector.id)}" data-connector-enabled="${connector.enabled === false ? 'false' : 'true'}" ${state.saving || !state.native ? 'disabled' : ''}>${connector.enabled === false ? '启用' : '停用'}</button>
                <button type="button" class="secondary-button" data-action="connector-edit" data-connector-id="${escapeHtml(connector.id)}" ${state.saving ? 'disabled' : ''}>编辑</button>
                <button type="button" class="secondary-button connector-danger-btn" data-action="connector-delete" data-connector-id="${escapeHtml(connector.id)}" ${state.saving || !state.native ? 'disabled' : ''}>删除</button>
              </div>
            </div>
            ${connector.description ? `<p class="connector-card-desc">${escapeHtml(connector.description)}</p>` : ''}
            ${endpoint ? `<p class="connector-card-endpoint" title="${escapeHtml(endpoint)}">${escapeHtml(endpoint)}</p>` : ''}
            ${connector.auth?.secretRef ? `<p class="connector-card-meta">认证：${escapeHtml(connector.auth.type)} · 凭据引用 <code>${escapeHtml(connector.auth.secretRef)}</code></p>` : ''}
            ${renderConnectorTestBanner(state.testResults[connector.id])}
          </article>`;
        }).join('')}</div>`}

    <div class="connector-templates-block">
      <h4>快速模板</h4>
      <div class="connector-template-grid">
        ${state.templates.map((tpl) => `<button type="button" class="connector-template-card" data-action="connector-template" data-template-id="${escapeHtml(tpl.templateId)}">
          <div class="connector-template-head">
            <strong>${escapeHtml(tpl.name)}</strong>
            <span class="connector-pill">${escapeHtml(connectorTypeLabel(tpl))}</span>
          </div>
          <p>${escapeHtml(tpl.description)}</p>
        </button>`).join('')}
      </div>
    </div>

    ${state.configPath ? `<p class="settings-path" title="${escapeHtml(state.configPath)}">${escapeHtml(state.configPath)}</p>` : ''}
    <p class="settings-hint">连接器凭据保存在隔离存储或系统环境变量中，绝不进入模型上下文和审批日志。只读查询可直接执行，外部写入（创建 Issue、发送 Webhook、调用写入型 MCP 工具等）自动触发人工审批门禁。</p>
  </section>`;
};
