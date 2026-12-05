// Multi-role offline voice synthesis, WAV silence trimming, and lip-sync envelope
// extraction for dda's governed short-drama engine.
// Uses native Windows WinRT OneCore SpeechSynthesizer (Kangkang, Huihui, Yaoyao, etc.)
// with SSML prosody per character & emotion, requiring zero external APIs or ffmpeg.

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const VOICE_PRESETS = Object.freeze({
  'male-lead': Object.freeze({
    id: 'male-lead',
    label: '沉稳男主',
    gender: 'male',
    lang: 'zh-CN',
    preferredVoices: ['Kangkang', 'Yunxi', 'Yunjian', 'David', 'Huihui'],
    rate: 1.08,
    pitch: '-2%',
    eq: 'warm'
  }),
  'male-deep': Object.freeze({
    id: 'male-deep',
    label: '低沉男声',
    gender: 'male',
    lang: 'zh-CN',
    preferredVoices: ['Kangkang', 'Yunjian', 'David', 'Huihui'],
    rate: 0.99,
    pitch: '-8%',
    eq: 'deep'
  }),
  'male-urgent': Object.freeze({
    id: 'male-urgent',
    label: '急促男声',
    gender: 'male',
    lang: 'zh-CN',
    preferredVoices: ['Kangkang', 'Yunxi', 'Huihui'],
    rate: 1.15,
    pitch: '+3%',
    eq: 'crisp'
  }),
  'female-lead': Object.freeze({
    id: 'female-lead',
    label: '灵动女主',
    gender: 'female',
    lang: 'zh-CN',
    preferredVoices: ['Yaoyao', 'Xiaoxiao', 'Huihui', 'Zira'],
    rate: 1.07,
    pitch: '+3%',
    eq: 'bright'
  }),
  'female-warm': Object.freeze({
    id: 'female-warm',
    label: '知性女声',
    gender: 'female',
    lang: 'zh-CN',
    preferredVoices: ['Huihui', 'Yaoyao', 'Xiaoxiao', 'Zira'],
    rate: 1.03,
    pitch: '-2%',
    eq: 'warm'
  }),
  'female-sharp': Object.freeze({
    id: 'female-sharp',
    label: '干练女声',
    gender: 'female',
    lang: 'zh-CN',
    preferredVoices: ['Huihui', 'Yaoyao', 'Zira'],
    rate: 1.13,
    pitch: '+5%',
    eq: 'crisp'
  }),
  ai: Object.freeze({
    id: 'ai',
    label: 'AI 智能体',
    gender: 'ai',
    lang: 'zh-CN',
    preferredVoices: ['Huihui', 'Yaoyao', 'Kangkang'],
    rate: 1.05,
    pitch: '+1%',
    eq: 'ai'
  }),
  narrator: Object.freeze({
    id: 'narrator',
    label: '电影旁白',
    gender: 'male',
    lang: 'zh-CN',
    preferredVoices: ['Kangkang', 'Huihui', 'Yaoyao'],
    rate: 0.97,
    pitch: '-6%',
    eq: 'cinema'
  }),
  'en-female': Object.freeze({
    id: 'en-female',
    label: 'English Female',
    gender: 'female',
    lang: 'en-US',
    preferredVoices: ['Zira', 'Jenny', 'Aria', 'Yaoyao', 'Huihui'],
    rate: 1.02,
    pitch: '0%',
    eq: 'bright'
  }),
  'en-male': Object.freeze({
    id: 'en-male',
    label: 'English Male',
    gender: 'male',
    lang: 'en-US',
    preferredVoices: ['David', 'Mark', 'Guy', 'Kangkang'],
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

export function resolveVoicePreset(voiceHint, { gender, type, role } = {}) {
  const key = String(voiceHint ?? '').trim().toLowerCase();
  if (key && VOICE_PRESETS[key]) return VOICE_PRESETS[key];
  if (type === 'ai' || gender === 'ai' || /agent|ai|system|bot|智能体|系统/iu.test(String(role ?? ''))) {
    return VOICE_PRESETS.ai;
  }
  if (gender === 'female') return VOICE_PRESETS['female-lead'];
  if (gender === 'male') return VOICE_PRESETS['male-lead'];
  return VOICE_PRESETS.narrator;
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

export function buildLineSsml(text, preset, emotion = 'neutral') {
  const delta = EMOTION_PROSODY[emotion] ?? EMOTION_PROSODY.neutral;
  const baseRate = Number(preset?.rate ?? 1.05);
  const rate = Math.max(0.75, Math.min(1.38, baseRate + delta.rateDelta));
  const basePitch = Number.parseInt(String(preset?.pitch ?? '0%').replace('%', ''), 10) || 0;
  const pitch = Math.max(-16, Math.min(16, basePitch + delta.pitchDelta));
  const pitchStr = `${pitch >= 0 ? '+' : ''}${pitch}%`;
  const lang = preset?.lang || 'zh-CN';
  const spoken = String(text ?? '')
    .replace(/\*\*([^*]+)\*\*/gu, '$1')
    .replace(/`([^`]+)`/gu, '$1')
    .trim();
  const escaped = escapeXml(spoken)
    .replace(/(……|…|——|—)/gu, '$1<break time="220ms"/>')
    .replace(/([，；])/gu, '$1<break time="120ms"/>');
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escapeXml(lang)}"><prosody rate="${rate.toFixed(2)}" pitch="${pitchStr}">${escaped}</prosody></speak>`;
}

/**
 * Parse a 16-bit PCM RIFF/WAVE buffer, trim leading/trailing silence,
 * compute exact duration and a 50ms RMS lip-sync envelope (0..100).
 */
export function analyzeAndTrimWav(buffer, {
  leadPadMs = 40,
  tailPadMs = 70,
  silenceThreshold = 0.012,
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
  const trimmedFrames = Math.max(1, endFrame - startFrame);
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
  buf.copy(out, 44, dataOffset + startFrame * bytesPerFrame, dataOffset + endFrame * bytesPerFrame);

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

/**
 * Batch-synthesize all spoken lines of a drama screenplay into trimmed WAV buffers
 * + real audio durations + 50ms lip-sync RMS envelopes.
 *
 * @param {Array<{ id: string, text: string, preset: object, emotion?: string }>} lines
 * @param {{ voiceMode?: 'auto'|'tts'|'silent', timeoutMs?: number, signal?: AbortSignal }} options
 */
export async function synthesizeDramaVoices(lines, {
  voiceMode = 'auto',
  timeoutMs = 45000,
  signal
} = {}) {
  const mode = String(voiceMode ?? 'auto').trim().toLowerCase();
  const validLines = (Array.isArray(lines) ? lines : []).filter((item) => item && String(item.text ?? '').trim());
  const byId = new Map();

  const buildFallback = (engine, note) => {
    for (const item of validLines) {
      const durationSec = estimateSpeechDurationSec(item.text, item.preset?.rate);
      const buckets = Math.max(8, Math.round(durationSec / 0.05));
      const envelope = Array.from({ length: buckets }, (_, idx) => {
        const phase = idx / Math.max(1, buckets - 1);
        const edge = Math.min(1, phase * 10, (1 - phase) * 10);
        const wave = 0.45 + 0.45 * Math.abs(Math.sin(idx * 0.72) * Math.cos(idx * 0.29));
        return Math.round(edge * wave * 85);
      });
      byId.set(item.id, {
        id: item.id,
        synthesized: false,
        wavBase64: null,
        durationSec,
        envelope,
        voiceName: null,
        eq: item.preset?.eq || 'warm'
      });
    }
    return {
      engine,
      synthesizedCount: 0,
      totalLines: validLines.length,
      availableVoices: [],
      ...(note ? { note } : {}),
      byId
    };
  };

  if (mode === 'silent' || validLines.length === 0) {
    return buildFallback('silent', mode === 'silent' ? 'Voice synthesis disabled (silent mode).' : undefined);
  }
  if (signal?.aborted) {
    return buildFallback('aborted', 'Voice synthesis aborted.');
  }
  if (process.platform !== 'win32') {
    if (mode === 'tts') throw new Error('DRAMA_TTS_UNAVAILABLE:WinRT TTS requires Windows');
    return buildFallback('fallback-timing', 'Native WinRT TTS is only available on Windows; using synchronized timing.');
  }

  const workDir = await mkdtemp(join(tmpdir(), `dda-drama-tts-${randomUUID().slice(0, 8)}-`));
  const scriptPath = join(workDir, 'synth.ps1');
  const jobPath = join(workDir, 'job.json');
  const resultPath = join(workDir, 'result.json');

  try {
    const jobItems = validLines.map((item, idx) => ({
      id: item.id,
      text: String(item.text).trim(),
      ssml: buildLineSsml(item.text, item.preset, item.emotion),
      lang: item.preset?.lang || 'zh-CN',
      preferredVoices: Array.isArray(item.preset?.preferredVoices) ? item.preset.preferredVoices : ['Kangkang', 'Huihui'],
      outPath: join(workDir, `line-${String(idx).padStart(4, '0')}.wav`)
    }));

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
    for (let i = 0; i < validLines.length; i += 1) {
      const item = validLines[i];
      const jobItem = jobItems[i];
      const meta = reportMap.get(item.id);
      try {
        const rawWav = await readFile(jobItem.outPath);
        const trimmed = analyzeAndTrimWav(rawWav);
        byId.set(item.id, {
          id: item.id,
          synthesized: true,
          wavBase64: trimmed.wavBuffer.toString('base64'),
          durationSec: trimmed.durationSec,
          envelope: trimmed.envelope,
          voiceName: meta?.voiceName || 'Windows OneCore',
          eq: item.preset?.eq || 'warm'
        });
        synthesizedCount += 1;
      } catch {
        const durationSec = estimateSpeechDurationSec(item.text, item.preset?.rate);
        byId.set(item.id, {
          id: item.id,
          synthesized: false,
          wavBase64: null,
          durationSec,
          envelope: [40, 65, 55, 35],
          voiceName: null,
          eq: item.preset?.eq || 'warm'
        });
      }
    }

    return {
      engine: rawReport.engine || 'windows-winrt-onecore',
      synthesizedCount,
      totalLines: validLines.length,
      availableVoices: Array.isArray(rawReport.availableVoices) ? rawReport.availableVoices : [],
      byId
    };
  } catch (error) {
    if (mode === 'tts') {
      throw new Error(`DRAMA_TTS_FAILED:${error instanceof Error ? error.message : String(error ?? '')}`);
    }
    return buildFallback('fallback-timing', `WinRT TTS fallback: ${error instanceof Error ? error.message : String(error ?? '')}`);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
