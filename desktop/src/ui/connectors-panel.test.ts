import { describe, expect, it } from 'vitest';
import {
  buildConnectorPayloadFromDraft,
  createDraftFromRecord,
  createDraftFromTemplate,
  createEmptyConnectorDraft,
  renderSettingsConnectorsPanel
} from './connectors-panel';
import { approvalPreviewTitle, approvalReasonLabel } from '../domain/approval-review';

describe('connectors settings panel & approval review', () => {
  it('builds valid payloads from GitHub, HTTP, and MCP drafts', () => {
    const ghDraft = createEmptyConnectorDraft('github');
    ghDraft.defaultOwner = 'acme';
    ghDraft.defaultRepo = 'core';
    ghDraft.allowWrite = true;
    ghDraft.authSource = 'store';
    ghDraft.secretValue = 'ghp_123456';
    const ghBuilt = buildConnectorPayloadFromDraft(ghDraft);
    expect(ghBuilt.config).toMatchObject({
      id: 'github',
      type: 'github',
      defaultOwner: 'acme',
      defaultRepo: 'core',
      allowWrite: true,
      auth: { type: 'bearer', secretRef: 'store:github' }
    });
    expect(ghBuilt.secretValue).toBe('ghp_123456');

    const mcpStdio = createDraftFromTemplate({
      templateId: 'mcp-stdio',
      id: 'local-mcp',
      name: 'Local MCP',
      description: 'desc',
      type: 'mcp',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@example/mcp'],
      allowWrite: false
    });
    mcpStdio.secretEnvText = '{"TOKEN":"env:MY_TOKEN"}';
    mcpStdio.readOnlyToolsText = 'search, get_doc';
    const mcpBuilt = buildConnectorPayloadFromDraft(mcpStdio);
    expect(mcpBuilt.config).toMatchObject({
      id: 'local-mcp',
      type: 'mcp',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@example/mcp'],
      secretEnv: { TOKEN: 'env:MY_TOKEN' },
      readOnlyTools: ['search', 'get_doc']
    });
  });

  it('rejects invalid connector ids and malformed secretEnv JSON', () => {
    const badId = createEmptyConnectorDraft('http');
    badId.id = 'Invalid ID!';
    expect(() => buildConnectorPayloadFromDraft(badId)).toThrow(/连接器 ID/u);

    const badMcp = createEmptyConnectorDraft('mcp');
    badMcp.transport = 'stdio';
    badMcp.secretEnvText = 'not-json';
    expect(() => buildConnectorPayloadFromDraft(badMcp)).toThrow(/JSON/u);
  });

  it('renders connectors list, test results, and escapes HTML safely', () => {
    const record = {
      id: 'gh',
      name: 'GitHub <script>alert(1)</script>',
      description: 'Repo connector',
      type: 'github' as const,
      enabled: true,
      allowWrite: true,
      baseUrl: 'https://api.github.com',
      auth: { type: 'bearer' as const, secretRef: 'env:GITHUB_TOKEN' },
      secretStatus: 'configured' as const,
      hasSecret: true
    };
    const draft = createDraftFromRecord(record);
    expect(draft.mode).toBe('edit');
    expect(draft.envVarName).toBe('GITHUB_TOKEN');

    const html = renderSettingsConnectorsPanel({
      native: true,
      loading: false,
      saving: false,
      connectors: [record],
      templates: [],
      testResults: {
        gh: {
          ok: true,
          connectorId: 'gh',
          type: 'github',
          latencyMs: 85,
          summary: '已连接 GitHub'
        }
      },
      editor: draft
    });
    expect(html).toContain('id="settings-panel-connectors"');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('已连接 GitHub');
    expect(html).toContain('读 + 写(需审批)');
  });

  it('formats connector side-effect approval reason and preview title', () => {
    expect(approvalReasonLabel('CONNECTOR_SIDE_EFFECT_APPROVAL_REQUIRED')).toContain('连接器外部写入');
    expect(approvalPreviewTitle({ capability: 'network.request', connectorId: 'gh', connectorTool: 'create_issue' })).toBe('连接器外部写入');
  });
});
