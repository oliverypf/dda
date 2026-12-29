import type {
  RuntimeBothubBot,
  RuntimeBothubCheckin,
  RuntimeBothubMemory,
  RuntimeBothubPact,
  RuntimeBothubRoom,
  RuntimeBothubRoomMessage,
  RuntimeBothubRoutine,
  RuntimeBothubSpaceArtifact,
  RuntimeBothubStatusCounts
} from '../domain/models';
import {
  bothubBotStatusLabel,
  bothubHandoffPolicyLabel,
  bothubSpaceKindLabel,
  countBothubPendingCheckins,
  findDirectRoomForBot,
  listGroupRooms,
  resolveBotAvatarTone,
  resolvePrimaryBotId,
  resolveRoomBots,
  sortBotsForRoster
} from '../domain/bothub';

export type BothubInspectorTab = 'profile' | 'rules' | 'routines' | 'members' | 'spaces' | 'pacts';

export interface BothubPanelOptions {
  counts?: RuntimeBothubStatusCounts;
  bots: RuntimeBothubBot[];
  rooms: RuntimeBothubRoom[];
  selectedRoomId: string;
  messages: RuntimeBothubRoomMessage[];
  routines: RuntimeBothubRoutine[];
  spaces: RuntimeBothubSpaceArtifact[];
  checkins: RuntimeBothubCheckin[];
  pacts: RuntimeBothubPact[];
  memories: RuntimeBothubMemory[];
  loading: boolean;
  busy: boolean;
  error: string;
  notice: string;
  composerText: string;
  sideTab?: 'bots' | 'spaces';
  newRoomOpen: boolean;
  newBotOpen: boolean;
  targetKind?: 'bot' | 'room';
  selectedBotId?: string;
  primaryBotId?: string;
  rosterQuery?: string;
  inspectorOpen?: boolean;
  inspectorTab?: BothubInspectorTab;
  composerMode?: 'chat' | 'rule';
  confirmDeleteBotId?: string;
}

const escapeHtml = (value: unknown): string => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const formatTime = (ms?: number): string => {
  if (!ms || !Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
};

const renderBotAvatar = (bot: RuntimeBothubBot, sizeClass = ''): string => {
  const tone = resolveBotAvatarTone(bot);
  const badge = escapeHtml((bot.avatarBadge || bot.handle.slice(0, 2) || 'BT').toUpperCase().slice(0, 2));
  const statusClass = !bot.enabled || bot.status === 'PAUSED' ? 'paused' : bot.status.toLowerCase();
  return `<span class="bothub-avatar tone-${tone} ${sizeClass}" aria-hidden="true">${badge}<span class="bothub-status-dot status-${statusClass}"></span></span>`;
};

const resolveActiveContext = (options: BothubPanelOptions): {
  primaryBotId: string;
  mode: 'bot' | 'room';
  activeBot?: RuntimeBothubBot;
  activeRoom?: RuntimeBothubRoom;
  activeGroupRoom?: RuntimeBothubRoom;
} => {
  const primaryBotId = resolvePrimaryBotId(options.bots, options.primaryBotId);
  const selectedRoomObj = options.rooms.find((r) => r.roomId === options.selectedRoomId);
  let mode: 'bot' | 'room';
  if (options.targetKind) {
    mode = options.targetKind;
  } else if (options.selectedBotId) {
    mode = 'bot';
  } else if (selectedRoomObj?.kind === 'GROUP') {
    mode = 'room';
  } else {
    mode = options.bots.length > 0 ? 'bot' : 'room';
  }

  if (mode === 'room') {
    const activeGroupRoom = selectedRoomObj?.kind === 'GROUP'
      ? selectedRoomObj
      : listGroupRooms(options.rooms)[0] ?? selectedRoomObj;
    if (activeGroupRoom) {
      return { primaryBotId, mode: 'room', activeRoom: activeGroupRoom, activeGroupRoom };
    }
    mode = 'bot';
  }

  const activeBot = options.bots.find((b) => b.botId === options.selectedBotId)
    ?? (selectedRoomObj?.kind === 'DIRECT'
      ? options.bots.find((b) => b.botId === selectedRoomObj.botIds[0])
      : undefined)
    ?? options.bots.find((b) => b.botId === primaryBotId)
    ?? options.bots[0];
  const directRoom = activeBot ? findDirectRoomForBot(options.rooms, activeBot.botId) : undefined;
  return { primaryBotId, mode: 'bot', activeBot, activeRoom: directRoom };
};

const renderCheckinsStrip = (checkins: RuntimeBothubCheckin[], busy: boolean): string => {
  if (checkins.length === 0) return '';
  return `<div class="bothub-checkins-strip" data-bothub-checkins>
    ${checkins.map((chk) => `<article class="bothub-checkin-card">
      <div class="bothub-checkin-copy">
        <strong>待人工确认：${escapeHtml(chk.title)}</strong>
        <p>${escapeHtml(chk.summary)}</p>
      </div>
      <div class="bothub-checkin-actions">
        <button type="button" class="primary-action small" data-action="bothub-approve" data-checkin-id="${escapeHtml(chk.checkinId)}" ${busy ? 'disabled' : ''}>批准继续</button>
        <button type="button" class="secondary-action small danger" data-action="bothub-reject" data-checkin-id="${escapeHtml(chk.checkinId)}" ${busy ? 'disabled' : ''}>拒绝</button>
      </div>
    </article>`).join('')}
  </div>`;
};

const renderFirstBriefCard = (
  bot: RuntimeBothubBot,
  isPrimary: boolean,
  defaultGroupRoom: RuntimeBothubRoom | undefined,
  busy: boolean
): string => {
  const canQuickMount = Boolean(
    defaultGroupRoom
    && !defaultGroupRoom.botIds.includes(bot.botId)
    && defaultGroupRoom.botIds.length < 6
  );
  const promptPreview = bot.systemPrompt || bot.roleTitle || '尚未配置详细职责说明，你可以直接在下方交代规则或首个任务。';
  return `<div class="bothub-first-brief" data-bothub-first-brief>
    <div class="bothub-brief-hero">
      ${renderBotAvatar(bot, 'lg')}
      <div class="bothub-brief-identity">
        <div class="bothub-brief-title-row">
          <h4>${escapeHtml(bot.name)}</h4>
          <span class="bothub-handle">@${escapeHtml(bot.handle)}</span>
          ${isPrimary ? '<span class="bothub-primary-badge">★ 主协调官</span>' : ''}
        </div>
        <p class="bothub-brief-role">${escapeHtml(bot.roleTitle || '常驻专职智能体')}</p>
      </div>
    </div>
    <p class="bothub-brief-prompt">${escapeHtml(promptPreview)}</p>
    ${bot.specialtyKeywords.length > 0 ? `<div class="bothub-brief-tags">${bot.specialtyKeywords.slice(0, 8).map((kw) => `<span class="bothub-badge">${escapeHtml(kw)}</span>`).join('')}</div>` : ''}
    <div class="bothub-brief-actions">
      <button type="button" class="bothub-starter-card" data-action="bothub-quick-rule">
        <strong>📌 交代持久规则</strong>
        <span>写入 1:1 私密记忆，群聊与跨 Bot 协调自动隔离</span>
      </button>
      <button type="button" class="bothub-starter-card" data-action="bothub-prefill-composer" data-text="请先介绍你的职责边界，并帮我看看当前工作区有哪些可以推进的任务。">
        <strong>💬 派发首个任务</strong>
        <span>让 @${escapeHtml(bot.handle)} 立即给出工作拆解与推进建议</span>
      </button>
      <button type="button" class="bothub-starter-card" data-action="bothub-open-inspector" data-tab="routines">
        <strong>⚡ 教它一项可复用流程</strong>
        <span>用 Teach a Task 沉淀步骤，副作用自动暂停确认</span>
      </button>
      ${canQuickMount && defaultGroupRoom ? `<button type="button" class="bothub-starter-card accent" data-action="bothub-quick-mount-bot" data-bot-id="${escapeHtml(bot.botId)}" data-room-id="${escapeHtml(defaultGroupRoom.roomId)}" ${busy ? 'disabled' : ''}>
        <strong>👥 一键挂载到「${escapeHtml(defaultGroupRoom.title)}」</strong>
        <span>让 @${escapeHtml(bot.handle)} 加入群聊协同与 @点名接力</span>
      </button>` : ''}
    </div>
  </div>`;
};

const renderMessageList = (
  messages: RuntimeBothubRoomMessage[],
  activeRoom: RuntimeBothubRoom | undefined,
  botById: Map<string, RuntimeBothubBot>
): string => messages.map((m) => {
  const senderBot = m.senderKind === 'BOT' ? botById.get(m.senderId) : undefined;
  const fromBot = m.handoffFromBotId ? botById.get(m.handoffFromBotId) : undefined;
  const maxDepth = activeRoom?.maxHandoffDepth ?? 3;
  return `<article class="bothub-msg kind-${escapeHtml(m.senderKind.toLowerCase())}">
    ${senderBot ? renderBotAvatar(senderBot, 'sm') : (m.senderKind === 'HUMAN' ? '<span class="bothub-avatar human sm" aria-hidden="true">我</span>' : '<span class="bothub-avatar system sm" aria-hidden="true">SYS</span>')}
    <div class="bothub-msg-content">
      <div class="bothub-msg-head">
        <strong>${escapeHtml(m.senderName)}</strong>
        ${m.senderHandle ? `<span class="bothub-handle">@${escapeHtml(m.senderHandle)}</span>` : ''}
        ${fromBot ? `<span class="bothub-badge relay">接力自 @${escapeHtml(fromBot.handle)} · 深度 ${m.handoffDepth}/${maxDepth}</span>` : ''}
        ${m.redacted ? '<span class="bothub-badge warn">已脱敏</span>' : ''}
        <span class="bothub-time">${escapeHtml(formatTime(m.createdAtMs))}</span>
      </div>
      <div class="bothub-msg-body">${escapeHtml(m.text).replace(/\n/g, '<br>')}</div>
    </div>
  </article>`;
}).join('');

const renderBotInspector = (
  bot: RuntimeBothubBot,
  options: BothubPanelOptions,
  primaryBotId: string,
  inspectorTab: BothubInspectorTab,
  groupRooms: RuntimeBothubRoom[]
): string => {
  const activeTab: 'profile' | 'rules' | 'routines' = inspectorTab === 'rules' || inspectorTab === 'routines' ? inspectorTab : 'profile';
  const isPrimary = bot.botId === primaryBotId;
  const botMemories = options.memories.filter((m) => m.botId === bot.botId);
  const botRoutines = options.routines.filter((rt) => rt.botId === bot.botId);
  const confirmingDelete = options.confirmDeleteBotId === bot.botId;

  return `<aside class="bothub-inspector" aria-label="Bot 详情与配置" data-bothub-inspector>
    <div class="bothub-inspector-head">
      <div class="bothub-side-tabs">
        <button type="button" class="bothub-tab ${activeTab === 'profile' ? 'active' : ''}" data-action="bothub-open-inspector" data-tab="profile">设定</button>
        <button type="button" class="bothub-tab ${activeTab === 'rules' ? 'active' : ''}" data-action="bothub-open-inspector" data-tab="rules">规则 (${botMemories.length})</button>
        <button type="button" class="bothub-tab ${activeTab === 'routines' ? 'active' : ''}" data-action="bothub-open-inspector" data-tab="routines">流程 (${botRoutines.length})</button>
      </div>
      <button type="button" class="bothub-icon-btn" data-action="bothub-close-inspector" title="收起侧栏" aria-label="收起侧栏">✕</button>
    </div>

    <div class="bothub-inspector-body">
      ${activeTab === 'profile' ? `
        <div class="bothub-inspector-actions-row">
          <button type="button" class="bothub-pill-btn ${isPrimary ? 'is-primary' : ''}" data-action="bothub-set-primary" data-bot-id="${escapeHtml(bot.botId)}" ${options.busy ? 'disabled' : ''}>${isPrimary ? '★ 当前主协调官' : '☆ 设为主协调官'}</button>
          <button type="button" class="bothub-pill-btn ${!bot.enabled || bot.status === 'PAUSED' ? 'is-paused' : ''}" data-action="bothub-toggle-bot-enabled" data-bot-id="${escapeHtml(bot.botId)}" ${options.busy ? 'disabled' : ''}>${bot.enabled && bot.status !== 'PAUSED' ? '暂停待命' : '恢复启用'}</button>
        </div>

        <form data-form="bothub-edit-bot" data-key="bothub-edit-bot-${escapeHtml(bot.botId)}" class="bothub-mini-form">
          <input type="hidden" name="botId" value="${escapeHtml(bot.botId)}">
          <input type="hidden" name="handle" value="${escapeHtml(bot.handle)}">
          <label class="bothub-field">
            <span>名称</span>
            <input name="name" value="${escapeHtml(bot.name)}" required>
          </label>
          <div class="bothub-field-pair">
            <label class="bothub-field">
              <span>头像标识（2 字符）</span>
              <input name="avatarBadge" maxlength="2" value="${escapeHtml(bot.avatarBadge)}">
            </label>
            <label class="bothub-field">
              <span>指定模型（可选）</span>
              <input name="model" value="${escapeHtml(bot.model)}" placeholder="继承默认">
            </label>
          </div>
          <label class="bothub-field">
            <span>职责头衔</span>
            <input name="roleTitle" value="${escapeHtml(bot.roleTitle)}" placeholder="如 Persistent Engineering Bot">
          </label>
          <label class="bothub-field">
            <span>专长关键词（逗号分隔）</span>
            <input name="specialtyKeywords" value="${escapeHtml(bot.specialtyKeywords.join(', '))}">
          </label>
          <label class="bothub-field">
            <span>职责与边界设定</span>
            <textarea name="instructions" rows="4">${escapeHtml(bot.systemPrompt)}</textarea>
          </label>
          <button type="submit" class="primary-action small" ${options.busy ? 'disabled' : ''}>保存设定</button>
        </form>

        <section class="bothub-inspector-section">
          <h4>所在群聊挂载</h4>
          ${groupRooms.length === 0 ? '<p class="panel-note">暂无协作群聊。</p>' : `<ul class="bothub-mount-list">
            ${groupRooms.map((room) => {
              const mounted = room.botIds.includes(bot.botId);
              const full = !mounted && room.botIds.length >= 6;
              return `<li>
                <div class="bothub-mount-meta">
                  <strong>${escapeHtml(room.title)}</strong>
                  <span>${room.botIds.length}/6 Bots</span>
                </div>
                <button type="button" class="secondary-action small ${mounted ? 'is-mounted' : ''}" data-action="bothub-toggle-bot-in-room" data-bot-id="${escapeHtml(bot.botId)}" data-room-id="${escapeHtml(room.roomId)}" ${(options.busy || full || (mounted && room.botIds.length <= 1)) ? 'disabled' : ''}>${mounted ? '已挂载 ✓' : (full ? '已满' : '+ 挂载')}</button>
              </li>`;
            }).join('')}
          </ul>`}
        </section>

        ${!bot.builtin ? `<section class="bothub-inspector-section bothub-danger-zone">
          <h4>管理自定义 Bot</h4>
          ${confirmingDelete ? `<div class="bothub-confirm-box">
            <p>确认永久删除 <strong>@${escapeHtml(bot.handle)}</strong>？将同时从已挂载群聊中移除。</p>
            <div class="bothub-confirm-actions">
              <button type="button" class="secondary-action small danger" data-action="bothub-confirm-delete-bot" data-bot-id="${escapeHtml(bot.botId)}" ${options.busy ? 'disabled' : ''}>确认永久删除 @${escapeHtml(bot.handle)}</button>
              <button type="button" class="secondary-action small" data-action="bothub-cancel-delete-bot">取消</button>
            </div>
          </div>` : `<button type="button" class="secondary-action small danger" data-action="bothub-request-delete-bot" data-bot-id="${escapeHtml(bot.botId)}" ${options.busy ? 'disabled' : ''}>删除自定义 Bot</button>`}
        </section>` : '<p class="panel-note">内置常驻 Bot 不可删除，可通过上方按钮暂停。</p>'}
      ` : activeTab === 'rules' ? `
        <p class="panel-note">1:1 私密记忆仅在与 @${escapeHtml(bot.handle)} 的私聊中可见，在群聊和跨 Bot 协调中 100% 自动隔离。</p>
        <form data-form="bothub-memory" class="bothub-mini-form">
          <input type="hidden" name="botId" value="${escapeHtml(bot.botId)}">
          <label class="bothub-field">
            <span>可见范围</span>
            <select name="scope">
              <option value="PRIVATE_1ON1" selected>🔒 1:1 私密（群聊自动隔离）</option>
              <option value="SHARED_PUBLIC">🌐 共享公开（群聊与协调可见）</option>
            </select>
          </label>
          <label class="bothub-field">
            <span>规则或记忆内容</span>
            <textarea name="content" rows="2" placeholder="例如：以后所有对外通知必须先经过我审批" required></textarea>
          </label>
          <button type="submit" class="primary-action small" ${options.busy ? 'disabled' : ''}>写入规则</button>
        </form>

        <section class="bothub-inspector-section">
          <h4>已沉淀记忆（${botMemories.length}）</h4>
          ${botMemories.length === 0 ? '<p class="panel-note">暂无持久规则，可在对话中输入 /remember 直接交代。</p>' : `<ul class="bothub-memory-list">
            ${botMemories.map((mem) => `<li class="bothub-memory-item">
              <span class="bothub-badge ${mem.scope === 'PRIVATE_1ON1' ? 'privacy' : ''}">${mem.scope === 'PRIVATE_1ON1' ? '🔒 私密' : '🌐 公开'}</span>
              <p>${escapeHtml(mem.content)}</p>
            </li>`).join('')}
          </ul>`}
        </section>
      ` : `
        <section class="bothub-inspector-section">
          <h4>Teach a Task（教它可复用流程）</h4>
          <form data-form="bothub-teach" class="bothub-mini-form">
            <input type="hidden" name="botId" value="${escapeHtml(bot.botId)}">
            <label class="bothub-field">
              <span>流程标题</span>
              <input name="title" placeholder="例如：每日发布简报" required>
            </label>
            <label class="bothub-field">
              <span>步骤示范（用 -&gt; 分隔）</span>
              <textarea name="demonstration" rows="3" placeholder="收集变更 -> 整理到 Space 看板 -> [审批] 发送群通知" required></textarea>
            </label>
            <label class="bothub-field">
              <span>触发短语（逗号分隔，可选）</span>
              <input name="triggerPhrases" placeholder="发布简报, 日报">
            </label>
            <button type="submit" class="primary-action small" ${options.busy ? 'disabled' : ''}>保存教学流程</button>
          </form>
        </section>

        <section class="bothub-inspector-section">
          <h4>已学流程（${botRoutines.length}）</h4>
          ${botRoutines.length === 0 ? '<p class="panel-note">尚未为 @' + escapeHtml(bot.handle) + ' 教学任何流程。</p>' : `<ul class="bothub-routine-list">
            ${botRoutines.map((rt) => `<li class="bothub-routine-card">
              <div class="bothub-routine-head">
                <div>
                  <strong>${escapeHtml(rt.title)}</strong>
                  <div class="panel-note">${rt.steps.length} 步 · 已运行 ${rt.runCount} 次</div>
                </div>
                <button type="button" class="secondary-action small" data-action="bothub-run-routine" data-routine-id="${escapeHtml(rt.routineId)}" ${options.busy ? 'disabled' : ''}>▶ 运行</button>
              </div>
              <ol class="bothub-routine-steps">
                ${rt.steps.slice(0, 6).map((st) => `<li>${escapeHtml(st.title)}${st.requiresApproval ? ' <span class="bothub-badge warn">需审批</span>' : ''}</li>`).join('')}
              </ol>
            </li>`).join('')}
          </ul>`}
        </section>
      `}
    </div>
  </aside>`;
};

const renderRoomInspector = (
  room: RuntimeBothubRoom,
  options: BothubPanelOptions,
  inspectorTab: BothubInspectorTab,
  mountedBots: RuntimeBothubBot[],
  roomSpaces: RuntimeBothubSpaceArtifact[],
  roomPacts: RuntimeBothubPact[]
): string => {
  const activeTab: 'members' | 'spaces' | 'pacts' | 'routines' =
    inspectorTab === 'spaces' || inspectorTab === 'pacts' || inspectorTab === 'routines' ? inspectorTab : 'members';
  const roomRoutines = options.routines.filter((rt) => room.botIds.includes(rt.botId));
  const botById = new Map(options.bots.map((b) => [b.botId, b]));

  return `<aside class="bothub-inspector" aria-label="群聊详情与配置" data-bothub-inspector>
    <div class="bothub-inspector-head">
      <div class="bothub-side-tabs">
        <button type="button" class="bothub-tab ${activeTab === 'members' ? 'active' : ''}" data-action="bothub-open-inspector" data-tab="members">成员</button>
        <button type="button" class="bothub-tab ${activeTab === 'spaces' ? 'active' : ''}" data-action="bothub-open-inspector" data-tab="spaces">看板 (${roomSpaces.length})</button>
        <button type="button" class="bothub-tab ${activeTab === 'pacts' ? 'active' : ''}" data-action="bothub-open-inspector" data-tab="pacts">协调 (${roomPacts.length})</button>
        <button type="button" class="bothub-tab ${activeTab === 'routines' ? 'active' : ''}" data-action="bothub-open-inspector" data-tab="routines">流程</button>
      </div>
      <button type="button" class="bothub-icon-btn" data-action="bothub-close-inspector" title="收起侧栏" aria-label="收起侧栏">✕</button>
    </div>

    <div class="bothub-inspector-body">
      ${activeTab === 'members' ? `
        <form data-form="bothub-update-room" data-key="bothub-update-room-${escapeHtml(room.roomId)}" class="bothub-mini-form">
          <input type="hidden" name="roomId" value="${escapeHtml(room.roomId)}">
          <label class="bothub-field">
            <span>群聊名称</span>
            <input name="title" value="${escapeHtml(room.title)}" required>
          </label>
          <div class="bothub-field-pair">
            <label class="bothub-field">
              <span>接力策略</span>
              <select name="handoffPolicy">
                <option value="auto" ${room.handoffPolicy === 'auto' ? 'selected' : ''}>自动接力</option>
                <option value="mention_only" ${room.handoffPolicy === 'mention_only' ? 'selected' : ''}>仅点名响应</option>
                <option value="ask_before_handoff" ${room.handoffPolicy === 'ask_before_handoff' ? 'selected' : ''}>接力前询问</option>
              </select>
            </label>
            <label class="bothub-field">
              <span>最大深度</span>
              <input name="maxHandoffDepth" type="number" min="1" max="5" value="${room.maxHandoffDepth}">
            </label>
          </div>
          <label class="bothub-field">
            <span>关联工作区路径（留空跟随当前项目）</span>
            <input name="workspacePath" value="${escapeHtml(room.workspacePath)}" placeholder="自动跟随左侧当前项目">
          </label>
          <div class="bothub-field">
            <span>挂载 Bot（1–6 个）</span>
            <div class="bothub-checkbox-row compact">
              ${options.bots.map((b) => `<label class="bothub-check-chip"><input type="checkbox" name="botIds" value="${escapeHtml(b.botId)}" ${room.botIds.includes(b.botId) ? 'checked' : ''}> @${escapeHtml(b.handle)}</label>`).join('')}
            </div>
          </div>
          <button type="submit" class="primary-action small" ${options.busy ? 'disabled' : ''}>保存群设置</button>
        </form>

        <section class="bothub-inspector-section">
          <div class="bothub-section-head-inline">
            <h4>人类协作者（${room.humanMembers.length}）</h4>
            <span class="bothub-badge mono">${escapeHtml(room.inviteCode)}</span>
          </div>
          <ul class="bothub-member-list">
            ${room.humanMembers.map((m) => `<li><strong>${escapeHtml(m.displayName)}</strong> <span class="bothub-handle">@${escapeHtml(m.handle)}</span> <span class="bothub-badge">${escapeHtml(m.role)}</span></li>`).join('')}
          </ul>
          <form data-form="bothub-invite" class="bothub-invite-form">
            <input name="displayName" placeholder="邀请协作者姓名" aria-label="邀请协作者姓名" required>
            <button type="submit" class="secondary-action small" ${options.busy ? 'disabled' : ''}>邀请</button>
          </form>
        </section>
      ` : activeTab === 'spaces' ? `
        <p class="panel-note">共享 Space 看板由成员与常驻 Bot 共同维护（Meta Muse Spaces 风格）。</p>
        ${roomSpaces.length === 0 ? '<p class="panel-note">暂无共享 Space。</p>' : roomSpaces.map((sp) => `<article class="bothub-space-card">
          <div class="bothub-space-head">
            <strong>${escapeHtml(sp.title)}</strong>
            <span class="bothub-badge">${escapeHtml(bothubSpaceKindLabel(sp.kind))} · v${sp.version}</span>
          </div>
          <p class="panel-note">${escapeHtml(sp.content)}</p>
          ${sp.items.length > 0 ? `<ul class="bothub-checklist">${sp.items.map((it) => `<li>${it.done ? '☑' : '☐'} ${escapeHtml(it.text)} <em>@${escapeHtml(it.ownerHandle)}</em></li>`).join('')}</ul>` : ''}
          <div class="panel-note mono">share: ${escapeHtml(sp.shareToken)}</div>
        </article>`).join('')}

        <section class="bothub-inspector-section">
          <h4>新建或更新看板</h4>
          <form data-form="bothub-space-upsert" class="bothub-mini-form">
            <input type="hidden" name="roomId" value="${escapeHtml(room.roomId)}">
            <input name="title" placeholder="看板标题，如：发布验收清单" required>
            <select name="spaceKind">
              <option value="PLAN_CHECKLIST">任务清单</option>
              <option value="SHARED_NOTES">共享笔记</option>
              <option value="DECISION_LOG">决策纪要</option>
              <option value="SCHEDULE_BOARD">日程协调</option>
            </select>
            <textarea name="content" rows="2" placeholder="内容摘要或协作说明…"></textarea>
            <button type="submit" class="secondary-action small" ${options.busy ? 'disabled' : ''}>保存看板</button>
          </form>
        </section>
      ` : activeTab === 'pacts' ? `
        <p class="panel-note">发起两轮隐私受控跨 Bot 协调（Muse Network），仅交换公开白名单字段，结论沉淀至共享看板。</p>
        <form data-form="bothub-pact" class="bothub-mini-form">
          <input name="topic" placeholder="协调议题，如：下周迭代排期与安全检查" required>
          <button type="submit" class="primary-action small" ${options.busy ? 'disabled' : ''}>发起隐私受控协调</button>
        </form>
        ${roomPacts.length > 0 ? `<ul class="bothub-pact-list">
          ${roomPacts.map((p) => `<li class="bothub-space-card"><strong>${escapeHtml(p.topic)}</strong><div class="panel-note">${escapeHtml(p.outcomeSummary.slice(0, 220))}</div></li>`).join('')}
        </ul>` : '<p class="panel-note">暂无协调记录。</p>'}
      ` : `
        <section class="bothub-inspector-section">
          <h4>为群内 Bot 教学流程</h4>
          <form data-form="bothub-teach" class="bothub-mini-form">
            <select name="botId">
              ${mountedBots.map((b) => `<option value="${escapeHtml(b.botId)}" ${b.handle === 'grok-ops' ? 'selected' : ''}>@${escapeHtml(b.handle)} · ${escapeHtml(b.name)}</option>`).join('')}
            </select>
            <input name="title" placeholder="流程标题，如：每日发布简报" required>
            <textarea name="demonstration" rows="2" placeholder="示范步骤：收集变更 -> 整理到 Space 看板 -> [审批] 发送群通知" required></textarea>
            <button type="submit" class="secondary-action small" ${options.busy ? 'disabled' : ''}>保存教学流程</button>
          </form>
        </section>

        <section class="bothub-inspector-section">
          <h4>群内可用流程（${roomRoutines.length}）</h4>
          ${roomRoutines.length === 0 ? '<p class="panel-note">尚未教学任何流程。</p>' : `<ul class="bothub-routine-list">
            ${roomRoutines.map((rt) => {
              const owner = botById.get(rt.botId);
              return `<li class="bothub-routine-card">
                <div class="bothub-routine-head">
                  <div>
                    <strong>${escapeHtml(rt.title)}</strong>
                    <div class="panel-note">${owner ? `@${escapeHtml(owner.handle)} · ` : ''}${rt.steps.length} 步 · ${rt.runCount} 次</div>
                  </div>
                  <button type="button" class="secondary-action small" data-action="bothub-run-routine" data-routine-id="${escapeHtml(rt.routineId)}" ${options.busy ? 'disabled' : ''}>运行</button>
                </div>
              </li>`;
            }).join('')}
          </ul>`}
        </section>
      `}
    </div>
  </aside>`;
};

const renderModals = (options: BothubPanelOptions, groupRooms: RuntimeBothubRoom[]): string => {
  const defaultGroup = groupRooms.find((r) => r.botIds.length < 6);
  const createBotModal = options.newBotOpen ? `<div class="bothub-modal-backdrop" data-bothub-modal="create-bot" role="dialog" aria-modal="true" aria-label="创建常驻 Bot">
    <div class="bothub-modal-card">
      <header class="bothub-modal-head">
        <div>
          <h3>创建常驻 Bot</h3>
          <p class="panel-note">创建后将立即进入它的专属 1:1 对话流，方便你交代持久规则与首个任务。</p>
        </div>
        <button type="button" class="bothub-icon-btn" data-action="bothub-toggle-new-bot" aria-label="关闭">✕</button>
      </header>
      <form data-form="bothub-create-bot" class="bothub-form-grid">
        <label class="settings-field">
          <span>名称</span>
          <input name="name" placeholder="如：前端开发官" required>
        </label>
        <label class="settings-field">
          <span>Handle（用于 @点名）</span>
          <input name="handle" placeholder="如：frontend-bot" required>
        </label>
        <label class="settings-field">
          <span>头像标识（2 字符，可选）</span>
          <input name="avatarBadge" maxlength="2" placeholder="如：FE">
        </label>
        <label class="settings-field">
          <span>职责头衔（可选）</span>
          <input name="roleTitle" placeholder="如：Frontend Engineering Agent">
        </label>
        <label class="settings-field bothub-span-2">
          <span>专长关键词（逗号分隔）</span>
          <input name="specialtyKeywords" placeholder="UI, CSS, TypeScript, 组件">
        </label>
        <label class="settings-field bothub-span-2">
          <span>角色指令 / 首条边界设定</span>
          <textarea name="instructions" rows="3" placeholder="描述它的职责、工作偏好与需要人工确认的边界…"></textarea>
        </label>
        ${defaultGroup ? `<label class="bothub-check-inline bothub-span-2"><input type="checkbox" name="mountToDefaultGroup" value="1" checked> 同时挂载到「${escapeHtml(defaultGroup.title)}」（${defaultGroup.botIds.length}/6 Bots）</label>` : ''}
        <div class="bothub-modal-actions bothub-span-2">
          <button type="button" class="secondary-action" data-action="bothub-toggle-new-bot">取消</button>
          <button type="submit" class="primary-action small" ${options.busy ? 'disabled' : ''}>创建并进入对话</button>
        </div>
      </form>
    </div>
  </div>` : '';

  const createRoomModal = options.newRoomOpen ? `<div class="bothub-modal-backdrop" data-bothub-modal="create-room" role="dialog" aria-modal="true" aria-label="新建协作群聊">
    <div class="bothub-modal-card">
      <header class="bothub-modal-head">
        <div>
          <h3>新建多人多 Bot 协作群聊</h3>
          <p class="panel-note">群聊默认开启私密记忆隔离与防失控接力护栏。</p>
        </div>
        <button type="button" class="bothub-icon-btn" data-action="bothub-toggle-new-room" aria-label="关闭">✕</button>
      </header>
      <form data-form="bothub-create-room" class="bothub-form-grid">
        <input type="hidden" name="kind" value="GROUP">
        <label class="settings-field bothub-span-2">
          <span>群聊名称</span>
          <input name="title" placeholder="例如：版本发布协同群" required>
        </label>
        <label class="settings-field">
          <span>接力防失控策略</span>
          <select name="handoffPolicy">
            <option value="auto" selected>自动跨 Bot 接力（受深度限制）</option>
            <option value="mention_only">仅 @点名 响应</option>
            <option value="ask_before_handoff">跨 Bot 接力前询问人类</option>
          </select>
        </label>
        <label class="settings-field">
          <span>最大接力深度 (1-5)</span>
          <input name="maxHandoffDepth" type="number" min="1" max="5" value="3">
        </label>
        <div class="bothub-checkbox-row bothub-span-2">
          <span>挂载 Bot（最多 6 个）：</span>
          ${options.bots.map((b, idx) => `<label class="bothub-check-chip"><input type="checkbox" name="botIds" value="${escapeHtml(b.botId)}" ${idx < 3 ? 'checked' : ''}> @${escapeHtml(b.handle)}</label>`).join('')}
        </div>
        <div class="bothub-modal-actions bothub-span-2">
          <button type="button" class="secondary-action" data-action="bothub-toggle-new-room">取消</button>
          <button type="submit" class="primary-action small" ${options.busy ? 'disabled' : ''}>创建群聊</button>
        </div>
      </form>
    </div>
  </div>` : '';

  return `${createBotModal}${createRoomModal}`;
};

export function renderBothubPage(options: BothubPanelOptions): string {
  const c = options.counts ?? {
    totalBots: options.bots.length,
    activeBots: options.bots.filter((b) => b.enabled && b.status !== 'PAUSED').length,
    totalRooms: options.rooms.length,
    groupRooms: options.rooms.filter((r) => r.kind === 'GROUP').length,
    totalRoutines: options.routines.length,
    totalSpaces: options.spaces.length,
    pendingCheckins: countBothubPendingCheckins(options.checkins),
    totalPacts: options.pacts.length
  };
  const { primaryBotId, mode, activeBot, activeRoom, activeGroupRoom } = resolveActiveContext(options);
  const groupRooms = listGroupRooms(options.rooms);
  const defaultGroupRoom = groupRooms[0];
  const sortedBots = sortBotsForRoster(options.bots, primaryBotId);
  const query = (options.rosterQuery ?? '').trim().toLowerCase();
  const filteredBots = query
    ? sortedBots.filter((b) =>
      `${b.name} ${b.handle} ${b.roleTitle} ${b.specialtyKeywords.join(' ')}`.toLowerCase().includes(query)
    )
    : sortedBots;
  const filteredRooms = query
    ? groupRooms.filter((r) => `${r.title} ${r.description} ${r.lastMessagePreview}`.toLowerCase().includes(query))
    : groupRooms;

  const botById = new Map(options.bots.map((b) => [b.botId, b]));
  const pendingCheckinsAll = options.checkins.filter((k) => k.status === 'PENDING');
  const pendingByRoom = new Map<string, number>();
  const pendingByBot = new Map<string, number>();
  for (const chk of pendingCheckinsAll) {
    pendingByRoom.set(chk.roomId, (pendingByRoom.get(chk.roomId) ?? 0) + 1);
    pendingByBot.set(chk.botId, (pendingByBot.get(chk.botId) ?? 0) + 1);
  }

  const mountedBots = resolveRoomBots(activeGroupRoom, options.bots);
  const roomSpaces = activeGroupRoom ? options.spaces.filter((s) => s.roomId === activeGroupRoom.roomId) : [];
  const roomPacts = activeGroupRoom ? options.pacts.filter((p) => p.roomId === activeGroupRoom.roomId) : [];
  const scopedMessages = activeRoom
    ? options.messages.filter((m) => m.roomId === activeRoom.roomId)
    : [];
  const scopedCheckins = mode === 'room' && activeGroupRoom
    ? pendingCheckinsAll.filter((k) => k.roomId === activeGroupRoom.roomId)
    : activeBot
      ? pendingCheckinsAll.filter((k) => (activeRoom && k.roomId === activeRoom.roomId) || k.botId === activeBot.botId)
      : [];

  const activeBotMemories = activeBot ? options.memories.filter((m) => m.botId === activeBot.botId) : [];
  const activeBotRoutines = activeBot ? options.routines.filter((rt) => rt.botId === activeBot.botId) : [];
  const roomRoutines = activeGroupRoom ? options.routines.filter((rt) => activeGroupRoom.botIds.includes(rt.botId)) : [];
  const quickRoutines = mode === 'bot' ? activeBotRoutines : roomRoutines;
  const inspectorOpen = options.inspectorOpen === true;
  const inspectorTab: BothubInspectorTab = options.inspectorTab ?? (mode === 'room' ? 'members' : 'profile');
  const composerMode: 'chat' | 'rule' = options.composerMode === 'rule' ? 'rule' : 'chat';

  return `<section class="bothub-page ${inspectorOpen ? 'inspector-open' : ''}" data-bothub-page data-bothub-mode="${mode}">
    <aside class="bothub-roster" aria-label="Bot 与群聊名册">
      <div class="bothub-roster-top">
        <div class="bothub-roster-title-row">
          <h2>Bots</h2>
          <span class="bothub-count-pill">${c.activeBots}/${c.totalBots}</span>
          <div class="bothub-roster-top-actions">
            <button type="button" class="bothub-icon-btn" data-action="bothub-refresh" title="刷新" aria-label="刷新" ${options.loading ? 'disabled' : ''}>↻</button>
            <button type="button" class="bothub-icon-btn" data-action="bothub-toggle-new-room" title="新建协作群聊" aria-label="新建协作群聊">群+</button>
            <button type="button" class="primary-action small bothub-new-bot-btn" data-action="bothub-toggle-new-bot">+ 新建 Bot</button>
          </div>
        </div>
        <div class="bothub-search-wrap">
          <input type="search" data-role="bothub-roster-search" data-sync-value value="${escapeHtml(options.rosterQuery ?? '')}" placeholder="搜索 Bot 或群聊…" aria-label="搜索 Bot 或群聊">
        </div>
        ${pendingCheckinsAll.length > 0 ? `<button type="button" class="bothub-pending-pill" data-action="bothub-jump-checkin">
          <span>待你确认 (${pendingCheckinsAll.length})</span>
          <span aria-hidden="true">→</span>
        </button>` : ''}
      </div>

      <div class="bothub-roster-scroll" data-scroll-anchor="bothub-roster">
        <div class="bothub-roster-section">
          <div class="bothub-roster-section-head">
            <span>常驻智能体 · BOTS</span>
            <button type="button" class="bothub-section-plus" data-action="bothub-toggle-new-bot" title="创建 Bot" aria-label="创建 Bot">+</button>
          </div>
          <div class="bothub-roster-list">
            ${filteredBots.length === 0 ? '<p class="bothub-roster-empty">没有匹配的 Bot</p>' : filteredBots.map((bot) => {
              const isSelected = mode === 'bot' && activeBot?.botId === bot.botId;
              const isPrimary = bot.botId === primaryBotId;
              const directRoom = findDirectRoomForBot(options.rooms, bot.botId);
              const pendingCount = pendingByBot.get(bot.botId) ?? 0;
              const preview = directRoom?.lastMessagePreview
                || bot.roleTitle
                || bot.specialtyKeywords.slice(0, 3).join(' · ')
                || '点击开启 1:1 对话';
              return `<button type="button" class="bothub-roster-item ${isSelected ? 'active' : ''}" data-action="bothub-select-bot" data-bot-id="${escapeHtml(bot.botId)}">
                ${renderBotAvatar(bot)}
                <div class="bothub-roster-copy">
                  <div class="bothub-roster-row-top">
                    <strong>${escapeHtml(bot.name)}</strong>
                    ${isPrimary ? '<span class="bothub-star-tag" title="主协调官">★ 主 Bot</span>' : ''}
                    ${pendingCount > 0 ? `<span class="bothub-badge warn">${pendingCount}</span>` : ''}
                  </div>
                  <div class="bothub-roster-handle">@${escapeHtml(bot.handle)} · ${escapeHtml(bothubBotStatusLabel(!bot.enabled ? 'PAUSED' : bot.status))}</div>
                  <div class="bothub-roster-preview">${escapeHtml(preview)}</div>
                </div>
              </button>`;
            }).join('')}
          </div>
        </div>

        <div class="bothub-roster-section">
          <div class="bothub-roster-section-head">
            <span>协作群聊 · TEAM CHATS</span>
            <button type="button" class="bothub-section-plus" data-action="bothub-toggle-new-room" title="新建群聊" aria-label="新建群聊">+</button>
          </div>
          <div class="bothub-roster-list">
            ${filteredRooms.length === 0 ? '<p class="bothub-roster-empty">暂无协作群聊</p>' : filteredRooms.map((room) => {
              const isSelected = mode === 'room' && activeGroupRoom?.roomId === room.roomId;
              const pendingCount = pendingByRoom.get(room.roomId) ?? 0;
              const roomBots = resolveRoomBots(room, options.bots);
              return `<button type="button" class="bothub-roster-item ${isSelected ? 'active' : ''}" data-action="bothub-select-room" data-room-id="${escapeHtml(room.roomId)}">
                <span class="bothub-group-avatar" aria-hidden="true">
                  ${roomBots.slice(0, 2).map((rb) => `<i class="tone-${resolveBotAvatarTone(rb)}">${escapeHtml((rb.avatarBadge || rb.handle).slice(0, 1).toUpperCase())}</i>`).join('') || '<i>群</i>'}
                </span>
                <div class="bothub-roster-copy">
                  <div class="bothub-roster-row-top">
                    <strong>${escapeHtml(room.title)}</strong>
                    ${pendingCount > 0 ? `<span class="bothub-badge warn">${pendingCount}</span>` : ''}
                  </div>
                  <div class="bothub-roster-handle">${room.botIds.length} Bots · ${room.humanMembers.length} 人</div>
                  <div class="bothub-roster-preview">${escapeHtml(room.lastMessagePreview || bothubHandoffPolicyLabel(room.handoffPolicy))}</div>
                </div>
              </button>`;
            }).join('')}
          </div>
        </div>
      </div>
    </aside>

    <div class="bothub-chat-stage">
      ${mode === 'bot' && activeBot ? `
        <header class="bothub-stage-header">
          <button type="button" class="bothub-identity-btn" data-action="bothub-open-inspector" data-tab="profile" title="点击查看或编辑 Bot 设定">
            ${renderBotAvatar(activeBot)}
            <div class="bothub-identity-copy">
              <div class="bothub-identity-title">
                <h3>${escapeHtml(activeBot.name)}</h3>
                <span class="bothub-handle">@${escapeHtml(activeBot.handle)}</span>
                <span class="bothub-badge">${escapeHtml(bothubBotStatusLabel(!activeBot.enabled ? 'PAUSED' : activeBot.status))}</span>
                <span class="bothub-badge privacy">🔒 1:1 私密记忆</span>
              </div>
              <p class="bothub-identity-sub">${escapeHtml(activeBot.roleTitle || activeBot.systemPrompt || '常驻专职智能体')}</p>
            </div>
          </button>
          <div class="bothub-stage-actions">
            <button type="button" class="bothub-pill-btn ${activeBot.botId === primaryBotId ? 'is-primary' : ''}" data-action="bothub-set-primary" data-bot-id="${escapeHtml(activeBot.botId)}">${activeBot.botId === primaryBotId ? '★ 主协调官' : '☆ 设为主 Bot'}</button>
            <button type="button" class="bothub-pill-btn" data-action="bothub-open-inspector" data-tab="rules">持久规则 (${activeBotMemories.length})</button>
            <button type="button" class="bothub-pill-btn" data-action="bothub-open-inspector" data-tab="routines">流程 (${activeBotRoutines.length})</button>
            <button type="button" class="bothub-pill-btn ${inspectorOpen ? 'active' : ''}" data-action="bothub-toggle-inspector">设置</button>
          </div>
        </header>
      ` : activeGroupRoom ? `
        <header class="bothub-stage-header">
          <div class="bothub-group-head-main">
            <div class="bothub-identity-title">
              <h3>${escapeHtml(activeGroupRoom.title)}</h3>
              <span class="bothub-badge privacy">🛡 私密记忆已隔离</span>
              <span class="bothub-badge">${escapeHtml(bothubHandoffPolicyLabel(activeGroupRoom.handoffPolicy))} · 深度 ≤ ${activeGroupRoom.maxHandoffDepth}</span>
            </div>
            <div class="bothub-mounted-row">
              ${mountedBots.map((mb) => `<button type="button" class="bothub-mounted-chip" data-action="bothub-select-bot" data-bot-id="${escapeHtml(mb.botId)}" title="切换到与 @${escapeHtml(mb.handle)} 的 1:1 私聊">@${escapeHtml(mb.handle)}</button>`).join('')}
              <button type="button" class="bothub-mounted-chip add" data-action="bothub-open-inspector" data-tab="members">+ 管理群 Bot</button>
            </div>
          </div>
          <div class="bothub-stage-actions">
            <button type="button" class="bothub-pill-btn" data-action="bothub-open-inspector" data-tab="spaces">共享看板 (${roomSpaces.length})</button>
            <button type="button" class="bothub-pill-btn" data-action="bothub-open-inspector" data-tab="pacts">跨 Bot 协调</button>
            <button type="button" class="bothub-pill-btn ${inspectorOpen ? 'active' : ''}" data-action="bothub-toggle-inspector">群设置</button>
          </div>
        </header>
      ` : '<header class="bothub-stage-header"><h3>BotHub</h3></header>'}

      ${(options.error || options.notice) ? `<div class="bothub-banner-stack">
        ${options.error ? `<div class="panel-alert error" role="alert"><span>${escapeHtml(options.error)}</span><button type="button" class="bothub-banner-close" data-action="bothub-dismiss-banner" aria-label="关闭提示">✕</button></div>` : ''}
        ${options.notice ? `<div class="panel-alert notice" data-bothub-notice><span>${escapeHtml(options.notice)}</span><button type="button" class="bothub-banner-close" data-action="bothub-dismiss-banner" aria-label="关闭提示">✕</button></div>` : ''}
      </div>` : ''}

      ${renderCheckinsStrip(scopedCheckins, options.busy)}

      <div class="bothub-messages" data-bothub-messages data-scroll-anchor="bothub-messages">
        ${mode === 'bot' && activeBot
          ? (scopedMessages.length === 0
            ? renderFirstBriefCard(activeBot, activeBot.botId === primaryBotId, defaultGroupRoom, options.busy)
            : renderMessageList(scopedMessages, activeRoom, botById))
          : (scopedMessages.length === 0
            ? '<div class="bothub-empty-stream"><p>暂无消息，试试用 @dot、@grok-ops、@muse 或 @all 开始协作。</p></div>'
            : renderMessageList(scopedMessages, activeGroupRoom, botById))}
      </div>

      ${(mode === 'bot' && activeBot) || activeGroupRoom ? `<footer class="bothub-composer-dock">
        <div class="bothub-quick-bar">
          ${mode === 'room' && activeGroupRoom ? `
            ${mountedBots.map((b) => `<button type="button" class="bothub-mention-chip" data-action="bothub-insert-mention" data-handle="${escapeHtml(b.handle)}">@${escapeHtml(b.handle)}</button>`).join('')}
            <button type="button" class="bothub-mention-chip all" data-action="bothub-insert-mention" data-handle="all">@all</button>
          ` : ''}
          ${quickRoutines.slice(0, 3).map((rt) => `<button type="button" class="bothub-quick-chip routine" data-action="bothub-run-routine" data-routine-id="${escapeHtml(rt.routineId)}" ${options.busy ? 'disabled' : ''}>▶ ${escapeHtml(rt.title)}</button>`).join('')}
          <button type="button" class="bothub-quick-chip ${composerMode === 'rule' ? 'active-rule' : ''}" data-action="bothub-toggle-rule-mode">${composerMode === 'rule' ? '📌 持久规则模式（点此切回对话）' : '📌 写入持久规则'}</button>
          <button type="button" class="bothub-quick-chip" data-action="bothub-prefill-composer" data-text="/task ">🚀 派发任务</button>
          <button type="button" class="bothub-quick-chip" data-action="bothub-open-inspector" data-tab="routines">⚡ 教它流程</button>
          ${mode === 'room' ? `<button type="button" class="bothub-quick-chip" data-action="bothub-open-inspector" data-tab="spaces">📋 看板</button><button type="button" class="bothub-quick-chip" data-action="bothub-open-inspector" data-tab="pacts">🤝 协调</button>` : ''}
        </div>
        ${composerMode === 'rule' ? `<div class="bothub-rule-mode-hint">${mode === 'bot' ? '将存为 1:1 私密持久规则，在群聊和跨 Bot 协调中自动隔离。' : '将存为群聊共享规则，群内所有 Bot 可见。'}</div>` : ''}
        <form data-form="bothub-send" class="bothub-composer ${composerMode === 'rule' ? 'is-rule-mode' : ''}">
          <textarea name="text" rows="2" data-role="bothub-composer-input" data-sync-value placeholder="${escapeHtml(
            composerMode === 'rule'
              ? (mode === 'bot' ? `为 @${activeBot?.handle ?? 'bot'} 交代一条持久规则，例如：以后所有对外邮件先找我确认…` : '输入一条群聊共享规则…')
              : (mode === 'bot' ? `给 @${activeBot?.handle ?? 'bot'} 发消息（Enter 发送，Shift+Enter 换行，或 /remember /teach /help）…` : '在群里发消息、@handle 点名协作，或 /remember /teach /pact /help…')
          )}" ${options.busy ? 'disabled' : ''}>${escapeHtml(options.composerText)}</textarea>
          <button type="submit" class="primary-action" ${options.busy ? 'disabled' : ''}>${composerMode === 'rule' ? '保存规则' : '发送'}</button>
        </form>
      </footer>` : ''}
    </div>

    ${inspectorOpen
      ? (mode === 'bot' && activeBot
        ? renderBotInspector(activeBot, options, primaryBotId, inspectorTab, groupRooms)
        : (activeGroupRoom
          ? renderRoomInspector(activeGroupRoom, options, inspectorTab, mountedBots, roomSpaces, roomPacts)
          : ''))
      : ''}

    ${renderModals(options, groupRooms)}
  </section>`;
}
