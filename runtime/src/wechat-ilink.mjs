import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isForbiddenConnectorHost, redactConnectorSecrets } from './connector-store.mjs';
import { isPrivateNetworkAddress } from './runtime-safety-monitor.mjs';
import { DEFAULT_WECHAT_ILINK_BASE_URL } from './wechat-store.mjs';

export const DEFAULT_WECHAT_CDN_BASE_URL = 'https://novac2c.cdn.weixin.qq.com';
export const MAX_WECHAT_IMAGE_BYTES = 20 * 1024 * 1024;
export const WECHAT_ILINK_CHANNEL_VERSION = '2.0.1';
export const WECHAT_ILINK_CLIENT_VERSION = '1';
export const DEFAULT_QR_TIMEOUT_MS = 38_000;
export const DEFAULT_POLL_TIMEOUT_MS = 42_000;
export const DEFAULT_SEND_TIMEOUT_MS = 20_000;
export const DEFAULT_UPLOAD_TIMEOUT_MS = 45_000;
export const MAX_RESPONSE_BYTES = 512 * 1024;
export const MAX_WECHAT_REPLY_CHUNK_CHARS = 1800;
export const MAX_WECHAT_REPLY_CHUNKS = 6;
const WECHAT_TRUNCATION_NOTICE = '…（回复较长，完整内容请在 DDA 客户端会话中查看）';

export const WECHAT_TOKEN_EXPIRED_CODE = -14;

export function generateWechatUinHeader() {
  const randomUint32 = randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(randomUint32), 'utf8').toString('base64');
}

export function isWechatTokenExpiredPayload(payload) {
  if (!payload || typeof payload !== 'object') return false;
  return payload.ret === WECHAT_TOKEN_EXPIRED_CODE || payload.errcode === WECHAT_TOKEN_EXPIRED_CODE;
}

export function extractWechatInboundText(itemList = []) {
  if (!Array.isArray(itemList)) return '';
  const parts = [];
  for (const item of itemList) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 1 && typeof item.text_item?.text === 'string') {
      const text = item.text_item.text.trim();
      if (text) parts.push(text);
    } else if (typeof item.voice_item?.text === 'string') {
      const voice = item.voice_item.text.trim();
      if (voice) parts.push(voice);
    }
  }
  return parts.join('\n').trim();
}

function findPreferredSplitIndex(text, maxChars) {
  const windowText = text.slice(0, maxChars);
  const minPos = Math.floor(maxChars * 0.4);
  const doubleNl = windowText.lastIndexOf('\n\n');
  if (doubleNl >= minPos) return doubleNl + 2;
  const singleNl = windowText.lastIndexOf('\n');
  if (singleNl >= minPos) return singleNl + 1;
  const puncts = ['。', '！', '？', '；', '. ', '! ', '? ', '; '];
  let best = -1;
  for (const p of puncts) {
    const idx = windowText.lastIndexOf(p);
    const end = idx >= 0 ? idx + p.length : -1;
    if (end > best && end >= minPos) best = end;
  }
  return best >= minPos ? best : maxChars;
}

export function splitWechatReplyChunks(
  rawText,
  maxChunkChars = MAX_WECHAT_REPLY_CHUNK_CHARS,
  maxChunks = MAX_WECHAT_REPLY_CHUNKS
) {
  const normalized = String(rawText ?? '').replace(/\r\n/gu, '\n').trim();
  if (!normalized) return [];
  const limitChars = maxChunkChars >= 40 ? Math.floor(maxChunkChars) : MAX_WECHAT_REPLY_CHUNK_CHARS;
  const limitChunks = maxChunks >= 1 ? Math.floor(maxChunks) : MAX_WECHAT_REPLY_CHUNKS;
  const chunks = [];
  let remaining = normalized;
  while (remaining.length > 0) {
    if (remaining.length <= limitChars) {
      chunks.push(remaining);
      break;
    }
    if (chunks.length >= limitChunks - 1) {
      const bodyMax = Math.max(10, limitChars - WECHAT_TRUNCATION_NOTICE.length - 1);
      const cutAt = findPreferredSplitIndex(remaining, bodyMax);
      chunks.push(`${remaining.slice(0, cutAt).trim()}\n${WECHAT_TRUNCATION_NOTICE}`);
      break;
    }
    const splitAt = findPreferredSplitIndex(remaining, limitChars);
    const piece = remaining.slice(0, splitAt).trim();
    if (piece) chunks.push(piece);
    remaining = remaining.slice(splitAt).trim();
  }
  return chunks;
}

async function readBoundedText(response) {
  if (!response?.body || typeof response.body.getReader !== 'function') {
    const text = typeof response?.text === 'function' ? await response.text() : '';
    return text.slice(0, MAX_RESPONSE_BYTES);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      if (total + buf.length > MAX_RESPONSE_BYTES) {
        chunks.push(buf.subarray(0, Math.max(0, MAX_RESPONSE_BYTES - total)));
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(buf);
      total += buf.length;
    }
  } finally {
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function assertSafeTarget(parsed, { fetchImpl, lookupImpl, allowPrivateHostsForTest }) {
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('WECHAT_ILINK_URL_INVALID');
  }
  if (allowPrivateHostsForTest) return;
  const host = String(parsed.hostname ?? '').toLowerCase().replace(/^\[|\]$/gu, '');
  if (isForbiddenConnectorHost(host) || isPrivateNetworkAddress(host)) {
    throw new Error(`WECHAT_URL_FORBIDDEN:${host}`);
  }
  const effectiveLookup = typeof lookupImpl === 'function'
    ? lookupImpl
    : (fetchImpl === globalThis.fetch ? lookup : undefined);
  if (effectiveLookup) {
    const records = await effectiveLookup(host, { all: true }).catch(() => null);
    const addresses = (Array.isArray(records) ? records : [records])
      .map((record) => (typeof record === 'string' ? record : record?.address))
      .filter((addr) => typeof addr === 'string' && addr);
    if (addresses.length === 0 || addresses.some((addr) => isPrivateNetworkAddress(addr))) {
      throw new Error(`WECHAT_URL_FORBIDDEN:${host}`);
    }
  }
}

async function ilinkRequest({
  baseUrl = DEFAULT_WECHAT_ILINK_BASE_URL,
  path,
  method = 'POST',
  botToken,
  body,
  timeoutMs = DEFAULT_SEND_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  lookupImpl,
  allowPrivateHostsForTest = false,
  signal
}) {
  const cleanBase = String(baseUrl || DEFAULT_WECHAT_ILINK_BASE_URL).replace(/\/+$/u, '');
  const parsed = new URL(`${cleanBase}${path}`);
  await assertSafeTarget(parsed, { fetchImpl, lookupImpl, allowPrivateHostsForTest });

  const secretValues = botToken ? [botToken] : [];
  const headers = {
    'iLink-App-ClientVersion': WECHAT_ILINK_CLIENT_VERSION,
    Accept: 'application/json'
  };
  if (botToken) {
    headers.AuthorizationType = 'ilink_bot_token';
    headers.Authorization = `Bearer ${botToken}`;
    headers['X-WECHAT-UIN'] = generateWechatUinHeader();
  }
  let serializedBody;
  if (method !== 'GET' && body !== undefined) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    serializedBody = JSON.stringify(body);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('WECHAT_ILINK_TIMEOUT')), timeoutMs);
  const onParentAbort = () => controller.abort(signal?.reason ?? new Error('WECHAT_ILINK_ABORTED'));
  signal?.addEventListener?.('abort', onParentAbort, { once: true });

  try {
    const response = await fetchImpl(parsed.toString(), {
      method,
      headers,
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
      redirect: 'error',
      signal: controller.signal
    });
    const text = redactConnectorSecrets(await readBoundedText(response), secretValues);
    if (!response.ok) {
      throw new Error(`WECHAT_ILINK_HTTP_${response.status}:${text.slice(0, 240)}`);
    }
    let data = {};
    if (text.trim()) {
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error('WECHAT_ILINK_INVALID_JSON');
      }
    }
    return data;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (error?.name === 'AbortError' || msg.includes('WECHAT_ILINK_TIMEOUT')) {
      const timeoutErr = new Error('WECHAT_ILINK_TIMEOUT');
      timeoutErr.code = 'WECHAT_ILINK_TIMEOUT';
      throw timeoutErr;
    }
    throw new Error(redactConnectorSecrets(msg, secretValues));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onParentAbort);
  }
}

export async function fetchWechatBotQrCode({
  baseUrl = DEFAULT_WECHAT_ILINK_BASE_URL,
  fetchImpl,
  lookupImpl,
  allowPrivateHostsForTest = false,
  timeoutMs = DEFAULT_SEND_TIMEOUT_MS,
  signal
} = {}) {
  const data = await ilinkRequest({
    baseUrl,
    path: '/ilink/bot/get_bot_qrcode?bot_type=3',
    method: 'GET',
    fetchImpl,
    lookupImpl,
    allowPrivateHostsForTest,
    timeoutMs,
    signal
  });
  const qrcode = typeof data.qrcode === 'string' ? data.qrcode.trim() : '';
  const qrcodeImgContent = typeof data.qrcode_img_content === 'string' ? data.qrcode_img_content.trim() : '';
  if (!qrcode || !qrcodeImgContent) {
    throw new Error(`WECHAT_QR_FETCH_FAILED:${String(data.errmsg ?? data.ret ?? 'MISSING_QRCODE')}`);
  }
  return {
    qrcode,
    qrcodeImgContent
  };
}

export async function pollWechatBotQrStatus({
  baseUrl = DEFAULT_WECHAT_ILINK_BASE_URL,
  qrcode,
  fetchImpl,
  lookupImpl,
  allowPrivateHostsForTest = false,
  timeoutMs = DEFAULT_QR_TIMEOUT_MS,
  signal
} = {}) {
  const cleanCode = String(qrcode ?? '').trim();
  if (!cleanCode) throw new Error('WECHAT_QRCODE_REQUIRED');
  try {
    const data = await ilinkRequest({
      baseUrl,
      path: `/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(cleanCode)}`,
      method: 'GET',
      fetchImpl,
      lookupImpl,
      allowPrivateHostsForTest,
      timeoutMs,
      signal
    });
    const status = typeof data.status === 'string' ? data.status.trim() : 'wait';
    return {
      status,
      ...(typeof data.bot_token === 'string' && data.bot_token.trim() ? { botToken: data.bot_token.trim() } : {}),
      ...(typeof data.ilink_bot_id === 'string' && data.ilink_bot_id.trim() ? { botId: data.ilink_bot_id.trim() } : {}),
      ...(typeof data.ilink_user_id === 'string' && data.ilink_user_id.trim() ? { ownerUserId: data.ilink_user_id.trim() } : {}),
      ...(typeof data.baseurl === 'string' && data.baseurl.trim() ? { baseUrl: data.baseurl.trim().replace(/\/+$/u, '') } : {})
    };
  } catch (error) {
    if (error?.code === 'WECHAT_ILINK_TIMEOUT') {
      return { status: 'wait' };
    }
    throw error;
  }
}

export async function fetchWechatUpdates({
  baseUrl = DEFAULT_WECHAT_ILINK_BASE_URL,
  botToken,
  getUpdatesBuf = '',
  fetchImpl,
  lookupImpl,
  allowPrivateHostsForTest = false,
  timeoutMs = DEFAULT_POLL_TIMEOUT_MS,
  signal
} = {}) {
  if (!botToken) throw new Error('WECHAT_BOT_TOKEN_REQUIRED');
  try {
    const data = await ilinkRequest({
      baseUrl,
      path: '/ilink/bot/getupdates',
      method: 'POST',
      botToken,
      body: {
        get_updates_buf: String(getUpdatesBuf ?? ''),
        base_info: {
          channel_version: WECHAT_ILINK_CHANNEL_VERSION
        }
      },
      fetchImpl,
      lookupImpl,
      allowPrivateHostsForTest,
      timeoutMs,
      signal
    });
    if (isWechatTokenExpiredPayload(data)) {
      return {
        ok: false,
        tokenExpired: true,
        errcode: data.errcode ?? data.ret,
        getUpdatesBuf: String(getUpdatesBuf ?? ''),
        msgs: []
      };
    }
    if ((typeof data.ret === 'number' && data.ret !== 0) || (typeof data.errcode === 'number' && data.errcode !== 0)) {
      return {
        ok: false,
        tokenExpired: false,
        errcode: data.errcode ?? data.ret,
        errmsg: String(data.errmsg ?? ''),
        getUpdatesBuf: typeof data.get_updates_buf === 'string' ? data.get_updates_buf : String(getUpdatesBuf ?? ''),
        msgs: []
      };
    }
    return {
      ok: true,
      tokenExpired: false,
      getUpdatesBuf: typeof data.get_updates_buf === 'string' ? data.get_updates_buf : String(getUpdatesBuf ?? ''),
      msgs: Array.isArray(data.msgs) ? data.msgs : []
    };
  } catch (error) {
    if (error?.code === 'WECHAT_ILINK_TIMEOUT') {
      return {
        ok: true,
        tokenExpired: false,
        timedOut: true,
        getUpdatesBuf: String(getUpdatesBuf ?? ''),
        msgs: []
      };
    }
    throw error;
  }
}

export async function fetchWechatTypingTicket({
  baseUrl = DEFAULT_WECHAT_ILINK_BASE_URL,
  botToken,
  userId,
  fetchImpl,
  lookupImpl,
  allowPrivateHostsForTest = false,
  timeoutMs = 10_000
} = {}) {
  if (!botToken || !userId) return '';
  try {
    const data = await ilinkRequest({
      baseUrl,
      path: '/ilink/bot/getconfig',
      method: 'POST',
      botToken,
      body: {
        ilink_user_id: String(userId),
        base_info: {
          channel_version: WECHAT_ILINK_CHANNEL_VERSION
        }
      },
      fetchImpl,
      lookupImpl,
      allowPrivateHostsForTest,
      timeoutMs
    });
    return typeof data.typing_ticket === 'string' ? data.typing_ticket.trim() : '';
  } catch {
    return '';
  }
}

export async function sendWechatTyping({
  baseUrl = DEFAULT_WECHAT_ILINK_BASE_URL,
  botToken,
  userId,
  typingTicket,
  typing = true,
  fetchImpl,
  lookupImpl,
  allowPrivateHostsForTest = false,
  timeoutMs = 8_000
} = {}) {
  if (!botToken || !userId || !typingTicket) return false;
  try {
    await ilinkRequest({
      baseUrl,
      path: '/ilink/bot/sendtyping',
      method: 'POST',
      botToken,
      body: {
        ilink_user_id: String(userId),
        to_user_id: String(userId),
        typing_ticket: String(typingTicket),
        command: typing ? 1 : 2,
        base_info: {
          channel_version: WECHAT_ILINK_CHANNEL_VERSION
        }
      },
      fetchImpl,
      lookupImpl,
      allowPrivateHostsForTest,
      timeoutMs
    });
    return true;
  } catch {
    return false;
  }
}

export function detectWechatRasterImageFormat(bytes) {
  if (!bytes || bytes.length < 2) return '';
  if (
    bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (
    bytes.length >= 6
    && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) return 'gif';
  if (
    bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return 'webp';
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'bmp';
  return '';
}

export function encryptWechatMediaAes128Ecb(plainBytes, keyBuffer) {
  const key = Buffer.isBuffer(keyBuffer) ? keyBuffer : Buffer.from(keyBuffer);
  if (key.length !== 16) throw new Error('WECHAT_AES_KEY_INVALID');
  const cipher = createCipheriv('aes-128-ecb', key, null);
  cipher.setAutoPadding(true);
  return Buffer.concat([cipher.update(Buffer.from(plainBytes)), cipher.final()]);
}

export function decryptWechatMediaAes128Ecb(cipherBytes, keyBuffer) {
  const key = Buffer.isBuffer(keyBuffer) ? keyBuffer : Buffer.from(keyBuffer);
  if (key.length !== 16) throw new Error('WECHAT_AES_KEY_INVALID');
  const decipher = createDecipheriv('aes-128-ecb', key, null);
  decipher.setAutoPadding(true);
  return Buffer.concat([decipher.update(Buffer.from(cipherBytes)), decipher.final()]);
}

export async function sendWechatText({
  baseUrl = DEFAULT_WECHAT_ILINK_BASE_URL,
  botToken,
  toUserId,
  contextToken,
  text,
  secretValues = [],
  fetchImpl,
  lookupImpl,
  allowPrivateHostsForTest = false,
  timeoutMs = DEFAULT_SEND_TIMEOUT_MS
} = {}) {
  if (!botToken) throw new Error('WECHAT_BOT_TOKEN_REQUIRED');
  if (!toUserId) throw new Error('WECHAT_TO_USER_ID_REQUIRED');
  if (!contextToken) throw new Error('WECHAT_CONTEXT_TOKEN_REQUIRED');

  const safeText = redactConnectorSecrets(String(text ?? ''), [botToken, ...secretValues]);
  const chunks = splitWechatReplyChunks(safeText);
  if (chunks.length === 0) return { ok: true, sentChunks: 0, tokenExpired: false };

  let sentChunks = 0;
  for (const chunk of chunks) {
    const data = await ilinkRequest({
      baseUrl,
      path: '/ilink/bot/sendmessage',
      method: 'POST',
      botToken,
      body: {
        base_info: {
          channel_version: WECHAT_ILINK_CHANNEL_VERSION
        },
        msg: {
          from_user_id: '',
          to_user_id: String(toUserId),
          client_id: `dda-${randomUUID()}`,
          message_type: 2,
          message_state: 2,
          context_token: String(contextToken),
          item_list: [
            {
              type: 1,
              text_item: {
                text: chunk
              }
            }
          ]
        }
      },
      fetchImpl,
      lookupImpl,
      allowPrivateHostsForTest,
      timeoutMs
    });
    if (isWechatTokenExpiredPayload(data)) {
      return { ok: false, sentChunks, tokenExpired: true, errcode: data.errcode ?? data.ret };
    }
    if ((typeof data.ret === 'number' && data.ret !== 0) || (typeof data.errcode === 'number' && data.errcode !== 0)) {
      throw new Error(`WECHAT_SEND_FAILED:${data.errcode ?? data.ret}:${String(data.errmsg ?? '')}`);
    }
    sentChunks += 1;
  }
  return { ok: true, sentChunks, tokenExpired: false };
}

export async function sendWechatImage({
  baseUrl = DEFAULT_WECHAT_ILINK_BASE_URL,
  cdnBaseUrl = DEFAULT_WECHAT_CDN_BASE_URL,
  botToken,
  toUserId,
  contextToken,
  imageBytes,
  caption = '',
  secretValues = [],
  fetchImpl = globalThis.fetch,
  lookupImpl,
  allowPrivateHostsForTest = false,
  timeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS,
  signal
} = {}) {
  if (!botToken) throw new Error('WECHAT_BOT_TOKEN_REQUIRED');
  if (!toUserId) throw new Error('WECHAT_TO_USER_ID_REQUIRED');
  if (!contextToken) throw new Error('WECHAT_CONTEXT_TOKEN_REQUIRED');

  const rawBuf = Buffer.isBuffer(imageBytes) ? imageBytes : Buffer.from(imageBytes ?? []);
  if (rawBuf.length === 0) throw new Error('WECHAT_IMAGE_EMPTY');
  if (rawBuf.length > MAX_WECHAT_IMAGE_BYTES) throw new Error('WECHAT_IMAGE_TOO_LARGE');
  const format = detectWechatRasterImageFormat(rawBuf);
  if (!format) throw new Error('WECHAT_IMAGE_FORMAT_UNSUPPORTED');

  const secrets = [botToken, ...secretValues];
  const filekey = randomBytes(16).toString('hex');
  const aesKeyRaw = randomBytes(16);
  const aesKeyHex = aesKeyRaw.toString('hex');
  const rawMd5 = createHash('md5').update(rawBuf).digest('hex');
  const encryptedBuf = encryptWechatMediaAes128Ecb(rawBuf, aesKeyRaw);

  // 1. Pre-sign CDN upload URL via /ilink/bot/getuploadurl.
  const uploadMeta = await ilinkRequest({
    baseUrl,
    path: '/ilink/bot/getuploadurl',
    method: 'POST',
    botToken,
    body: {
      filekey,
      media_type: 1,
      to_user_id: String(toUserId),
      rawsize: rawBuf.length,
      rawfilemd5: rawMd5,
      filesize: encryptedBuf.length,
      no_need_thumb: true,
      aeskey: aesKeyHex,
      base_info: {
        channel_version: WECHAT_ILINK_CHANNEL_VERSION
      }
    },
    fetchImpl,
    lookupImpl,
    allowPrivateHostsForTest,
    timeoutMs,
    signal
  });
  if (isWechatTokenExpiredPayload(uploadMeta)) {
    return { ok: false, sentImages: 0, sentChunks: 0, tokenExpired: true, errcode: uploadMeta.errcode ?? uploadMeta.ret };
  }
  if ((typeof uploadMeta.ret === 'number' && uploadMeta.ret !== 0) || (typeof uploadMeta.errcode === 'number' && uploadMeta.errcode !== 0)) {
    throw new Error(`WECHAT_UPLOAD_URL_FAILED:${uploadMeta.errcode ?? uploadMeta.ret}:${String(uploadMeta.errmsg ?? '')}`);
  }

  const uploadFullUrl = typeof uploadMeta.upload_full_url === 'string' ? uploadMeta.upload_full_url.trim() : '';
  const uploadParam = typeof uploadMeta.upload_param === 'string' ? uploadMeta.upload_param.trim() : '';
  let cdnUrl;
  if (uploadFullUrl) {
    cdnUrl = new URL(uploadFullUrl);
  } else if (uploadParam) {
    const cleanCdnBase = String(cdnBaseUrl || DEFAULT_WECHAT_CDN_BASE_URL).replace(/\/+$/u, '');
    cdnUrl = new URL(`${cleanCdnBase}/c2c/upload?encrypted_query_param=${encodeURIComponent(uploadParam)}&filekey=${encodeURIComponent(filekey)}`);
  } else {
    throw new Error('WECHAT_UPLOAD_URL_MISSING');
  }
  await assertSafeTarget(cdnUrl, { fetchImpl, lookupImpl, allowPrivateHostsForTest });

  // 2. Upload AES-128-ECB ciphertext to WeChat CDN.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('WECHAT_ILINK_TIMEOUT')), timeoutMs);
  const onParentAbort = () => controller.abort(signal?.reason ?? new Error('WECHAT_ILINK_ABORTED'));
  signal?.addEventListener?.('abort', onParentAbort, { once: true });

  let encryptedQueryParam = '';
  try {
    const cdnResp = await fetchImpl(cdnUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(encryptedBuf.length)
      },
      body: encryptedBuf,
      redirect: 'error',
      signal: controller.signal
    });
    if (!cdnResp.ok) {
      const errBody = redactConnectorSecrets(await readBoundedText(cdnResp), secrets);
      throw new Error(`WECHAT_CDN_UPLOAD_HTTP_${cdnResp.status}:${errBody.slice(0, 200)}`);
    }
    encryptedQueryParam = String(
      cdnResp.headers?.get?.('x-encrypted-param')
      ?? cdnResp.headers?.get?.('X-Encrypted-Param')
      ?? ''
    ).trim();
    if (!encryptedQueryParam) {
      throw new Error('WECHAT_CDN_ENCRYPTED_PARAM_MISSING');
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (error?.name === 'AbortError' || msg.includes('WECHAT_ILINK_TIMEOUT')) {
      const timeoutErr = new Error('WECHAT_CDN_UPLOAD_TIMEOUT');
      timeoutErr.code = 'WECHAT_ILINK_TIMEOUT';
      throw timeoutErr;
    }
    throw new Error(redactConnectorSecrets(msg, secrets));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onParentAbort);
  }

  // 3. Dispatch image_item (type: 2) message. iLink expects base64 of the 32-char ASCII hex AES key.
  const aesKeyBase64 = Buffer.from(aesKeyHex, 'utf8').toString('base64');
  const sendData = await ilinkRequest({
    baseUrl,
    path: '/ilink/bot/sendmessage',
    method: 'POST',
    botToken,
    body: {
      base_info: {
        channel_version: WECHAT_ILINK_CHANNEL_VERSION
      },
      msg: {
        from_user_id: '',
        to_user_id: String(toUserId),
        client_id: `dda-${randomUUID()}`,
        message_type: 2,
        message_state: 2,
        context_token: String(contextToken),
        item_list: [
          {
            type: 2,
            image_item: {
              media: {
                encrypt_query_param: encryptedQueryParam,
                aes_key: aesKeyBase64,
                encrypt_type: 1
              },
              mid_size: encryptedBuf.length
            }
          }
        ]
      }
    },
    fetchImpl,
    lookupImpl,
    allowPrivateHostsForTest,
    timeoutMs: DEFAULT_SEND_TIMEOUT_MS,
    signal
  });
  if (isWechatTokenExpiredPayload(sendData)) {
    return { ok: false, sentImages: 0, sentChunks: 0, tokenExpired: true, errcode: sendData.errcode ?? sendData.ret };
  }
  if ((typeof sendData.ret === 'number' && sendData.ret !== 0) || (typeof sendData.errcode === 'number' && sendData.errcode !== 0)) {
    throw new Error(`WECHAT_SEND_FAILED:${sendData.errcode ?? sendData.ret}:${String(sendData.errmsg ?? '')}`);
  }

  let sentChunks = 0;
  const cleanCaption = String(caption ?? '').trim();
  if (cleanCaption) {
    const captionRes = await sendWechatText({
      baseUrl,
      botToken,
      toUserId,
      contextToken,
      text: cleanCaption,
      secretValues,
      fetchImpl,
      lookupImpl,
      allowPrivateHostsForTest,
      timeoutMs: DEFAULT_SEND_TIMEOUT_MS
    });
    if (captionRes.tokenExpired) {
      return { ok: false, format, rawSize: rawBuf.length, midSize: encryptedBuf.length, sentImages: 1, sentChunks: captionRes.sentChunks, tokenExpired: true, errcode: captionRes.errcode };
    }
    sentChunks = captionRes.sentChunks;
  }

  return {
    ok: true,
    format,
    rawSize: rawBuf.length,
    midSize: encryptedBuf.length,
    sentImages: 1,
    sentChunks,
    tokenExpired: false
  };
}
