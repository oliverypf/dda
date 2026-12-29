import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { http } from '@kit.NetworkKit';
import { url, util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  buildWechatHelpText,
  DEFAULT_WECHAT_CDN_BASE_URL,
  DEFAULT_WECHAT_ILINK_BASE_URL,
  detectWechatRasterImageFormat,
  extractWechatInboundText,
  isNetworkTargetAllowed,
  isWechatSenderAllowed,
  MAX_WECHAT_IMAGE_BYTES,
  MAX_WECHAT_RECENT_MESSAGES,
  NetworkTargetOption,
  parseWechatSlashCommand,
  PUBLIC_NETWORK_TARGET,
  splitWechatReplyChunks,
  WECHAT_ILINK_CHANNEL_VERSION,
  wechatAes128EcbEncrypt,
  wechatBytesToHex,
  WechatMessageItemInput,
  WechatRecentMessageRecord
} from '@dda/workbench-shared';
import { resolveDataRoot } from './LocalDataRoot';
import { publishText } from './LocalFileIO';
import { ConnectorCallResult } from './LocalConnectors';
import { WorkbenchStore } from './WorkbenchStore';

const WECHAT_SECRET_ALIAS: string = 'wechat:ilink:bot_token';
const MAX_SEEN_KEYS: number = 200;

export interface WechatUserSessionState {
  threadId?: string;
  lastContextToken?: string;
  typingTicket?: string;
  typingTicketAtMs?: number;
  updatedAtMs: number;
}

export interface WechatLocalState {
  enabled: boolean;
  allowWrite: boolean;
  remoteApproval: boolean;
  baseUrl: string;
  botId: string;
  ownerUserId: string;
  allowedUsers: string[];
  threadMode: string; // 'reuse_thread' | 'new_thread'
  hasToken: boolean;
  tokenExpired: boolean;
  getUpdatesBuf: string;
  seenMessageKeys: string[];
  userSessions: Record<string, WechatUserSessionState>;
  lastPollAtMs: number;
  lastError: string;
  recentMessages: WechatRecentMessageRecord[];
  updatedAtMs: number;
}

export interface WechatQrStartResult {
  ok: boolean;
  qrcode: string;
  qrcodeImgContent: string;
  error?: string;
}

export interface WechatQrPollResult {
  ok: boolean;
  status: string; // 'wait' | 'scaned' | 'confirmed' | 'expired'
  error?: string;
  state?: WechatLocalState;
}

export interface WechatInboundTask {
  messageKey: string;
  fromUserId: string;
  contextToken: string;
  prompt: string;
  threadId?: string;
}

export interface WechatPollResult {
  ok: boolean;
  inbound: WechatInboundTask[];
  error?: string;
  state: WechatLocalState;
}

export interface WechatConfigPatch {
  enabled?: boolean;
  allowWrite?: boolean;
  remoteApproval?: boolean;
  baseUrl?: string;
  allowedUsers?: string[];
  threadMode?: string;
}

interface WechatFilePayload {
  schemaVersion: string;
  state: WechatLocalState;
}

interface IlinkBaseInfo {
  channel_version: string;
}

interface IlinkQrStartResponse {
  qrcode?: string;
  qrcode_img_content?: string;
  ret?: number;
  errmsg?: string;
}

interface IlinkQrStatusResponse {
  status?: string;
  bot_token?: string;
  ilink_bot_id?: string;
  ilink_user_id?: string;
  baseurl?: string;
}

interface IlinkInboundMessage {
  message_id?: string;
  msg_id?: string;
  seq?: number;
  client_id?: string;
  from_user_id?: string;
  context_token?: string;
  create_time_ms?: number;
  item_list?: WechatMessageItemInput[];
}

interface IlinkGetUpdatesResponse {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  get_updates_buf?: string;
  msgs?: IlinkInboundMessage[];
}

interface IlinkGetUpdatesRequest {
  get_updates_buf: string;
  base_info: IlinkBaseInfo;
}

interface IlinkSendTextItem {
  text: string;
}

interface IlinkSendItem {
  type: number;
  text_item: IlinkSendTextItem;
}

interface IlinkSendMessageInner {
  from_user_id: string;
  to_user_id: string;
  client_id: string;
  message_type: number;
  message_state: number;
  context_token: string;
  item_list: IlinkSendItem[];
}

interface IlinkSendMessageRequest {
  base_info: IlinkBaseInfo;
  msg: IlinkSendMessageInner;
}

interface IlinkSendMessageResponse {
  ret?: number;
  errcode?: number;
  errmsg?: string;
}

interface IlinkGetConfigRequest {
  ilink_user_id: string;
  base_info: IlinkBaseInfo;
}

interface IlinkGetConfigResponse {
  typing_ticket?: string;
}

interface IlinkSendTypingRequest {
  ilink_user_id: string;
  to_user_id: string;
  typing_ticket: string;
  command: number;
  base_info: IlinkBaseInfo;
}

interface ParsedUrlMeta {
  host: string;
  port: number;
  scheme: string;
}

interface IlinkGetUploadUrlRequest {
  filekey: string;
  media_type: number;
  to_user_id: string;
  rawsize: number;
  rawfilemd5: string;
  filesize: number;
  no_need_thumb: boolean;
  aeskey: string;
  base_info: IlinkBaseInfo;
}

interface IlinkGetUploadUrlResponse {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  upload_param?: string;
  upload_full_url?: string;
}

interface IlinkMediaRef {
  encrypt_query_param: string;
  aes_key: string;
  encrypt_type: number;
}

interface IlinkImageItem {
  media: IlinkMediaRef;
  mid_size: number;
}

interface IlinkSendImageItem {
  type: number;
  image_item: IlinkImageItem;
}

interface IlinkSendImageInner {
  from_user_id: string;
  to_user_id: string;
  client_id: string;
  message_type: number;
  message_state: number;
  context_token: string;
  item_list: IlinkSendImageItem[];
}

interface IlinkSendImageMessageRequest {
  base_info: IlinkBaseInfo;
  msg: IlinkSendImageInner;
}

interface RawHttpResult {
  status: number;
  text: string;
  headers?: Record<string, string>;
}

function parseUrlMeta(rawUrl: string): ParsedUrlMeta | undefined {
  try {
    const parsed = url.URL.parseURL(rawUrl.trim());
    const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') { return undefined; }
    const port = parsed.port ? Number(parsed.port) : (scheme === 'https' ? 443 : 80);
    return {
      host: parsed.hostname.toLowerCase(),
      port: port,
      scheme: scheme
    };
  } catch (_) {
    return undefined;
  }
}

export function createDefaultWechatState(): WechatLocalState {
  return {
    enabled: false,
    allowWrite: true,
    remoteApproval: true,
    baseUrl: DEFAULT_WECHAT_ILINK_BASE_URL,
    botId: '',
    ownerUserId: '',
    allowedUsers: [],
    threadMode: 'reuse_thread',
    hasToken: false,
    tokenExpired: false,
    getUpdatesBuf: '',
    seenMessageKeys: [],
    userSessions: {},
    lastPollAtMs: 0,
    lastError: '',
    recentMessages: [],
    updatedAtMs: Date.now()
  };
}

function cloneWechatState(src: WechatLocalState): WechatLocalState {
  const sessionsCopy: Record<string, WechatUserSessionState> = {};
  const keys = Object.keys(src.userSessions ?? {});
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const s = src.userSessions[k];
    if (s) {
      sessionsCopy[k] = {
        threadId: s.threadId,
        lastContextToken: s.lastContextToken,
        typingTicket: s.typingTicket,
        typingTicketAtMs: s.typingTicketAtMs,
        updatedAtMs: s.updatedAtMs
      };
    }
  }
  const recentCopy: WechatRecentMessageRecord[] = [];
  if (Array.isArray(src.recentMessages)) {
    for (let i = 0; i < src.recentMessages.length; i += 1) {
      const m = src.recentMessages[i];
      recentCopy.push({
        id: m.id,
        direction: m.direction,
        status: m.status,
        userId: m.userId,
        preview: m.preview,
        atMs: m.atMs,
        threadId: m.threadId,
        runId: m.runId,
        error: m.error
      });
    }
  }
  return {
    enabled: src.enabled === true,
    allowWrite: src.allowWrite !== false,
    remoteApproval: src.remoteApproval !== false,
    baseUrl: (src.baseUrl || DEFAULT_WECHAT_ILINK_BASE_URL).replace(/\/+$/, ''),
    botId: src.botId || '',
    ownerUserId: src.ownerUserId || '',
    allowedUsers: Array.isArray(src.allowedUsers) ? src.allowedUsers.slice() : [],
    threadMode: src.threadMode === 'new_thread' ? 'new_thread' : 'reuse_thread',
    hasToken: src.hasToken === true,
    tokenExpired: src.tokenExpired === true,
    getUpdatesBuf: src.getUpdatesBuf || '',
    seenMessageKeys: Array.isArray(src.seenMessageKeys) ? src.seenMessageKeys.slice(-MAX_SEEN_KEYS) : [],
    userSessions: sessionsCopy,
    lastPollAtMs: src.lastPollAtMs || 0,
    lastError: src.lastError || '',
    recentMessages: recentCopy.slice(0, MAX_WECHAT_RECENT_MESSAGES),
    updatedAtMs: src.updatedAtMs || Date.now()
  };
}

function redactSecret(text: string, secret: string): string {
  if (!secret || secret.length < 4) { return text; }
  if (text.indexOf(secret) < 0) { return text; }
  return text.split(secret).join('[REDACTED]');
}

function buildMessageKey(msg: IlinkInboundMessage, senderId: string, text: string): string {
  if (msg.message_id) { return 'id:' + senderId + ':' + msg.message_id; }
  if (msg.msg_id) { return 'id:' + senderId + ':' + msg.msg_id; }
  if (msg.seq !== undefined) { return 'seq:' + senderId + ':' + String(msg.seq); }
  if (msg.client_id) { return 'cid:' + senderId + ':' + msg.client_id; }
  return 'h:' + senderId + ':' + String(msg.create_time_ms ?? 0) + ':' + text.slice(0, 32);
}

export class LocalWechatStore {
  private readonly context: common.UIAbilityContext;
  private readonly workbenchStore: WorkbenchStore;
  private static writeQueue: Promise<void> = Promise.resolve();

  constructor(context: common.UIAbilityContext, workbenchStore?: WorkbenchStore) {
    this.context = context;
    this.workbenchStore = workbenchStore ?? new WorkbenchStore(context);
  }

  private directory(): string {
    return resolveDataRoot(this.context);
  }

  private filePath(): string {
    return this.directory() + '/wechat.json';
  }

  async loadState(): Promise<WechatLocalState> {
    await LocalWechatStore.writeQueue;
    try {
      const raw = await fs.readText(this.filePath());
      const parsed = JSON.parse(raw) as WechatFilePayload;
      if (parsed && parsed.state) {
        return cloneWechatState(parsed.state);
      }
      return createDefaultWechatState();
    } catch (err) {
      if ((err as BusinessError).code === 13900002) {
        return createDefaultWechatState();
      }
      return createDefaultWechatState();
    }
  }

  private saveState(state: WechatLocalState): Promise<void> {
    const clean = cloneWechatState(state);
    clean.updatedAtMs = Date.now();
    const payload: WechatFilePayload = {
      schemaVersion: '1.0',
      state: clean
    };
    const data = JSON.stringify(payload);
    const dir = this.directory();
    const target = this.filePath();
    const task = LocalWechatStore.writeQueue.then(() => publishText(dir, target, data, true));
    LocalWechatStore.writeQueue = task.catch(() => {});
    return task;
  }

  async updateConfig(patch: WechatConfigPatch): Promise<WechatLocalState> {
    const state = await this.loadState();
    if (patch.enabled !== undefined) {
      state.enabled = patch.enabled;
    }
    if (patch.allowWrite !== undefined) {
      state.allowWrite = patch.allowWrite;
    }
    if (patch.remoteApproval !== undefined) {
      state.remoteApproval = patch.remoteApproval;
    }
    if (patch.baseUrl !== undefined) {
      const cleaned = patch.baseUrl.trim().replace(/\/+$/, '');
      state.baseUrl = cleaned || DEFAULT_WECHAT_ILINK_BASE_URL;
    }
    if (patch.allowedUsers !== undefined) {
      const list: string[] = [];
      for (let i = 0; i < patch.allowedUsers.length; i += 1) {
        const entry = patch.allowedUsers[i].trim();
        if (entry && list.indexOf(entry) < 0) {
          list.push(entry);
        }
      }
      state.allowedUsers = list;
    }
    if (patch.threadMode !== undefined) {
      state.threadMode = patch.threadMode === 'new_thread' ? 'new_thread' : 'reuse_thread';
    }
    await this.saveState(state);
    return cloneWechatState(state);
  }

  async logout(): Promise<WechatLocalState> {
    await this.workbenchStore.deleteNamedSecret(WECHAT_SECRET_ALIAS);
    const current = await this.loadState();
    const reset = createDefaultWechatState();
    reset.baseUrl = current.baseUrl || DEFAULT_WECHAT_ILINK_BASE_URL;
    await this.saveState(reset);
    return cloneWechatState(reset);
  }

  private async generateUinHeader(): Promise<string> {
    const rand = Math.floor(Math.random() * 0xffffffff) >>> 0;
    const encoder = util.TextEncoder.create('utf-8');
    const bytes = encoder.encodeInto(String(rand));
    const helper = new util.Base64Helper();
    return helper.encodeToString(bytes);
  }

  private checkAllowlist(targetUrl: string, method: string, networkTargets: NetworkTargetOption[]): boolean {
    const parsed = parseUrlMeta(targetUrl);
    if (!parsed) { return false; }
    return isNetworkTargetAllowed(networkTargets, {
      host: parsed.host,
      port: parsed.port,
      scheme: parsed.scheme,
      method: method.toUpperCase()
    });
  }

  private async httpRequest(
    targetUrl: string,
    method: string,
    botToken: string,
    body?: string,
    readTimeoutMs: number = 25000
  ): Promise<RawHttpResult> {
    const headers: Record<string, string> = {
      'Accept': 'application/json',
      'iLink-App-ClientVersion': '1'
    };
    if (botToken) {
      headers['AuthorizationType'] = 'ilink_bot_token';
      headers['Authorization'] = 'Bearer ' + botToken;
      headers['X-WECHAT-UIN'] = await this.generateUinHeader();
    }
    if (body !== undefined && method.toUpperCase() !== 'GET') {
      headers['Content-Type'] = 'application/json; charset=utf-8';
    }
    const req = http.createHttp();
    try {
      const httpMethod = method.toUpperCase() === 'GET' ? http.RequestMethod.GET : http.RequestMethod.POST;
      const resp = await req.request(targetUrl, {
        method: httpMethod,
        header: headers,
        extraData: body,
        connectTimeout: 15000,
        readTimeout: readTimeoutMs,
        usingCache: false,
        maxRedirects: 0
      });
      const text = typeof resp.result === 'string' ? resp.result : JSON.stringify(resp.result ?? '');
      const respHeaders: Record<string, string> = {};
      if (resp.header && typeof resp.header === 'object') {
        const rawHeaders = resp.header as Record<string, Object>;
        const hKeys = Object.keys(rawHeaders);
        for (let i = 0; i < hKeys.length; i += 1) {
          const hk = hKeys[i];
          respHeaders[hk.toLowerCase()] = String(rawHeaders[hk] ?? '');
        }
      }
      return { status: resp.responseCode, text: redactSecret(text.slice(0, 128000), botToken), headers: respHeaders };
    } finally {
      req.destroy();
    }
  }

  private async httpBinaryUpload(
    targetUrl: string,
    payload: Uint8Array,
    botToken: string,
    readTimeoutMs: number = 45000
  ): Promise<RawHttpResult> {
    const req = http.createHttp();
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(payload.byteLength)
      };
      const copy = new Uint8Array(payload.byteLength);
      copy.set(payload);
      const resp = await req.request(targetUrl, {
        method: http.RequestMethod.POST,
        header: headers,
        extraData: copy.buffer,
        connectTimeout: 15000,
        readTimeout: readTimeoutMs,
        usingCache: false,
        maxRedirects: 0
      });
      const text = typeof resp.result === 'string' ? resp.result : JSON.stringify(resp.result ?? '');
      const respHeaders: Record<string, string> = {};
      if (resp.header && typeof resp.header === 'object') {
        const rawHeaders = resp.header as Record<string, Object>;
        const hKeys = Object.keys(rawHeaders);
        for (let i = 0; i < hKeys.length; i += 1) {
          const hk = hKeys[i];
          respHeaders[hk.toLowerCase()] = String(rawHeaders[hk] ?? '');
        }
      }
      return { status: resp.responseCode, text: redactSecret(text.slice(0, 128000), botToken), headers: respHeaders };
    } finally {
      req.destroy();
    }
  }

  private randomBytes16(): Uint8Array {
    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i += 1) {
      out[i] = Math.floor(Math.random() * 256) & 0xff;
    }
    return out;
  }

  private async computeMd5Hex(bytes: Uint8Array): Promise<string> {
    const md = cryptoFramework.createMd('MD5');
    await md.update({ data: bytes });
    const digest = await md.digest();
    return wechatBytesToHex(digest.data);
  }

  private pushRecent(state: WechatLocalState, rec: WechatRecentMessageRecord, botToken: string): void {
    const cleanRec: WechatRecentMessageRecord = {
      id: rec.id,
      direction: rec.direction,
      status: rec.status,
      userId: rec.userId,
      preview: redactSecret(rec.preview.slice(0, 200), botToken),
      atMs: rec.atMs,
      threadId: rec.threadId,
      runId: rec.runId,
      error: rec.error ? redactSecret(rec.error.slice(0, 200), botToken) : undefined
    };
    state.recentMessages = [cleanRec].concat(state.recentMessages).slice(0, MAX_WECHAT_RECENT_MESSAGES);
  }

  async startQrLogin(networkTargets: NetworkTargetOption[] = [PUBLIC_NETWORK_TARGET]): Promise<WechatQrStartResult> {
    const state = await this.loadState();
    const targetUrl = state.baseUrl + '/ilink/bot/get_bot_qrcode?bot_type=3';
    if (!this.checkAllowlist(targetUrl, 'GET', networkTargets)) {
      return { ok: false, qrcode: '', qrcodeImgContent: '', error: '目标地址不在允许的网络白名单内：' + targetUrl };
    }
    try {
      const resp = await this.httpRequest(targetUrl, 'GET', '', undefined, 15000);
      if (resp.status < 200 || resp.status >= 300) {
        return { ok: false, qrcode: '', qrcodeImgContent: '', error: '获取二维码失败（HTTP ' + resp.status + '）' };
      }
      const data = JSON.parse(resp.text) as IlinkQrStartResponse;
      const qrcode = (data.qrcode ?? '').trim();
      const content = (data.qrcode_img_content ?? '').trim();
      if (!qrcode || !content) {
        return { ok: false, qrcode: '', qrcodeImgContent: '', error: data.errmsg ?? '未返回有效二维码' };
      }
      return { ok: true, qrcode: qrcode, qrcodeImgContent: content };
    } catch (err) {
      return { ok: false, qrcode: '', qrcodeImgContent: '', error: (err as Error).message ?? '网络错误' };
    }
  }

  async pollQrStatus(
    qrcode: string,
    networkTargets: NetworkTargetOption[] = [PUBLIC_NETWORK_TARGET]
  ): Promise<WechatQrPollResult> {
    const state = await this.loadState();
    const targetUrl = state.baseUrl + '/ilink/bot/get_qrcode_status?qrcode=' + encodeURIComponent(qrcode.trim());
    if (!this.checkAllowlist(targetUrl, 'GET', networkTargets)) {
      return { ok: false, status: 'wait', error: '目标地址不在允许的网络白名单内' };
    }
    try {
      const resp = await this.httpRequest(targetUrl, 'GET', '', undefined, 15000);
      if (resp.status < 200 || resp.status >= 300) {
        return { ok: false, status: 'wait', error: '查询扫码状态失败（HTTP ' + resp.status + '）' };
      }
      const data = JSON.parse(resp.text) as IlinkQrStatusResponse;
      const status = (data.status ?? 'wait').trim();
      if (status === 'confirmed' && data.bot_token && data.bot_token.trim()) {
        await this.workbenchStore.saveNamedSecret(WECHAT_SECRET_ALIAS, data.bot_token.trim());
        state.enabled = true;
        state.hasToken = true;
        state.tokenExpired = false;
        state.lastError = '';
        if (data.ilink_bot_id) { state.botId = data.ilink_bot_id.trim(); }
        if (data.ilink_user_id) { state.ownerUserId = data.ilink_user_id.trim(); }
        if (data.baseurl) { state.baseUrl = data.baseurl.trim().replace(/\/+$/, ''); }
        await this.saveState(state);
        return { ok: true, status: 'confirmed', state: cloneWechatState(state) };
      }
      return { ok: true, status: status };
    } catch (err) {
      return { ok: false, status: 'wait', error: (err as Error).message ?? '轮询超时' };
    }
  }

  private async sendChunks(
    state: WechatLocalState,
    botToken: string,
    toUserId: string,
    contextToken: string,
    rawText: string,
    networkTargets: NetworkTargetOption[]
  ): Promise<boolean> {
    const targetUrl = state.baseUrl + '/ilink/bot/sendmessage';
    if (!this.checkAllowlist(targetUrl, 'POST', networkTargets)) {
      return false;
    }
    const safeText = redactSecret(rawText, botToken);
    const chunks = splitWechatReplyChunks(safeText);
    for (let i = 0; i < chunks.length; i += 1) {
      const payload: IlinkSendMessageRequest = {
        base_info: { channel_version: WECHAT_ILINK_CHANNEL_VERSION },
        msg: {
          from_user_id: '',
          to_user_id: toUserId,
          client_id: 'dda-' + util.generateRandomUUID(),
          message_type: 2,
          message_state: 2,
          context_token: contextToken,
          item_list: [
            {
              type: 1,
              text_item: { text: chunks[i] }
            }
          ]
        }
      };
      const resp = await this.httpRequest(targetUrl, 'POST', botToken, JSON.stringify(payload), 20000);
      if (resp.status < 200 || resp.status >= 300) {
        return false;
      }
      const data = JSON.parse(resp.text) as IlinkSendMessageResponse;
      if (data.ret === -14 || data.errcode === -14) {
        state.tokenExpired = true;
        state.lastError = 'WECHAT_TOKEN_EXPIRED';
        return false;
      }
      if ((data.ret !== undefined && data.ret !== 0) || (data.errcode !== undefined && data.errcode !== 0)) {
        return false;
      }
    }
    return true;
  }

  async sendTyping(
    userId: string,
    typing: boolean,
    networkTargets: NetworkTargetOption[] = [PUBLIC_NETWORK_TARGET]
  ): Promise<void> {
    const state = await this.loadState();
    const botToken = await this.workbenchStore.loadNamedSecret(WECHAT_SECRET_ALIAS);
    if (!botToken || !userId) { return; }
    const existing = state.userSessions[userId];
    let ticket = existing?.typingTicket ?? '';
    const fresh = existing?.typingTicketAtMs && (Date.now() - existing.typingTicketAtMs < 12 * 3600 * 1000);
    if (!ticket || !fresh) {
      const cfgUrl = state.baseUrl + '/ilink/bot/getconfig';
      if (!this.checkAllowlist(cfgUrl, 'POST', networkTargets)) { return; }
      try {
        const cfgReq: IlinkGetConfigRequest = {
          ilink_user_id: userId,
          base_info: { channel_version: WECHAT_ILINK_CHANNEL_VERSION }
        };
        const cfgResp = await this.httpRequest(cfgUrl, 'POST', botToken, JSON.stringify(cfgReq), 8000);
        if (cfgResp.status >= 200 && cfgResp.status < 300) {
          const parsed = JSON.parse(cfgResp.text) as IlinkGetConfigResponse;
          ticket = (parsed.typing_ticket ?? '').trim();
          if (ticket) {
            state.userSessions[userId] = {
              threadId: existing?.threadId,
              lastContextToken: existing?.lastContextToken,
              typingTicket: ticket,
              typingTicketAtMs: Date.now(),
              updatedAtMs: Date.now()
            };
            await this.saveState(state);
          }
        }
      } catch (_) {
        return;
      }
    }
    if (!ticket) { return; }
    const typeUrl = state.baseUrl + '/ilink/bot/sendtyping';
    if (!this.checkAllowlist(typeUrl, 'POST', networkTargets)) { return; }
    try {
      const typeReq: IlinkSendTypingRequest = {
        ilink_user_id: userId,
        to_user_id: userId,
        typing_ticket: ticket,
        command: typing ? 1 : 2,
        base_info: { channel_version: WECHAT_ILINK_CHANNEL_VERSION }
      };
      await this.httpRequest(typeUrl, 'POST', botToken, JSON.stringify(typeReq), 6000);
    } catch (_) {}
  }

  async pollInboundOnce(
    networkTargets: NetworkTargetOption[] = [PUBLIC_NETWORK_TARGET]
  ): Promise<WechatPollResult> {
    const state = await this.loadState();
    const botToken = await this.workbenchStore.loadNamedSecret(WECHAT_SECRET_ALIAS);
    if (!state.enabled || !botToken || state.tokenExpired) {
      return { ok: true, inbound: [], state: cloneWechatState(state) };
    }
    const targetUrl = state.baseUrl + '/ilink/bot/getupdates';
    if (!this.checkAllowlist(targetUrl, 'POST', networkTargets)) {
      state.lastError = '目标地址不在允许的网络白名单内：' + targetUrl;
      await this.saveState(state);
      return { ok: false, inbound: [], error: state.lastError, state: cloneWechatState(state) };
    }
    state.lastPollAtMs = Date.now();
    try {
      const reqBody: IlinkGetUpdatesRequest = {
        get_updates_buf: state.getUpdatesBuf,
        base_info: { channel_version: WECHAT_ILINK_CHANNEL_VERSION }
      };
      const resp = await this.httpRequest(targetUrl, 'POST', botToken, JSON.stringify(reqBody), 20000);
      if (resp.status < 200 || resp.status >= 300) {
        state.lastError = 'HTTP_' + resp.status;
        await this.saveState(state);
        return { ok: false, inbound: [], error: state.lastError, state: cloneWechatState(state) };
      }
      const data = JSON.parse(resp.text) as IlinkGetUpdatesResponse;
      if (data.ret === -14 || data.errcode === -14) {
        state.tokenExpired = true;
        state.lastError = 'WECHAT_TOKEN_EXPIRED';
        await this.saveState(state);
        return { ok: false, inbound: [], error: 'WECHAT_TOKEN_EXPIRED', state: cloneWechatState(state) };
      }
      if ((data.ret !== undefined && data.ret !== 0) || (data.errcode !== undefined && data.errcode !== 0)) {
        state.lastError = data.errmsg ?? ('ERR_' + String(data.errcode ?? data.ret));
        await this.saveState(state);
        return { ok: false, inbound: [], error: state.lastError, state: cloneWechatState(state) };
      }
      state.lastError = '';
      if (typeof data.get_updates_buf === 'string') {
        state.getUpdatesBuf = data.get_updates_buf;
      }
      const msgs = Array.isArray(data.msgs) ? data.msgs : [];
      const inbound: WechatInboundTask[] = [];
      for (let i = 0; i < msgs.length; i += 1) {
        const msg = msgs[i];
        const sender = (msg.from_user_id ?? '').trim();
        const ctxToken = (msg.context_token ?? '').trim();
        if (!sender || (state.botId && sender === state.botId)) { continue; }
        const text = extractWechatInboundText(msg.item_list ?? []);
        if (!text) { continue; }
        const msgKey = buildMessageKey(msg, sender, text);
        if (state.seenMessageKeys.indexOf(msgKey) >= 0) { continue; }
        state.seenMessageKeys.push(msgKey);
        if (state.seenMessageKeys.length > MAX_SEEN_KEYS) {
          state.seenMessageKeys = state.seenMessageKeys.slice(-MAX_SEEN_KEYS);
        }
        if (!isWechatSenderAllowed(sender, state.ownerUserId, state.allowedUsers)) {
          this.pushRecent(state, {
            id: 'wx-rej-' + Date.now() + '-' + i,
            direction: 'IN',
            status: 'REJECTED',
            userId: sender,
            preview: text,
            atMs: Date.now(),
            error: 'UNAUTHORIZED_SENDER'
          }, botToken);
          continue;
        }
        const existingSession = state.userSessions[sender];
        const session: WechatUserSessionState = {
          threadId: existingSession?.threadId,
          lastContextToken: ctxToken || existingSession?.lastContextToken,
          typingTicket: existingSession?.typingTicket,
          typingTicketAtMs: existingSession?.typingTicketAtMs,
          updatedAtMs: Date.now()
        };
        state.userSessions[sender] = session;

        const slash = parseWechatSlashCommand(text);
        if (slash && slash.kind === 'help') {
          this.pushRecent(state, {
            id: 'wx-in-' + Date.now() + '-' + i,
            direction: 'IN',
            status: 'RECEIVED',
            userId: sender,
            preview: text,
            atMs: Date.now()
          }, botToken);
          if (ctxToken) {
            const helpText = buildWechatHelpText();
            await this.sendChunks(state, botToken, sender, ctxToken, helpText, networkTargets);
            this.pushRecent(state, {
              id: 'wx-out-' + Date.now() + '-' + i,
              direction: 'OUT',
              status: 'REPLIED',
              userId: sender,
              preview: helpText,
              atMs: Date.now()
            }, botToken);
          }
          continue;
        }
        if (slash && slash.kind === 'status') {
          this.pushRecent(state, {
            id: 'wx-in-' + Date.now() + '-' + i,
            direction: 'IN',
            status: 'RECEIVED',
            userId: sender,
            preview: text,
            atMs: Date.now()
          }, botToken);
          if (ctxToken) {
            const modeLabel = state.threadMode === 'reuse_thread' ? '延续同一会话' : '每条消息新建会话';
            const statusText = 'DDA 鸿蒙端微信状态：\n- 状态：' + (state.enabled ? '已启用' : '已暂停') +
              '\n- 会话模式：' + modeLabel +
              '\n- 当前会话 ID：' + (session.threadId ?? '（尚未建立）');
            await this.sendChunks(state, botToken, sender, ctxToken, statusText, networkTargets);
            this.pushRecent(state, {
              id: 'wx-out-' + Date.now() + '-' + i,
              direction: 'OUT',
              status: 'REPLIED',
              userId: sender,
              preview: statusText,
              atMs: Date.now()
            }, botToken);
          }
          continue;
        }
        let promptToRun = text;
        let forceNew = state.threadMode !== 'reuse_thread';
        if (slash && slash.kind === 'new') {
          session.threadId = undefined;
          forceNew = true;
          if (!slash.remainderPrompt) {
            this.pushRecent(state, {
              id: 'wx-in-' + Date.now() + '-' + i,
              direction: 'IN',
              status: 'RECEIVED',
              userId: sender,
              preview: text,
              atMs: Date.now()
            }, botToken);
            if (ctxToken) {
              const resetMsg = '已开启新会话，下一条消息将在全新上下文中执行。';
              await this.sendChunks(state, botToken, sender, ctxToken, resetMsg, networkTargets);
              this.pushRecent(state, {
                id: 'wx-out-' + Date.now() + '-' + i,
                direction: 'OUT',
                status: 'REPLIED',
                userId: sender,
                preview: resetMsg,
                atMs: Date.now()
              }, botToken);
            }
            continue;
          }
          promptToRun = slash.remainderPrompt;
        }
        const boundThread = forceNew ? undefined : session.threadId;
        this.pushRecent(state, {
          id: 'wx-in-' + Date.now() + '-' + i,
          direction: 'IN',
          status: 'RECEIVED',
          userId: sender,
          preview: promptToRun,
          atMs: Date.now(),
          threadId: boundThread
        }, botToken);
        inbound.push({
          messageKey: msgKey,
          fromUserId: sender,
          contextToken: ctxToken,
          prompt: promptToRun,
          threadId: boundThread
        });
      }
      await this.saveState(state);
      return { ok: true, inbound: inbound, state: cloneWechatState(state) };
    } catch (err) {
      state.lastError = redactSecret((err as Error).message ?? '网络异常', botToken);
      await this.saveState(state);
      return { ok: false, inbound: [], error: state.lastError, state: cloneWechatState(state) };
    }
  }

  async sendHostNotice(
    toUserId: string,
    rawText: string,
    networkTargets: NetworkTargetOption[] = [PUBLIC_NETWORK_TARGET],
    contextToken?: string
  ): Promise<boolean> {
    const state = await this.loadState();
    const botToken = await this.workbenchStore.loadNamedSecret(WECHAT_SECRET_ALIAS);
    if (!botToken || !state.enabled || state.tokenExpired) { return false; }
    const targetUser = (toUserId ?? '').trim() || state.ownerUserId;
    if (!isWechatSenderAllowed(targetUser, state.ownerUserId, state.allowedUsers)) { return false; }
    const existing = state.userSessions[targetUser];
    const effectiveContext = (contextToken ?? '').trim() || existing?.lastContextToken || '';
    if (!effectiveContext) { return false; }
    state.userSessions[targetUser] = {
      threadId: existing?.threadId,
      lastContextToken: effectiveContext,
      typingTicket: existing?.typingTicket,
      typingTicketAtMs: existing?.typingTicketAtMs,
      updatedAtMs: Date.now()
    };
    const ok = await this.sendChunks(state, botToken, targetUser, effectiveContext, rawText, networkTargets);
    this.pushRecent(state, {
      id: 'wx-notice-' + Date.now(),
      direction: 'OUT',
      status: ok ? 'REPLIED' : 'FAILED',
      userId: targetUser,
      preview: rawText,
      atMs: Date.now(),
      error: ok ? undefined : (state.tokenExpired ? 'WECHAT_TOKEN_EXPIRED' : 'SEND_FAILED')
    }, botToken);
    await this.saveState(state);
    return ok;
  }

  async sendReply(
    toUserId: string,
    contextToken: string,
    rawText: string,
    threadId: string,
    runId: string,
    failed: boolean,
    networkTargets: NetworkTargetOption[] = [PUBLIC_NETWORK_TARGET]
  ): Promise<boolean> {
    const state = await this.loadState();
    const botToken = await this.workbenchStore.loadNamedSecret(WECHAT_SECRET_ALIAS);
    if (!botToken) { return false; }
    const existing = state.userSessions[toUserId];
    const effectiveContext = contextToken || existing?.lastContextToken || '';
    if (!effectiveContext) { return false; }
    const nextThread = state.threadMode === 'reuse_thread' && threadId ? threadId : existing?.threadId;
    state.userSessions[toUserId] = {
      threadId: nextThread,
      lastContextToken: effectiveContext,
      typingTicket: existing?.typingTicket,
      typingTicketAtMs: existing?.typingTicketAtMs,
      updatedAtMs: Date.now()
    };
    const replyBody = failed
      ? ('任务执行失败：' + rawText.slice(0, 500))
      : (rawText || '任务已完成。');
    const ok = await this.sendChunks(state, botToken, toUserId, effectiveContext, replyBody, networkTargets);
    this.pushRecent(state, {
      id: 'wx-out-' + Date.now(),
      direction: 'OUT',
      status: ok ? (failed ? 'FAILED' : 'REPLIED') : 'FAILED',
      userId: toUserId,
      preview: replyBody,
      atMs: Date.now(),
      threadId: threadId || undefined,
      runId: runId || undefined,
      error: ok ? undefined : 'SEND_FAILED'
    }, botToken);
    await this.saveState(state);
    return ok;
  }

  async sendProactiveMessage(
    toUserId: string,
    rawText: string,
    networkTargets: NetworkTargetOption[] = [PUBLIC_NETWORK_TARGET]
  ): Promise<ConnectorCallResult> {
    const state = await this.loadState();
    const targetUrl = state.baseUrl + '/ilink/bot/sendmessage';
    if (!state.enabled) {
      return {
        ok: false,
        readOnly: false,
        networkTarget: 'POST ' + targetUrl,
        errorCode: 'CONNECTOR_DISABLED',
        message: '个人微信连接器已暂停监听。'
      };
    }
    if (!state.allowWrite) {
      return {
        ok: false,
        readOnly: false,
        networkTarget: 'POST ' + targetUrl,
        errorCode: 'CONNECTOR_WRITE_DISABLED',
        message: '个人微信连接器未开启 Agent 主动推送权限（请在设置 → 连接器中开启）。'
      };
    }
    const botToken = await this.workbenchStore.loadNamedSecret(WECHAT_SECRET_ALIAS);
    if (!botToken) {
      return {
        ok: false,
        readOnly: false,
        networkTarget: 'POST ' + targetUrl,
        errorCode: 'WECHAT_NOT_BOUND',
        message: '尚未绑定个人微信 Bot。'
      };
    }
    if (state.tokenExpired) {
      return {
        ok: false,
        readOnly: false,
        networkTarget: 'POST ' + targetUrl,
        errorCode: 'WECHAT_TOKEN_EXPIRED',
        message: '微信 Bot 凭据已过期，请在设置 → 连接器中重新扫码绑定。'
      };
    }
    const targetUser = (toUserId ?? '').trim() || state.ownerUserId;
    if (!isWechatSenderAllowed(targetUser, state.ownerUserId, state.allowedUsers)) {
      return {
        ok: false,
        readOnly: false,
        networkTarget: 'POST ' + targetUrl,
        errorCode: 'WECHAT_RECIPIENT_FORBIDDEN',
        message: '目标微信账号不在白名单内，已拒绝外发。'
      };
    }
    const session = state.userSessions[targetUser];
    const contextToken = session?.lastContextToken ?? '';
    if (!contextToken) {
      return {
        ok: false,
        readOnly: false,
        networkTarget: 'POST ' + targetUrl,
        errorCode: 'WECHAT_CONTEXT_TOKEN_MISSING',
        message: '请先在手机微信中向已绑定的 Bot 发送任意一条消息以激活回复上下文（context_token）。'
      };
    }
    if (!this.checkAllowlist(targetUrl, 'POST', networkTargets)) {
      return {
        ok: false,
        readOnly: false,
        networkTarget: 'POST ' + targetUrl,
        errorCode: 'NETWORK_TARGET_NOT_ALLOWED',
        message: '目标地址不在允许的网络访问范围内：' + targetUrl
      };
    }
    const ok = await this.sendChunks(state, botToken, targetUser, contextToken, rawText, networkTargets);
    this.pushRecent(state, {
      id: 'wx-proactive-' + Date.now(),
      direction: 'OUT',
      status: ok ? 'REPLIED' : 'FAILED',
      userId: targetUser,
      preview: rawText,
      atMs: Date.now(),
      error: ok ? undefined : (state.tokenExpired ? 'WECHAT_TOKEN_EXPIRED' : 'SEND_FAILED')
    }, botToken);
    await this.saveState(state);
    return {
      ok: ok,
      readOnly: false,
      status: ok ? 200 : undefined,
      networkTarget: 'POST ' + targetUrl,
      data: ok ? JSON.stringify({ toUserId: targetUser, sent: true }) : undefined,
      errorCode: ok ? undefined : (state.tokenExpired ? 'WECHAT_TOKEN_EXPIRED' : 'WECHAT_SEND_FAILED'),
      message: ok ? ('已发送微信消息至 ' + targetUser) : '微信消息发送失败'
    };
  }

  async sendProactiveImage(
    toUserId: string,
    imageBytes: Uint8Array,
    fileLabel: string,
    caption: string,
    networkTargets: NetworkTargetOption[] = [PUBLIC_NETWORK_TARGET]
  ): Promise<ConnectorCallResult> {
    const state = await this.loadState();
    const targetUrl = state.baseUrl + '/ilink/bot/sendmessage';
    if (!state.enabled) {
      return { ok: false, readOnly: false, networkTarget: 'POST ' + targetUrl, errorCode: 'CONNECTOR_DISABLED', message: '个人微信连接器已暂停监听。' };
    }
    if (!state.allowWrite) {
      return { ok: false, readOnly: false, networkTarget: 'POST ' + targetUrl, errorCode: 'CONNECTOR_WRITE_DISABLED', message: '个人微信连接器未开启主动推送权限。' };
    }
    const botToken = await this.workbenchStore.loadNamedSecret(WECHAT_SECRET_ALIAS);
    if (!botToken) {
      return { ok: false, readOnly: false, networkTarget: 'POST ' + targetUrl, errorCode: 'WECHAT_NOT_BOUND', message: '尚未绑定个人微信 Bot。' };
    }
    if (state.tokenExpired) {
      return { ok: false, readOnly: false, networkTarget: 'POST ' + targetUrl, errorCode: 'WECHAT_TOKEN_EXPIRED', message: '微信 Bot 凭据已过期，请重新扫码绑定。' };
    }
    const targetUser = (toUserId ?? '').trim() || state.ownerUserId;
    if (!isWechatSenderAllowed(targetUser, state.ownerUserId, state.allowedUsers)) {
      return { ok: false, readOnly: false, networkTarget: 'POST ' + targetUrl, errorCode: 'WECHAT_RECIPIENT_FORBIDDEN', message: '目标微信账号不在白名单内，已拒绝外发。' };
    }
    const session = state.userSessions[targetUser];
    const contextToken = session?.lastContextToken ?? '';
    if (!contextToken) {
      return { ok: false, readOnly: false, networkTarget: 'POST ' + targetUrl, errorCode: 'WECHAT_CONTEXT_TOKEN_MISSING', message: '请先在手机微信中向已绑定的 Bot 发送任意一条消息以激活回复上下文。' };
    }
    if (!imageBytes || imageBytes.byteLength === 0) {
      return { ok: false, readOnly: false, networkTarget: 'POST ' + targetUrl, errorCode: 'WECHAT_IMAGE_EMPTY', message: '图片文件内容为空。' };
    }
    if (imageBytes.byteLength > MAX_WECHAT_IMAGE_BYTES) {
      return { ok: false, readOnly: false, networkTarget: 'POST ' + targetUrl, errorCode: 'WECHAT_IMAGE_TOO_LARGE', message: '图片大小超过 20 MiB 上限。' };
    }
    const format = detectWechatRasterImageFormat(imageBytes);
    if (!format) {
      return { ok: false, readOnly: false, networkTarget: 'POST ' + targetUrl, errorCode: 'WECHAT_IMAGE_FORMAT_UNSUPPORTED', message: '仅支持发送合法 PNG/JPEG/GIF/WEBP/BMP 位图。' };
    }
    const uploadApiUrl = state.baseUrl + '/ilink/bot/getuploadurl';
    if (!this.checkAllowlist(uploadApiUrl, 'POST', networkTargets) || !this.checkAllowlist(targetUrl, 'POST', networkTargets)) {
      return { ok: false, readOnly: false, networkTarget: 'POST ' + uploadApiUrl, errorCode: 'NETWORK_TARGET_NOT_ALLOWED', message: '目标地址不在允许的网络访问范围内。' };
    }

    const filekey = wechatBytesToHex(this.randomBytes16());
    const aesKeyRaw = this.randomBytes16();
    const aesKeyHex = wechatBytesToHex(aesKeyRaw);
    const rawMd5 = await this.computeMd5Hex(imageBytes);
    const encryptedBytes = wechatAes128EcbEncrypt(imageBytes, aesKeyRaw);

    try {
      const preReq: IlinkGetUploadUrlRequest = {
        filekey: filekey,
        media_type: 1,
        to_user_id: targetUser,
        rawsize: imageBytes.byteLength,
        rawfilemd5: rawMd5,
        filesize: encryptedBytes.byteLength,
        no_need_thumb: true,
        aeskey: aesKeyHex,
        base_info: { channel_version: WECHAT_ILINK_CHANNEL_VERSION }
      };
      const preResp = await this.httpRequest(uploadApiUrl, 'POST', botToken, JSON.stringify(preReq), 25000);
      if (preResp.status < 200 || preResp.status >= 300) {
        return { ok: false, readOnly: false, networkTarget: 'POST ' + uploadApiUrl, errorCode: 'WECHAT_UPLOAD_URL_HTTP_' + String(preResp.status), message: '申请图片上传地址失败。' };
      }
      const preData = JSON.parse(preResp.text) as IlinkGetUploadUrlResponse;
      if (preData.ret === -14 || preData.errcode === -14) {
        state.tokenExpired = true;
        state.lastError = 'WECHAT_TOKEN_EXPIRED';
        await this.saveState(state);
        return { ok: false, readOnly: false, networkTarget: 'POST ' + uploadApiUrl, errorCode: 'WECHAT_TOKEN_EXPIRED', message: '微信 Bot 凭据已过期。' };
      }
      const uploadFullUrl = (preData.upload_full_url ?? '').trim();
      const uploadParam = (preData.upload_param ?? '').trim();
      const cdnUrl = uploadFullUrl || (uploadParam ? (DEFAULT_WECHAT_CDN_BASE_URL + '/c2c/upload?encrypted_query_param=' + encodeURIComponent(uploadParam) + '&filekey=' + encodeURIComponent(filekey)) : '');
      if (!cdnUrl) {
        return { ok: false, readOnly: false, networkTarget: 'POST ' + uploadApiUrl, errorCode: 'WECHAT_UPLOAD_URL_MISSING', message: '未返回有效的 CDN 上传地址。' };
      }
      if (!this.checkAllowlist(cdnUrl, 'POST', networkTargets)) {
        return { ok: false, readOnly: false, networkTarget: 'POST ' + cdnUrl, errorCode: 'NETWORK_TARGET_NOT_ALLOWED', message: '微信 CDN 地址不在允许的网络白名单内：' + cdnUrl };
      }

      const cdnResp = await this.httpBinaryUpload(cdnUrl, encryptedBytes, botToken, 45000);
      if (cdnResp.status < 200 || cdnResp.status >= 300) {
        return { ok: false, readOnly: false, networkTarget: 'POST ' + cdnUrl, errorCode: 'WECHAT_CDN_UPLOAD_HTTP_' + String(cdnResp.status), message: '图片上传至微信 CDN 失败。' };
      }
      const encryptedQueryParam = cdnResp.headers ? (cdnResp.headers['x-encrypted-param'] ?? '').trim() : '';
      if (!encryptedQueryParam) {
        return { ok: false, readOnly: false, networkTarget: 'POST ' + cdnUrl, errorCode: 'WECHAT_CDN_ENCRYPTED_PARAM_MISSING', message: 'CDN 响应缺少 x-encrypted-param。' };
      }

      const encoder = util.TextEncoder.create('utf-8');
      const helper = new util.Base64Helper();
      const aesKeyBase64 = await helper.encodeToString(encoder.encodeInto(aesKeyHex));

      const msgReq: IlinkSendImageMessageRequest = {
        base_info: { channel_version: WECHAT_ILINK_CHANNEL_VERSION },
        msg: {
          from_user_id: '',
          to_user_id: targetUser,
          client_id: 'dda-' + util.generateRandomUUID(),
          message_type: 2,
          message_state: 2,
          context_token: contextToken,
          item_list: [
            {
              type: 2,
              image_item: {
                media: {
                  encrypt_query_param: encryptedQueryParam,
                  aes_key: aesKeyBase64,
                  encrypt_type: 1
                },
                mid_size: encryptedBytes.byteLength
              }
            }
          ]
        }
      };
      const sendResp = await this.httpRequest(targetUrl, 'POST', botToken, JSON.stringify(msgReq), 25000);
      if (sendResp.status < 200 || sendResp.status >= 300) {
        return { ok: false, readOnly: false, networkTarget: 'POST ' + targetUrl, errorCode: 'WECHAT_SEND_HTTP_' + String(sendResp.status), message: '微信图片消息发送失败。' };
      }
      const sendData = JSON.parse(sendResp.text) as IlinkSendMessageResponse;
      if (sendData.ret === -14 || sendData.errcode === -14) {
        state.tokenExpired = true;
        state.lastError = 'WECHAT_TOKEN_EXPIRED';
        await this.saveState(state);
        return { ok: false, readOnly: false, networkTarget: 'POST ' + targetUrl, errorCode: 'WECHAT_TOKEN_EXPIRED', message: '微信 Bot 凭据已过期。' };
      }
      const ok = (sendData.ret === undefined || sendData.ret === 0) && (sendData.errcode === undefined || sendData.errcode === 0);
      if (ok && caption && caption.trim()) {
        await this.sendChunks(state, botToken, targetUser, contextToken, caption.trim(), networkTargets);
      }
      this.pushRecent(state, {
        id: 'wx-img-' + Date.now(),
        direction: 'OUT',
        status: ok ? 'REPLIED' : 'FAILED',
        userId: targetUser,
        preview: '[图片] ' + fileLabel + (caption && caption.trim() ? (' · ' + caption.trim()) : ''),
        atMs: Date.now(),
        error: ok ? undefined : 'SEND_IMAGE_FAILED'
      }, botToken);
      await this.saveState(state);
      return {
        ok: ok,
        readOnly: false,
        status: ok ? 200 : undefined,
        networkTarget: 'POST ' + targetUrl,
        data: ok ? JSON.stringify({ toUserId: targetUser, sentImages: 1, format: format, midSize: encryptedBytes.byteLength }) : undefined,
        errorCode: ok ? undefined : 'WECHAT_SEND_FAILED',
        message: ok ? ('已发送微信图片至 ' + targetUser) : '微信图片消息发送失败'
      };
    } catch (err) {
      return {
        ok: false,
        readOnly: false,
        networkTarget: 'POST ' + targetUrl,
        errorCode: 'WECHAT_SEND_IMAGE_ERROR',
        message: redactSecret((err as Error).message ?? '图片发送异常', botToken)
      };
    }
  }
}
