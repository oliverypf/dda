import type {
  RuntimeSuperagentConfig,
  RuntimeSuperagentDecision,
  RuntimeSuperagentStatusCounts,
  RuntimeSuperagentThread,
  RuntimeSuperagentTicket,
  RuntimeSuperagentWatchdogEvent
} from '../domain/models';
import {
  formatSuperagentCompletedRailMeta,
  partitionSuperagentTickets,
  superagentChannelBadgeLabel,
  superagentRouteLayerLabel,
  superagentStatusLabel,
  superagentStatusTone,
  type SuperagentConfigDraft
} from '../domain/superagent';

export interface SuperagentProjectOption {
  path: string;
  label: string;
}

export interface SuperagentRailCompletedOptions {
  tickets: RuntimeSuperagentTicket[];
  collapsed: boolean;
  activePage: string;
  activeThreadId?: string;
  inspectedTicketId?: string;
}

export interface SuperagentPanelOptions {
  config?: RuntimeSuperagentConfig;
  counts?: RuntimeSuperagentStatusCounts;
  tickets: RuntimeSuperagentTicket[];
  threads: RuntimeSuperagentThread[];
  decisions: RuntimeSuperagentDecision[];
  watchdogEvents: RuntimeSuperagentWatchdogEvent[];
  loading: boolean;
  busy: boolean;
  error: string;
  notice: string;
  lastRouteBadge: string;
  selectedThreadKey: string;
  inspectedTicketId?: string;
  composerText: string;
  selectedWorkspace: string;
  allowedPathsText: string;
  configOpen: boolean;
  configDraft: SuperagentConfigDraft;
  projects: SuperagentProjectOption[];
}

const escapeHtml = (value: unknown): string => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const formatTime = (ms?: number): string => {
  if (!ms || !Number.isFinite(ms)) return '-';
  return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });
};

const isolationModeLabel = (mode?: string): string =>
  mode === 'git_worktree' ? 'Git Worktree 隔离' : '工作区沙箱';

export function renderSuperagentRailCompletedSection(options: SuperagentRailCompletedOptions): string {
  const { completedTickets } = partitionSuperagentTickets(options.tickets);
  if (completedTickets.length === 0) return '';
  return `<div class="rail-superagent-group ${options.collapsed ? '' : 'open'}" data-superagent-rail-completed>
    <button class="rail-superagent-completed-toggle" type="button" data-action="toggle-superagent-completed" aria-expanded="${!options.collapsed}">
      <i data-lucide="circle-check" aria-hidden="true"></i>
      <span>已完成</span>
      <em class="rail-superagent-completed-count">${completedTickets.length}</em>
      <i class="project-chevron" data-lucide="${options.collapsed ? 'chevron-right' : 'chevron-down'}" aria-hidden="true"></i>
    </button>
    ${options.collapsed ? '' : `<div class="project-thread-list rail-superagent-completed-list" role="list">
      ${completedTickets.map((ticket) => {
        const isSelected = (options.activePage === 'workbench' && Boolean(ticket.ddaThreadId) && options.activeThreadId === ticket.ddaThreadId)
          || (options.activePage === 'superagent' && options.inspectedTicketId === ticket.ticketId);
        return `<button class="thread-row project-thread-row rail-superagent-ticket-row ${isSelected ? 'active' : ''}" type="button" data-action="open-superagent-completed" data-ticket-id="${escapeHtml(ticket.ticketId)}" data-dda-thread-id="${escapeHtml(ticket.ddaThreadId || '')}" title="${escapeHtml(ticket.title)}" ${isSelected ? 'aria-current="true"' : ''}>
          <span class="superagent-rail-dot" aria-hidden="true"></span>
          <span class="thread-title">${escapeHtml(ticket.title)}</span>
          <span class="thread-meta">${escapeHtml(formatSuperagentCompletedRailMeta(ticket))}</span>
        </button>`;
      }).join('')}
    </div>`}
  </div>`;
}

const renderInspectedCompletedCard = (ticket: RuntimeSuperagentTicket, busy: boolean): string => {
  const changedFiles = ticket.worktree?.changedFiles ?? [];
  const summaryText = ticket.resultSummary || ticket.routerNote || '任务已完成';
  return `<section class="panel-card superagent-inspected-card" data-superagent-inspected="${escapeHtml(ticket.ticketId)}">
    <header class="superagent-ticket-head">
      <div class="superagent-ticket-title-wrap">
        <span class="superagent-status-badge tone-ok">${escapeHtml(superagentStatusLabel(ticket.status))}</span>
        <span class="superagent-chip" data-superagent-channel>${escapeHtml(superagentChannelBadgeLabel(ticket))}</span>
        <strong>${escapeHtml(ticket.title)}</strong>
      </div>
      <div class="superagent-ticket-submeta">
        <code class="superagent-id">${escapeHtml(ticket.ticketId)}</code>
        <span class="panel-note">${escapeHtml(formatTime(ticket.updatedAtMs))}</span>
        ${ticket.ddaThreadId ? `<button type="button" class="secondary-action small" data-action="superagent-open-thread" data-thread-id="${escapeHtml(ticket.ddaThreadId)}" ${busy ? 'disabled' : ''}>查看完整会话</button>` : ''}
        <button type="button" class="secondary-action small" data-action="superagent-close-inspected">收起详情</button>
      </div>
    </header>
    <p class="superagent-router-note">${escapeHtml(summaryText)}</p>
    ${changedFiles.length > 0 ? `<div class="superagent-worktree-box superagent-inspected-files">
      <div class="superagent-worktree-head">
        <strong>变更文件（${changedFiles.length}）</strong>
        ${ticket.worktree?.branch ? `<code>${escapeHtml(ticket.worktree.branch)}</code>` : ''}
      </div>
      <div class="superagent-files">${changedFiles.slice(0, 12).map((f) => `<code>${escapeHtml(f)}</code>`).join(' ')}</div>
    </div>` : ''}
  </section>`;
};

const renderTicketCard = (ticket: RuntimeSuperagentTicket, busy: boolean): string => {
  const tone = superagentStatusTone(ticket.status);
  const label = superagentStatusLabel(ticket.status);
  const paths = ticket.mandate?.allowedPaths?.join(', ') || '.';
  const caps = ticket.mandate?.allowedCapabilities?.join(', ') || 'none';
  const digestShort = (ticket.mandateDigest || '').slice(0, 18);
  const changedFiles = ticket.worktree?.changedFiles ?? [];
  const isTerminal = ticket.status === 'COMPLETED' || ticket.status === 'STOPPED';
  const canAdopt = ticket.status === 'READY_FOR_REVIEW' && Boolean(ticket.worktree?.branch);
  const canStop = ticket.status === 'OPEN' || ticket.status === 'RUNNING' || ticket.status === 'BLOCKED';
  const canDiscard = !isTerminal && (Boolean(ticket.worktree?.branch) || ticket.status === 'READY_FOR_REVIEW' || ticket.status === 'BLOCKED');
  const canFollowUp = ['OPEN', 'RUNNING', 'READY_FOR_REVIEW', 'BLOCKED'].includes(ticket.status);
  const showError = Boolean(ticket.lastError) && ticket.status !== 'COMPLETED';
  const showWatchdog = ticket.watchdogStrikes > 0 && ticket.status !== 'COMPLETED';

  return `<article class="panel-card superagent-ticket-card" data-superagent-ticket="${escapeHtml(ticket.ticketId)}" data-status="${escapeHtml(ticket.status)}">
    <header class="superagent-ticket-head">
      <div class="superagent-ticket-title-wrap">
        <span class="superagent-status-badge tone-${escapeHtml(tone)}">${escapeHtml(label)}</span>
        <span class="superagent-chip" data-superagent-channel>${escapeHtml(superagentChannelBadgeLabel(ticket))}</span>
        <strong>${escapeHtml(ticket.title)}</strong>
      </div>
      <div class="superagent-ticket-submeta">
        <code class="superagent-id">${escapeHtml(ticket.ticketId)}</code>
        <span class="panel-note">${escapeHtml(formatTime(ticket.updatedAtMs))}</span>
      </div>
    </header>
    <p class="superagent-router-note">${escapeHtml(ticket.routerNote || ticket.prompt)}</p>
    <div class="superagent-summary-pills">
      <span class="superagent-chip" title="隔离模式">${escapeHtml(isolationModeLabel(ticket.mandate?.isolationMode))}</span>
      <span class="superagent-chip" title="不可变 Mandate 授权路径">Paths: ${escapeHtml(paths)}</span>
      ${showWatchdog ? `<span class="superagent-chip warn">Watchdog 恢复 ${ticket.watchdogStrikes} 次</span>` : ''}
    </div>
    ${ticket.worktree ? `<div class="superagent-worktree-box">
      <div class="superagent-worktree-head">
        <strong>隔离分支</strong>
        <code>${escapeHtml(ticket.worktree.branch)}</code>
        <span class="panel-note">变更 ${changedFiles.length} 个文件</span>
      </div>
      ${changedFiles.length > 0 ? `<div class="superagent-files">${changedFiles.slice(0, 8).map((f) => `<code>${escapeHtml(f)}</code>`).join(' ')}</div>` : ''}
      ${ticket.worktree.diffStat ? `<details class="superagent-diff-details">
        <summary>查看变更统计</summary>
        <pre class="superagent-diffstat">${escapeHtml(ticket.worktree.diffStat)}</pre>
      </details>` : ''}
    </div>` : ''}
    ${showError ? `<div class="superagent-error-note">${escapeHtml(ticket.lastError)}</div>` : ''}
    <details class="superagent-tech-details">
      <summary>沙箱与路由详情</summary>
      <div class="superagent-meta-row">
        <span class="superagent-chip" title="Thread 订阅直通键">Thread: ${escapeHtml(ticket.threadKey)}</span>
        <span class="superagent-chip" title="预授权能力">Caps: ${escapeHtml(caps)}</span>
        ${digestShort ? `<span class="superagent-chip mono" title="Mandate SHA-256">${escapeHtml(digestShort)}…</span>` : ''}
      </div>
    </details>
    <div class="superagent-card-actions">
      ${canAdopt ? `<button type="button" class="primary-action small" data-action="superagent-adopt" data-ticket-id="${escapeHtml(ticket.ticketId)}" ${busy ? 'disabled' : ''}>采纳合并</button>
      <button type="button" class="secondary-action small" data-action="superagent-dry-run" data-ticket-id="${escapeHtml(ticket.ticketId)}" ${busy ? 'disabled' : ''}>冲突预检</button>` : ''}
      ${ticket.ddaThreadId ? `<button type="button" class="secondary-action small" data-action="superagent-open-thread" data-thread-id="${escapeHtml(ticket.ddaThreadId)}" ${busy ? 'disabled' : ''}>查看会话</button>` : ''}
      ${canFollowUp ? `<button type="button" class="secondary-action small" data-action="superagent-focus-thread" data-thread-key="${escapeHtml(ticket.threadKey)}" ${busy ? 'disabled' : ''}>在此 Thread 追问</button>` : ''}
      ${canStop ? `<button type="button" class="secondary-action small" data-action="superagent-stop" data-ticket-id="${escapeHtml(ticket.ticketId)}" ${busy ? 'disabled' : ''}>停止 Worker</button>` : ''}
      ${canDiscard ? `<button type="button" class="secondary-action small danger" data-action="superagent-discard" data-ticket-id="${escapeHtml(ticket.ticketId)}" ${busy ? 'disabled' : ''}>丢弃</button>` : ''}
    </div>
  </article>`;
};

export function renderSuperagentPage(options: SuperagentPanelOptions): string {
  const c = options.counts ?? {
    openTickets: 0,
    runningTickets: 0,
    readyForReviewTickets: 0,
    blockedTickets: 0,
    completedTickets: 0,
    stoppedTickets: 0,
    failedTickets: 0,
    activeSubscriptions: 0,
    pendingEffects: 0,
    runningWorkers: 0,
    watchdogEvents: 0
  };
  const maxWorkers = options.config?.maxConcurrentWorkers ?? 3;
  const activeThreads = options.threads.filter((t) => Boolean(t.activeTicketId));
  const { activeTickets, completedTickets, terminatedTickets } = partitionSuperagentTickets(options.tickets);
  const inspectedCompleted = options.inspectedTicketId
    ? completedTickets.find((t) => t.ticketId === options.inspectedTicketId)
    : undefined;

  return `<section class="page-panel superagent-page" data-superagent-page>
    <header class="page-header superagent-header">
      <div>
        <h2>超级智能体（SuperAgent）</h2>
        <p class="panel-note">DeepSeek SuperAgent 双层架构：常驻轻量 <strong>Router</strong> 统一承接连续对话与快慢路径过滤，已订阅 <strong>Thread</strong> 直通隔离 <strong>Git Worktree Worker</strong>（预授权 Mandate 沙箱），独立 <strong>Watchdog</strong> 持续巡检。</p>
      </div>
      <div class="superagent-header-actions">
        <button type="button" class="secondary-action" data-action="superagent-poll-channels" ${options.busy ? 'disabled' : ''}>拉取外部事件</button>
        <button type="button" class="secondary-action" data-action="superagent-tick" ${options.busy ? 'disabled' : ''}>推进调度</button>
        <button type="button" class="secondary-action" data-action="superagent-watchdog" ${options.busy ? 'disabled' : ''}>Watchdog 巡检</button>
        <button type="button" class="secondary-action" data-action="superagent-toggle-config">${options.configOpen ? '收起沙箱配置' : '沙箱与 Watchdog 配置'}</button>
        <button type="button" class="secondary-action" data-action="superagent-refresh" ${options.loading ? 'disabled' : ''}>刷新</button>
      </div>
    </header>

    <div class="superagent-metrics-bar">
      <div class="superagent-metric"><span>活跃 Worker</span><strong>${c.runningWorkers} / ${maxWorkers}</strong></div>
      <div class="superagent-metric"><span>活跃 Thread 订阅</span><strong>${c.activeSubscriptions}</strong></div>
      <div class="superagent-metric"><span>待审合并</span><strong>${c.readyForReviewTickets}</strong></div>
      <div class="superagent-metric"><span>阻塞待决</span><strong>${c.blockedTickets}</strong></div>
      <div class="superagent-metric"><span>待处理 Effects</span><strong>${c.pendingEffects}</strong></div>
      <div class="superagent-metric"><span>Watchdog 介入</span><strong>${c.watchdogEvents}</strong></div>
    </div>

    ${options.error ? `<div class="panel-alert error" role="alert">${escapeHtml(options.error)}</div>` : ''}
    ${options.notice ? `<div class="panel-alert notice" data-superagent-notice>${escapeHtml(options.notice)}</div>` : ''}

    ${options.configOpen ? `<section class="panel-card superagent-config-card" data-superagent-config>
      <h3>预授权 Mandate 沙箱与 Watchdog 配置</h3>
      <form class="superagent-config-form" data-form="superagent-config" novalidate>
        <div class="settings-grid">
          <label class="settings-field">
            <span>Router 轻量模型（可选）</span>
            <input name="routerModel" value="${escapeHtml(options.configDraft.routerModel)}" placeholder="留空使用默认/规则路由">
          </label>
          <label class="settings-field">
            <span>Worker 编码模型（可选）</span>
            <input name="workerModel" value="${escapeHtml(options.configDraft.workerModel)}" placeholder="留空使用默认强模型">
          </label>
          <label class="settings-field">
            <span>最大并发 Worker 数 (1-8)</span>
            <input name="maxConcurrentWorkers" type="number" min="1" max="8" value="${escapeHtml(options.configDraft.maxConcurrentWorkers)}">
          </label>
          <label class="settings-field">
            <span>隔离模式</span>
            <select name="isolationMode">
              <option value="git_worktree" ${options.configDraft.isolationMode === 'git_worktree' ? 'selected' : ''}>Git Worktree 隔离分支</option>
              <option value="workspace_sandbox" ${options.configDraft.isolationMode === 'workspace_sandbox' ? 'selected' : ''}>工作区路径沙箱</option>
            </select>
          </label>
          <label class="settings-field">
            <span>允许修改路径（逗号分隔，. 为全仓）</span>
            <input name="allowedPathsText" value="${escapeHtml(options.configDraft.allowedPathsText)}" placeholder="src, tests">
          </label>
          <label class="settings-field">
            <span>预授权能力（逗号分隔）</span>
            <input name="allowedCapabilitiesText" value="${escapeHtml(options.configDraft.allowedCapabilitiesText)}">
          </label>
          <label class="settings-field">
            <span>命令白名单（逗号分隔）</span>
            <input name="allowedCommandsText" value="${escapeHtml(options.configDraft.allowedCommandsText)}">
          </label>
          <label class="settings-field">
            <span>Watchdog 心跳超时（秒）</span>
            <input name="heartbeatTimeoutSec" type="number" min="5" max="600" value="${escapeHtml(options.configDraft.heartbeatTimeoutSec)}">
          </label>
          <label class="settings-field">
            <span>Worker 最长时长（分钟）</span>
            <input name="maxWorkerDurationMin" type="number" min="1" max="120" value="${escapeHtml(options.configDraft.maxWorkerDurationMin)}">
          </label>
        </div>
        <h4>外部事件源桥接（微信 iLink / GitHub Issues & PR）</h4>
        <div class="settings-grid">
          <label class="settings-field">
            <span>GitHub 连接器 ID</span>
            <input name="githubConnectorId" value="${escapeHtml(options.configDraft.githubConnectorId)}" placeholder="github">
          </label>
          <label class="settings-field">
            <span>监听仓库（owner/repo，逗号分隔）</span>
            <input name="githubReposText" value="${escapeHtml(options.configDraft.githubReposText)}" placeholder="org/repo-a, org/repo-b">
          </label>
          <label class="settings-field">
            <span>新 Issue/评论触发提及词</span>
            <input name="githubTriggerMention" value="${escapeHtml(options.configDraft.githubTriggerMention)}" placeholder="@dda（留空则全部受理）">
          </label>
        </div>
        <div class="superagent-config-footer">
          <label class="checkbox-label">
            <input type="checkbox" name="offlineRouterFallback" ${options.configDraft.offlineRouterFallback ? 'checked' : ''}>
            <span>无模型密钥时启用规则 Router 兜底</span>
          </label>
          <label class="checkbox-label">
            <input type="checkbox" name="wechatAutoReply" ${options.configDraft.wechatAutoReply ? 'checked' : ''}>
            <span>微信 iLink 自动回推</span>
          </label>
          <label class="checkbox-label">
            <input type="checkbox" name="githubEnabled" ${options.configDraft.githubEnabled ? 'checked' : ''}>
            <span>启用 GitHub 监听</span>
          </label>
          <label class="checkbox-label">
            <input type="checkbox" name="githubAutoComment" ${options.configDraft.githubAutoComment ? 'checked' : ''}>
            <span>GitHub 自动回写评论</span>
          </label>
          <button type="submit" class="primary-action small" ${options.busy ? 'disabled' : ''}>保存配置</button>
        </div>
      </form>
    </section>` : ''}

    <section class="panel-card superagent-composer-card">
      <div class="superagent-composer-head">
        <h3>统一 Router 对话投递</h3>
        ${options.lastRouteBadge ? `<span class="superagent-route-badge" data-superagent-last-route>${escapeHtml(options.lastRouteBadge)}</span>` : ''}
      </div>
      <form class="superagent-trigger-form" data-form="superagent-submit" novalidate>
        <div class="settings-grid">
          <label class="settings-field">
            <span>目标 Thread</span>
            <select name="threadKey" data-sync-value>
              <option value="" ${!options.selectedThreadKey ? 'selected' : ''}>新建独立话题（经 Router 建单与订阅）</option>
              ${activeThreads.map((t) => `<option value="${escapeHtml(t.threadKey)}" ${options.selectedThreadKey === t.threadKey ? 'selected' : ''}>直通：${escapeHtml(t.title)} (${escapeHtml(t.activeTicketId)})</option>`).join('')}
            </select>
          </label>
          <label class="settings-field">
            <span>绑定项目工作区</span>
            <select name="workspacePath" data-sync-value>
              <option value="" ${!options.selectedWorkspace ? 'selected' : ''}>使用当前/默认工作区</option>
              ${options.projects.map((p) => `<option value="${escapeHtml(p.path)}" ${options.selectedWorkspace === p.path ? 'selected' : ''}>${escapeHtml(p.label)}</option>`).join('')}
            </select>
          </label>
          <label class="settings-field">
            <span>本次 Mandate 允许路径（可选收窄）</span>
            <input name="allowedPaths" value="${escapeHtml(options.allowedPathsText)}" placeholder="如：runtime/src, docs">
          </label>
        </div>
        <textarea name="text" rows="2" placeholder="输入需求并发派发任务，或选择已有 Thread 直通追问；也支持 /help /status /tickets /stop <id> /adopt <id> /discard <id>" ${options.busy ? 'disabled' : ''}>${escapeHtml(options.composerText)}</textarea>
        <div class="superagent-composer-actions">
          <span class="panel-note">Router 不挂载重型工具，多任务无需排队等待上一条结束。</span>
          <button type="submit" class="primary-action" ${options.busy ? 'disabled' : ''}>投递到 Router</button>
        </div>
      </form>
    </section>

    ${inspectedCompleted ? renderInspectedCompletedCard(inspectedCompleted, options.busy) : ''}

    <section class="superagent-section">
      <div class="superagent-section-head">
        <h3>进行中与待审工单（${activeTickets.length}）</h3>
        ${completedTickets.length > 0 ? `<span class="panel-note">已完成 ${completedTickets.length} 项（已列在左侧导航栏）</span>` : ''}
      </div>
      ${activeTickets.length === 0
        ? (completedTickets.length > 0
          ? `<div class="panel-card empty-state">当前暂无进行中或待审工单。已完成的 ${completedTickets.length} 项任务已列在左侧「超级智能体 → 已完成」列表中，点击即可查看会话或成果。</div>`
          : '<div class="panel-card empty-state">暂无工单。在上方输入任务即可通过 Router 创建 Ticket 并派发隔离 Worker。</div>')
        : `<div class="superagent-ticket-grid">${activeTickets.map((t) => renderTicketCard(t, options.busy)).join('')}</div>`}
    </section>

    ${terminatedTickets.length > 0 ? `<details class="panel-card superagent-terminated-details" data-superagent-terminated>
      <summary>已停止 / 失败记录（${terminatedTickets.length}）</summary>
      <div class="superagent-ticket-grid">${terminatedTickets.map((t) => renderTicketCard(t, options.busy)).join('')}</div>
    </details>` : ''}

    <div class="superagent-bottom-grid">
      <section class="panel-card">
        <h3>近期快慢路径路由决策</h3>
        ${options.decisions.length === 0
          ? '<p class="panel-note">暂无决策记录。</p>'
          : `<ul class="superagent-audit-list">${options.decisions.slice(0, 12).map((d) => `<li>
              <span class="superagent-chip">${escapeHtml(superagentRouteLayerLabel(d.layer))}</span>
              <strong>${escapeHtml(d.action)}</strong>
              ${d.ticketId ? `<code>${escapeHtml(d.ticketId)}</code>` : ''}
              <span class="panel-note">${escapeHtml(d.routerNote)}</span>
            </li>`).join('')}</ul>`}
      </section>
      <section class="panel-card">
        <h3>Watchdog 巡检事件</h3>
        ${options.watchdogEvents.length === 0
          ? '<p class="panel-note">运行健康，暂无异常介入记录。</p>'
          : `<ul class="superagent-audit-list">${options.watchdogEvents.slice(0, 12).map((ev) => `<li>
              <span class="superagent-chip warn">${escapeHtml(ev.anomalyKind)}</span>
              <code>${escapeHtml(ev.ticketId)}</code>
              <span>${escapeHtml(ev.detail)}</span>
            </li>`).join('')}</ul>`}
      </section>
    </div>
  </section>`;
}
