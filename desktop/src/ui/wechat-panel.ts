import type {
  RuntimeWechatActionResponse,
  RuntimeWechatConfig,
  RuntimeWechatStateSummary,
  RuntimeWechatThreadMode
} from '../domain/models';
import type { ReasoningEffort } from '../domain/reasoning-effort';
import { renderQrSvg } from './qr-svg';

export interface WechatConfigDraft {
  workspaceTarget: string;
  threadMode: RuntimeWechatThreadMode;
  allowWrite: boolean;
  remoteApproval: boolean;
  allowedUsersText: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  baseUrl: string;
}

export interface WechatPanelState {
  native: boolean;
  loading: boolean;
  saving: boolean;
  expanded?: boolean;
  qrActive: boolean;
  qrStatus: 'idle' | 'loading' | 'wait' | 'scaned' | 'expired' | 'confirmed';
  qrImgContent: string;
  configPath?: string;
  error?: string;
  notice?: string;
  config?: RuntimeWechatConfig;
  state?: RuntimeWechatStateSummary;
  draft: WechatConfigDraft;
  projects: Array<{ path: string; label: string }>;
  availableModels: string[];
}

const escapeHtml = (value: unknown): string => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

export const createWechatDraftFromConfig = (config?: RuntimeWechatConfig): WechatConfigDraft => ({
  workspaceTarget: config && !config.unboundProject && config.workspacePath ? config.workspacePath : '',
  threadMode: config?.threadMode === 'superagent'
    ? 'superagent'
    : (config?.threadMode === 'new_thread' ? 'new_thread' : 'reuse_thread'),
  allowWrite: config?.allowWrite !== false,
  remoteApproval: config?.remoteApproval !== false,
  allowedUsersText: Array.isArray(config?.allowedUsers) ? config.allowedUsers.join(', ') : '',
  model: config?.model ?? '',
  reasoningEffort: config?.reasoningEffort ?? 'auto',
  baseUrl: config?.baseUrl ?? 'https://ilinkai.weixin.qq.com'
});

export const buildWechatConfigPayload = (draft: WechatConfigDraft): Record<string, unknown> => {
  const workspacePath = draft.workspaceTarget.trim();
  const allowedUsers = draft.allowedUsersText
    .split(/[,\n，]/u)
    .map((item) => item.trim())
    .filter(Boolean);
  return {
    baseUrl: draft.baseUrl.trim() || 'https://ilinkai.weixin.qq.com',
    workspacePath,
    unboundProject: !workspacePath,
    threadMode: draft.threadMode === 'superagent'
      ? 'superagent'
      : (draft.threadMode === 'new_thread' ? 'new_thread' : 'reuse_thread'),
    allowWrite: draft.allowWrite !== false,
    remoteApproval: draft.remoteApproval !== false,
    allowedUsers,
    model: draft.model.trim(),
    reasoningEffort: draft.reasoningEffort || 'auto'
  };
};

const renderQrBlock = (panel: WechatPanelState): string => {
  if (!panel.qrActive && panel.qrStatus !== 'loading') return '';
  let statusHint = '正在获取微信绑定二维码…';
  if (panel.qrStatus === 'wait') statusHint = '请使用手机微信扫码并确认绑定';
  else if (panel.qrStatus === 'scaned') statusHint = '已扫码，请在手机微信上点击确认…';
  else if (panel.qrStatus === 'expired') statusHint = '二维码已过期，请重新获取';
  else if (panel.qrStatus === 'confirmed') statusHint = '绑定成功！';

  let svgHtml = '';
  if (panel.qrImgContent) {
    try {
      svgHtml = renderQrSvg(panel.qrImgContent, { size: 204, margin: 2 });
    } catch {
      svgHtml = '';
    }
  }
  return `<div class="wechat-qr-box" data-wechat-qr>
    <div class="wechat-qr-head">
      <strong>微信扫码绑定（官方 iLink Bot 协议）</strong>
      <button type="button" class="secondary-button" data-action="wechat-qr-cancel">取消扫码</button>
    </div>
    ${svgHtml ? `<div class="wechat-qr-frame">${svgHtml}</div>` : '<div class="settings-loading"><span>正在生成二维码…</span></div>'}
    <p class="wechat-qr-status" role="status">${escapeHtml(statusHint)}</p>
    ${panel.qrImgContent ? '<p class="connector-card-desc">二维码内容仅在本地渲染为 SVG，不经过第三方图片服务。</p>' : ''}
  </div>`;
};

const formatWechatTime = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return '-';
  try {
    return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });
  } catch {
    return '-';
  }
};

export const renderEmbeddedWechatConnectorCard = (panel: WechatPanelState): string => {
  const cfg = panel.config;
  const st = panel.state;
  const bound = Boolean(st?.bound);
  const expired = Boolean(st?.tokenExpired);
  const enabled = Boolean(cfg?.enabled);
  const allowWrite = cfg?.allowWrite !== false;
  const remoteApproval = cfg?.remoteApproval !== false;
  const activePoller = st?.activePoller;
  const expanded = Boolean(panel.expanded);

  let statusBadge = '<span class="connector-pill">未绑定</span>';
  if (expired) statusBadge = '<span class="connector-pill connector-pill-warn">登录已过期</span>';
  else if (bound) statusBadge = '<span class="connector-pill connector-pill-ok">已绑定</span>';

  const runBadge = bound
    ? `<span class="connector-pill ${enabled ? 'connector-pill-ok' : ''}">${enabled ? '监听中' : '已暂停'}</span>`
    : '';
  const writeBadge = `<span class="connector-pill ${allowWrite ? 'connector-pill-warn' : ''}">${allowWrite ? '读 + 写(需审批)' : '仅对话回复'}</span>`;
  const remoteAuthBadge = bound
    ? `<span class="connector-pill ${remoteApproval ? 'connector-pill-ok' : ''}">${remoteApproval ? '远程授权已开启' : '远程授权已关闭'}</span>`
    : '';
  const pollerBadge = activePoller?.owner
    ? `<span class="connector-pill">轮询宿主：${escapeHtml(activePoller.owner)}</span>`
    : '';

  const recent = Array.isArray(st?.recentMessages) ? st.recentMessages : [];

  return `<article class="settings-card connector-card wechat-connector-card ${bound && !enabled ? 'connector-card-disabled' : ''}" data-connector-id="wechat" data-wechat-connector>
    <div class="connector-card-top">
      <div class="connector-card-title">
        <strong>个人微信 Bot</strong>
        <span class="connector-id-tag">wechat</span>
        <span class="connector-pill">iLink 双向对话 + 工具</span>
        ${statusBadge}
        ${runBadge}
        ${writeBadge}
        ${remoteAuthBadge}
        ${pollerBadge}
      </div>
      <div class="connector-card-actions">
        <button type="button" class="send-button" data-action="wechat-qr-start" ${panel.saving || panel.qrStatus === 'loading' ? 'disabled' : ''}>${bound && !expired ? '重新扫码' : '扫码绑定微信'}</button>
        ${bound ? `<button type="button" class="secondary-button" data-action="wechat-toggle" data-wechat-enabled="${enabled ? 'true' : 'false'}" ${panel.saving ? 'disabled' : ''}>${enabled ? '暂停监听' : '启用监听'}</button>` : ''}
        <button type="button" class="secondary-button" data-action="wechat-toggle-expand">${expanded ? '收起策略' : '策略与记录'}</button>
        ${bound || st?.hasToken ? `<button type="button" class="secondary-button connector-danger-btn" data-action="wechat-logout" ${panel.saving ? 'disabled' : ''}>解绑</button>` : ''}
      </div>
    </div>

    <p class="connector-card-desc">${bound
      ? `已绑定账号：${escapeHtml(cfg?.ownerUserId || '-')} · Bot ID：${escapeHtml(cfg?.botId || '-')} · 最近轮询：${st?.lastPollAtMs ? escapeHtml(formatWechatTime(st.lastPollAtMs)) : '尚未开始'} · 工具：<code>connector.wechat.status</code>${allowWrite ? '、<code>connector.wechat.send_message</code>、<code>connector.wechat.send_image</code>（支持图片及 SVG 自动转图）' : ''}`
      : '通过腾讯官方 iLink Bot 协议扫码直连本机 DDA，无需公网服务器。支持在微信中双向对话下发任务、远程授权，以及由 Agent 在人工审批后主动推送微信文字与图片/SVG 附件。'}</p>

    ${panel.error ? `<div class="settings-message settings-message-error" role="alert">${escapeHtml(panel.error)}</div>` : ''}
    ${panel.notice ? `<div class="settings-message settings-message-success" role="status">${escapeHtml(panel.notice)}</div>` : ''}
    ${expired ? '<div class="settings-message settings-message-error" role="alert">微信 Bot 凭据已失效（errcode -14），请点击“重新扫码”。</div>' : ''}
    ${st?.lastError && !expired ? `<div class="settings-message settings-message-error" role="alert">最近轮询异常：${escapeHtml(st.lastError)}</div>` : ''}

    ${renderQrBlock(panel)}

    ${expanded ? `<div class="wechat-config-card wechat-expanded-body">
      <div class="settings-divider"></div>
      <div class="settings-grid">
        <label class="settings-field">
          <span>默认执行工作区</span>
          <select name="wechatWorkspaceTarget" data-wechat-field="workspaceTarget">
            <option value="" ${!panel.draft.workspaceTarget ? 'selected' : ''}>通用对话（不绑定项目目录）</option>
            ${panel.projects.map((p) => `<option value="${escapeHtml(p.path)}" ${panel.draft.workspaceTarget === p.path ? 'selected' : ''}>${escapeHtml(p.label)}（${escapeHtml(p.path)}）</option>`).join('')}
          </select>
        </label>
        <label class="settings-field">
          <span>微信会话模式</span>
          <select name="wechatThreadMode" data-wechat-field="threadMode">
            <option value="reuse_thread" ${panel.draft.threadMode === 'reuse_thread' ? 'selected' : ''}>延续同一会话（发送 /new 开启新对话）</option>
            <option value="new_thread" ${panel.draft.threadMode === 'new_thread' ? 'selected' : ''}>每条消息新建会话</option>
            <option value="superagent" ${panel.draft.threadMode === 'superagent' ? 'selected' : ''}>SuperAgent 双层并发调度（多工单隔离 + Thread 直通）</option>
          </select>
        </label>
      </div>
      <div class="settings-grid">
        <label class="settings-field">
          <span>Agent 主动推送工具</span>
          <select name="wechatAllowWrite" data-wechat-field="allowWrite">
            <option value="true" ${panel.draft.allowWrite !== false ? 'selected' : ''}>允许（connector.wechat.send_message / send_image，需人工审批）</option>
            <option value="false" ${panel.draft.allowWrite === false ? 'selected' : ''}>关闭（仅响应微信发来的对话消息）</option>
          </select>
        </label>
        <label class="settings-field">
          <span>指定模型（可选，留空用全局默认）</span>
          <select name="wechatModel" data-wechat-field="model">
            <option value="" ${!panel.draft.model ? 'selected' : ''}>跟随全局默认模型</option>
            ${panel.availableModels.map((m) => `<option value="${escapeHtml(m)}" ${panel.draft.model === m ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('')}
          </select>
        </label>
      </div>
      <div class="settings-grid">
        <label class="settings-field">
          <span>推理强度</span>
          <select name="wechatReasoningEffort" data-wechat-field="reasoningEffort">
            <option value="auto" ${panel.draft.reasoningEffort === 'auto' ? 'selected' : ''}>自动（auto）</option>
            <option value="off" ${panel.draft.reasoningEffort === 'off' ? 'selected' : ''}>关闭（off）</option>
            <option value="low" ${panel.draft.reasoningEffort === 'low' ? 'selected' : ''}>低（low）</option>
            <option value="medium" ${panel.draft.reasoningEffort === 'medium' ? 'selected' : ''}>中（medium）</option>
            <option value="high" ${panel.draft.reasoningEffort === 'high' ? 'selected' : ''}>高（high）</option>
            <option value="max" ${panel.draft.reasoningEffort === 'max' ? 'selected' : ''}>最高（max）</option>
          </select>
        </label>
        <label class="settings-field">
          <span>远程授权与补充确认（离开电脑时在微信审批/回复）</span>
          <select name="wechatRemoteApproval" data-wechat-field="remoteApproval">
            <option value="true" ${panel.draft.remoteApproval !== false ? 'selected' : ''}>开启（同步推送授权与补充说明至微信，高危操作需带编号二次确认）</option>
            <option value="false" ${panel.draft.remoteApproval === false ? 'selected' : ''}>关闭（仅在电脑本地界面审批与回答）</option>
          </select>
        </label>
        <label class="settings-field">
          <span>额外白名单微信 ID（逗号分隔；默认仅本人）</span>
          <input name="wechatAllowedUsers" data-wechat-field="allowedUsersText" value="${escapeHtml(panel.draft.allowedUsersText)}" maxlength="1024" placeholder="留空表示仅本人微信可交互" spellcheck="false">
        </label>
      </div>
      <div class="connector-editor-actions">
        <button type="button" class="send-button" data-action="wechat-save-config" ${panel.saving ? 'disabled' : ''}>${panel.saving ? '保存中…' : '保存微信策略'}</button>
        <button type="button" class="secondary-button" data-action="wechat-refresh" ${panel.loading || !panel.native ? 'disabled' : ''}>刷新状态</button>
      </div>
      <ul class="wechat-cmd-list">
        <li><code>直接发文字</code>：下发任务或追问 · <code>/pending</code>：待审批 · <code>批准 / 拒绝 / 确认批准 编号</code>：远程授权 · <code>1-4</code>：选快捷项 · <code>/new</code>：新会话 · <code>/help</code>：帮助</li>
      </ul>
      ${recent.length > 0 ? `<div class="wechat-log-list">${recent.slice(0, 8).map((item) => `<div class="wechat-log-row">
        <span class="connector-pill ${item.status === 'REJECTED' || item.status === 'FAILED' ? 'connector-pill-warn' : 'connector-pill-ok'}">${item.direction === 'IN' ? '收' : '发'} · ${escapeHtml(item.status)}</span>
        <span class="wechat-log-time">${escapeHtml(formatWechatTime(item.atMs))}</span>
        <span class="wechat-log-preview">${escapeHtml(item.preview)}</span>
      </div>`).join('')}</div>` : '<p class="connector-card-desc">暂无收发记录。</p>'}
      ${panel.configPath ? `<p class="settings-path" title="${escapeHtml(panel.configPath)}">${escapeHtml(panel.configPath)}</p>` : ''}
      <p class="settings-hint">桌面端关闭后如需继续监听微信，可在终端运行 <code>dda wechat daemon</code>。</p>
    </div>` : ''}
  </article>`;
};

// Backwards-compatible wrapper for standalone tests.
export const renderSettingsWechatPanel = (panel: WechatPanelState): string => (
  `<section class="settings-group" id="settings-panel-wechat" data-settings-panel="wechat" aria-label="微信接入">${renderEmbeddedWechatConnectorCard({ ...panel, expanded: panel.expanded ?? true })}</section>`
);

export type { RuntimeWechatActionResponse };
