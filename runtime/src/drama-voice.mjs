// Multi-role offline & optional governed online neural voice synthesis,
// technical pronunciation normalization, WAV/MP3 silence trimming, and
// lip-sync envelope extraction for dda's short-drama engine.
// Defaults to local offline Windows WinRT OneCore / Natural SpeechSynthesizer;
// optionally supports OpenAI-compatible Cloud TTS and Microsoft Edge Neural TTS
// when explicitly configured or network-authorized, with automatic offline fallback.

import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { promisify } from 'node:util';
import { resolveWindowsSystemProxyEnv } from './platform/windows-proxy.mjs';

const execFileAsync = promisify(execFile);

const EDGE_TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_CHROMIUM_FULL_VERSION = '143.0.3650.75';
const EDGE_CHROMIUM_MAJOR = '143';
const EDGE_SEC_MS_GEC_VERSION = `2-${EDGE_CHROMIUM_FULL_VERSION}`;
const EDGE_ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold';
const EDGE_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${EDGE_CHROMIUM_MAJOR}.0.0.0`;
const EDGE_HOST = 'speech.platform.bing.com';
const EDGE_BASE_PATH = '/consumer/speech/synthesize/readaloud/edge/v1';

let edgeClockSkewMs = 0;

export function resetEdgeClockSkewForTest() {
  edgeClockSkewMs = 0;
}

export const VOICE_PRESETS = Object.freeze({
  'male-lead': Object.freeze({
    id: 'male-lead',
    label: '沉稳男主',
    gender: 'male',
    lang: 'zh-CN',
    preferredVoices: ['Yunxi', 'Kangkang', 'Yunjian', 'David', 'Huihui'],
    edgeVoice: 'zh-CN-YunxiNeural',
    openaiVoice: 'onyx',
    rate: 1.08,
    pitch: '-2%',
    eq: 'warm'
  }),
  'male-deep': Object.freeze({
    id: 'male-deep',
    label: '低沉男声',
    gender: 'male',
    lang: 'zh-CN',
    preferredVoices: ['Yunjian', 'Kangkang', 'David', 'Huihui'],
    edgeVoice: 'zh-CN-YunjianNeural',
    openaiVoice: 'echo',
    rate: 0.99,
    pitch: '-8%',
    eq: 'deep'
  }),
  'male-urgent': Object.freeze({
    id: 'male-urgent',
    label: '急促男声',
    gender: 'male',
    lang: 'zh-CN',
    preferredVoices: ['Yunyang', 'Yunxi', 'Kangkang', 'Huihui'],
    edgeVoice: 'zh-CN-YunyangNeural',
    openaiVoice: 'fable',
    rate: 1.15,
    pitch: '+3%',
    eq: 'crisp'
  }),
  'male-young': Object.freeze({
    id: 'male-young',
    label: '少年清朗男声',
    gender: 'male',
    lang: 'zh-CN',
    preferredVoices: ['Yunze', 'Yunxi', 'Kangkang', 'Huihui'],
    edgeVoice: 'zh-CN-YunzeNeural',
    openaiVoice: 'fable',
    rate: 1.10,
    pitch: '+2%',
    eq: 'bright'
  }),
  'female-lead': Object.freeze({
    id: 'female-lead',
    label: '灵动女主',
    gender: 'female',
    lang: 'zh-CN',
    preferredVoices: ['Xiaoxiao', 'Yaoyao', 'Huihui', 'Zira'],
    edgeVoice: 'zh-CN-XiaoxiaoNeural',
    openaiVoice: 'nova',
    rate: 1.07,
    pitch: '+3%',
    eq: 'bright'
  }),
  'female-warm': Object.freeze({
    id: 'female-warm',
    label: '知性女声',
    gender: 'female',
    lang: 'zh-CN',
    preferredVoices: ['Xiaoyi', 'Huihui', 'Xiaoxiao', 'Yaoyao', 'Zira'],
    edgeVoice: 'zh-CN-XiaoyiNeural',
    openaiVoice: 'shimmer',
    rate: 1.03,
    pitch: '-2%',
    eq: 'warm'
  }),
  'female-sharp': Object.freeze({
    id: 'female-sharp',
    label: '干练女声',
    gender: 'female',
    lang: 'zh-CN',
    preferredVoices: ['Xiaohan', 'Xiaoxiao', 'Huihui', 'Yaoyao', 'Zira'],
    edgeVoice: 'zh-CN-XiaohanNeural',
    openaiVoice: 'coral',
    rate: 1.13,
    pitch: '+5%',
    eq: 'crisp'
  }),
  'female-sweet': Object.freeze({
    id: 'female-sweet',
    label: '清亮甜美女声',
    gender: 'female',
    lang: 'zh-CN',
    preferredVoices: ['Xiaochen', 'Xiaoxiao', 'Yaoyao', 'Huihui'],
    edgeVoice: 'zh-CN-XiaochenNeural',
    openaiVoice: 'nova',
    rate: 1.09,
    pitch: '+4%',
    eq: 'bright'
  }),
  ai: Object.freeze({
    id: 'ai',
    label: 'AI 智能体',
    gender: 'ai',
    lang: 'zh-CN',
    preferredVoices: ['Yunxia', 'Xiaoxiao', 'Huihui', 'Yaoyao', 'Kangkang'],
    edgeVoice: 'zh-CN-YunxiaNeural',
    openaiVoice: 'alloy',
    rate: 1.05,
    pitch: '+1%',
    eq: 'ai'
  }),
  narrator: Object.freeze({
    id: 'narrator',
    label: '电影旁白',
    gender: 'male',
    lang: 'zh-CN',
    preferredVoices: ['Yunjian', 'Yunxi', 'Kangkang', 'Huihui', 'Yaoyao'],
    edgeVoice: 'zh-CN-YunjianNeural',
    openaiVoice: 'onyx',
    rate: 0.97,
    pitch: '-6%',
    eq: 'cinema'
  }),
  'en-female': Object.freeze({
    id: 'en-female',
    label: 'English Female',
    gender: 'female',
    lang: 'en-US',
    preferredVoices: ['Jenny', 'Aria', 'Zira', 'Yaoyao', 'Huihui'],
    edgeVoice: 'en-US-JennyNeural',
    openaiVoice: 'nova',
    rate: 1.02,
    pitch: '0%',
    eq: 'bright'
  }),
  'en-male': Object.freeze({
    id: 'en-male',
    label: 'English Male',
    gender: 'male',
    lang: 'en-US',
    preferredVoices: ['Guy', 'David', 'Mark', 'Kangkang'],
    edgeVoice: 'en-US-GuyNeural',
    openaiVoice: 'echo',
    rate: 1.0,
    pitch: '-4%',
    eq: 'warm'
  })
});

export const VOICE_PRESET_IDS = Object.freeze(Object.keys(VOICE_PRESETS));

const EMOTION_PROSODY = Object.freeze({
  neutral: { rateDelta: 0, pitchDelta: 0 },
  anxious: { rateDelta: 0.08, pitchDelta: 3 },
  angry: { rateDelta: 0.07, pitchDelta: 5 },
  shocked: { rateDelta: 0.05, pitchDelta: 7 },
  thinking: { rateDelta: -0.05, pitchDelta: -2 },
  smirk: { rateDelta: -0.02, pitchDelta: 2 },
  relieved: { rateDelta: -0.05, pitchDelta: -1 },
  determined: { rateDelta: 0.02, pitchDelta: -3 },
  proud: { rateDelta: 0.01, pitchDelta: 2 }
});

const EXT_SPOKEN_ZH = Object.freeze({
  yml: '点 Y M L',
  yaml: '点 YAML',
  json: '点 JSON',
  mjs: '点 M J S',
  cjs: '点 C J S',
  js: '点 J S',
  ts: '点 T S',
  tsx: '点 T S X',
  py: '点 P Y',
  rs: '点 R S',
  go: '点 go',
  md: '点 M D',
  mp4: '点 M P 4',
  webm: '点 WebM',
  html: '点 H T M L',
  srt: '点 S R T',
  toml: '点 TOML',
  env: '点 env',
  lock: '点 lock'
});

const TECH_ACRONYMS_ZH_RE = /\b(CI|CD|CLI|API|UI|UX|SQL|SSH|TLS|SSL|JWT|MCP|SDK|GPU|CPU|FPS|HTML|CSS|SVG|PPT|OCR|VLM|LLM|RAG|KPI|PR|ID|IP|URL|HTTP|HTTPS)\b/gu;

const VOICE_PRESET_ALIASES = Object.freeze({
  'female-calm': 'female-warm',
  'female-gentle': 'female-warm',
  'male-calm': 'male-deep',
  'male-mature': 'male-deep',
  'female-energetic': 'female-sharp',
  'male-energetic': 'male-urgent'
});

export function resolveVoicePreset(voiceHint, { gender, type, role } = {}) {
  const rawKey = String(voiceHint ?? '').trim().toLowerCase();
  const key = VOICE_PRESET_ALIASES[rawKey] || rawKey;
  if (key && VOICE_PRESETS[key]) return VOICE_PRESETS[key];
  const isExplicitHuman = type === 'human' && (gender === 'male' || gender === 'female');
  if (!isExplicitHuman && (type === 'ai' || gender === 'ai' || /agent|ai|system|bot|智能体|系统/iu.test(String(role ?? '')))) {
    return VOICE_PRESETS.ai;
  }
  if (gender === 'female') return VOICE_PRESETS['female-lead'];
  if (gender === 'male') return VOICE_PRESETS['male-lead'];
  return VOICE_PRESETS.narrator;
}

/**
 * Normalize technical tokens ONLY for spoken TTS input (never mutating on-screen
 * subtitles or .srt). Fixes common Chinese/English TTS mispronunciations such as
 * "dda" -> "D D A", "SHA-256" -> "S H A 256", "build.yml" -> "build 点 Y M L",
 * CamelCase identifiers ("PolicyLease" -> "Policy Lease"), and tech acronyms.
 */
export function normalizeSpokenTextForTts(text, lang = 'zh-CN') {
  const isEn = /^en(?:-|$)/iu.test(String(lang || 'zh-CN'));
  let spoken = String(text ?? '')
    .replace(/\*\*([^*]+)\*\*/gu, '$1')
    .replace(/`([^`]+)`/gu, '$1')
    .trim();
  if (!spoken) return '';

  // 1. Brand / product / hash acronyms that Chinese TTS otherwise collapses ("dda" -> "的", "SHA" -> "ʃæ")
  spoken = spoken.replace(/\bdda\b/giu, 'D D A');
  spoken = spoken.replace(/\bSHA-?(\d+)\b/giu, 'S H A $1');

  // 2. Filenames with common technical extensions (e.g. build.yml, config.json)
  spoken = spoken.replace(
    /\b([A-Za-z0-9_-]+)\.(yml|yaml|json|mjs|cjs|js|ts|tsx|py|rs|go|md|mp4|webm|html|srt|toml|env|lock)\b/giu,
    (_, stem, ext) => {
      const lower = String(ext).toLowerCase();
      if (isEn) return `${stem} dot ${lower.toUpperCase()}`;
      const extSpoken = EXT_SPOKEN_ZH[lower] || `点 ${lower.toUpperCase()}`;
      return `${stem} ${extSpoken}`;
    }
  );

  // 3. Standalone leading slash paths like "/repo" -> "repo"
  spoken = spoken.replace(/(^|[\s，。：；、“‘(（\u4e00-\u9fff])\/([a-zA-Z][a-zA-Z0-9._-]*)/gu, '$1$2');

  // 3b. Split ASCII SNAKE_CASE / SCREAMING_SNAKE_CASE identifiers (READ_ONLY -> READ ONLY, FAIL_CLOSED -> FAIL CLOSED)
  spoken = spoken.replace(/\b([A-Za-z0-9]+(?:_[A-Za-z0-9]+)+)\b/gu, (token) => token.replaceAll('_', ' '));

  // 4. Split ASCII CamelCase identifiers (ActionIntent -> Action Intent, PolicyLease -> Policy Lease)
  spoken = spoken.replace(/([a-z])([A-Z])/gu, '$1 $2');
  spoken = spoken.replace(/([A-Z]{2,})([A-Z][a-z])/gu, '$1 $2');

  // 5. Letter-space common uppercase acronyms in zh-CN context so TTS reads each letter clearly
  if (!isEn) {
    spoken = spoken.replace(TECH_ACRONYMS_ZH_RE, (acr) => acr.split('').join(' '));
    // Lowercase remaining 4+ letter ALL-CAPS English words (e.g. READ, ONLY, PASS, FAIL, CLOSED)
    // so legacy zh-CN TTS pronounces them as natural words instead of stalling/spelling letter-by-letter.
    spoken = spoken.replace(/\b([A-Z]{4,})\b/gu, (word) => word.toLowerCase());
  }

  return spoken.replace(/\s+/gu, ' ').trim();
}

export function estimateSpeechDurationSec(text, rate = 1.0) {
  const clean = String(text ?? '').trim();
  if (!clean) return 1.0;
  let units = 0;
  for (const ch of clean) {
    if (/[\u4e00-\u9fff\u3400-\u4dbf]/u.test(ch)) units += 1.0;
    else if (/[a-z0-9]/iu.test(ch)) units += 0.38;
    else if (/[，,、；;]/u.test(ch)) units += 0.55;
    else if (/[。！？.!?…—]/u.test(ch)) units += 0.85;
    else if (!/\s/u.test(ch)) units += 0.3;
  }
  const effectiveRate = Math.max(0.75, Math.min(1.4, Number(rate) || 1.0));
  const charsPerSec = 4.6 * effectiveRate;
  return Number(Math.max(1.15, Math.min(18, units / charsPerSec + 0.32)).toFixed(3));
}

function escapeXml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function computeLineProsody(preset, emotion = 'neutral') {
  const delta = EMOTION_PROSODY[emotion] ?? EMOTION_PROSODY.neutral;
  const baseRate = Number(preset?.rate ?? 1.05);
  const rate = Math.max(0.75, Math.min(1.38, baseRate + delta.rateDelta));
  const basePitch = Number.parseInt(String(preset?.pitch ?? '0%').replace('%', ''), 10) || 0;
  const pitch = Math.max(-16, Math.min(16, basePitch + delta.pitchDelta));
  const pitchStr = `${pitch >= 0 ? '+' : ''}${pitch}%`;
  const ratePct = Math.round((rate - 1) * 100);
  const ratePctStr = `${ratePct >= 0 ? '+' : ''}${ratePct}%`;
  return { rate, ratePctStr, pitch, pitchStr };
}

export function buildLineSsml(text, preset, emotion = 'neutral') {
  const { rate, pitchStr } = computeLineProsody(preset, emotion);
  const lang = preset?.lang || 'zh-CN';
  const spoken = normalizeSpokenTextForTts(text, lang);
  const escaped = escapeXml(spoken)
    .replace(/(……|…|——|—)/gu, '$1<break time="220ms"/>')
    .replace(/([，；])/gu, '$1<break time="120ms"/>');
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escapeXml(lang)}"><prosody rate="${rate.toFixed(2)}" pitch="${pitchStr}">${escaped}</prosody></speak>`;
}

const EDGE_EXPRESSIVE_VOICES = new Set([
  'zh-CN-XiaoxiaoNeural',
  'zh-CN-YunxiNeural',
  'zh-CN-YunjianNeural',
  'zh-CN-YunyangNeural',
  'zh-CN-YunzeNeural',
  'zh-CN-XiaoyiNeural',
  'zh-CN-XiaohanNeural',
  'zh-CN-XiaochenNeural',
  'zh-CN-YunxiaNeural'
]);

function resolveEdgeExpressiveStyle(voiceName, presetId, emotion = 'neutral') {
  if (!EDGE_EXPRESSIVE_VOICES.has(voiceName)) return null;
  const emo = String(emotion || 'neutral').trim().toLowerCase();
  if (emo === 'angry') return { style: 'angry', degree: '1.35' };
  if (emo === 'anxious') return { style: 'fearful', degree: '1.25' };
  if (emo === 'shocked') return { style: voiceName === 'zh-CN-YunxiaNeural' ? 'excited' : 'fearful', degree: '1.4' };
  if (emo === 'determined') return { style: 'serious', degree: '1.25' };
  if (emo === 'relieved') return { style: voiceName === 'zh-CN-XiaoxiaoNeural' ? 'gentle' : 'calm', degree: '1.2' };
  if (emo === 'proud') return { style: 'cheerful', degree: '1.25' };
  if (emo === 'smirk') {
    return (voiceName === 'zh-CN-XiaoxiaoNeural' || voiceName === 'zh-CN-XiaoyiNeural')
      ? { style: 'affectionate', degree: '1.15' }
      : { style: 'chat', degree: '1.15' };
  }
  if (presetId === 'narrator' && (voiceName === 'zh-CN-YunxiNeural' || voiceName === 'zh-CN-YunjianNeural')) {
    return { style: 'narration-relaxed', degree: '1.1' };
  }
  return null;
}

export function buildEdgeLineSsml(text, preset, emotion = 'neutral', { expressive = false } = {}) {
  const { ratePctStr, pitchStr } = computeLineProsody(preset, emotion);
  const lang = preset?.lang || 'zh-CN';
  const voiceName = preset?.edgeVoice || (lang.startsWith('en') ? 'en-US-JennyNeural' : 'zh-CN-XiaoxiaoNeural');
  const spoken = normalizeSpokenTextForTts(text, lang);
  const escaped = escapeXml(spoken);
  const styleInfo = expressive ? resolveEdgeExpressiveStyle(voiceName, preset?.id, emotion) : null;
  const inner = `<prosody pitch='${pitchStr}' rate='${ratePctStr}' volume='+0%'>${escaped}</prosody>`;
  if (styleInfo) {
    return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xmlns:mstts='https://www.w3.org/2001/mstts' xml:lang='${escapeXml(lang)}'><voice name='${escapeXml(voiceName)}'><mstts:express-as style='${styleInfo.style}' styledegree='${styleInfo.degree}'>${inner}</mstts:express-as></voice></speak>`;
  }
  return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${escapeXml(lang)}'><voice name='${escapeXml(voiceName)}'>${inner}</voice></speak>`;
}

/**
 * Parse a 16-bit PCM RIFF/WAVE buffer, trim leading/trailing silence,
 * compute exact duration and a 50ms RMS lip-sync envelope (0..100).
 */
export function analyzeAndTrimWav(buffer, {
  leadPadMs = 40,
  tailPadMs = 70,
  silenceThreshold = 0.012,
  maxInternalSilenceMs = 300,
  keepInternalSilenceMs = 160,
  bucketMs = 50
} = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('INVALID_WAV_BUFFER');
  }
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 16000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataLength = 0;

  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (chunkId === 'fmt ' && bodyStart + 16 <= buf.length) {
      audioFormat = buf.readUInt16LE(bodyStart);
      numChannels = buf.readUInt16LE(bodyStart + 2);
      sampleRate = buf.readUInt32LE(bodyStart + 4);
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataLength = Math.min(chunkSize, buf.length - bodyStart);
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataLength <= 0 || audioFormat !== 1 || bitsPerSample !== 16 || sampleRate <= 0) {
    return {
      wavBuffer: buf,
      durationSec: 1.5,
      sampleRate: sampleRate || 16000,
      envelope: [30, 60, 75, 55, 40, 20]
    };
  }

  const bytesPerFrame = numChannels * 2;
  const totalFrames = Math.floor(dataLength / bytesPerFrame);
  const absThreshold = Math.round(silenceThreshold * 32767);

  let firstSound = 0;
  let lastSound = totalFrames - 1;
  let foundSound = false;

  for (let i = 0; i < totalFrames; i += 1) {
    const sample = Math.abs(buf.readInt16LE(dataOffset + i * bytesPerFrame));
    if (sample >= absThreshold) {
      firstSound = i;
      foundSound = true;
      break;
    }
  }
  if (foundSound) {
    for (let i = totalFrames - 1; i >= firstSound; i -= 1) {
      const sample = Math.abs(buf.readInt16LE(dataOffset + i * bytesPerFrame));
      if (sample >= absThreshold) {
        lastSound = i;
        break;
      }
    }
  }

  const leadFrames = Math.round((leadPadMs / 1000) * sampleRate);
  const tailFrames = Math.round((tailPadMs / 1000) * sampleRate);
  const startFrame = foundSound ? Math.max(0, firstSound - leadFrames) : 0;
  const endFrame = foundSound ? Math.min(totalFrames, lastSound + 1 + tailFrames) : totalFrames;

  // Compact unnatural internal dead-air runs (> maxInternalSilenceMs) down to keepInternalSilenceMs
  const maxSilentFrames = Math.max(1, Math.round((maxInternalSilenceMs / 1000) * sampleRate));
  const keepSilentFrames = Math.max(1, Math.min(maxSilentFrames, Math.round((keepInternalSilenceMs / 1000) * sampleRate)));
  const keptRanges = [];
  if (foundSound && endFrame > startFrame) {
    let segStart = startFrame;
    let silentRunStart = -1;
    for (let i = startFrame; i < endFrame; i += 1) {
      const sample = Math.abs(buf.readInt16LE(dataOffset + i * bytesPerFrame));
      if (sample < absThreshold) {
        if (silentRunStart < 0) silentRunStart = i;
      } else {
        if (silentRunStart >= 0 && (i - silentRunStart) > maxSilentFrames) {
          const cutStart = silentRunStart + Math.floor(keepSilentFrames / 2);
          const cutEnd = i - Math.ceil(keepSilentFrames / 2);
          if (cutStart > segStart) keptRanges.push([segStart, cutStart]);
          segStart = cutEnd;
        }
        silentRunStart = -1;
      }
    }
    if (endFrame > segStart) keptRanges.push([segStart, endFrame]);
  } else if (endFrame > startFrame) {
    keptRanges.push([startFrame, endFrame]);
  }

  const trimmedFrames = Math.max(1, keptRanges.reduce((acc, [a, b]) => acc + (b - a), 0));
  const trimmedDataBytes = trimmedFrames * bytesPerFrame;

  const out = Buffer.allocUnsafe(44 + trimmedDataBytes);
  out.write('RIFF', 0, 4, 'ascii');
  out.writeUInt32LE(36 + trimmedDataBytes, 4);
  out.write('WAVE', 8, 4, 'ascii');
  out.write('fmt ', 12, 4, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(numChannels, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * bytesPerFrame, 28);
  out.writeUInt16LE(bytesPerFrame, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 4, 'ascii');
  out.writeUInt32LE(trimmedDataBytes, 40);
  let writeOff = 44;
  for (const [a, b] of keptRanges) {
    const srcStart = dataOffset + a * bytesPerFrame;
    const srcEnd = dataOffset + b * bytesPerFrame;
    buf.copy(out, writeOff, srcStart, srcEnd);
    writeOff += (srcEnd - srcStart);
  }

  // Compute 50ms RMS envelope normalized 0..100 for responsive lip-sync
  const framesPerBucket = Math.max(1, Math.round((bucketMs / 1000) * sampleRate));
  const rawRms = [];
  let maxRms = 1e-4;
  for (let f = 0; f < trimmedFrames; f += framesPerBucket) {
    const end = Math.min(trimmedFrames, f + framesPerBucket);
    let sumSq = 0;
    const count = end - f;
    for (let j = f; j < end; j += 1) {
      const val = out.readInt16LE(44 + j * bytesPerFrame) / 32768;
      sumSq += val * val;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, count));
    if (rms > maxRms) maxRms = rms;
    rawRms.push(rms);
  }
  const envelope = rawRms.map((v) => {
    const norm = Math.pow(Math.min(1, v / (maxRms * 0.85)), 0.72);
    return Math.round(norm * 100);
  });

  return {
    wavBuffer: out,
    durationSec: Number((trimmedFrames / sampleRate).toFixed(3)),
    sampleRate,
    envelope
  };
}

const MP3_BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MP3_BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const MP3_SAMPLE_RATES = {
  3: [44100, 48000, 32000, 0], // MPEG-1
  2: [22050, 24000, 16000, 0], // MPEG-2
  0: [11025, 12000, 8000, 0]   // MPEG-2.5
};

/**
 * Pure-JS MPEG-1 / MPEG-2 / MPEG-2.5 Layer III (MP3) frame analyzer and silence trimmer.
 * Extracts exact frame-accurate duration, trims leading/trailing silent padding frames
 * while preserving lead/tail pad frames for bit-reservoir integrity, and computes a
 * 50ms activity envelope (0..100) for lip-sync.
 */
export function analyzeMp3Buffer(buffer, {
  leadPadMs = 48,
  tailPadMs = 72,
  bucketMs = 50
} = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 16) throw new Error('INVALID_MP3_BUFFER');

  let pos = 0;
  let endLimit = buf.length;

  // Skip leading ID3v2 tag if present
  if (buf.length >= 10 && buf.toString('ascii', 0, 3) === 'ID3') {
    const tagSize = ((buf[6] & 0x7f) << 21)
      | ((buf[7] & 0x7f) << 14)
      | ((buf[8] & 0x7f) << 7)
      | (buf[9] & 0x7f);
    pos = Math.min(buf.length, 10 + tagSize);
  }
  // Ignore trailing ID3v1 tag if present
  if (endLimit - pos > 128 && buf.toString('ascii', endLimit - 128, endLimit - 125) === 'TAG') {
    endLimit -= 128;
  }

  const frames = [];
  while (pos + 4 <= endLimit) {
    if (buf[pos] !== 0xff || (buf[pos + 1] & 0xe0) !== 0xe0) {
      pos += 1;
      continue;
    }
    const versionBits = (buf[pos + 1] >> 3) & 0x03;
    const layerBits = (buf[pos + 1] >> 1) & 0x03;
    const bitrateIdx = (buf[pos + 2] >> 4) & 0x0f;
    const sampleRateIdx = (buf[pos + 2] >> 2) & 0x03;
    const padding = (buf[pos + 2] >> 1) & 0x01;
    const channelMode = (buf[pos + 3] >> 6) & 0x03;

    // Require valid MPEG version (!= 1), Layer III (layerBits === 1), valid bitrate & sample rate
    if (versionBits === 1 || layerBits !== 1 || bitrateIdx === 0 || bitrateIdx === 15 || sampleRateIdx === 3) {
      pos += 1;
      continue;
    }
    const isMpeg1 = versionBits === 3;
    const bitrateKbps = isMpeg1 ? MP3_BITRATES_V1_L3[bitrateIdx] : MP3_BITRATES_V2_L3[bitrateIdx];
    const sampleRate = MP3_SAMPLE_RATES[versionBits]?.[sampleRateIdx] || 0;
    if (!bitrateKbps || !sampleRate) {
      pos += 1;
      continue;
    }
    const samplesPerFrame = isMpeg1 ? 1152 : 576;
    const frameLength = Math.floor(((isMpeg1 ? 144 : 72) * (bitrateKbps * 1000)) / sampleRate) + padding;
    if (frameLength < 8 || pos + frameLength > endLimit) {
      break;
    }

    // Skip Xing / Info / VBRI metadata header frame at frame 0
    if (frames.length === 0) {
      const probe = buf.toString('ascii', pos + 4, Math.min(pos + frameLength, pos + 64));
      if (probe.includes('Xing') || probe.includes('Info') || probe.includes('VBRI')) {
        pos += frameLength;
        continue;
      }
    }

    // Estimate per-frame payload activity (side-info + Huffman data variance)
    const isMono = channelMode === 3;
    const sideInfoLen = isMpeg1 ? (isMono ? 17 : 32) : (isMono ? 9 : 17);
    const dataStart = Math.min(pos + frameLength, pos + 4 + sideInfoLen);
    const dataEnd = pos + frameLength;
    let nonFillCount = 0;
    let diffSum = 0;
    let prevByte = dataStart < dataEnd ? buf[dataStart] : 0;
    const span = Math.max(1, dataEnd - dataStart);
    for (let i = dataStart; i < dataEnd; i += 1) {
      const b = buf[i];
      if (b !== 0x00 && b !== 0x55 && b !== 0xaa && b !== 0xff) {
        nonFillCount += 1;
      }
      diffSum += Math.abs(b - prevByte);
      prevByte = b;
    }
    const activity = (nonFillCount / span) * 0.65 + Math.min(1, (diffSum / span) / 96) * 0.35;

    frames.push({
      offset: pos,
      length: frameLength,
      sampleRate,
      samplesPerFrame,
      activity
    });
    pos += frameLength;
  }

  if (frames.length === 0) {
    throw new Error('INVALID_MP3_BUFFER');
  }

  const sampleRate = frames[0].sampleRate;
  const samplesPerFrame = frames[0].samplesPerFrame;
  const maxAct = Math.max(0.05, ...frames.map((f) => f.activity));
  const activeThreshold = Math.max(0.06, maxAct * 0.14);

  let firstActive = 0;
  let lastActive = frames.length - 1;
  let foundActive = false;
  for (let i = 0; i < frames.length; i += 1) {
    if (frames[i].activity >= activeThreshold) {
      firstActive = i;
      foundActive = true;
      break;
    }
  }
  if (foundActive) {
    for (let i = frames.length - 1; i >= firstActive; i -= 1) {
      if (frames[i].activity >= activeThreshold) {
        lastActive = i;
        break;
      }
    }
  }

  const frameDurMs = (samplesPerFrame / sampleRate) * 1000;
  const leadFrames = Math.ceil(leadPadMs / Math.max(1, frameDurMs));
  const tailFrames = Math.ceil(tailPadMs / Math.max(1, frameDurMs));
  const startIdx = foundActive ? Math.max(0, firstActive - leadFrames) : 0;
  const endIdx = foundActive ? Math.min(frames.length - 1, lastActive + tailFrames) : frames.length - 1;

  const kept = frames.slice(startIdx, endIdx + 1);
  const audioBuffer = Buffer.from(buf.subarray(kept[0].offset, kept[kept.length - 1].offset + kept[kept.length - 1].length));
  const totalSamples = kept.reduce((acc, f) => acc + f.samplesPerFrame, 0);
  const durationSec = Number(Math.max(0.1, totalSamples / sampleRate).toFixed(3));

  // Resample frame activity into bucketMs (50ms) lip-sync envelope 0..100
  const bucketCount = Math.max(4, Math.ceil((durationSec * 1000) / Math.max(10, bucketMs)));
  const envelope = [];
  for (let b = 0; b < bucketCount; b += 1) {
    const fIdx = Math.min(kept.length - 1, Math.floor((b / bucketCount) * kept.length));
    const norm = Math.pow(Math.min(1, kept[fIdx].activity / (maxAct * 0.85)), 0.72);
    envelope.push(Math.round(norm * 100));
  }

  return {
    audioBuffer,
    mimeType: 'audio/mpeg',
    durationSec,
    sampleRate,
    envelope
  };
}

/**
 * Determine whether an online neural TTS provider should be used and resolve its
 * exact governed network target. Defaults to null (local offline TTS) unless
 * voiceMode === 'neural' or an explicit TTS provider env is configured.
 */
export function resolveNeuralTtsTarget({ voiceMode = 'auto', voiceProvider = 'auto', env = process.env } = {}) {
  const mode = String(voiceMode ?? 'auto').trim().toLowerCase();
  const explicitProvider = String(voiceProvider ?? 'auto').trim().toLowerCase();
  const envProvider = String(env?.DDA_TTS_PROVIDER ?? '').trim().toLowerCase();
  const providerHint = (explicitProvider && explicitProvider !== 'auto') ? explicitProvider : envProvider;

  if (mode === 'silent' || mode === 'offline' || providerHint === 'offline') {
    return null;
  }

  const configuredApiKey = String(
    env?.DDA_TTS_API_KEY
    || (env?.DDA_TTS_API_KEY_ENV ? env?.[env.DDA_TTS_API_KEY_ENV] : '')
    || ''
  ).trim();
  const openaiEnvKey = String(env?.OPENAI_API_KEY || '').trim();
  const configuredBaseUrl = String(env?.DDA_TTS_BASE_URL || '').trim();

  const wantsOnline = mode === 'neural'
    || providerHint === 'openai'
    || providerHint === 'edge'
    || (mode === 'auto' && Boolean(configuredBaseUrl && (configuredApiKey || openaiEnvKey)));

  if (!wantsOnline) return null;

  const hasOpenAiCreds = Boolean(configuredApiKey || (configuredBaseUrl && openaiEnvKey) || (providerHint === 'openai' && openaiEnvKey));
  const useOpenAi = providerHint === 'openai' || (providerHint !== 'edge' && hasOpenAiCreds);

  if (useOpenAi) {
    const apiKey = configuredApiKey || openaiEnvKey;
    if (!apiKey) {
      if (providerHint === 'openai') return null;
    } else {
      const base = (configuredBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/u, '');
      const fullUrl = base.endsWith('/audio/speech') ? base : `${base}/audio/speech`;
      try {
        const parsed = new URL(fullUrl);
        const scheme = parsed.protocol === 'http:' ? 'http' : 'https';
        const port = parsed.port ? Number.parseInt(parsed.port, 10) : (scheme === 'http' ? 80 : 443);
        return {
          provider: 'openai',
          scheme,
          host: parsed.hostname,
          port,
          method: 'POST',
          path: `${parsed.pathname}${parsed.search}`,
          url: parsed.href,
          model: String(env?.DDA_TTS_MODEL || 'tts-1').trim() || 'tts-1',
          apiKey
        };
      } catch {
        if (providerHint === 'openai') return null;
      }
    }
  }

  return {
    provider: 'edge',
    scheme: 'https',
    host: EDGE_HOST,
    port: 443,
    method: 'GET',
    path: EDGE_BASE_PATH,
    url: `https://${EDGE_HOST}${EDGE_BASE_PATH}`
  };
}

const EDGE_SHA256_INITIAL = Object.freeze([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);
const EDGE_SHA256_STATE = Object.freeze([
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a,
  0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2
]);
const EDGE_SHA256_SCHEDULE = Object.freeze([
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba,
  0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
  0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33,
  0xd258b060, 0x72766564
]);
const EDGE_SHA256_K = Object.freeze([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);
const EDGE_SHA256_ADJUSTMENT = 0xc9dc06a7;
const EDGE_SHA256_BLOCK_K = Object.freeze([
  ...EDGE_SHA256_K.slice(0, 14),
  EDGE_SHA256_ADJUSTMENT,
  ...EDGE_SHA256_K.slice(15)
]);
const EDGE_SHA256_SIGMA0_ADJ = 0x059c0b80;
const EDGE_SHA256_SIGMA1_ADJ = 0x000b92c0;
const EDGE_CS64_COEFFS = Object.freeze([
  [0xe82e91b1, 0xb32700d0], [0x44de24c6, 0x88dff51d], [0x3beb65bc, 0x29514038], [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5], [0x314ef5d5, 0x26e55f3c], [0xe92491b1, 0x607801c6], [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da], [0xda79fa60, 0x207cc464], [0xbed20560, 0x3c3c74f3], [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1], [0xcb49e3c6, 0xc5626167]
]);

const u32 = (v) => v >>> 0;
const add32 = (...xs) => xs.reduce((a, b) => (a + b) >>> 0, 0);
const mul32 = (a, b) => Math.imul(a >>> 0, b >>> 0) >>> 0;
const rotr32 = (v, n) => ((v >>> n) | (v << (32 - n))) >>> 0;
const rol16 = (v) => (((v & 0xffff) << 16) | (v >>> 16)) >>> 0;
const edgeSigma0 = (v) => (rotr32(v, 7) ^ rotr32(v, 18) ^ (v >>> 3)) >>> 0;
const edgeSigma1 = (v) => (rotr32(v, 17) ^ rotr32(v, 19) ^ (v >>> 10)) >>> 0;

function edgeSha256Rounds(state, words, firstRound = 0) {
  let [a, b, c, d, e, f, g, h] = state.map(u32);
  const K = firstRound === 14 ? EDGE_SHA256_BLOCK_K : EDGE_SHA256_K;
  for (let i = firstRound; i < 64; i += 1) {
    const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
    const ch = (g ^ (e & (f ^ g))) >>> 0;
    const t1 = add32(h, S1, ch, K[i], words[i]);
    const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
    const maj = ((a & b) | (c & (a | b))) >>> 0;
    const t2 = add32(S0, maj);
    h = g; g = f; f = e; e = add32(d, t1); d = c; c = b; b = a; a = add32(t1, t2);
  }
  return [a, b, c, d, e, f, g, h];
}

function edgeExpandSchedule(words, firstWord = 16) {
  for (let i = firstWord; i < 64; i += 1) {
    words.push(add32(edgeSigma1(words[i - 2]), words[i - 7], edgeSigma0(words[i - 15]), words[i - 16]));
  }
}

function edgeSha256Init(data7) {
  const words = new Array(14).fill(0);
  words.push(((data7[0] << 16) | (data7[1] << 8) | data7[2]) >>> 0);
  words.push(data7.readUInt32BE(3));
  for (let i = 16; i < 30; i += 1) {
    let val = EDGE_SHA256_SCHEDULE[i - 16];
    if (i - 2 >= 14) val = add32(val, i === 16 ? ((edgeSigma1(words[i - 2]) ^ EDGE_SHA256_SIGMA1_ADJ) >>> 0) : edgeSigma1(words[i - 2]));
    if (i - 7 >= 14) val = add32(val, words[i - 7]);
    if (i - 15 >= 14) val = add32(val, i === 29 ? ((edgeSigma0(words[i - 15]) ^ EDGE_SHA256_SIGMA0_ADJ) >>> 0) : edgeSigma0(words[i - 15]));
    words.push(val);
  }
  words.push(add32(edgeSigma1(words[28]), words[23], edgeSigma0(words[15]), words[14], EDGE_SHA256_ADJUSTMENT, (-EDGE_SHA256_K[14]) >>> 0));
  edgeExpandSchedule(words, 31);
  const working = edgeSha256Rounds(EDGE_SHA256_STATE, words, 14);
  return EDGE_SHA256_INITIAL.map((x, idx) => add32(x, working[idx]));
}

function edgeSha256Digest(data) {
  const length = 57 + data.length;
  const zeroPad = ((55 - (length % 64)) + 64) % 64;
  const tail = data.subarray(7);
  const padded = Buffer.alloc(tail.length + 1 + zeroPad + 8);
  tail.copy(padded, 0);
  padded[tail.length] = 0x80;
  padded.writeBigUInt64BE(BigInt(length) * 8n, padded.length - 8);
  let state = edgeSha256Init(data.subarray(0, 7));
  for (let off = 0; off < padded.length; off += 64) {
    const words = [];
    for (let j = 0; j < 16; j += 1) words.push(padded.readUInt32BE(off + j * 4));
    edgeExpandSchedule(words, 16);
    const working = edgeSha256Rounds(state, words, 0);
    state = state.map((x, idx) => add32(x, working[idx]));
  }
  const out = Buffer.alloc(32);
  state.forEach((w, idx) => out.writeUInt32BE(w, idx * 4));
  return out;
}

function edgeCs64Digest(data, digest) {
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0;
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0;
  const factors = [mul32(keyA, 0x82893933), mul32(keyB, 0x82893933)];
  const terms = EDGE_CS64_COEFFS.map(([c], idx) => mul32(c, factors[idx % 2]));
  const offsets = EDGE_CS64_COEFFS.map(([, o]) => o >>> 0);
  const prefixed = Buffer.concat([Buffer.from([0]), data]);
  const padLen = (4 - (prefixed.length % 4)) % 4;
  const padded = padLen ? Buffer.concat([prefixed, Buffer.alloc(padLen)]) : prefixed;
  const words = [];
  for (let off = 0; off < padded.length; off += 4) words.push(padded.readUInt32LE(off));
  if (words.length % 2 === 1) words.push(0);
  words.forEach((word, idx) => {
    let term = mul32(word, idx % 2 === 0 ? keyA : keyB);
    let offset = mul32(rol16(word), idx % 2 === 0 ? 0xef0569fb : 0xc31713db);
    if (idx === 0) {
      term = add32(term, mul32(0xf2f90b1a, factors[0]));
      offset = add32(offset, 0x0b1a0000);
    }
    terms.push(term);
    offsets.push(offset);
  });
  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i];
    const y = terms[i + 1];
    let t = rol16(add32(offsets[i], x));
    let q = mul32(t, 0x76f50f34);
    swapAcc = add32(swapAcc, add32(mul32(rol16(q), 0xc3efea97), q));
    t = rol16(add32(offsets[i + 1], y));
    q = mul32(t, 0x1881ce3c);
    swapLast = add32(mul32(rol16(q), 0x35bd1ec9), q);
    swapAcc = add32(swapAcc, swapLast);

    state = add32(mul32(state, keyA), x);
    state = mul32(rol16(state), 0xcf98b111);
    state = mul32(rol16(state), 0x87085b9f);
    state = mul32(rol16(state), 0x12ceb96d);
    state = mul32(rol16(state), 0x257e1d83);
    acc = add32(acc, state);
    t = add32(mul32(state, keyB), y);
    t = mul32(rol16(t), 0xa27416f5);
    t = mul32(rol16(t), 0xd38396ff);
    state = mul32(rol16(mul32(rol16(t), 0x7c932b89)), 0xbfa49f69);
    acc = add32(acc, state);
  }
  const csBuf = Buffer.alloc(8);
  csBuf.writeUInt32LE((swapLast ^ state) >>> 0, 0);
  csBuf.writeUInt32LE((swapAcc ^ acc) >>> 0, 4);
  return csBuf.toString('hex').toUpperCase();
}

export function generateEdgeSecMsGec(nowMs = Date.now() + edgeClockSkewMs) {
  const WIN_EPOCH = 11644473600;
  const S_TO_NS = 1e7;
  let ticks = Math.floor(nowMs / 1000) + WIN_EPOCH;
  ticks -= ticks % 300;
  ticks *= S_TO_NS;
  const data = Buffer.from(`${ticks.toFixed(0)}${EDGE_TRUSTED_CLIENT_TOKEN}`, 'ascii');
  const digest = edgeSha256Digest(data);
  const cs64 = edgeCs64Digest(data, digest);
  return `${cs64}-${digest.toString('hex').toUpperCase()}`;
}

function hostMatchesNoProxy(host, noProxy) {
  const list = String(noProxy ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const target = String(host ?? '').toLowerCase();
  for (const entry of list) {
    if (entry === '*') return true;
    const clean = entry.replace(/^\./u, '');
    if (target === clean || target.endsWith(`.${clean}`)) return true;
  }
  return false;
}

async function resolveEdgeHttpProxyUrl(env = process.env) {
  let proxyEnv = env || process.env;
  let raw = proxyEnv?.HTTPS_PROXY || proxyEnv?.https_proxy || proxyEnv?.HTTP_PROXY || proxyEnv?.http_proxy || '';
  if (!raw && process.platform === 'win32') {
    const winEnv = await resolveWindowsSystemProxyEnv({ env: proxyEnv }).catch(() => ({}));
    if (winEnv && Object.keys(winEnv).length > 0) {
      proxyEnv = { ...proxyEnv, ...winEnv };
      raw = proxyEnv.HTTPS_PROXY || proxyEnv.https_proxy || proxyEnv.HTTP_PROXY || proxyEnv.http_proxy || '';
    }
  }
  if (!raw) return null;
  if (hostMatchesNoProxy(EDGE_HOST, proxyEnv?.NO_PROXY || proxyEnv?.no_proxy || '')) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:') return null;
    return {
      host: parsed.hostname,
      port: parsed.port ? Number.parseInt(parsed.port, 10) : 80
    };
  } catch {
    return null;
  }
}

function openHttpConnectTlsSocket(proxy, targetHost, targetPort, timeoutMs = 4500) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, sock) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(sock);
    };
    const req = httpRequest({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: { Host: `${targetHost}:${targetPort}` }
    });
    const timer = setTimeout(() => {
      req.destroy();
      done(new Error('PROXY_CONNECT_TIMEOUT'));
    }, timeoutMs);
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        done(new Error(`PROXY_CONNECT_HTTP_${res.statusCode || 0}`));
        return;
      }
      const tlsSocket = tlsConnect({ socket, servername: targetHost });
      tlsSocket.once('secureConnect', () => done(null, tlsSocket));
      tlsSocket.once('error', (err) => {
        tlsSocket.destroy();
        done(err);
      });
    });
    req.on('error', (err) => done(err));
    req.end();
  });
}

function encodeWsClientFrame(payload, opcode = 0x01) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const maskKey = randomBytes(4);
  let header;
  if (data.length < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | data.length;
  } else if (data.length < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(data.length, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(data.length), 2);
  }
  const masked = Buffer.allocUnsafe(data.length);
  for (let i = 0; i < data.length; i += 1) {
    masked[i] = data[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([header, maskKey, masked]);
}

function synthesizeEdgeLineAttempt(item, { timeoutMs = 15000, signal, expressive = true, proxy = null } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('EDGE_TTS_ABORTED'));
      return;
    }
    const connId = randomUUID().replaceAll('-', '');
    const reqId = randomUUID().replaceAll('-', '');
    const secMsGec = generateEdgeSecMsGec();
    const wsPath = `${EDGE_BASE_PATH}?TrustedClientToken=${EDGE_TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${secMsGec}&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}&ConnectionId=${connId}`;
    const wsKey = randomBytes(16).toString('base64');
    const muid = randomBytes(16).toString('hex').toUpperCase();

    let settled = false;
    let socketRef = null;
    const audioChunks = [];
    let rxBuf = Buffer.alloc(0);

    const cleanup = () => {
      clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      try { socketRef?.destroy(); } catch {}
    };
    const finishOk = (buf) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(buf);
    };
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const onAbort = () => finishErr(new Error('EDGE_TTS_ABORTED'));
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => finishErr(new Error('EDGE_TTS_TIMEOUT')), Math.max(3000, timeoutMs));

    const startRequest = (tunneledSocket) => {
      if (settled) {
        try { tunneledSocket?.destroy(); } catch {}
        return;
      }
      const req = httpsRequest({
        hostname: EDGE_HOST,
        port: 443,
        path: wsPath,
        method: 'GET',
        ...(tunneledSocket ? { createConnection: () => tunneledSocket } : {}),
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': wsKey,
          Origin: EDGE_ORIGIN,
          'User-Agent': EDGE_USER_AGENT,
          'Accept-Encoding': 'gzip, deflate, br, zstd',
          'Accept-Language': 'en-US,en;q=0.9',
          Pragma: 'no-cache',
          'Cache-Control': 'no-cache',
          Cookie: `muid=${muid};`
        }
      });

      req.on('error', finishErr);
      req.on('response', (res) => {
        const err = new Error(`EDGE_TTS_HTTP_${res.statusCode || 0}`);
        err.statusCode = res.statusCode || 0;
        err.serverDate = res.headers?.date;
        res.resume();
        finishErr(err);
      });

      req.on('upgrade', (_res, socket, head) => {
        socketRef = socket;
        socket.on('error', finishErr);
        socket.on('close', () => {
          if (!settled) {
            if (audioChunks.length > 0) finishOk(Buffer.concat(audioChunks));
            else finishErr(new Error('EDGE_TTS_CLOSED_WITHOUT_AUDIO'));
          }
        });

        const processFrames = () => {
          while (rxBuf.length >= 2) {
            const b0 = rxBuf[0];
            const b1 = rxBuf[1];
            const opcode = b0 & 0x0f;
            const isMasked = (b1 & 0x80) !== 0;
            let payloadLen = b1 & 0x7f;
            let offset = 2;
            if (payloadLen === 126) {
              if (rxBuf.length < 4) return;
              payloadLen = rxBuf.readUInt16BE(2);
              offset = 4;
            } else if (payloadLen === 127) {
              if (rxBuf.length < 10) return;
              payloadLen = Number(rxBuf.readBigUInt64BE(2));
              offset = 10;
            }
            const maskBytes = isMasked ? 4 : 0;
            if (rxBuf.length < offset + maskBytes + payloadLen) return;
            const payload = Buffer.from(rxBuf.subarray(offset + maskBytes, offset + maskBytes + payloadLen));
            if (isMasked) {
              const mask = rxBuf.subarray(offset, offset + 4);
              for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i & 3];
            }
            rxBuf = rxBuf.subarray(offset + maskBytes + payloadLen);

            if (opcode === 0x08) {
              if (audioChunks.length > 0) finishOk(Buffer.concat(audioChunks));
              else finishErr(new Error('EDGE_TTS_WS_CLOSED'));
              return;
            }
            if (opcode === 0x09) {
              socket.write(encodeWsClientFrame(payload, 0x0a));
              continue;
            }
            if (opcode === 0x01) {
              const text = payload.toString('utf8');
              if (text.includes('Path:turn.end')) {
                if (audioChunks.length > 0) finishOk(Buffer.concat(audioChunks));
                else finishErr(new Error('EDGE_TTS_EMPTY_AUDIO'));
                return;
              }
            } else if (opcode === 0x02 && payload.length >= 2) {
              const headerLen = payload.readUInt16BE(0);
              if (2 + headerLen <= payload.length) {
                const headerText = payload.toString('ascii', 2, 2 + headerLen);
                if (headerText.includes('Path:audio')) {
                  const audioPart = payload.subarray(2 + headerLen);
                  if (audioPart.length > 0) audioChunks.push(audioPart);
                }
              }
            }
          }
        };

        socket.on('data', (chunk) => {
          rxBuf = rxBuf.length ? Buffer.concat([rxBuf, chunk]) : Buffer.from(chunk);
          processFrames();
        });
        if (head && head.length > 0) {
          rxBuf = Buffer.from(head);
          processFrames();
        }

        const timestamp = new Date().toISOString();
        const configMsg = `X-Timestamp:${timestamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}`;
        const ssml = buildEdgeLineSsml(item.text, item.preset, item.emotion, { expressive });
        const ssmlMsg = `X-RequestId:${reqId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${timestamp}\r\nPath:ssml\r\n\r\n${ssml}`;

        socket.write(encodeWsClientFrame(configMsg, 0x01));
        socket.write(encodeWsClientFrame(ssmlMsg, 0x01));
      });

      req.end();
    };

    if (proxy) {
      openHttpConnectTlsSocket(proxy, EDGE_HOST, 443, Math.min(4500, timeoutMs))
        .then((sock) => startRequest(sock))
        .catch(() => startRequest(null));
    } else {
      startRequest(null);
    }
  });
}

async function synthesizeEdgeLineOverWebSocket(item, { timeoutMs = 15000, signal, env = process.env } = {}) {
  const proxy = await resolveEdgeHttpProxyUrl(env).catch(() => null);
  try {
    return await synthesizeEdgeLineAttempt(item, { timeoutMs, signal, expressive: false, proxy });
  } catch (err) {
    // Automatic clock-skew recovery on HTTP 403 when server returns a valid Date header
    if (err?.statusCode === 403 && err?.serverDate) {
      const serverMs = Date.parse(err.serverDate);
      if (Number.isFinite(serverMs) && Math.abs(serverMs - (Date.now() + edgeClockSkewMs)) > 60_000) {
        edgeClockSkewMs = serverMs - Date.now();
        return synthesizeEdgeLineAttempt(item, { timeoutMs, signal, expressive: false, proxy });
      }
    }
    throw err;
  }
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

function analyzeSynthesizedAudioBuffer(rawBuffer) {
  const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer);
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') {
    const trimmed = analyzeAndTrimWav(buf);
    return {
      audioBuffer: trimmed.wavBuffer,
      mimeType: 'audio/wav',
      durationSec: trimmed.durationSec,
      envelope: trimmed.envelope
    };
  }
  const analyzed = analyzeMp3Buffer(buf);
  return {
    audioBuffer: analyzed.audioBuffer,
    mimeType: analyzed.mimeType,
    durationSec: analyzed.durationSec,
    envelope: analyzed.envelope
  };
}

async function synthesizeWithOpenAiTts(lines, target, { fetchImpl = globalThis.fetch, timeoutMs = 45000, signal } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('OPENAI_TTS_FETCH_UNAVAILABLE');
  const perLineTimeoutMs = Math.max(5000, Math.min(20000, Math.floor(timeoutMs / Math.max(1, Math.ceil(lines.length / 3)))));
  const byId = new Map();
  let synthesizedCount = 0;
  let lastError = null;

  await runWithConcurrency(lines, 3, async (item) => {
    if (signal?.aborted) return;
    const lang = item.preset?.lang || 'zh-CN';
    const spoken = normalizeSpokenTextForTts(item.text, lang);
    const { rate } = computeLineProsody(item.preset, item.emotion);
    const voice = item.preset?.openaiVoice || 'alloy';
    const attemptFetch = async (responseFormat) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error('OPENAI_TTS_TIMEOUT')), perLineTimeoutMs);
      const onOuterAbort = () => ctrl.abort(signal.reason);
      if (signal) signal.addEventListener('abort', onOuterAbort, { once: true });
      try {
        return await fetchImpl(target.url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${target.apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: target.model,
            input: spoken,
            voice,
            speed: Number(Math.max(0.5, Math.min(2.0, rate)).toFixed(2)),
            response_format: responseFormat
          }),
          signal: ctrl.signal
        });
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onOuterAbort);
      }
    };

    try {
      let res = await attemptFetch('wav');
      if (res.status === 400) {
        res = await attemptFetch('mp3');
      }
      if (!res.ok) {
        throw new Error(`OPENAI_TTS_HTTP_${res.status}`);
      }
      const rawBuf = Buffer.from(await res.arrayBuffer());
      const analyzed = analyzeSynthesizedAudioBuffer(rawBuf);
      byId.set(item.id, {
        id: item.id,
        synthesized: true,
        wavBase64: analyzed.audioBuffer.toString('base64'),
        mimeType: analyzed.mimeType,
        durationSec: analyzed.durationSec,
        envelope: analyzed.envelope,
        voiceName: `${target.model}:${voice}`,
        eq: item.preset?.eq || 'warm'
      });
      synthesizedCount += 1;
    } catch (err) {
      lastError = err;
    }
  });

  return {
    engine: 'openai-neural-tts',
    synthesizedCount,
    byId,
    availableVoices: [...new Set(lines.map((l) => `${target.model}:${l.preset?.openaiVoice || 'alloy'}`))].map((name) => ({ name })),
    lastError
  };
}

async function synthesizeWithEdgeNeuralTts(lines, { edgeSynthesizeLine = synthesizeEdgeLineOverWebSocket, timeoutMs = 45000, signal } = {}) {
  const perLineTimeoutMs = Math.max(10000, Math.min(20000, Math.floor(timeoutMs / Math.max(1, Math.ceil(lines.length / 4)))));
  const byId = new Map();
  let synthesizedCount = 0;
  let lastError = null;

  const synthesizeOne = async (item, lineTimeoutMs) => {
    if (signal?.aborted) return false;
    const rawBuf = await edgeSynthesizeLine(item, { timeoutMs: lineTimeoutMs, signal });
    const analyzed = analyzeSynthesizedAudioBuffer(rawBuf);
    const voiceName = item.preset?.edgeVoice || 'zh-CN-XiaoxiaoNeural';
    byId.set(item.id, {
      id: item.id,
      synthesized: true,
      wavBase64: analyzed.audioBuffer.toString('base64'),
      mimeType: analyzed.mimeType,
      durationSec: analyzed.durationSec,
      envelope: analyzed.envelope,
      voiceName,
      eq: item.preset?.eq || 'warm'
    });
    synthesizedCount += 1;
    return true;
  };

  if (lines.length > 0 && !signal?.aborted) {
    // Fail-fast probe on line 0 so unreachable/firewalled Edge endpoints fall back in ~6s instead of timing out every batch
    try {
      await synthesizeOne(lines[0], Math.min(perLineTimeoutMs, 6500));
    } catch (err) {
      lastError = err;
      return {
        engine: 'edge-neural-tts',
        synthesizedCount: 0,
        byId,
        availableVoices: [],
        lastError
      };
    }
    if (lines.length > 1) {
      await runWithConcurrency(lines.slice(1), 3, async (item) => {
        if (signal?.aborted) return;
        try {
          await synthesizeOne(item, perLineTimeoutMs);
        } catch (err) {
          // Single retry on transient Edge WS timeout/reset after probe succeeded
          if (!signal?.aborted && /TIMEOUT|ECONNRESET|CLOSED/i.test(String(err?.message || ''))) {
            try {
              await synthesizeOne(item, perLineTimeoutMs);
              return;
            } catch (retryErr) {
              lastError = retryErr;
              return;
            }
          }
          lastError = err;
        }
      });
    }
  }

  return {
    engine: 'edge-neural-tts',
    synthesizedCount,
    byId,
    availableVoices: [...new Set(lines.map((l) => l.preset?.edgeVoice || 'zh-CN-XiaoxiaoNeural'))].map((name) => ({ name })),
    lastError
  };
}

const WINRT_BATCH_PS1 = `
param([string]$JobPath)
$ErrorActionPreference = 'Stop'
$job = Get-Content -LiteralPath $JobPath -Raw -Encoding UTF8 | ConvertFrom-Json

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType=WindowsRuntime] | Out-Null
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
function AwaitWinRT($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

$allVoices = @([Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices)
$voiceList = @()
foreach ($v in $allVoices) {
  $voiceList += @{
    name = $v.DisplayName
    lang = $v.Language
    gender = [string]$v.Gender
    id = $v.Id
  }
}

$synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$results = @()

foreach ($item in $job.items) {
  $chosen = $null
  foreach ($pref in $item.preferredVoices) {
    $hit = $allVoices | Where-Object { $_.DisplayName -like "*$pref*" } | Select-Object -First 1
    if ($hit) { $chosen = $hit; break }
  }
  if (-not $chosen -and $item.lang) {
    $chosen = $allVoices | Where-Object { $_.Language -like "$($item.lang)*" } | Select-Object -First 1
  }
  if (-not $chosen -and $allVoices.Count -gt 0) {
    $chosen = $allVoices[0]
  }
  if ($chosen) {
    $synth.Voice = $chosen
  }
  $stream = $null
  try {
    $stream = AwaitWinRT ($synth.SynthesizeSsmlToStreamAsync([string]$item.ssml)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  } catch {
    $stream = AwaitWinRT ($synth.SynthesizeTextToStreamAsync([string]$item.text)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  }
  $size = [uint32]$stream.Size
  $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
  $null = AwaitWinRT ($reader.LoadAsync($size)) ([uint32])
  $bytes = New-Object byte[] $size
  $reader.ReadBytes($bytes)
  [System.IO.File]::WriteAllBytes([string]$item.outPath, $bytes)
  $reader.Dispose()
  $stream.Dispose()
  $results += @{
    id = [string]$item.id
    voiceName = if ($chosen) { [string]$chosen.DisplayName } else { 'default' }
    bytes = [int]$size
  }
}
$synth.Dispose()

$output = @{
  engine = 'windows-winrt-onecore'
  availableVoices = $voiceList
  results = $results
}
$output | ConvertTo-Json -Depth 6 -Compress | Set-Content -LiteralPath ([string]$job.resultPath) -Encoding UTF8
`;

const WINRT_LIST_VOICES_PS1 = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType=WindowsRuntime] | Out-Null
$voices = @([Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | ForEach-Object {
  @{ name = $_.DisplayName; lang = $_.Language; gender = [string]$_.Gender; id = $_.Id }
})
@{ engine = 'windows-winrt-onecore'; voices = $voices } | ConvertTo-Json -Depth 4 -Compress
`;

export async function listLocalTtsVoices({ timeoutMs = 8000 } = {}) {
  if (process.platform !== 'win32') {
    return { engine: 'unavailable', voices: [], note: 'Local WinRT TTS is available on Windows.' };
  }
  const workDir = await mkdtemp(join(tmpdir(), 'dda-tts-list-'));
  const scriptPath = join(workDir, 'list.ps1');
  try {
    await writeFile(scriptPath, WINRT_LIST_VOICES_PS1, 'utf8');
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }
    );
    const parsed = JSON.parse(String(stdout ?? '{}').trim() || '{}');
    return {
      engine: parsed.engine || 'windows-winrt-onecore',
      voices: Array.isArray(parsed.voices) ? parsed.voices : []
    };
  } catch (error) {
    return {
      engine: 'unavailable',
      voices: [],
      note: error instanceof Error ? error.message : String(error ?? '')
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function synthesizeWithWinRtOffline(lines, { timeoutMs = 45000, signal } = {}) {
  const byId = new Map();
  if (process.platform !== 'win32' || lines.length === 0) {
    return {
      engine: 'fallback-timing',
      synthesizedCount: 0,
      availableVoices: [],
      byId,
      note: process.platform !== 'win32' ? 'Native WinRT TTS is only available on Windows; using synchronized timing.' : undefined
    };
  }

  const workDir = await mkdtemp(join(tmpdir(), `dda-drama-tts-${randomUUID().slice(0, 8)}-`));
  const scriptPath = join(workDir, 'synth.ps1');
  const jobPath = join(workDir, 'job.json');
  const resultPath = join(workDir, 'result.json');

  try {
    const jobItems = lines.map((item, idx) => {
      const lang = item.preset?.lang || 'zh-CN';
      return {
        id: item.id,
        text: normalizeSpokenTextForTts(item.text, lang),
        ssml: buildLineSsml(item.text, item.preset, item.emotion),
        lang,
        preferredVoices: Array.isArray(item.preset?.preferredVoices) ? item.preset.preferredVoices : ['Yunxi', 'Kangkang', 'Huihui'],
        outPath: join(workDir, `line-${String(idx).padStart(4, '0')}.wav`)
      };
    });

    await writeFile(scriptPath, WINRT_BATCH_PS1, 'utf8');
    await writeFile(jobPath, JSON.stringify({ items: jobItems, resultPath }), 'utf8');

    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-JobPath', jobPath],
      {
        timeout: Math.max(10000, Number(timeoutMs) || 45000),
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        signal
      }
    );

    const rawReport = JSON.parse((await readFile(resultPath, 'utf8')).replace(/^\uFEFF/u, ''));
    const reportMap = new Map((rawReport.results ?? []).map((r) => [r.id, r]));

    let synthesizedCount = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const item = lines[i];
      const jobItem = jobItems[i];
      const meta = reportMap.get(item.id);
      try {
        const rawWav = await readFile(jobItem.outPath);
        const trimmed = analyzeAndTrimWav(rawWav);
        byId.set(item.id, {
          id: item.id,
          synthesized: true,
          wavBase64: trimmed.wavBuffer.toString('base64'),
          mimeType: 'audio/wav',
          durationSec: trimmed.durationSec,
          envelope: trimmed.envelope,
          voiceName: meta?.voiceName || 'Windows OneCore',
          eq: item.preset?.eq || 'warm'
        });
        synthesizedCount += 1;
      } catch {
        // Handled by caller fallback fill
      }
    }

    return {
      engine: rawReport.engine || 'windows-winrt-onecore',
      synthesizedCount,
      availableVoices: Array.isArray(rawReport.availableVoices) ? rawReport.availableVoices : [],
      byId
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

function buildTimingEntry(item) {
  const durationSec = estimateSpeechDurationSec(item.text, item.preset?.rate);
  const buckets = Math.max(8, Math.round(durationSec / 0.05));
  const envelope = Array.from({ length: buckets }, (_, idx) => {
    const phase = idx / Math.max(1, buckets - 1);
    const edge = Math.min(1, phase * 10, (1 - phase) * 10);
    const wave = 0.45 + 0.45 * Math.abs(Math.sin(idx * 0.72) * Math.cos(idx * 0.29));
    return Math.round(edge * wave * 85);
  });
  return {
    id: item.id,
    synthesized: false,
    wavBase64: null,
    durationSec,
    envelope,
    voiceName: null,
    eq: item.preset?.eq || 'warm'
  };
}

const VOICE_CLIP_CACHE = new Map();
const MAX_VOICE_CLIP_CACHE = 256;

function voiceCacheKey(engineKey, item) {
  const lang = item.preset?.lang || 'zh-CN';
  const { rate, pitchStr } = computeLineProsody(item.preset, item.emotion);
  const spoken = normalizeSpokenTextForTts(item.text, lang);
  const presetId = item.preset?.id || 'default';
  return `${engineKey}|${presetId}|${item.emotion || 'neutral'}|${rate.toFixed(2)}|${pitchStr}|${spoken}`;
}

function getCachedVoiceClip(key) {
  const hit = VOICE_CLIP_CACHE.get(key);
  if (!hit) return null;
  VOICE_CLIP_CACHE.delete(key);
  VOICE_CLIP_CACHE.set(key, hit);
  return hit;
}

function setCachedVoiceClip(key, entry) {
  if (!entry?.synthesized || !entry?.wavBase64) return;
  if (VOICE_CLIP_CACHE.has(key)) VOICE_CLIP_CACHE.delete(key);
  VOICE_CLIP_CACHE.set(key, entry);
  while (VOICE_CLIP_CACHE.size > MAX_VOICE_CLIP_CACHE) {
    const oldest = VOICE_CLIP_CACHE.keys().next().value;
    VOICE_CLIP_CACHE.delete(oldest);
  }
}

export function seedVoiceClipCache(engineKey, entries = []) {
  if (!engineKey || !Array.isArray(entries)) return 0;
  let seeded = 0;
  for (const item of entries) {
    if (!item?.text || !item?.preset || !item?.wavBase64) continue;
    const key = voiceCacheKey(engineKey, item);
    setCachedVoiceClip(key, {
      id: item.id || '',
      synthesized: true,
      wavBase64: item.wavBase64,
      mimeType: item.mimeType || 'audio/mpeg',
      durationSec: Number(item.durationSec) || estimateSpeechDurationSec(item.text, item.preset?.rate),
      envelope: Array.isArray(item.envelope) && item.envelope.length ? item.envelope : [40, 65, 55, 30],
      voiceName: item.voiceName || null,
      eq: item.eq || item.preset?.eq || 'warm'
    });
    seeded += 1;
  }
  return seeded;
}

/**
 * Batch-synthesize all spoken lines of a drama screenplay into trimmed WAV/MP3 buffers
 * + real audio durations + 50ms lip-sync RMS envelopes.
 *
 * @param {Array<{ id: string, text: string, preset: object, emotion?: string }>} lines
 * @param {{ voiceMode?: 'auto'|'offline'|'neural'|'tts'|'silent', voiceProvider?: 'auto'|'offline'|'edge'|'openai', networkAuthorized?: boolean, env?: object, fetchImpl?: Function, edgeSynthesizeLine?: Function, timeoutMs?: number, signal?: AbortSignal }} options
 */
export async function synthesizeDramaVoices(lines, {
  voiceMode = 'auto',
  voiceProvider = 'auto',
  networkAuthorized = undefined,
  env = process.env,
  fetchImpl = globalThis.fetch,
  edgeSynthesizeLine = synthesizeEdgeLineOverWebSocket,
  timeoutMs = 45000,
  signal
} = {}) {
  const mode = String(voiceMode ?? 'auto').trim().toLowerCase();
  const validLines = (Array.isArray(lines) ? lines : []).filter((item) => item && String(item.text ?? '').trim());
  const byId = new Map();
  const useCache = fetchImpl === globalThis.fetch && edgeSynthesizeLine === synthesizeEdgeLineOverWebSocket;

  const buildFallback = (engine, note, extra = {}) => {
    for (const item of validLines) {
      if (!byId.has(item.id)) byId.set(item.id, buildTimingEntry(item));
    }
    return {
      engine,
      synthesizedCount: 0,
      totalLines: validLines.length,
      availableVoices: [],
      ...(note ? { note } : {}),
      ...extra,
      byId
    };
  };

  if (mode === 'silent' || validLines.length === 0) {
    return buildFallback('silent', mode === 'silent' ? 'Voice synthesis disabled (silent mode).' : undefined);
  }
  if (signal?.aborted) {
    return buildFallback('aborted', 'Voice synthesis aborted.');
  }

  let engine = 'windows-winrt-onecore';
  let synthesizedCount = 0;
  let availableVoices = [];
  let fallbackFrom;
  let fallbackReason;

  // 1. Optional online high-naturalness Neural TTS (only when requested or configured)
  const neuralTarget = resolveNeuralTtsTarget({ voiceMode: mode, voiceProvider, env });
  if (neuralTarget) {
    if (networkAuthorized === false) {
      fallbackFrom = neuralTarget.provider;
      fallbackReason = 'NETWORK_NOT_AUTHORIZED';
    } else {
      try {
        const onlineEngineKey = neuralTarget.provider === 'openai' ? `openai:${neuralTarget.model}` : 'edge-neural-tts';
        const uncachedOnline = [];
        let cachedOnlineCount = 0;
        for (const item of validLines) {
          const cached = useCache ? getCachedVoiceClip(voiceCacheKey(onlineEngineKey, item)) : null;
          if (cached) {
            byId.set(item.id, { ...cached, id: item.id });
            cachedOnlineCount += 1;
            synthesizedCount += 1;
          } else {
            uncachedOnline.push(item);
          }
        }
        if (cachedOnlineCount > 0) {
          engine = neuralTarget.provider === 'openai' ? 'openai-neural-tts' : 'edge-neural-tts';
        }
        if (uncachedOnline.length > 0) {
          const online = neuralTarget.provider === 'openai'
            ? await synthesizeWithOpenAiTts(uncachedOnline, neuralTarget, { fetchImpl, timeoutMs, signal })
            : await synthesizeWithEdgeNeuralTts(uncachedOnline, { edgeSynthesizeLine, timeoutMs, signal });
          for (const item of uncachedOnline) {
            const v = online.byId.get(item.id);
            if (v) {
              byId.set(item.id, v);
              if (useCache) setCachedVoiceClip(voiceCacheKey(onlineEngineKey, item), v);
            }
          }
          synthesizedCount += online.synthesizedCount;
          if (online.synthesizedCount > 0 || cachedOnlineCount > 0) {
            engine = online.engine;
            availableVoices = online.availableVoices;
          }
          if (cachedOnlineCount + online.synthesizedCount < validLines.length) {
            fallbackFrom = neuralTarget.provider;
            fallbackReason = online.lastError instanceof Error
              ? online.lastError.message
              : (online.synthesizedCount === 0 ? 'NEURAL_TTS_FAILED' : 'PARTIAL_NEURAL_FALLBACK');
          }
        }
      } catch (err) {
        fallbackFrom = neuralTarget.provider;
        fallbackReason = err instanceof Error ? err.message : String(err ?? 'NEURAL_TTS_FAILED');
      }
    }
  }

  // 2. Local offline WinRT OneCore / Natural TTS for all lines (default) or any unsynthesized fallback lines
  const remaining = validLines.filter((item) => !byId.has(item.id));
  if (remaining.length > 0) {
    if (process.platform !== 'win32') {
      if (mode === 'tts' && synthesizedCount === 0) {
        throw new Error('DRAMA_TTS_UNAVAILABLE:WinRT TTS requires Windows');
      }
      for (const item of remaining) byId.set(item.id, buildTimingEntry(item));
      if (synthesizedCount === 0) {
        engine = 'fallback-timing';
      }
    } else {
      try {
        const uncachedOffline = [];
        let cachedOfflineCount = 0;
        for (const item of remaining) {
          const cached = useCache ? getCachedVoiceClip(voiceCacheKey('windows-winrt-onecore', item)) : null;
          if (cached) {
            byId.set(item.id, { ...cached, id: item.id });
            cachedOfflineCount += 1;
            synthesizedCount += 1;
          } else {
            uncachedOffline.push(item);
          }
        }
        if (uncachedOffline.length > 0) {
          const offline = await synthesizeWithWinRtOffline(uncachedOffline, { timeoutMs, signal });
          for (const item of uncachedOffline) {
            const v = offline.byId.get(item.id);
            if (v) {
              byId.set(item.id, v);
              if (useCache) setCachedVoiceClip(voiceCacheKey('windows-winrt-onecore', item), v);
            }
          }
          synthesizedCount += offline.synthesizedCount;
          if (synthesizedCount === offline.synthesizedCount + cachedOfflineCount) {
            engine = offline.engine;
          } else if (offline.synthesizedCount + cachedOfflineCount > 0) {
            engine = `${engine}+${offline.engine}`;
          }
          if (offline.availableVoices.length > 0) {
            const seen = new Set(availableVoices.map((v) => v.name));
            for (const v of offline.availableVoices) {
              if (!seen.has(v.name)) {
                availableVoices.push(v);
                seen.add(v.name);
              }
            }
          }
        } else if (cachedOfflineCount > 0 && synthesizedCount === cachedOfflineCount) {
          engine = 'windows-winrt-onecore';
        }
      } catch (error) {
        if (mode === 'tts' && synthesizedCount === 0) {
          throw new Error(`DRAMA_TTS_FAILED:${error instanceof Error ? error.message : String(error ?? '')}`);
        }
        fallbackReason ??= `WinRT TTS fallback: ${error instanceof Error ? error.message : String(error ?? '')}`;
      }
    }
  }

  // 3. Ensure every line has at least timing + synthetic envelope
  for (const item of validLines) {
    if (!byId.has(item.id)) {
      byId.set(item.id, buildTimingEntry(item));
    }
  }

  return {
    engine: synthesizedCount > 0 ? engine : 'fallback-timing',
    synthesizedCount,
    totalLines: validLines.length,
    availableVoices,
    ...(fallbackFrom ? { fallbackFrom } : {}),
    ...(fallbackReason ? { fallbackReason, note: `Fallback from ${fallbackFrom || 'tts'}: ${fallbackReason}` } : {}),
    byId
  };
}
