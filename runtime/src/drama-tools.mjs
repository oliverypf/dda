// Governed drama.build tool and CLI drama subcommand.
// Compiles structured short-drama screenplays into multi-voice, BGM+SFX-scored,
// 30fps animated H.264+AAC .mp4 / VP9+Opus .webm videos, self-contained interactive
// HTML5 masters, and synced .srt subtitles through dda's host lease & safety gates.

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { ACTIONS, CAPABILITIES, SAFETY_ERROR_CODES, SafetyError } from './runtime-safety-monitor.mjs';
import { argValue, hasFlag, positionalOperation } from './host/cli-args-and-commands.mjs';
import {
  DEFAULT_DRAMA_ASPECT,
  DEFAULT_DRAMA_THEME,
  DRAMA_ACTIONS,
  DRAMA_ASPECT_RATIOS,
  DRAMA_CAMERAS,
  DRAMA_EMOTIONS,
  DRAMA_HAIR_STYLES,
  DRAMA_MOODS,
  DRAMA_OUTFITS,
  DRAMA_PROP_KINDS,
  DRAMA_SETTINGS,
  DRAMA_SFX,
  DRAMA_SHOTS,
  DRAMA_THEMES,
  DRAMA_THEME_IDS,
  DRAMA_TRANSITIONS,
  MAX_DRAMA_BEATS_PER_SCENE,
  MAX_DRAMA_CHARACTERS,
  MAX_DRAMA_SCENES,
  auditDramaSpec,
  compileDrama,
  normalizeDramaSpec,
  renderDramaMasterHtml
} from './drama-builder.mjs';
import { VOICE_PRESETS, VOICE_PRESET_IDS, listLocalTtsVoices } from './drama-voice.mjs';
import { renderDramaVideo, verifyDramaMasterHtml } from './drama-renderer.mjs';

const MAX_DRAMA_VIDEO_BYTES = 160 * 1024 * 1024;
const sha256 = (value) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const normalizePathKey = (value) => (process.platform === 'win32' ? String(value).toLowerCase() : String(value));

const propLineSchema = {
  anyOf: [
    { type: 'string', maxLength: 140 },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        label: { type: 'string', maxLength: 40 },
        key: { type: 'string', maxLength: 40 },
        text: { type: 'string', maxLength: 140 },
        value: { type: 'string', maxLength: 140 },
        detail: { type: 'string', maxLength: 140 },
        tone: { type: 'string', enum: ['neutral', 'ok', 'danger', 'warn', 'info', 'dim'] },
        status: { type: 'string', enum: ['neutral', 'ok', 'danger', 'warn', 'info', 'dim'] }
      }
    }
  ]
};

const propSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', enum: [...DRAMA_PROP_KINDS] },
    type: { type: 'string', enum: [...DRAMA_PROP_KINDS] },
    title: { type: 'string', maxLength: 60 },
    heading: { type: 'string', maxLength: 60 },
    subtitle: { type: 'string', maxLength: 80 },
    status: { type: 'string', enum: ['info', 'ok', 'danger', 'warn'] },
    tone: { type: 'string', enum: ['info', 'ok', 'danger', 'warn'] },
    stamp: { type: 'string', maxLength: 40 },
    lines: { type: 'array', maxItems: 8, items: propLineSchema },
    items: { type: 'array', maxItems: 8, items: propLineSchema }
  }
};

const beatSchema = {
  type: 'object',
  required: ['text'],
  additionalProperties: false,
  properties: {
    speaker: { type: 'string', maxLength: 40, description: 'Character id (from spec.characters) or "narrator".' },
    who: { type: 'string', maxLength: 40 },
    target: { type: 'string', maxLength: 40, description: 'Optional character id being addressed (ensures speaker + addressee are framed together in two-shot/over-shoulder/split-screen).' },
    to: { type: 'string', maxLength: 40 },
    speakerName: { type: 'string', maxLength: 32 },
    text: { type: 'string', minLength: 1, maxLength: 180, description: 'Concise spoken line (8-28 CJK chars recommended for snappy short-drama rhythm).' },
    line: { type: 'string', minLength: 1, maxLength: 180 },
    subtitle: { type: 'string', maxLength: 180 },
    emotion: { type: 'string', enum: [...DRAMA_EMOTIONS] },
    action: { type: 'string', enum: [...DRAMA_ACTIONS], description: 'Character acting pose/gesture (e.g. typing, pointing, thinking, arms-crossed, phone, shocked-recoil, present, celebrate).' },
    pose: { type: 'string', enum: [...DRAMA_ACTIONS] },
    shot: { type: 'string', enum: [...DRAMA_SHOTS] },
    camera: { type: 'string', enum: [...DRAMA_CAMERAS] },
    sfx: { type: 'string', enum: [...DRAMA_SFX] },
    callout: { type: 'string', maxLength: 48, description: 'Optional floating dramatic keyword badge (e.g. "READ_ONLY", "FAIL CLOSED", "反转").' },
    badge: { type: 'string', maxLength: 48 },
    impactText: { type: 'string', maxLength: 24, description: 'Optional kinetic full-impact typography slam for climax beats (e.g. "驳回！", "FAIL CLOSED", "证据留痕").' },
    impact: { type: 'string', maxLength: 24 },
    focusProp: { type: 'boolean' },
    pauseAfterSec: { type: 'number', minimum: 0.15, maximum: 2.5 },
    propUpdate: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', maxLength: 60 },
        status: { type: 'string', enum: ['info', 'ok', 'danger', 'warn'] },
        stamp: { type: 'string', maxLength: 40 },
        appendLines: { type: 'array', maxItems: 4, items: propLineSchema }
      }
    }
  }
};

const cardSchema = {
  anyOf: [
    { type: 'boolean' },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kicker: { type: 'string', maxLength: 48 },
        title: { type: 'string', maxLength: 72 },
        subtitle: { type: 'string', maxLength: 96 },
        credits: { type: 'string', maxLength: 96 },
        durationSec: { type: 'number', minimum: 1.0, maximum: 4.5 }
      }
    }
  ]
};

const dramaSpecSchema = {
  type: 'object',
  required: ['title', 'scenes'],
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 100 },
    subtitle: { type: 'string', maxLength: 120 },
    tagline: { type: 'string', maxLength: 96 },
    aspectRatio: { type: 'string', enum: ['16:9', '9:16'], description: '"16:9" (1280x720 cinema widescreen, default) or "9:16" (720x1280 vertical short drama for mobile/Douyin).' },
    orientation: { type: 'string', enum: ['landscape', 'portrait', 'vertical', 'horizontal'] },
    theme: { type: 'string', enum: [...DRAMA_THEME_IDS] },
    fps: { type: 'integer', minimum: 24, maximum: 30 },
    bgmMood: { type: 'string', enum: [...DRAMA_MOODS, 'cinematic', 'tech', 'emotional', 'none'] },
    bgm: { type: 'string', enum: [...DRAMA_MOODS, 'cinematic', 'tech', 'emotional', 'none'] },
    introCard: cardSchema,
    endCard: cardSchema,
    characters: {
      type: 'array',
      maxItems: MAX_DRAMA_CHARACTERS,
      items: {
        type: 'object',
        required: ['id', 'name'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 32 },
          name: { type: 'string', minLength: 1, maxLength: 32 },
          role: { type: 'string', maxLength: 48 },
          type: { type: 'string', enum: ['human', 'ai'] },
          gender: { type: 'string', enum: ['male', 'female', 'ai'] },
          voice: { type: 'string', enum: [...VOICE_PRESET_IDS] },
          accentColor: { type: 'string', maxLength: 16 },
          hairStyle: { type: 'string', enum: [...DRAMA_HAIR_STYLES] },
          outfit: { type: 'string', enum: [...DRAMA_OUTFITS] },
          glasses: { type: 'boolean' }
        }
      }
    },
    scenes: {
      type: 'array',
      minItems: 1,
      maxItems: MAX_DRAMA_SCENES,
      items: {
        type: 'object',
        required: ['title', 'beats'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', maxLength: 40 },
          title: { type: 'string', minLength: 1, maxLength: 64 },
          location: { type: 'string', maxLength: 64 },
          timecode: { type: 'string', maxLength: 32 },
          clock: { type: 'string', maxLength: 32 },
          setting: { type: 'string', enum: [...DRAMA_SETTINGS] },
          mood: { type: 'string', enum: [...DRAMA_MOODS] },
          bgm: { type: 'string', enum: [...DRAMA_MOODS, 'cinematic', 'tech', 'emotional', 'none'] },
          transition: { type: 'string', enum: [...DRAMA_TRANSITIONS] },
          prop: propSchema,
          chapterCard: {
            type: 'object',
            additionalProperties: false,
            properties: {
              kicker: { type: 'string', maxLength: 36 },
              title: { type: 'string', maxLength: 56 },
              subtitle: { type: 'string', maxLength: 80 },
              durationSec: { type: 'number', minimum: 1.2, maximum: 3.8 }
            }
          },
          beats: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_DRAMA_BEATS_PER_SCENE,
            items: beatSchema
          }
        }
      }
    }
  }
};

const dramaBuildInputSchema = {
  type: 'object',
  required: ['path', 'spec'],
  additionalProperties: false,
  properties: {
    path: {
      type: 'string',
      minLength: 1,
      maxLength: 512,
      description: 'Target workspace-relative output path ending in .mp4 (recommended full A/V short drama), .webm, or .html (interactive playable master).'
    },
    htmlPath: {
      type: 'string',
      maxLength: 512,
      description: 'Optional companion playable .html master path when path is .mp4/.webm (defaults to <stem>.html unless writeHtml=false).'
    },
    srtPath: {
      type: 'string',
      maxLength: 512,
      description: 'Optional synced .srt subtitle output path (defaults to <stem>.srt for video outputs unless writeSrt=false).'
    },
    writeHtml: {
      type: 'boolean',
      description: 'When path is .mp4/.webm, also write the self-contained interactive .html master (default true).'
    },
    writeSrt: {
      type: 'boolean',
      description: 'When path is .mp4/.webm, also write the synced .srt subtitle file (default true).'
    },
    voiceMode: {
      type: 'string',
      enum: ['auto', 'tts', 'silent'],
      description: 'Voice synthesis mode: "auto" (default, uses native Windows multi-role TTS with graceful fallback), "tts" (require real voice synthesis), or "silent" (visual + BGM/SFX only).'
    },
    theme: { type: 'string', enum: [...DRAMA_THEME_IDS] },
    aspectRatio: { type: 'string', enum: ['16:9', '9:16'] },
    verify: {
      type: 'boolean',
      description: 'Run automated media container, decode, seek, brightness, and frame-motion verification (default true).'
    },
    overwrite: {
      type: 'boolean',
      description: 'Default false: if target path already exists before this run, automatically versions to <stem>-v2.<ext> to preserve previous cuts.'
    },
    spec: dramaSpecSchema
  }
};

async function atomicWriteBytes(filePath, bytes, { exclusive = false } = {}) {
  await mkdir(dirname(filePath), { recursive: true });
  if (exclusive) {
    await writeFile(filePath, bytes, { flag: 'wx' });
    return;
  }
  const tmpPath = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await writeFile(tmpPath, bytes);
    await rename(tmpPath, filePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

function parseVersionedPath(targetPath) {
  const ext = extname(targetPath);
  const withoutExt = targetPath.slice(0, targetPath.length - ext.length);
  const match = /^(.*?)([-_])v(\d+)$/iu.exec(withoutExt);
  if (match && match[1] && !/[\\/]$/u.test(match[1])) {
    return {
      stem: match[1],
      sep: match[2],
      ext,
      version: Math.max(1, Number.parseInt(match[3], 10))
    };
  }
  return { stem: withoutExt, sep: '-', ext, version: 1 };
}

async function resolveNextVersionedMonitorTarget(monitor, requestedPath, { allowOverwrite = false, createdPathsThisRun = new Set() } = {}) {
  let canonicalRequested;
  try {
    canonicalRequested = await monitor.canonicalPath(requestedPath, { forWrite: true });
  } catch (error) {
    if (error?.code === SAFETY_ERROR_CODES.WORKSPACE_PARENT_NOT_FOUND) {
      const leaf = String(requestedPath).split(/[\\/]/u).filter(Boolean).pop() || 'short-drama.mp4';
      throw new SafetyError(
        SAFETY_ERROR_CODES.WORKSPACE_PARENT_NOT_FOUND,
        `Parent directory for "${requestedPath}" does not exist. Write to an existing workspace directory (for example "${leaf}" or "docs/${leaf}").`
      );
    }
    throw error;
  }
  const key = normalizePathKey(canonicalRequested.absolutePath);
  if (allowOverwrite || !canonicalRequested.exists || createdPathsThisRun.has(key)) {
    return {
      targetPath: requestedPath,
      requestedPath,
      canonical: canonicalRequested,
      versioned: false,
      exclusive: !allowOverwrite && !createdPathsThisRun.has(key)
    };
  }
  const parsed = parseVersionedPath(requestedPath);
  for (let v = Math.max(2, parsed.version + 1); v <= parsed.version + 99; v += 1) {
    const candidate = `${parsed.stem}${parsed.sep}v${v}${parsed.ext}`;
    const canonical = await monitor.canonicalPath(candidate, { forWrite: true });
    if (!canonical.exists) {
      return {
        targetPath: candidate,
        requestedPath,
        canonical,
        versioned: true,
        version: v,
        exclusive: true
      };
    }
  }
  throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'Unable to allocate versioned drama path');
}

function siblingPathWithExt(basePath, newExt) {
  const ext = extname(basePath);
  return `${basePath.slice(0, basePath.length - ext.length)}${newExt}`;
}

export function registerDramaTools(registry, {
  leaseProvider,
  monitor,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed
} = {}) {
  const getLease = typeof leaseProvider === 'function' ? leaseProvider : () => undefined;
  const available = typeof leaseProvider?.canLease === 'function'
    ? leaseProvider.canLease(CAPABILITIES.WRITE_FILE)
    : true;
  const createdPathsThisRun = new Set();

  registry.register({
    name: 'drama.build',
    description: [
      'Compile a structured Short-Drama Screenplay JSON into a complete audio-visual micro-drama: 30fps H.264+AAC .mp4 (or VP9+Opus .webm) video + self-contained interactive HTML5 master + synced .srt subtitles.',
      'Built-in multi-role offline Chinese/English TTS voice acting (distinct voices & SSML prosody per character/emotion with automatic silence trimming & real audio-RMS lip-sync), procedural mood-adaptive WebAudio BGM with voice auto-ducking, dramatic SFX, 7 illustrated Canvas2D environments, animated vector human & AI characters, 7 cinematic shot types (establishing, two-shot, medium, close-up, over-shoulder, split-screen, prop-insert), camera moves, dynamic diegetic props with mid-scene propUpdate & slamming stamps, and automated media container/decode/seek/motion verification.',
      `Aspect ratios: 16:9 (1280x720, default) or 9:16 (720x1280 vertical short drama). Themes: ${DRAMA_THEME_IDS.join(', ')} (default ${DEFAULT_DRAMA_THEME}).`,
      `Settings: ${DRAMA_SETTINGS.join(', ')}. Voice presets: ${VOICE_PRESET_IDS.join(', ')}.`,
      'Always prefer drama.build over hand-writing static chat-bubble HTML or slow Playwright screenshot scripts whenever creating a short drama, animated skit, or promo video.'
    ].join(' '),
    inputSchema: dramaBuildInputSchema,
    readOnly: false,
    metadata: {
      actionClass: 'SIDE_EFFECT',
      capability: CAPABILITIES.WRITE_FILE,
      available
    },
    handler: async (input, context) => {
      const targetPath = typeof input?.path === 'string' ? input.path.trim() : '';
      const ext = extname(targetPath).toLowerCase();
      if (!targetPath || !['.mp4', '.webm', '.html'].includes(ext)) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'drama.build path must end with .mp4, .webm, or .html');
      }
      const allowOverwrite = input?.overwrite === true;
      const shouldVerify = input?.verify !== false;
      const voiceMode = input?.voiceMode || 'auto';
      const signal = context?.signal;

      const mergedSpec = {
        ...(input?.theme !== undefined ? { theme: input.theme } : {}),
        ...(input?.aspectRatio !== undefined ? { aspectRatio: input.aspectRatio } : {}),
        ...input.spec
      };

      // 1. Compile screenplay, synthesize multi-role voices, build self-contained HTML master & SRT.
      const compiled = await compileDrama(mergedSpec, { voiceMode, signal });
      const html = renderDramaMasterHtml(compiled);

      // 2. Render video (if .mp4 / .webm) or run HTML keyframe verification (if .html).
      const isVideoTarget = ext === '.mp4' || ext === '.webm';
      let rendered = null;
      let primaryBuffer;
      let mediaCheck;

      if (isVideoTarget) {
        rendered = await renderDramaVideo(html, {
          width: compiled.spec.width,
          height: compiled.spec.height,
          durationSec: compiled.timeline.totalDurationSec,
          format: ext === '.webm' ? 'webm' : 'mp4',
          verify: shouldVerify,
          signal
        });
        if (rendered.buffer.byteLength > MAX_DRAMA_VIDEO_BYTES) {
          throw new SafetyError(SAFETY_ERROR_CODES.CONTENT_TOO_LARGE, `drama video exceeds ${MAX_DRAMA_VIDEO_BYTES} bytes`);
        }
        primaryBuffer = rendered.buffer;
        mediaCheck = rendered.mediaCheck;
      } else {
        primaryBuffer = Buffer.from(html, 'utf8');
        mediaCheck = shouldVerify
          ? await verifyDramaMasterHtml(html, {
              width: compiled.spec.width,
              height: compiled.spec.height,
              durationSec: compiled.timeline.totalDurationSec,
              signal
            })
          : { status: 'SKIPPED', engine: 'skipped' };
      }

      // 3. Resolve versioned target paths before requesting host WRITE_FILE lease.
      const resolvedTarget = await resolveNextVersionedMonitorTarget(monitor, targetPath, {
        allowOverwrite,
        createdPathsThisRun
      });

      const requestedHtmlPath = isVideoTarget && input?.writeHtml !== false
        ? (typeof input?.htmlPath === 'string' && input.htmlPath.trim()
            ? input.htmlPath.trim()
            : siblingPathWithExt(resolvedTarget.targetPath, '.html'))
        : undefined;
      if (requestedHtmlPath && extname(requestedHtmlPath).toLowerCase() !== '.html') {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'htmlPath must end with .html');
      }

      const requestedSrtPath = isVideoTarget && input?.writeSrt !== false
        ? (typeof input?.srtPath === 'string' && input.srtPath.trim()
            ? input.srtPath.trim()
            : siblingPathWithExt(resolvedTarget.targetPath, '.srt'))
        : undefined;
      if (requestedSrtPath && extname(requestedSrtPath).toLowerCase() !== '.srt') {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'srtPath must end with .srt');
      }

      const resolvedHtml = requestedHtmlPath
        ? await resolveNextVersionedMonitorTarget(monitor, requestedHtmlPath, { allowOverwrite, createdPathsThisRun })
        : undefined;
      const resolvedSrt = requestedSrtPath
        ? await resolveNextVersionedMonitorTarget(monitor, requestedSrtPath, { allowOverwrite, createdPathsThisRun })
        : undefined;

      // 4. Acquire host WRITE_FILE lease & authorize canonical write paths.
      const leaseRequest = {
        path: resolvedTarget.targetPath,
        format: ext.slice(1),
        sceneCount: compiled.timeline.scenes.length,
        beatCount: compiled.timeline.beats.length,
        durationSec: compiled.timeline.totalDurationSec,
        aspectRatio: compiled.spec.aspectRatio,
        theme: compiled.spec.themeId,
        bytes: primaryBuffer.byteLength,
        ...(resolvedHtml ? { htmlPath: resolvedHtml.targetPath } : {}),
        ...(resolvedSrt ? { srtPath: resolvedSrt.targetPath } : {})
      };

      let lease;
      let effectStarted = false;
      try {
        lease = await getLease({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, context });
        if (typeof leaseProvider === 'function' && !lease) throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED);
        await onLeaseStarted?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, context });
        effectStarted = true;

        const authorization = await monitor.authorize(ACTIONS.WRITE_FILE, { path: resolvedTarget.targetPath, content: '' }, lease);
        if (authorization.path.exists && authorization.path.metadata?.isDirectory()) {
          throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'target is a directory');
        }
        const refreshed = await monitor.canonicalPath(resolvedTarget.targetPath, { forWrite: true });
        if (refreshed.absolutePath !== authorization.path.absolutePath) {
          throw new SafetyError('EXECUTOR_WRITE_TARGET_CHANGED');
        }

        let htmlTarget;
        if (resolvedHtml) {
          htmlTarget = await monitor.canonicalPath(resolvedHtml.targetPath, { forWrite: true });
          if (htmlTarget.exists && htmlTarget.metadata?.isDirectory()) {
            throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'htmlPath is a directory');
          }
          if (htmlTarget.absolutePath !== resolvedHtml.canonical.absolutePath) {
            throw new SafetyError('EXECUTOR_WRITE_TARGET_CHANGED');
          }
        }

        let srtTarget;
        if (resolvedSrt) {
          srtTarget = await monitor.canonicalPath(resolvedSrt.targetPath, { forWrite: true });
          if (srtTarget.exists && srtTarget.metadata?.isDirectory()) {
            throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'srtPath is a directory');
          }
          if (srtTarget.absolutePath !== resolvedSrt.canonical.absolutePath) {
            throw new SafetyError('EXECUTOR_WRITE_TARGET_CHANGED');
          }
        }

        await atomicWriteBytes(authorization.path.absolutePath, primaryBuffer, { exclusive: resolvedTarget.exclusive });
        createdPathsThisRun.add(normalizePathKey(authorization.path.absolutePath));

        let writtenHtmlPath;
        let writtenHtmlDigest;
        if (htmlTarget) {
          const htmlBuffer = Buffer.from(html, 'utf8');
          await atomicWriteBytes(htmlTarget.absolutePath, htmlBuffer, { exclusive: resolvedHtml.exclusive });
          createdPathsThisRun.add(normalizePathKey(htmlTarget.absolutePath));
          writtenHtmlPath = htmlTarget.path;
          writtenHtmlDigest = sha256(htmlBuffer);
        }

        let writtenSrtPath;
        let writtenSrtDigest;
        if (srtTarget) {
          const srtBuffer = Buffer.from(compiled.srt, 'utf8');
          await atomicWriteBytes(srtTarget.absolutePath, srtBuffer, { exclusive: resolvedSrt.exclusive });
          createdPathsThisRun.add(normalizePathKey(srtTarget.absolutePath));
          writtenSrtPath = srtTarget.path;
          writtenSrtDigest = sha256(srtBuffer);
        }

        const result = {
          ok: true,
          action: 'build_drama',
          path: authorization.path.path,
          absolutePath: authorization.path.absolutePath,
          ...(resolvedTarget.versioned ? {
            versioned: true,
            version: resolvedTarget.version,
            versionedFrom: resolvedTarget.requestedPath
          } : {}),
          ...(writtenHtmlPath ? { htmlPath: writtenHtmlPath, htmlAbsolutePath: htmlTarget.absolutePath, htmlContentDigest: writtenHtmlDigest } : {}),
          ...(writtenSrtPath ? { srtPath: writtenSrtPath, srtAbsolutePath: srtTarget.absolutePath, srtContentDigest: writtenSrtDigest } : {}),
          format: ext.slice(1),
          bytesWritten: primaryBuffer.byteLength,
          contentDigest: sha256(primaryBuffer),
          title: compiled.spec.title,
          aspectRatio: compiled.spec.aspectRatio,
          width: compiled.spec.width,
          height: compiled.spec.height,
          fps: rendered ? rendered.effectiveFps : compiled.spec.fps,
          durationSec: compiled.timeline.totalDurationSec,
          theme: compiled.spec.themeId,
          sceneCount: compiled.timeline.scenes.length,
          beatCount: compiled.timeline.beats.length,
          characterCount: compiled.spec.characters.length,
          hasAudioTrack: rendered ? rendered.hasAudioTrack : compiled.timeline.voiceSummary.synthesizedCount > 0,
          ...(rendered ? { mime: rendered.mime, renderedFrames: rendered.renderedFrames, renderEngine: rendered.engine } : {}),
          voiceSummary: compiled.timeline.voiceSummary,
          dramaAudit: compiled.audit,
          mediaCheck,
          lease: authorization.lease?.id ?? null,
          state: 'OBSERVED'
        };
        await onLeaseConsumed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, result, context });
        return result;
      } catch (error) {
        try {
          await onLeaseFailed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, error, context });
        } catch {
          // Preserve original error
        }
        if (!effectStarted && !error?.code) throw new Error('Lease preparation failed', { cause: error });
        throw error;
      }
    }
  });
}

export async function runDramaCommand() {
  const operation = positionalOperation('themes');
  if (operation === 'themes') {
    return {
      ok: true,
      defaultTheme: DEFAULT_DRAMA_THEME,
      defaultAspectRatio: DEFAULT_DRAMA_ASPECT,
      aspectRatios: Object.values(DRAMA_ASPECT_RATIOS),
      themes: Object.values(DRAMA_THEMES).map(({ id, name, bg0, accent, secondary }) => ({ id, name, bg0, accent, secondary })),
      settings: [...DRAMA_SETTINGS],
      moods: [...DRAMA_MOODS],
      shots: [...DRAMA_SHOTS],
      cameras: [...DRAMA_CAMERAS],
      emotions: [...DRAMA_EMOTIONS],
      actions: [...DRAMA_ACTIONS],
      sfx: [...DRAMA_SFX],
      transitions: [...DRAMA_TRANSITIONS],
      propKinds: [...DRAMA_PROP_KINDS],
      voicePresets: Object.values(VOICE_PRESETS).map(({ id, label, gender, lang }) => ({ id, label, gender, lang }))
    };
  }

  if (operation === 'voices') {
    return { ok: true, ...(await listLocalTtsVoices()) };
  }

  const specPath = argValue('--spec');
  if (!specPath) throw new Error('DRAMA_SPEC_REQUIRED');
  let rawSpec;
  try {
    rawSpec = JSON.parse(await readFile(resolve(specPath), 'utf8'));
  } catch (error) {
    throw new Error(`DRAMA_SPEC_READ_FAILED:${error instanceof Error ? error.message : String(error)}`);
  }

  if (operation === 'validate') {
    const spec = normalizeDramaSpec(rawSpec);
    const audit = auditDramaSpec(spec);
    return {
      ok: audit.ok,
      title: spec.title,
      aspectRatio: spec.aspectRatio,
      theme: spec.themeId,
      dramaAudit: audit
    };
  }

  if (operation === 'build') {
    const outputPath = argValue('--output');
    if (!outputPath) throw new Error('DRAMA_OUTPUT_REQUIRED');
    const resolvedOut = resolve(outputPath);
    const ext = extname(resolvedOut).toLowerCase();
    if (!['.mp4', '.webm', '.html'].includes(ext)) {
      throw new Error('DRAMA_OUTPUT_MUST_BE_MP4_WEBM_OR_HTML');
    }
    const voiceMode = argValue('--voice-mode') || 'auto';
    const verify = !hasFlag('--no-verify');

    const compiled = await compileDrama(rawSpec, { voiceMode });
    const html = renderDramaMasterHtml(compiled);

    let rendered = null;
    let mediaCheck;
    let primaryBytes;

    if (ext === '.mp4' || ext === '.webm') {
      rendered = await renderDramaVideo(html, {
        width: compiled.spec.width,
        height: compiled.spec.height,
        durationSec: compiled.timeline.totalDurationSec,
        format: ext === '.webm' ? 'webm' : 'mp4',
        verify
      });
      primaryBytes = rendered.buffer;
      mediaCheck = rendered.mediaCheck;
      await atomicWriteBytes(resolvedOut, primaryBytes);

      const htmlArg = argValue('--html');
      const srtArg = argValue('--srt');
      const outHtml = htmlArg ? resolve(htmlArg) : siblingPathWithExt(resolvedOut, '.html');
      const outSrt = srtArg ? resolve(srtArg) : siblingPathWithExt(resolvedOut, '.srt');
      await atomicWriteBytes(outHtml, Buffer.from(html, 'utf8'));
      await atomicWriteBytes(outSrt, Buffer.from(compiled.srt, 'utf8'));
      return {
        ok: true,
        output: resolvedOut,
        htmlPath: outHtml,
        srtPath: outSrt,
        bytesWritten: primaryBytes.byteLength,
        contentDigest: sha256(primaryBytes),
        durationSec: compiled.timeline.totalDurationSec,
        width: compiled.spec.width,
        height: compiled.spec.height,
        fps: rendered.effectiveFps,
        hasAudioTrack: rendered.hasAudioTrack,
        voiceSummary: compiled.timeline.voiceSummary,
        dramaAudit: compiled.audit,
        mediaCheck
      };
    }

    primaryBytes = Buffer.from(html, 'utf8');
    await atomicWriteBytes(resolvedOut, primaryBytes);
    mediaCheck = verify
      ? await verifyDramaMasterHtml(html, {
          width: compiled.spec.width,
          height: compiled.spec.height,
          durationSec: compiled.timeline.totalDurationSec
        })
      : { status: 'SKIPPED', engine: 'skipped' };

    return {
      ok: true,
      output: resolvedOut,
      bytesWritten: primaryBytes.byteLength,
      contentDigest: sha256(primaryBytes),
      durationSec: compiled.timeline.totalDurationSec,
      width: compiled.spec.width,
      height: compiled.spec.height,
      voiceSummary: compiled.timeline.voiceSummary,
      dramaAudit: compiled.audit,
      mediaCheck
    };
  }

  throw new Error(`DRAMA_OPERATION_UNKNOWN:${operation}`);
}
