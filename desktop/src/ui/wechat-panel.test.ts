import { describe, expect, it } from 'vitest';
import {
  buildWechatConfigPayload,
  createWechatDraftFromConfig,
  renderEmbeddedWechatConnectorCard,
  renderSettingsWechatPanel
} from './wechat-panel';
import { renderSettingsConnectorsPanel } from './connectors-panel';
import { renderQrSvg } from './qr-svg';

describe('wechat-panel & qr-svg', () => {
  it('renders an inline SVG QR code without external URLs', () => {
    const svg = renderQrSvg('https://ilinkai.weixin.qq.com/qr/test-bind', { size: 192 });
    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('<path d="M');
    expect(svg).not.toContain('<image');
    expect(svg).not.toContain('href=');
  });

  it('renders unbound QR flow and bound status states properly', () => {
    const draft = createWechatDraftFromConfig();
    const qrHtml = renderSettingsWechatPanel({
      native: true,
      loading: false,
      saving: false,
      qrActive: true,
      qrStatus: 'scaned',
      qrImgContent: 'https://ilinkai.weixin.qq.com/qr/abc123',
      draft,
      projects: [{ path: 'C:/repo/demo', label: 'demo' }],
      availableModels: ['deepseek-chat']
    });
    expect(qrHtml).toContain('id="settings-panel-wechat"');
    expect(qrHtml).toContain('已扫码，请在手机微信上点击确认');
    expect(qrHtml).toContain('<svg xmlns="http://www.w3.org/2000/svg"');

    const boundHtml = renderSettingsWechatPanel({
      native: true,
      loading: false,
      saving: false,
      qrActive: false,
      qrStatus: 'idle',
      qrImgContent: '',
      config: {
        enabled: true,
        baseUrl: 'https://ilinkai.weixin.qq.com',
        botId: 'bot@im.bot',
        ownerUserId: 'owner@im.wechat',
        allowedUsers: ['friend@im.wechat'],
        workspacePath: 'C:/repo/demo',
        unboundProject: false,
        threadMode: 'reuse_thread',
        model: 'deepseek-chat',
        reasoningEffort: 'medium',
        createdAtMs: 1,
        updatedAtMs: 2
      },
      state: {
        bound: true,
        hasToken: true,
        tokenSource: 'store',
        tokenExpired: false,
        lastPollAtMs: Date.now(),
        lastError: '',
        activePoller: { owner: 'desktop', pid: 1234, leaseUntilMs: Date.now() + 30000 },
        userSessions: {},
        recentMessages: [{ id: '1', direction: 'IN', status: 'RECEIVED', userId: 'owner@im.wechat', preview: 'hi', atMs: Date.now() }]
      },
      draft: createWechatDraftFromConfig({
        enabled: true,
        baseUrl: 'https://ilinkai.weixin.qq.com',
        botId: 'bot@im.bot',
        ownerUserId: 'owner@im.wechat',
        allowedUsers: ['friend@im.wechat'],
        workspacePath: 'C:/repo/demo',
        unboundProject: false,
        threadMode: 'reuse_thread',
        model: 'deepseek-chat',
        reasoningEffort: 'medium',
        createdAtMs: 1,
        updatedAtMs: 2
      }),
      projects: [{ path: 'C:/repo/demo', label: 'demo' }],
      availableModels: ['deepseek-chat']
    });
    expect(boundHtml).toContain('owner@im.wechat');
    expect(boundHtml).toContain('监听中');
    expect(boundHtml).toContain('轮询宿主：desktop');
  });

  it('builds normalized config payload from draft', () => {
    const payload = buildWechatConfigPayload({
      workspaceTarget: 'C:/repo/demo',
      threadMode: 'new_thread',
      allowWrite: false,
      remoteApproval: false,
      allowedUsersText: 'alice@im.wechat, bob@im.wechat\ncharlie@im.wechat',
      model: 'deepseek-chat',
      reasoningEffort: 'high',
      baseUrl: 'https://ilinkai.weixin.qq.com'
    });
    expect(payload.unboundProject).toBe(false);
    expect(payload.workspacePath).toBe('C:/repo/demo');
    expect(payload.threadMode).toBe('new_thread');
    expect(payload.allowWrite).toBe(false);
    expect(payload.remoteApproval).toBe(false);
    expect(payload.allowedUsers).toEqual(['alice@im.wechat', 'bob@im.wechat', 'charlie@im.wechat']);

    const saPayload = buildWechatConfigPayload({
      workspaceTarget: '',
      threadMode: 'superagent',
      allowWrite: true,
      remoteApproval: true,
      allowedUsersText: '',
      model: '',
      reasoningEffort: 'auto',
      baseUrl: 'https://ilinkai.weixin.qq.com'
    });
    expect(saPayload.threadMode).toBe('superagent');
    expect(saPayload.remoteApproval).toBe(true);
  });

  it('embeds WeChat connector card inside #settings-panel-connectors', () => {
    const html = renderSettingsConnectorsPanel({
      native: true,
      loading: false,
      saving: false,
      connectors: [],
      templates: [],
      testResults: {},
      wechat: {
        native: true,
        loading: false,
        saving: false,
        expanded: true,
        qrActive: true,
        qrStatus: 'wait',
        qrImgContent: 'https://ilinkai.weixin.qq.com/qr/embedded',
        draft: createWechatDraftFromConfig()
        ,
        projects: [{ path: 'C:/repo/demo', label: 'demo' }],
        availableModels: ['deepseek-chat']
      }
    });
    expect(html).toContain('id="settings-panel-connectors"');
    expect(html).toContain('data-wechat-connector');
    expect(html).toContain('connector.wechat.send_message / send_image');
    expect(html).toContain('远程授权与补充确认');
    expect(html).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(renderEmbeddedWechatConnectorCard({
      native: true,
      loading: false,
      saving: false,
      expanded: false,
      qrActive: false,
      qrStatus: 'idle',
      qrImgContent: '',
      draft: createWechatDraftFromConfig(),
      projects: [],
      availableModels: []
    })).toContain('策略与记录');
  });
});
