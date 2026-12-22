/**
 * Dual-engine local read-only OCR tool (`ocr.extract_text`) for desktop screenshots.
 *
 * Engine resolution (`engine: "auto"`, default):
 *   1. RapidOCR (`RapidOCR-json` executable or Python `rapidocr_onnxruntime` / `rapidocr`)
 *      for highest accuracy on Chinese/English mixed UI, code, and dense screenshots.
 *   2. Windows native WinRT OCR (`Windows.Media.Ocr.OcrEngine`) as zero-dependency
 *      fallback on Windows when RapidOCR is not installed or fails.
 *
 * Security boundary:
 *   - Strictly read-only (`OBSERVE`): operates only on existing authorized image files,
 *     never captures the screen or modifies files.
 *   - Uses `resolveAuthorizedPath` + excluded/sensitive path checks matching
 *     `ReadonlyWorkspace.inspectBinary`.
 *   - Validates image magic bytes and file size before spawning any OCR backend.
 *   - Passes file paths via stdin JSON / argv / env variables (never interpolated into shell code).
 */

import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, open, readFile, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { FULL_ACCESS_PATH_GUIDANCE } from './access-mode-instructions.mjs';
import { insideRoot, resolveAuthorizedPath } from './filesystem-access.mjs';

export const OCR_SCHEMA_VERSION = 'dda.ocr.extract_text.v1';
export const MAX_OCR_IMAGE_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_OCR_CHARS = 12000;
export const MAX_OCR_CHARS = 24000;
export const MIN_OCR_CHARS = 100;
export const DEFAULT_OCR_TIMEOUT_MS = 20000;
export const MAX_OCR_TIMEOUT_MS = 60000;
export const MIN_OCR_TIMEOUT_MS = 1000;
export const MAX_OCR_LINES = 300;
const MAX_CHILD_STDOUT_BYTES = 2 * 1024 * 1024;
const MAX_CHILD_STDERR_BYTES = 64 * 1024;

const SENSITIVE_PATH = /(^|[\\/])(\.env(\.[^\\/]+)?|id_rsa|id_ed25519|.*secret.*|.*token.*|.*credential.*|.*password.*|\.(?:pem|key))$/i;
const CREDENTIAL_DIRS = /(^|[\\/])(\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.config[\\/]gcloud)(?:[\\/]|$)/i;
const ALLOWED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.bmp', '.webp', '.gif', '.tif', '.tiff']);
const LANGUAGE_TAG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/u;

export const OCR_ERROR_CODES = Object.freeze({
  NOT_FILE: 'OCR_IMAGE_NOT_FILE',
  IMAGE_TOO_LARGE: 'OCR_IMAGE_TOO_LARGE',
  UNSUPPORTED_FORMAT: 'OCR_UNSUPPORTED_FORMAT',
  ENGINE_UNAVAILABLE: 'OCR_ENGINE_UNAVAILABLE',
  LANGUAGE_UNAVAILABLE: 'OCR_LANGUAGE_UNAVAILABLE',
  EXECUTION_FAILED: 'OCR_EXECUTION_FAILED',
  TIMEOUT: 'OCR_TIMEOUT',
  INVALID_LANGUAGE: 'OCR_INVALID_LANGUAGE'
});

export class OcrError extends Error {
  constructor(code, message = '', details) {
    super(message ? `${code}:${message}` : code);
    this.name = 'OcrError';
    this.code = code;
    if (details && typeof details === 'object' && !Array.isArray(details)) {
      this.details = details;
    }
  }
}

const failOcr = (code, message, details) => {
  throw new OcrError(code, message, details);
};

export const OCR_EXTRACT_TEXT_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    path: {
      type: 'string',
      minLength: 1,
      maxLength: 512,
      description: 'Path to an existing screenshot or image file (.png, .jpg, .jpeg, .bmp, .webp, .gif, .tif, .tiff).'
    },
    engine: {
      type: 'string',
      enum: ['auto', 'rapidocr', 'winrt'],
      description: 'OCR backend selection: "auto" (default: prefer RapidOCR, fall back to Windows WinRT OCR), "rapidocr", or "winrt".'
    },
    language: {
      type: 'string',
      minLength: 2,
      maxLength: 32,
      description: 'Optional BCP-47 language tag for Windows WinRT OCR (e.g. "zh-Hans-CN", "en-US"). Ignored when RapidOCR is used.'
    },
    includeBoxes: {
      type: 'boolean',
      description: 'Include per-line pixel bounding boxes [x, y, width, height] (default false to keep output compact).'
    },
    maxChars: {
      type: 'integer',
      minimum: MIN_OCR_CHARS,
      maximum: MAX_OCR_CHARS,
      description: 'Maximum characters of extracted text to return (default 12000).'
    },
    timeoutMs: {
      type: 'integer',
      minimum: MIN_OCR_TIMEOUT_MS,
      maximum: MAX_OCR_TIMEOUT_MS,
      description: 'Maximum OCR execution timeout in milliseconds (default 20000).'
    }
  },
  required: ['path'],
  additionalProperties: false
});

export const OCR_EXTRACT_TEXT_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    schemaVersion: { type: 'string' },
    path: { type: 'string' },
    engine: { type: 'string', enum: ['rapidocr', 'winrt'] },
    engineDetail: { type: 'string', enum: ['rapidocr-json', 'rapidocr-python', 'winrt-ocr'] },
    fallbackUsed: { type: 'boolean' },
    fallbackReason: { type: 'string' },
    language: { type: 'string' },
    image: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['png', 'jpeg', 'bmp', 'webp', 'gif', 'tiff'] },
        sizeBytes: { type: 'integer', minimum: 0 },
        sha256: { type: 'string' },
        width: { type: 'integer', minimum: 1 },
        height: { type: 'integer', minimum: 1 }
      },
      required: ['format', 'sizeBytes', 'sha256'],
      additionalProperties: false
    },
    text: { type: 'string' },
    truncated: { type: 'boolean' },
    lineCount: { type: 'integer', minimum: 0 },
    lines: {
      type: 'array',
      maxItems: MAX_OCR_LINES,
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          score: { type: 'number', minimum: 0, maximum: 1 },
          box: {
            type: 'array',
            minItems: 4,
            maxItems: 4,
            items: { type: 'integer', minimum: 0 }
          }
        },
        required: ['text'],
        additionalProperties: false
      }
    }
  },
  required: [
    'ok',
    'schemaVersion',
    'path',
    'engine',
    'engineDetail',
    'fallbackUsed',
    'image',
    'text',
    'truncated',
    'lineCount',
    'lines'
  ],
  additionalProperties: false
});

/**
 * Inspect the leading bytes of an image buffer to verify it is a supported image format
 * and opportunistically extract pixel dimensions for PNG/BMP/GIF headers.
 */
export function detectImageFormat(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    const info = { format: 'png' };
    if (buffer.length >= 24 && buffer.toString('ascii', 12, 16) === 'IHDR') {
      const width = buffer.readUInt32BE(16);
      const height = buffer.readUInt32BE(20);
      if (width > 0 && height > 0) {
        info.width = width;
        info.height = height;
      }
    }
    return info;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { format: 'jpeg' };
  }

  // BMP: 42 4D
  if (buffer[0] === 0x42 && buffer[1] === 0x4d) {
    const info = { format: 'bmp' };
    if (buffer.length >= 26) {
      const width = Math.abs(buffer.readInt32LE(18));
      const height = Math.abs(buffer.readInt32LE(22));
      if (width > 0 && height > 0) {
        info.width = width;
        info.height = height;
      }
    }
    return info;
  }

  // GIF: GIF87a / GIF89a
  if (
    buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38
    && (buffer[4] === 0x37 || buffer[4] === 0x39) && buffer[5] === 0x61
  ) {
    const info = { format: 'gif' };
    const width = buffer.readUInt16LE(6);
    const height = buffer.readUInt16LE(8);
    if (width > 0 && height > 0) {
      info.width = width;
      info.height = height;
    }
    return info;
  }

  // WEBP: RIFF....WEBP
  if (
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46
    && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) {
    return { format: 'webp' };
  }

  // TIFF: II*\0 or MM\0*
  if (
    (buffer[0] === 0x49 && buffer[1] === 0x49 && buffer[2] === 0x2a && buffer[3] === 0x00)
    || (buffer[0] === 0x4d && buffer[1] === 0x4d && buffer[2] === 0x00 && buffer[3] === 0x2a)
  ) {
    return { format: 'tiff' };
  }

  return null;
}

/**
 * Windows WinRT OCR inserts single spaces between adjacent CJK characters
 * (e.g. "桌 面 截 图"). Collapse those artificial gaps while keeping normal
 * Latin/ASCII word boundaries intact.
 */
export function normalizeWinRtCjkSpacing(text) {
  if (typeof text !== 'string' || !text) return '';
  return text
    .replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[ \t]+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu, '$1')
    .replace(/[ \t]+([，。！？；：、）】》」』])/gu, '$1')
    .replace(/([，。！？；：、])[ \t]+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu, '$1')
    .replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[ \t]+([（【《「『])/gu, '$1$2')
    .replace(/([（【《「『])[ \t]+/gu, '$1')
    .trim();
}

/**
 * Convert a 4-point polygon `[[x1, y1], [x2, y2], [x3, y3], [x4, y4]]`
 * (or flat `[x, y, w, h]`) to an axis-aligned integer `[x, y, width, height]` box.
 */
export function polygonToBox(rawBox) {
  if (!Array.isArray(rawBox) || rawBox.length === 0) return undefined;
  if (rawBox.length === 4 && rawBox.every((value) => typeof value === 'number' && Number.isFinite(value))) {
    const x = Math.max(0, Math.round(rawBox[0]));
    const y = Math.max(0, Math.round(rawBox[1]));
    const w = Math.max(0, Math.round(rawBox[2]));
    const h = Math.max(0, Math.round(rawBox[3]));
    return [x, y, w, h];
  }
  const xs = [];
  const ys = [];
  for (const point of rawBox) {
    if (!Array.isArray(point) || point.length < 2) return undefined;
    const px = Number(point[0]);
    const py = Number(point[1]);
    if (!Number.isFinite(px) || !Number.isFinite(py)) return undefined;
    xs.push(px);
    ys.push(py);
  }
  if (xs.length === 0) return undefined;
  const minX = Math.max(0, Math.round(Math.min(...xs)));
  const minY = Math.max(0, Math.round(Math.min(...ys)));
  const maxX = Math.max(minX, Math.round(Math.max(...xs)));
  const maxY = Math.max(minY, Math.round(Math.max(...ys)));
  return [minX, minY, maxX - minX, maxY - minY];
}

const normalizeScore = (rawScore) => {
  const numeric = Number(rawScore);
  if (!Number.isFinite(numeric)) return undefined;
  const clamped = Math.min(1, Math.max(0, numeric));
  return Math.round(clamped * 10000) / 10000;
};

/**
 * Parse stdout produced by `RapidOCR-json` (interactive stdin or single-shot JSON mode).
 * RapidOCR-json emits startup banners before the JSON response line:
 *   - code 100: recognition succeeded (`data` is array of `{ box, score, text }`)
 *   - code 101: image valid, no text found
 *   - other codes: error message in `data`
 */
export function parseRapidOcrJsonOutput(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  let payload = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const candidate = lines[i];
    if (!candidate.startsWith('{') || !candidate.endsWith('}')) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && typeof parsed.code === 'number') {
        payload = parsed;
        break;
      }
    } catch {
      // Ignore non-JSON banner lines.
    }
  }
  if (!payload) {
    failOcr(OCR_ERROR_CODES.EXECUTION_FAILED, 'RapidOCR-json did not return a JSON payload');
  }
  if (payload.code === 101) {
    return { lines: [] };
  }
  if (payload.code !== 100) {
    const detail = typeof payload.data === 'string' ? payload.data.slice(0, 200) : `code=${payload.code}`;
    failOcr(OCR_ERROR_CODES.EXECUTION_FAILED, `RapidOCR-json returned error (${detail})`);
  }
  const items = Array.isArray(payload.data) ? payload.data : [];
  const normalized = [];
  for (const item of items) {
    const text = typeof item?.text === 'string' ? item.text.trim() : '';
    if (!text) continue;
    const entry = { text };
    const score = normalizeScore(item?.score);
    if (score !== undefined) entry.score = score;
    const box = polygonToBox(item?.box);
    if (box) entry.box = box;
    normalized.push(entry);
  }
  return { lines: normalized };
}

const isReadableFile = async (candidatePath) => {
  if (!candidatePath || typeof candidatePath !== 'string') return false;
  try {
    await access(candidatePath, fsConstants.R_OK);
    const info = await stat(candidatePath);
    return info.isFile();
  } catch {
    return false;
  }
};

const findExecutableOnPath = async (names, env = process.env) => {
  const pathEnv = env.PATH ?? env.Path ?? '';
  const separator = process.platform === 'win32' ? ';' : ':';
  const dirs = String(pathEnv).split(separator).map((part) => part.trim()).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (await isReadableFile(candidate)) return candidate;
    }
  }
  return null;
};

const spawnBounded = (command, args, {
  cwd,
  env,
  stdinText,
  timeoutMs = DEFAULT_OCR_TIMEOUT_MS
} = {}) => new Promise((resolvePromise, rejectPromise) => {
  let stdout = Buffer.alloc(0);
  let stderr = Buffer.alloc(0);
  let settled = false;
  let timedOut = false;

  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });

  const finish = (err, result) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (err) rejectPromise(err);
    else resolvePromise(result);
  };

  const timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill();
    } catch {
      // Ignore kill race.
    }
    finish(new OcrError(OCR_ERROR_CODES.TIMEOUT, `OCR backend timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  timer.unref?.();

  child.stdout?.on('data', (chunk) => {
    if (stdout.length >= MAX_CHILD_STDOUT_BYTES) return;
    const remaining = MAX_CHILD_STDOUT_BYTES - stdout.length;
    stdout = Buffer.concat([stdout, chunk.subarray(0, remaining)]);
  });

  child.stderr?.on('data', (chunk) => {
    if (stderr.length >= MAX_CHILD_STDERR_BYTES) return;
    const remaining = MAX_CHILD_STDERR_BYTES - stderr.length;
    stderr = Buffer.concat([stderr, chunk.subarray(0, remaining)]);
  });

  child.on('error', (error) => {
    finish(new OcrError(OCR_ERROR_CODES.EXECUTION_FAILED, error?.message || 'failed to spawn OCR backend'));
  });

  child.on('close', (code) => {
    if (timedOut) return;
    finish(null, {
      exitCode: typeof code === 'number' ? code : -1,
      stdout: stdout.toString('utf8'),
      stderr: stderr.toString('utf8')
    });
  });

  if (stdinText !== undefined && child.stdin) {
    child.stdin.on('error', () => {});
    child.stdin.end(stdinText, 'utf8');
  } else {
    child.stdin?.end();
  }
});

// Static Python script supporting both `rapidocr_onnxruntime` (v1) and `rapidocr` (v2+).
// Image path is passed exclusively via sys.argv[1].
const PYTHON_RAPIDOCR_SCRIPT = [
  'import json, sys',
  'img_path = sys.argv[1]',
  'engine = None',
  'try:',
  '    from rapidocr_onnxruntime import RapidOCR',
  '    engine = RapidOCR()',
  'except Exception:',
  '    from rapidocr import RapidOCR',
  '    engine = RapidOCR()',
  'res = engine(img_path)',
  'lines = []',
  'if isinstance(res, tuple) and len(res) >= 1:',
  '    items = res[0] or []',
  '    for item in items:',
  '        if len(item) >= 2:',
  '            box = item[0].tolist() if hasattr(item[0], "tolist") else item[0]',
  '            text = str(item[1])',
  '            score = float(item[2]) if len(item) >= 3 and item[2] is not None else None',
  '            lines.append({"text": text, "score": score, "box": box})',
  'elif hasattr(res, "txts") and res.txts:',
  '    boxes = getattr(res, "boxes", None)',
  '    scores = getattr(res, "scores", None)',
  '    for idx, txt in enumerate(res.txts):',
  '        box = None',
  '        if boxes is not None and idx < len(boxes):',
  '            b = boxes[idx]',
  '            box = b.tolist() if hasattr(b, "tolist") else b',
  '        score = float(scores[idx]) if scores is not None and idx < len(scores) and scores[idx] is not None else None',
  '        lines.append({"text": str(txt), "score": score, "box": box})',
  'print(json.dumps({"lines": lines}, ensure_ascii=False))'
].join('\n');

const PYTHON_RAPIDOCR_PROBE_SCRIPT = [
  'import importlib.util, sys',
  'ok = bool(importlib.util.find_spec("rapidocr_onnxruntime") or importlib.util.find_spec("rapidocr"))',
  'sys.exit(0 if ok else 3)'
].join('\n');

// Static Windows PowerShell WinRT OCR script.
// Image path and optional language tag are passed exclusively via environment variables.
const WINRT_OCR_POWERSHELL_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]

Function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}

[void][Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapTransform, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapAlphaMode, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.ExifOrientationMode, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.ColorManagementMode, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]

$imagePath = $env:DDA_OCR_IMAGE_PATH
$requestedLang = $env:DDA_OCR_LANGUAGE
if ([string]::IsNullOrWhiteSpace($imagePath)) {
  throw 'OCR_MISSING_PATH'
}

$engine = $null
if (-not [string]::IsNullOrWhiteSpace($requestedLang)) {
  $langObj = [Windows.Globalization.Language]::new($requestedLang)
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($langObj)
  if ($null -eq $engine) {
    $avail = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })
    [ordered]@{
      error = 'OCR_LANGUAGE_UNAVAILABLE'
      requested = $requestedLang
      available = $avail
    } | ConvertTo-Json -Compress -Depth 4
    exit 0
  }
} else {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if ($null -eq $engine) {
    $langs = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
    if ($langs.Count -gt 0) {
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($langs[0])
    }
  }
  if ($null -eq $engine) {
    [ordered]@{
      error = 'OCR_ENGINE_UNAVAILABLE'
      available = @()
    } | ConvertTo-Json -Compress -Depth 4
    exit 0
  }
}

$stream = $null
$softBmp = $null
try {
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imagePath)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $origW = [int]$decoder.PixelWidth
  $origH = [int]$decoder.PixelHeight
  $maxDim = [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
  $scale = 1.0
  if ($maxDim -gt 0 -and ($origW -gt $maxDim -or $origH -gt $maxDim)) {
    $scale = [Math]::Min($maxDim / [double]$origW, $maxDim / [double]$origH)
    $transform = [Windows.Graphics.Imaging.BitmapTransform]::new()
    $transform.ScaledWidth = [uint32][Math]::Max(1, [Math]::Floor($origW * $scale))
    $transform.ScaledHeight = [uint32][Math]::Max(1, [Math]::Floor($origH * $scale))
    $softBmp = Await ($decoder.GetSoftwareBitmapAsync(
      [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
      [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied,
      $transform,
      [Windows.Graphics.Imaging.ExifOrientationMode]::RespectExifOrientation,
      [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage
    )) ([Windows.Graphics.Imaging.SoftwareBitmap])
  } else {
    $softBmp = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  }

  $result = Await ($engine.RecognizeAsync($softBmp)) ([Windows.Media.Ocr.OcrResult])
  $invScale = if ($scale -gt 0) { 1.0 / $scale } else { 1.0 }
  $lines = @()
  foreach ($line in $result.Lines) {
    $minX = [double]::PositiveInfinity
    $minY = [double]::PositiveInfinity
    $maxX = [double]::NegativeInfinity
    $maxY = [double]::NegativeInfinity
    foreach ($word in $line.Words) {
      $r = $word.BoundingRect
      if ($r.X -lt $minX) { $minX = $r.X }
      if ($r.Y -lt $minY) { $minY = $r.Y }
      if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
      if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
    }
    $entry = [ordered]@{ text = $line.Text }
    if (-not [double]::IsInfinity($minX)) {
      $bx = [int][Math]::Max(0, [Math]::Round($minX * $invScale))
      $by = [int][Math]::Max(0, [Math]::Round($minY * $invScale))
      $bw = [int][Math]::Max(0, [Math]::Round(($maxX - $minX) * $invScale))
      $bh = [int][Math]::Max(0, [Math]::Round(($maxY - $minY) * $invScale))
      $entry.box = @($bx, $by, $bw, $bh)
    }
    $lines += $entry
  }

  [ordered]@{
    language = $engine.RecognizerLanguage.LanguageTag
    width = $origW
    height = $origH
    lines = $lines
  } | ConvertTo-Json -Compress -Depth 6
} finally {
  if ($null -ne $softBmp) { $softBmp.Dispose() }
  if ($null -ne $stream) { $stream.Dispose() }
}
`;

const encodePowerShellUtf16 = (script) => Buffer.from(script, 'utf16le').toString('base64');
const ENCODED_WINRT_SCRIPT = encodePowerShellUtf16(WINRT_OCR_POWERSHELL_SCRIPT);

const pythonProbeCache = new Map();

const defaultDiscoverRapidOcr = async ({ env = process.env, rapidOcrJsonPath, rapidOcrPythonPath } = {}) => {
  // 1. RapidOCR-json binary
  const explicitJsonPath = rapidOcrJsonPath || env.DDA_RAPIDOCR_JSON_PATH;
  if (explicitJsonPath && await isReadableFile(explicitJsonPath)) {
    return { kind: 'rapidocr-json', executable: resolve(explicitJsonPath) };
  }

  const localAppData = env.LOCALAPPDATA ?? env.APPDATA;
  if (localAppData) {
    const exeName = process.platform === 'win32' ? 'RapidOCR-json.exe' : 'RapidOCR-json';
    const managedCandidate = join(localAppData, 'hmCodex', 'tools', 'RapidOCR-json', exeName);
    if (await isReadableFile(managedCandidate)) {
      return { kind: 'rapidocr-json', executable: managedCandidate };
    }
  }

  const pathBinary = await findExecutableOnPath(
    process.platform === 'win32'
      ? ['RapidOCR-json.exe', 'rapidocr-json.exe']
      : ['RapidOCR-json', 'rapidocr-json'],
    env
  );
  if (pathBinary) {
    return { kind: 'rapidocr-json', executable: pathBinary };
  }

  // 2. Python rapidocr_onnxruntime / rapidocr
  const pythonCandidates = [];
  if (rapidOcrPythonPath) pythonCandidates.push(rapidOcrPythonPath);
  if (env.DDA_RAPIDOCR_PYTHON) pythonCandidates.push(env.DDA_RAPIDOCR_PYTHON);
  const pathPython = await findExecutableOnPath(
    process.platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python'],
    env
  );
  if (pathPython) pythonCandidates.push(pathPython);

  for (const py of pythonCandidates) {
    if (!py) continue;
    const key = resolve(py);
    if (pythonProbeCache.has(key)) {
      if (pythonProbeCache.get(key) === true) {
        return { kind: 'rapidocr-python', executable: key };
      }
      continue;
    }
    if (!await isReadableFile(key)) {
      pythonProbeCache.set(key, false);
      continue;
    }
    try {
      const probe = await spawnBounded(key, ['-c', PYTHON_RAPIDOCR_PROBE_SCRIPT], {
        env: { ...env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
        timeoutMs: 5000
      });
      const available = probe.exitCode === 0;
      pythonProbeCache.set(key, available);
      if (available) {
        return { kind: 'rapidocr-python', executable: key };
      }
    } catch {
      pythonProbeCache.set(key, false);
    }
  }

  return null;
};

const defaultRunRapidOcr = async ({ imagePath, timeoutMs, env = process.env, target }) => {
  if (!target) {
    failOcr(OCR_ERROR_CODES.ENGINE_UNAVAILABLE, 'RapidOCR is not installed');
  }
  if (target.kind === 'rapidocr-json') {
    const result = await spawnBounded(target.executable, [], {
      cwd: dirname(target.executable),
      env,
      stdinText: `${JSON.stringify({ image_path: imagePath })}\n`,
      timeoutMs
    });
    if (result.exitCode !== 0 && !result.stdout.trim()) {
      failOcr(
        OCR_ERROR_CODES.EXECUTION_FAILED,
        `RapidOCR-json exited with code ${result.exitCode}: ${result.stderr.trim().slice(0, 200)}`
      );
    }
    const parsed = parseRapidOcrJsonOutput(result.stdout);
    return {
      engine: 'rapidocr',
      engineDetail: 'rapidocr-json',
      lines: parsed.lines
    };
  }

  const result = await spawnBounded(target.executable, ['-c', PYTHON_RAPIDOCR_SCRIPT, imagePath], {
    env: { ...env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    timeoutMs
  });
  if (result.exitCode !== 0) {
    failOcr(
      OCR_ERROR_CODES.EXECUTION_FAILED,
      `rapidocr python exited with code ${result.exitCode}: ${result.stderr.trim().slice(0, 200)}`
    );
  }
  let parsed;
  try {
    const lastJson = result.stdout.trim().split(/\r?\n/u).reverse().find((line) => line.trim().startsWith('{'));
    parsed = JSON.parse(lastJson || result.stdout);
  } catch {
    failOcr(OCR_ERROR_CODES.EXECUTION_FAILED, 'rapidocr python returned invalid JSON');
  }
  const lines = [];
  for (const item of Array.isArray(parsed?.lines) ? parsed.lines : []) {
    const text = typeof item?.text === 'string' ? item.text.trim() : '';
    if (!text) continue;
    const entry = { text };
    const score = normalizeScore(item?.score);
    if (score !== undefined) entry.score = score;
    const box = polygonToBox(item?.box);
    if (box) entry.box = box;
    lines.push(entry);
  }
  return {
    engine: 'rapidocr',
    engineDetail: 'rapidocr-python',
    lines
  };
};

const defaultRunWinRtOcr = async ({ imagePath, language, timeoutMs, env = process.env, platform = process.platform }) => {
  if (platform !== 'win32') {
    failOcr(OCR_ERROR_CODES.ENGINE_UNAVAILABLE, 'Windows WinRT OCR is only available on Windows');
  }
  const childEnv = {
    ...env,
    DDA_OCR_IMAGE_PATH: imagePath,
    DDA_OCR_LANGUAGE: language ?? ''
  };
  const result = await spawnBounded(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ENCODED_WINRT_SCRIPT],
    { env: childEnv, timeoutMs }
  );
  if (result.exitCode !== 0) {
    failOcr(
      OCR_ERROR_CODES.EXECUTION_FAILED,
      `Windows WinRT OCR exited with code ${result.exitCode}: ${result.stderr.trim().slice(0, 200)}`
    );
  }
  let parsed;
  try {
    const raw = result.stdout.replace(/^\uFEFF/u, '').trim();
    const jsonLine = raw.split(/\r?\n/u).reverse().find((line) => line.trim().startsWith('{')) ?? raw;
    parsed = JSON.parse(jsonLine);
  } catch {
    failOcr(OCR_ERROR_CODES.EXECUTION_FAILED, 'Windows WinRT OCR returned invalid JSON');
  }

  if (parsed?.error === 'OCR_LANGUAGE_UNAVAILABLE') {
    const available = Array.isArray(parsed.available) ? parsed.available.join(', ') : '';
    failOcr(
      OCR_ERROR_CODES.LANGUAGE_UNAVAILABLE,
      `WinRT OCR language "${parsed.requested}" is not installed (available: ${available || 'none'})`,
      { requested: parsed.requested, available: Array.isArray(parsed.available) ? parsed.available : [] }
    );
  }
  if (parsed?.error === 'OCR_ENGINE_UNAVAILABLE') {
    failOcr(OCR_ERROR_CODES.ENGINE_UNAVAILABLE, 'No Windows WinRT OCR language pack is installed');
  }

  const lines = [];
  for (const item of Array.isArray(parsed?.lines) ? parsed.lines : []) {
    const cleaned = normalizeWinRtCjkSpacing(typeof item?.text === 'string' ? item.text : '');
    if (!cleaned) continue;
    const entry = { text: cleaned };
    const box = polygonToBox(item?.box);
    if (box) entry.box = box;
    lines.push(entry);
  }

  return {
    engine: 'winrt',
    engineDetail: 'winrt-ocr',
    language: typeof parsed?.language === 'string' ? parsed.language : undefined,
    width: Number.isInteger(parsed?.width) && parsed.width > 0 ? parsed.width : undefined,
    height: Number.isInteger(parsed?.height) && parsed.height > 0 ? parsed.height : undefined,
    lines
  };
};

const formatBoundedOcrLines = (rawLines, { includeBoxes = false, maxChars = DEFAULT_MAX_OCR_CHARS } = {}) => {
  const cleanLines = [];
  for (const item of Array.isArray(rawLines) ? rawLines : []) {
    const text = typeof item?.text === 'string' ? item.text.trim() : '';
    if (!text) continue;
    const entry = { text };
    if (typeof item?.score === 'number' && Number.isFinite(item.score)) {
      entry.score = normalizeScore(item.score);
    }
    if (includeBoxes && Array.isArray(item?.box)) {
      const box = polygonToBox(item.box);
      if (box) entry.box = box;
    }
    cleanLines.push(entry);
  }

  const fullText = cleanLines.map((line) => line.text).join('\n');
  let truncated = false;
  let text = fullText;
  if (text.length > maxChars) {
    text = text.slice(0, maxChars);
    truncated = true;
  }

  const boundedLines = [];
  let charBudget = maxChars;
  for (const line of cleanLines) {
    if (boundedLines.length >= MAX_OCR_LINES || charBudget <= 0) {
      truncated = true;
      break;
    }
    if (line.text.length > charBudget) {
      boundedLines.push({ ...line, text: line.text.slice(0, charBudget) });
      truncated = true;
      break;
    }
    boundedLines.push(line);
    charBudget -= (line.text.length + 1);
  }

  return {
    text,
    truncated,
    lineCount: cleanLines.length,
    lines: boundedLines
  };
};

const resolveAuthorizedImage = async (requestedPath, {
  workspaceRoot,
  getAccessMode,
  protectedPaths = [],
  excludedPaths = []
}) => {
  const resolved = await resolveAuthorizedPath(requestedPath, {
    workspaceRoot,
    getAccessMode,
    protectedPaths: [...protectedPaths, ...excludedPaths],
    allowEmpty: false
  });
  const key = resolved.path ?? requestedPath;
  if (excludedPaths.some((excluded) => typeof excluded === 'string' && excluded && insideRoot(excluded, resolved.absolutePath))) {
    throw new Error(`WORKSPACE_EXCLUDED_PATH:${key}`);
  }
  if ([requestedPath, key].some((value) => SENSITIVE_PATH.test(value) || CREDENTIAL_DIRS.test(value))) {
    throw new Error('WORKSPACE_SENSITIVE_PATH');
  }

  const info = await stat(resolved.absolutePath);
  if (!info.isFile()) {
    failOcr(OCR_ERROR_CODES.NOT_FILE, `path is not a regular file: ${key}`);
  }
  if (info.size <= 0) {
    failOcr(OCR_ERROR_CODES.UNSUPPORTED_FORMAT, `image file is empty: ${key}`);
  }
  if (info.size > MAX_OCR_IMAGE_BYTES) {
    failOcr(OCR_ERROR_CODES.IMAGE_TOO_LARGE, `image exceeds ${MAX_OCR_IMAGE_BYTES} byte limit`);
  }

  const ext = extname(resolved.absolutePath).toLowerCase();
  if (ext && !ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    failOcr(OCR_ERROR_CODES.UNSUPPORTED_FORMAT, `unsupported image extension "${ext}"`);
  }

  const handle = await open(resolved.absolutePath, 'r');
  let header;
  try {
    header = Buffer.alloc(Math.min(32, info.size));
    await handle.read(header, 0, header.length, 0);
  } finally {
    await handle.close();
  }
  const detected = detectImageFormat(header);
  if (!detected) {
    failOcr(OCR_ERROR_CODES.UNSUPPORTED_FORMAT, `file is not a valid supported image (PNG/JPEG/BMP/WEBP/GIF/TIFF): ${key}`);
  }

  const bytes = await readFile(resolved.absolutePath);
  const sha256 = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

  return {
    displayPath: resolved.path ?? resolved.absolutePath,
    absolutePath: resolved.absolutePath,
    sizeBytes: info.size,
    sha256,
    format: detected.format,
    width: detected.width,
    height: detected.height
  };
};

/**
 * Create a dual-engine local OCR extractor bound to DDA's path authorization policy.
 */
export function createOcrExtractor({
  workspaceRoot,
  getWorkspaceRoot,
  getAccessMode,
  protectedPaths = [],
  excludedPaths = [],
  rapidOcrJsonPath,
  rapidOcrPythonPath,
  env = process.env,
  platform = process.platform,
  discoverRapidOcr = defaultDiscoverRapidOcr,
  runRapidOcr = defaultRunRapidOcr,
  runWinRtOcr = defaultRunWinRtOcr
} = {}) {
  const resolveRoot = () => {
    const live = typeof getWorkspaceRoot === 'function' ? getWorkspaceRoot() : workspaceRoot;
    if (typeof live === 'string' && isAbsolute(live)) return live;
    return workspaceRoot;
  };

  const extractText = async (input = {}) => {
    const requestedPath = input?.path;
    const enginePreference = input?.engine ?? 'auto';
    const language = input?.language;
    const includeBoxes = input?.includeBoxes === true;
    const maxChars = Number.isInteger(input?.maxChars) ? input.maxChars : DEFAULT_MAX_OCR_CHARS;
    const timeoutMs = Number.isInteger(input?.timeoutMs) ? input.timeoutMs : DEFAULT_OCR_TIMEOUT_MS;

    if (language !== undefined && !LANGUAGE_TAG_RE.test(language)) {
      failOcr(OCR_ERROR_CODES.INVALID_LANGUAGE, `invalid BCP-47 language tag "${language}"`);
    }

    const image = await resolveAuthorizedImage(requestedPath, {
      workspaceRoot: resolveRoot(),
      getAccessMode,
      protectedPaths,
      excludedPaths
    });

    let ocrOutcome;
    let fallbackUsed = false;
    let fallbackReason;

    if (enginePreference === 'winrt') {
      ocrOutcome = await runWinRtOcr({
        imagePath: image.absolutePath,
        language,
        timeoutMs,
        env,
        platform
      });
    } else {
      const rapidTarget = await discoverRapidOcr({ env, rapidOcrJsonPath, rapidOcrPythonPath });
      if (rapidTarget) {
        try {
          ocrOutcome = await runRapidOcr({
            imagePath: image.absolutePath,
            timeoutMs,
            env,
            target: rapidTarget
          });
        } catch (error) {
          if (enginePreference === 'rapidocr' || platform !== 'win32') {
            throw error;
          }
          fallbackUsed = true;
          fallbackReason = `RAPIDOCR_FAILED:${error?.code || 'ERROR'}`;
          ocrOutcome = await runWinRtOcr({
            imagePath: image.absolutePath,
            language,
            timeoutMs,
            env,
            platform
          });
        }
      } else if (enginePreference === 'rapidocr') {
        failOcr(
          OCR_ERROR_CODES.ENGINE_UNAVAILABLE,
          'RapidOCR not found; install RapidOCR-json (set DDA_RAPIDOCR_JSON_PATH) or `pip install rapidocr-onnxruntime`'
        );
      } else if (platform === 'win32') {
        fallbackUsed = true;
        fallbackReason = 'RAPIDOCR_UNAVAILABLE';
        ocrOutcome = await runWinRtOcr({
          imagePath: image.absolutePath,
          language,
          timeoutMs,
          env,
          platform
        });
      } else {
        failOcr(
          OCR_ERROR_CODES.ENGINE_UNAVAILABLE,
          'No local OCR engine available; install RapidOCR-json (DDA_RAPIDOCR_JSON_PATH) or `pip install rapidocr-onnxruntime`'
        );
      }
    }

    const formatted = formatBoundedOcrLines(ocrOutcome.lines, { includeBoxes, maxChars });
    const imageMeta = {
      format: image.format,
      sizeBytes: image.sizeBytes,
      sha256: image.sha256,
      ...(Number.isInteger(ocrOutcome.width ?? image.width) ? { width: ocrOutcome.width ?? image.width } : {}),
      ...(Number.isInteger(ocrOutcome.height ?? image.height) ? { height: ocrOutcome.height ?? image.height } : {})
    };

    return {
      ok: true,
      schemaVersion: OCR_SCHEMA_VERSION,
      path: image.displayPath,
      engine: ocrOutcome.engine,
      engineDetail: ocrOutcome.engineDetail,
      fallbackUsed,
      ...(fallbackReason ? { fallbackReason } : {}),
      ...(ocrOutcome.language ? { language: ocrOutcome.language } : {}),
      image: imageMeta,
      text: formatted.text,
      truncated: formatted.truncated,
      lineCount: formatted.lineCount,
      lines: formatted.lines
    };
  };

  return { extractText };
}

/**
 * Register the read-only `ocr.extract_text` tool on a DDA ToolRegistry.
 */
export function registerOcrTools(registry, options = {}) {
  const extractor = options.extractor ?? createOcrExtractor(options);
  registry.register({
    name: 'ocr.extract_text',
    description: 'Read-only local OCR for desktop screenshots and image files (.png, .jpg, .bmp, .webp, .gif, .tiff). Prefers RapidOCR when installed (RapidOCR-json or rapidocr-onnxruntime) and automatically falls back to Windows native WinRT OCR when RapidOCR is unavailable. Set includeBoxes:true to obtain per-line pixel coordinates [x, y, width, height]. Does not capture the screen or modify files. ' + FULL_ACCESS_PATH_GUIDANCE,
    readOnly: true,
    metadata: { actionClass: 'OBSERVE', available: true },
    inputSchema: OCR_EXTRACT_TEXT_INPUT_SCHEMA,
    outputSchema: OCR_EXTRACT_TEXT_OUTPUT_SCHEMA,
    handler: (input) => extractor.extractText(input)
  });
  return registry;
}

export const ocrToolsInternals = Object.freeze({
  clearPythonProbeCache: () => pythonProbeCache.clear()
});
