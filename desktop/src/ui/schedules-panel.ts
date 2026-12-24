import type { RuntimeScheduleRecord } from '../domain/models';
import {
  SCHEDULE_TEMPLATES,
  SCHEDULE_WEEKDAYS,
  formatNextRunCountdown,
  formatScheduleTimestamp,
  scheduleRunStatusLabel,
  scheduleRunStatusTone,
  type ScheduleFormDraft
} from '../domain/schedules';

export interface ScheduleProjectOption {
  path: string;
  label: string;
}

export interface SchedulesPanelOptions {
  schedules: RuntimeScheduleRecord[];
  loading: boolean;
  busy: boolean;
  error: string;
  notice: string;
  formOpen: boolean;
  draft: ScheduleFormDraft;
  formError: string;
  expandedHistoryIds: ReadonlySet<string>;
  projects: ScheduleProjectOption[];
  availableModels: string[];
  nowMs?: number;
}

const escapeHtml = (value: unknown): string => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const renderScheduleEditor = (
  draft: ScheduleFormDraft,
  projects: ScheduleProjectOption[],
  availableModels: string[],
  busy: boolean,
  formError: string
): string => {
  const isEdit = draft.mode === 'edit';
  const showDays = draft.kind === 'daily' || draft.kind === 'weekly';
  const showTime = draft.kind === 'daily' || draft.kind === 'weekly';
  return `<section class="panel-card schedule-editor-card" data-schedule-editor>
    <div class="schedule-editor-header">
      <div>
        <h3>${isEdit ? '编辑定时任务' : '新建定时任务'}</h3>
        <p class="panel-note">任务保存在本机 <code>schedules.json</code> 中。桌面端运行期间到期会在独立后台会话自动执行，不会打断当前对话。</p>
      </div>
      <button type="button" class="icon-button" data-action="schedule-cancel-form" aria-label="关闭表单"><i data-lucide="x-circle"></i></button>
    </div>
    <form class="schedule-form" data-form="schedule-editor" novalidate>
      <div class="settings-grid">
        <label class="settings-field">
          <span>任务名称</span>
          <input name="name" value="${escapeHtml(draft.name)}" maxlength="120" placeholder="例如：arXiv / GitHub 每日盯盘" ${busy ? 'disabled' : ''}>
        </label>
        <label class="settings-field">
          <span>执行频率</span>
          <select name="kind" data-schedule-field="kind" ${busy ? 'disabled' : ''}>
            <option value="daily" ${draft.kind === 'daily' ? 'selected' : ''}>每天定时</option>
            <option value="weekly" ${draft.kind === 'weekly' ? 'selected' : ''}>每周定时</option>
            <option value="interval" ${draft.kind === 'interval' ? 'selected' : ''}>固定间隔</option>
            <option value="once" ${draft.kind === 'once' ? 'selected' : ''}>单次定时</option>
            <option value="cron" ${draft.kind === 'cron' ? 'selected' : ''}>Cron 表达式</option>
          </select>
        </label>
      </div>
      <div class="settings-grid">
        ${showTime ? `<label class="settings-field">
          <span>执行时间（${escapeHtml(draft.timezone)}）</span>
          <input type="time" name="timeOfDay" value="${escapeHtml(draft.timeOfDay)}" ${busy ? 'disabled' : ''}>
        </label>` : ''}
        ${draft.kind === 'interval' ? `<label class="settings-field">
          <span>间隔分钟数（1 - 43200）</span>
          <input type="number" name="intervalMinutes" min="1" max="43200" step="1" value="${escapeHtml(draft.intervalMinutes)}" ${busy ? 'disabled' : ''}>
        </label>` : ''}
        ${draft.kind === 'once' ? `<label class="settings-field">
          <span>执行日期与时间</span>
          <input type="datetime-local" name="runAtLocal" value="${escapeHtml(draft.runAtLocal)}" ${busy ? 'disabled' : ''}>
        </label>` : ''}
        ${draft.kind === 'cron' ? `<label class="settings-field">
          <span>5 段 Cron 表达式</span>
          <input name="cron" value="${escapeHtml(draft.cron)}" maxlength="120" placeholder="0 9 * * 1-5" ${busy ? 'disabled' : ''}>
        </label>` : ''}
        <label class="settings-field">
          <span>绑定工作区</span>
          <select name="workspaceTarget" ${busy ? 'disabled' : ''}>
            <option value="__projectless__" ${draft.workspaceTarget === '__projectless__' ? 'selected' : ''}>通用对话（不绑定项目）</option>
            ${projects.map((p) => `<option value="${escapeHtml(p.path)}" ${draft.workspaceTarget === p.path ? 'selected' : ''}>${escapeHtml(p.label)}</option>`).join('')}
          </select>
        </label>
      </div>
      ${showDays ? `<div class="settings-field">
        <span>${draft.kind === 'weekly' ? '执行星期（至少选一天）' : '限定星期（留空或全选表示每天）'}</span>
        <div class="schedule-weekday-picker">
          ${SCHEDULE_WEEKDAYS.map((day) => {
            const active = draft.daysOfWeek.includes(day.value);
            return `<button type="button" class="schedule-weekday-chip ${active ? 'active' : ''}" data-action="schedule-toggle-day" data-day="${day.value}" aria-pressed="${active}" ${busy ? 'disabled' : ''}>${escapeHtml(day.label)}</button>`;
          }).join('')}
        </div>
      </div>` : ''}
      <div class="settings-grid">
        <label class="settings-field">
          <span>会话模式</span>
          <select name="threadMode" ${busy ? 'disabled' : ''}>
            <option value="new_thread" ${draft.threadMode === 'new_thread' ? 'selected' : ''}>每次新建独立会话</option>
            <option value="reuse_thread" ${draft.threadMode === 'reuse_thread' ? 'selected' : ''}>复用同一追踪会话（适合增量比对）</option>
          </select>
        </label>
        <label class="settings-field">
          <span>错过计划时间</span>
          <select name="catchUpPolicy" ${busy ? 'disabled' : ''}>
            <option value="run_once" ${draft.catchUpPolicy === 'run_once' ? 'selected' : ''}>应用打开后补跑一次</option>
            <option value="skip_missed" ${draft.catchUpPolicy === 'skip_missed' ? 'selected' : ''}>跳过过期槽位，等待下次</option>
          </select>
        </label>
      </div>
      <div class="settings-grid">
        <label class="settings-field">
          <span>指定模型（可选）</span>
          <input name="model" list="schedule-model-options" value="${escapeHtml(draft.model)}" maxlength="160" placeholder="留空使用默认模型" ${busy ? 'disabled' : ''}>
          <datalist id="schedule-model-options">
            ${availableModels.map((id) => `<option value="${escapeHtml(id)}"></option>`).join('')}
          </datalist>
        </label>
        <label class="settings-field">
          <span>推理强度（可选）</span>
          <select name="reasoningEffort" ${busy ? 'disabled' : ''}>
            <option value="" ${draft.reasoningEffort === '' ? 'selected' : ''}>跟随默认设置</option>
            <option value="auto" ${draft.reasoningEffort === 'auto' ? 'selected' : ''}>自动</option>
            <option value="off" ${draft.reasoningEffort === 'off' ? 'selected' : ''}>关闭</option>
            <option value="low" ${draft.reasoningEffort === 'low' ? 'selected' : ''}>低</option>
            <option value="medium" ${draft.reasoningEffort === 'medium' ? 'selected' : ''}>中</option>
            <option value="high" ${draft.reasoningEffort === 'high' ? 'selected' : ''}>高</option>
            <option value="max" ${draft.reasoningEffort === 'max' ? 'selected' : ''}>最高</option>
          </select>
        </label>
      </div>
      <label class="settings-field">
        <span>任务说明（可选）</span>
        <input name="description" value="${escapeHtml(draft.description)}" maxlength="500" placeholder="简述该定时任务的用途" ${busy ? 'disabled' : ''}>
      </label>
      <label class="settings-field settings-field-multiline">
        <span>到期执行的任务需求（Prompt）</span>
        <textarea name="prompt" rows="5" maxlength="8000" placeholder="描述希望 dda 自动执行的具体步骤、核查项与输出格式…" ${busy ? 'disabled' : ''}>${escapeHtml(draft.prompt)}</textarea>
      </label>
      <label class="schedule-checkbox-row">
        <input type="checkbox" name="enabled" ${draft.enabled ? 'checked' : ''} ${busy ? 'disabled' : ''}>
        <span>保存后立即启用调度</span>
      </label>
      ${formError ? `<div class="settings-message settings-message-error" role="alert">${escapeHtml(formError)}</div>` : ''}
      <div class="governance-actions">
        <button type="button" class="secondary-button" data-action="schedule-cancel-form" ${busy ? 'disabled' : ''}>取消</button>
        <button type="submit" class="governance-button governance-button-primary" ${busy ? 'disabled' : ''}>${busy ? '正在保存…' : (isEdit ? '保存修改' : '创建定时任务')}</button>
      </div>
    </form>
  </section>`;
};

const renderScheduleCard = (
  item: RuntimeScheduleRecord,
  projects: ScheduleProjectOption[],
  expanded: boolean,
  busy: boolean,
  nowMs: number
): string => {
  const projectLabel = item.unboundProject || !item.workspacePath
    ? '通用对话'
    : (projects.find((p) => p.path === item.workspacePath)?.label || item.workspacePath.split(/[\\/]/u).pop() || item.workspacePath);
  const statusTone = item.running ? 'running' : scheduleRunStatusTone(item.lastRunStatus);
  const statusLabel = item.running ? '运行中' : scheduleRunStatusLabel(item.lastRunStatus);
  const nextLabel = item.enabled
    ? `${formatScheduleTimestamp(item.nextRunAtMs)}（${formatNextRunCountdown(item.nextRunAtMs, nowMs)}）`
    : '已暂停';
  const threadId = item.lastThreadId || item.boundThreadId || '';
  const runs = Array.isArray(item.recentRuns) ? item.recentRuns : [];

  return `<article class="panel-card schedule-card ${item.enabled ? '' : 'schedule-card-disabled'}" data-schedule-id="${escapeHtml(item.id)}">
    <div class="schedule-card-head">
      <div class="schedule-card-title-group">
        <div class="schedule-card-title-row">
          <strong>${escapeHtml(item.name)}</strong>
          <span class="schedule-badge schedule-badge-${item.enabled ? 'enabled' : 'disabled'}">${item.enabled ? '已启用' : '已暂停'}</span>
          <span class="schedule-badge schedule-badge-${statusTone}">${escapeHtml(statusLabel)}</span>
        </div>
        ${item.description ? `<p class="schedule-card-desc">${escapeHtml(item.description)}</p>` : ''}
      </div>
      <div class="schedule-card-actions">
        <button type="button" class="governance-button governance-button-primary" data-action="schedule-run-now" data-schedule-id="${escapeHtml(item.id)}" ${busy || item.running ? 'disabled' : ''} title="立即在后台执行一次"><i data-lucide="play"></i><span>立即运行</span></button>
        ${threadId ? `<button type="button" class="governance-button" data-action="schedule-open-thread" data-thread-id="${escapeHtml(threadId)}" data-schedule-id="${escapeHtml(item.id)}">查看对话</button>` : ''}
        <button type="button" class="governance-button" data-action="schedule-toggle-enabled" data-schedule-id="${escapeHtml(item.id)}" data-enabled="${item.enabled ? 'false' : 'true'}" ${busy ? 'disabled' : ''}><i data-lucide="${item.enabled ? 'pause' : 'play'}"></i><span>${item.enabled ? '暂停' : '启用'}</span></button>
        <button type="button" class="governance-button" data-action="schedule-edit" data-schedule-id="${escapeHtml(item.id)}" ${busy ? 'disabled' : ''}><i data-lucide="pencil"></i><span>编辑</span></button>
        <button type="button" class="governance-button schedule-delete-btn" data-action="schedule-delete" data-schedule-id="${escapeHtml(item.id)}" ${busy || item.running ? 'disabled' : ''}><i data-lucide="trash-2"></i><span>删除</span></button>
      </div>
    </div>
    <div class="schedule-meta-grid">
      <div><span>周期</span><strong>${escapeHtml(item.scheduleSummary)}</strong></div>
      <div><span>下次执行</span><strong>${escapeHtml(nextLabel)}</strong></div>
      <div><span>工作区</span><strong title="${escapeHtml(item.workspacePath || '不绑定项目')}">${escapeHtml(projectLabel)}</strong></div>
      <div><span>会话模式</span><strong>${item.threadMode === 'reuse_thread' ? '复用追踪会话' : '每次新建会话'}</strong></div>
      <div><span>累计运行</span><strong>${item.runCount ?? 0} 次</strong></div>
      <div><span>ID</span><strong class="schedule-mono">${escapeHtml(item.id)}</strong></div>
    </div>
    <div class="schedule-prompt-preview" title="${escapeHtml(item.prompt)}">${escapeHtml(item.prompt.length > 220 ? `${item.prompt.slice(0, 220)}…` : item.prompt)}</div>
    ${item.lastError ? `<div class="schedule-last-error" role="alert">最近错误：${escapeHtml(item.lastError)}</div>` : ''}
    ${runs.length > 0 ? `<div class="schedule-history-section">
      <button type="button" class="schedule-history-toggle" data-action="schedule-toggle-history" data-schedule-id="${escapeHtml(item.id)}" aria-expanded="${expanded}">
        <span>最近执行记录（${runs.length}）</span>
        <i data-lucide="${expanded ? 'chevron-down' : 'chevron-right'}"></i>
      </button>
      ${expanded ? `<ul class="schedule-runs-list">
        ${runs.map((run) => `<li class="schedule-run-row">
          <span class="schedule-badge schedule-badge-${scheduleRunStatusTone(run.status)}">${escapeHtml(scheduleRunStatusLabel(run.status))}</span>
          <span class="schedule-run-meta">${escapeHtml(run.trigger === 'manual' ? '手动' : '定时')} · ${escapeHtml(formatScheduleTimestamp(run.startedAtMs))}</span>
          ${run.error ? `<span class="schedule-run-error" title="${escapeHtml(run.error)}">${escapeHtml(run.error)}</span>` : ''}
          ${run.threadId ? `<button type="button" class="governance-button schedule-run-link" data-action="schedule-open-thread" data-thread-id="${escapeHtml(run.threadId)}" data-schedule-id="${escapeHtml(item.id)}">打开会话</button>` : ''}
        </li>`).join('')}
      </ul>` : ''}
    </div>` : ''}
  </article>`;
};

export function renderSchedulesPage(options: SchedulesPanelOptions): string {
  const {
    schedules,
    loading,
    busy,
    error,
    notice,
    formOpen,
    draft,
    formError,
    expandedHistoryIds,
    projects,
    availableModels,
    nowMs = Date.now()
  } = options;
  const enabledCount = schedules.filter((item) => item.enabled !== false).length;
  const runningCount = schedules.filter((item) => item.running).length;
  const nextUpcoming = schedules
    .filter((item) => item.enabled !== false && typeof item.nextRunAtMs === 'number' && item.nextRunAtMs > 0)
    .sort((a, b) => (a.nextRunAtMs ?? 0) - (b.nextRunAtMs ?? 0))[0];

  return `<div class="page-placeholder schedules-page" data-schedules-page>
    <div class="memory-page-heading">
      <div>
        <span class="eyebrow">后台自动调度</span>
        <h1>定时任务</h1>
      </div>
      <div class="governance-actions">
        <button type="button" class="secondary-button" data-action="schedule-refresh" ${loading || busy ? 'disabled' : ''}><i data-lucide="rotate-ccw"></i><span>刷新</span></button>
        <button type="button" class="primary-action schedule-create-btn" data-action="schedule-new" ${busy ? 'disabled' : ''}><i data-lucide="plus"></i><span>新建定时任务</span></button>
      </div>
    </div>
    <p class="panel-note">你也可以在任意对话里直接说「每天早上 9 点帮我盯 arXiv / GitHub 是否有更新」，Agent 会通过受控 <code>schedule.create</code> 工具为你创建定时任务。桌面端运行期间到期会在独立后台会话自动执行，完成后发送系统通知。</p>
    <div class="schedule-summary-strip">
      <div class="schedule-stat-card"><span>全部任务</span><strong>${schedules.length}</strong></div>
      <div class="schedule-stat-card"><span>已启用</span><strong>${enabledCount}</strong></div>
      <div class="schedule-stat-card"><span>运行中</span><strong>${runningCount}</strong></div>
      <div class="schedule-stat-card"><span>最近一次计划</span><strong>${nextUpcoming ? escapeHtml(formatNextRunCountdown(nextUpcoming.nextRunAtMs, nowMs)) : '无'}</strong></div>
    </div>
    ${error ? `<div class="settings-message settings-message-error" role="alert">${escapeHtml(error)}</div>` : ''}
    ${notice ? `<div class="settings-message settings-message-success" role="status">${escapeHtml(notice)}</div>` : ''}
    <section class="schedule-templates-section" aria-label="快捷模板">
      <div class="schedule-section-label">快捷模板</div>
      <div class="schedule-template-grid">
        ${SCHEDULE_TEMPLATES.map((tpl) => `<button type="button" class="schedule-template-card" data-action="schedule-template" data-template-id="${escapeHtml(tpl.templateId)}" ${busy ? 'disabled' : ''}>
          <strong>${escapeHtml(tpl.name)}</strong>
          <span>${escapeHtml(tpl.description)}</span>
          <em>${escapeHtml(tpl.kind === 'weekly' ? '每周定时' : tpl.daysOfWeek?.length === 5 ? '工作日定时' : '每天定时')} · ${escapeHtml(tpl.timeOfDay ?? '')}</em>
        </button>`).join('')}
      </div>
    </section>
    ${formOpen ? renderScheduleEditor(draft, projects, availableModels, busy, formError) : ''}
    <section class="schedule-list-section" aria-label="已创建的定时任务">
      ${loading && schedules.length === 0
        ? '<div class="settings-loading"><i data-lucide="loader-circle" class="spin"></i><span>正在读取定时任务…</span></div>'
        : schedules.length === 0
          ? `<div class="panel-card schedule-empty-state">
              <i data-lucide="calendar-clock"></i>
              <strong>还没有定时任务</strong>
              <p>点击上方「快捷模板」或「新建定时任务」，也可以直接在对话里告诉 Agent 你想定期跟踪或检查什么。</p>
            </div>`
          : `<div class="schedule-card-list">${schedules.map((item) => renderScheduleCard(item, projects, expandedHistoryIds.has(item.id), busy, nowMs)).join('')}</div>`}
    </section>
  </div>`;
}
