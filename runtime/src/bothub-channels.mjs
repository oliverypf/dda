// External group chat bridge for DDA BotHub (WeChat iLink `bothub` mode + generic webhook/group events).
// Enforces @bot mention gating in noisy external groups, anti-loop echo markers, and /approve check-in replies.

import {
  BOTHUB_SELF_ECHO_MARKER,
  DEFAULT_TEAM_ROOM_ID,
  defaultBothubConfigPath,
  defaultBothubDbPath,
  getBothubRoom,
  listBothubRooms,
  loadBothubConfig
} from './bothub-store.mjs';
import {
  formatBothubOutboundSummary,
  sendBothubRoomMessage
} from './bothub-engine.mjs';
import {
  defaultWechatConfigPath,
  defaultWechatSecretsPath,
  defaultWechatStatePath,
  loadWechatBotSecret,
  loadWechatConfig,
  loadWechatState,
  rememberWechatMessageKey,
  saveWechatState
} from './wechat-store.mjs';
import {
  extractWechatInboundText,
  fetchWechatUpdates,
  sendWechatText
} from './wechat-ilink.mjs';

export function isBothubSelfEcho(text = '') {
  return String(text ?? '').includes(BOTHUB_SELF_ECHO_MARKER);
}

export async function ingestExternalGroupEvent({
  dbPath = defaultBothubDbPath(),
  configPath = defaultBothubConfigPath(),
  channel = 'external',
  externalRoomId = '',
  senderId = 'external-user',
  senderName = '外部成员',
  text = '',
  requireMention = undefined,
  offlineMode = false,
  botResponder = null,
  nowMs = Date.now()
} = {}) {
  const cleanText = String(text ?? '').trim();
  if (!cleanText || isBothubSelfEcho(cleanText)) {
    return { ok: true, ignored: true, reason: isBothubSelfEcho(cleanText) ? 'SELF_ECHO_IGNORED' : 'EMPTY_TEXT' };
  }
  const config = await loadBothubConfig(configPath);
  const rooms = listBothubRooms(dbPath);
  let targetRoom = rooms.find((r) => Array.isArray(r.externalBindings)
    && r.externalBindings.some((b) => b.enabled !== false && b.channel === channel && b.externalRoomId === externalRoomId));
  let binding = targetRoom?.externalBindings?.find((b) => b.channel === channel && b.externalRoomId === externalRoomId);
  if (!targetRoom) {
    targetRoom = getBothubRoom(dbPath, config.wechatBridge?.defaultRoomId || DEFAULT_TEAM_ROOM_ID) || rooms[0];
  }
  if (!targetRoom) {
    return { ok: false, error: 'NO_BOTHUB_ROOM_AVAILABLE' };
  }

  const effectiveRequireMention = requireMention !== undefined
    ? Boolean(requireMention)
    : (binding?.requireMention !== undefined ? Boolean(binding.requireMention) : Boolean(config.wechatBridge?.requireMentionInGroups ?? true));

  const res = await sendBothubRoomMessage({
    dbPath,
    configPath,
    roomId: targetRoom.roomId,
    text: cleanText,
    senderId: `${channel}:${senderId}`,
    senderName,
    senderHandle: senderId,
    externalChannel: channel,
    isExternalChannel: true,
    requireExternalMention: effectiveRequireMention,
    offlineMode,
    botResponder,
    nowMs
  });
  const replyText = res.generatedMessages.length > 0
    ? formatBothubOutboundSummary(res.generatedMessages)
    : '';
  return {
    ok: true,
    ignored: res.generatedMessages.length === 0 && res.route === 'EXTERNAL_MENTION_REQUIRED',
    roomId: targetRoom.roomId,
    route: res.route,
    generatedMessages: res.generatedMessages,
    generatedCheckins: res.generatedCheckins,
    replyText
  };
}

export async function pollBothubWechatOnce({
  dbPath = defaultBothubDbPath(),
  configPath = defaultBothubConfigPath(),
  wechatConfigPath = defaultWechatConfigPath(),
  wechatSecretsPath = defaultWechatSecretsPath(),
  wechatStatePath = defaultWechatStatePath(),
  allowPrivateHostsForTest = false,
  offlineMode = false,
  botResponder = null
} = {}) {
  const wxConfig = await loadWechatConfig(wechatConfigPath);
  if (!wxConfig.enabled || wxConfig.threadMode !== 'bothub') {
    return { ok: true, skipped: true, reason: 'WECHAT_BOTHUB_MODE_DISABLED', routed: [] };
  }
  const token = await loadWechatBotSecret(wechatSecretsPath);
  if (!token) {
    return { ok: false, error: 'WECHAT_BOT_TOKEN_MISSING', routed: [] };
  }
  const bhConfig = await loadBothubConfig(configPath);
  const state = await loadWechatState(wechatStatePath);
  const updates = await fetchWechatUpdates({
    baseUrl: wxConfig.baseUrl,
    botToken: token,
    getUpdatesBuf: state.getUpdatesBuf || '',
    allowPrivateHostsForTest
  });
  const msgs = Array.isArray(updates?.msgs) ? updates.msgs : [];
  const routed = [];

  for (const msg of msgs) {
    const key = String(msg?.message_id ?? '');
    if (key && state.seenMessageKeys?.includes(key)) continue;
    const text = extractWechatInboundText(msg?.item_list ?? []);
    const fromUser = String(msg?.from_user_id ?? '').trim();
    const contextToken = String(msg?.context_token ?? '');
    if (!text || isBothubSelfEcho(text)) continue;

    const ing = await ingestExternalGroupEvent({
      dbPath,
      configPath,
      channel: 'wechat',
      externalRoomId: fromUser,
      senderId: fromUser || 'wechat-user',
      senderName: fromUser || '微信成员',
      text,
      offlineMode,
      botResponder
    });
    if (key) rememberWechatMessageKey(state, key);
    routed.push({ messageId: key, roomId: ing.roomId, route: ing.route, ignored: Boolean(ing.ignored) });

    if (bhConfig.wechatBridge?.autoReply !== false && ing.replyText && fromUser) {
      await sendWechatText({
        baseUrl: wxConfig.baseUrl,
        botToken: token,
        toUserId: fromUser,
        contextToken,
        text: ing.replyText,
        allowPrivateHostsForTest
      }).catch(() => {});
    }
  }

  state.getUpdatesBuf = updates?.getUpdatesBuf ?? state.getUpdatesBuf;
  state.lastPollAtMs = Date.now();
  await saveWechatState(state, wechatStatePath);
  return { ok: true, skipped: false, routed };
}
