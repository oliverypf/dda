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
  DEFAULT_DRAMA_VISUAL_STYLE,
  DRAMA_ACCESSORIES,
  DRAMA_ACTIONS,
  DRAMA_AGE_GROUPS,
  DRAMA_ASPECT_RATIOS,
  DRAMA_BLOCKING,
  DRAMA_CAMERAS,
  DRAMA_EMOTIONS,
  DRAMA_EYE_COLORS,
  DRAMA_FACE_SHAPES,
  DRAMA_HAIR_COLORS,
  DRAMA_HAIR_STYLES,
  DRAMA_MODES,
  DRAMA_MOODS,
  DRAMA_OUTFITS,
  DRAMA_PROP_KINDS,
  DRAMA_SETTINGS,
  DRAMA_SFX,
  DRAMA_SHOTS,
  DRAMA_SKIN_TONES,
  DRAMA_THEMES,
  DRAMA_THEME_IDS,
  DRAMA_TRANSITIONS,
  DRAMA_VISUAL_STYLES,
  MAX_DRAMA_BEATS_PER_SCENE,
  MAX_DRAMA_CHARACTERS,
  MAX_DRAMA_SCENES,
  auditDramaSpec,
  canonicalizeDramaAlias,
  compileDrama,
  normalizeDramaSpec,
  renderDramaMasterHtml
} from './drama-builder.mjs';
import { resolveDramaImageTarget } from './drama-image.mjs';
import {
  DEFAULT_CHARACTER_BIBLE_PATH,
  auditCharactersAgainstBible,
  hydrateSpecFromCharacterBible,
  mergeCharactersIntoBible,
  normalizeCharacterBibleData
} from './drama-character-bible.mjs';
import { captureDramaSceneKeyframes, reviewDramaVisualConsistency } from './drama-visual-review.mjs';
import {
  VOICE_PRESETS,
  VOICE_PRESET_IDS,
  listLocalTtsVoices,
  resolveNeuralTtsTarget,
  resolveVoicePreset,
  seedVoiceClipCache
} from './drama-voice.mjs';
import { renderDramaVideo, verifyDramaMasterHtml } from './drama-renderer.mjs';
import { DRAMA_GENRES, computeDeterministicDramaDiagnostics, planDramaScript, reviewDramaScript } from './drama-script-review.mjs';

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

const propNodeSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', maxLength: 32 },
    label: { type: 'string', maxLength: 40 },
    name: { type: 'string', maxLength: 40 },
    title: { type: 'string', maxLength: 40 },
    sublabel: { type: 'string', maxLength: 56 },
    detail: { type: 'string', maxLength: 56 },
    text: { type: 'string', maxLength: 56 },
    layer: { type: 'integer', minimum: 0, maximum: 3 },
    tone: { type: 'string', enum: ['neutral', 'ok', 'danger', 'warn', 'info', 'dim'] },
    status: { type: 'string', enum: ['neutral', 'ok', 'danger', 'warn', 'info', 'dim'] }
  }
};

const propEdgeSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    from: { type: 'string', maxLength: 32 },
    to: { type: 'string', maxLength: 32 },
    label: { type: 'string', maxLength: 32 }
  }
};

const propStepSchema = {
  anyOf: [
    { type: 'string', maxLength: 60 },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', maxLength: 32 },
        label: { type: 'string', maxLength: 40 },
        title: { type: 'string', maxLength: 40 },
        name: { type: 'string', maxLength: 40 },
        detail: { type: 'string', maxLength: 64 },
        text: { type: 'string', maxLength: 64 },
        subtitle: { type: 'string', maxLength: 64 },
        tone: { type: 'string', enum: ['neutral', 'ok', 'danger', 'warn', 'info', 'dim'] },
        status: { type: 'string', enum: ['neutral', 'ok', 'danger', 'warn', 'info', 'dim'] }
      }
    }
  ]
};

const propSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'Visual stage prop object (must be an object such as { kind: "terminal", title: "...", lines: [...] }, never a bare string).',
  properties: {
    kind: { type: 'string', enum: [...DRAMA_PROP_KINDS] },
    type: { type: 'string', enum: [...DRAMA_PROP_KINDS] },
    title: { type: 'string', maxLength: 60 },
    heading: { type: 'string', maxLength: 60 },
    subtitle: { type: 'string', maxLength: 80 },
    status: { type: 'string', enum: ['info', 'ok', 'danger', 'warn'] },
    tone: { type: 'string', enum: ['info', 'ok', 'danger', 'warn', 'neutral', 'dim'] },
    stamp: { type: 'string', maxLength: 40 },
    language: { type: 'string', maxLength: 24 },
    lang: { type: 'string', maxLength: 24 },
    code: {
      anyOf: [
        { type: 'string', maxLength: 1600 },
        { type: 'array', maxItems: 14, items: { type: 'string', maxLength: 140 } }
      ]
    },
    nodes: { type: 'array', maxItems: 8, items: propNodeSchema },
    edges: { type: 'array', maxItems: 10, items: propEdgeSchema },
    steps: { type: 'array', maxItems: 7, items: propStepSchema },
    activeNode: { type: 'string', maxLength: 32 },
    activeStep: { anyOf: [{ type: 'integer', minimum: 1, maximum: 7 }, { type: 'string', maxLength: 32 }] },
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
    action: { type: 'string', enum: [...DRAMA_ACTIONS], description: 'Character acting pose/gesture (e.g. typing, pointing, thinking, arms-crossed, phone, shocked-recoil, present, celebrate, walk, slam-desk, hand-over, look-away, hold-document, drink-coffee).' },
    pose: { type: 'string', enum: [...DRAMA_ACTIONS] },
    blocking: { type: 'string', enum: [...DRAMA_BLOCKING], description: 'Character stage movement during this beat: hold, enter-left, enter-right, step-closer, step-back, turn-away, lean-in, pace.' },
    movement: { type: 'string', enum: [...DRAMA_BLOCKING] },
    imagePath: { type: 'string', maxLength: 320, description: 'Optional workspace-relative PNG/JPG/WebP keyframe image for this beat.' },
    shot: { type: 'string', enum: [...DRAMA_SHOTS] },
    camera: { type: 'string', enum: [...DRAMA_CAMERAS] },
    sfx: { type: 'string', enum: [...DRAMA_SFX] },
    callout: { type: 'string', maxLength: 48, description: 'Optional floating dramatic keyword badge (e.g. "READ_ONLY", "FAIL CLOSED", "反转").' },
    badge: { type: 'string', maxLength: 48 },
    impactText: { type: 'string', maxLength: 24, description: 'Optional kinetic full-impact typography slam for climax beats (e.g. "驳回！", "FAIL CLOSED", "证据留痕").' },
    impact: { type: 'string', maxLength: 24 },
    interrupt: { type: 'boolean', description: 'When true, cuts tightly (0.10s pause) into the next speaker for rapid-fire interruptions and heated exchanges.' },
    emphasis: {
      anyOf: [
        { type: 'string', maxLength: 32 },
        { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 24 } }
      ],
      description: 'Optional dramatic keywords to highlight in warm gold inside the cinema subtitle.'
    },
    subtext: { type: 'string', maxLength: 120, description: 'Optional unspoken acting subtext / inner motivation for Script Doctor review (not shown on screen).' },
    focusProp: { type: 'boolean' },
    pauseAfterSec: { type: 'number', minimum: 0.05, maximum: 2.5 },
    propUpdate: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', maxLength: 60 },
        heading: { type: 'string', maxLength: 60 },
        subtitle: { type: 'string', maxLength: 80 },
        status: { type: 'string', enum: ['info', 'ok', 'danger', 'warn'] },
        tone: { type: 'string', enum: ['info', 'ok', 'danger', 'warn', 'neutral', 'dim'] },
        stamp: { type: 'string', maxLength: 40 },
        activeNode: { type: 'string', maxLength: 32 },
        activeStep: { anyOf: [{ type: 'integer', minimum: 1, maximum: 7 }, { type: 'string', maxLength: 32 }] },
        appendLines: { type: 'array', maxItems: 4, items: propLineSchema },
        lines: { type: 'array', maxItems: 4, items: propLineSchema },
        items: { type: 'array', maxItems: 4, items: propLineSchema },
        replaceLines: { type: 'array', maxItems: 8, items: propLineSchema }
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
        cliffhanger: { type: 'string', maxLength: 140, description: 'Optional series cliffhanger teaser displayed on the end card.' },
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
    episodeNumber: { type: 'integer', minimum: 1, maximum: 99, description: 'Optional series episode index (formats introCard kicker as EP NN).' },
    totalEpisodes: { type: 'integer', minimum: 1, maximum: 99, description: 'Optional total episodes in a multi-episode series.' },
    recap: { type: 'string', maxLength: 180, description: 'Optional brief "前情提要" cold-open recap card for episode >= 2.' },
    previousRecap: { type: 'string', maxLength: 180 },
    cliffhanger: { type: 'string', maxLength: 140, description: 'Optional series cliffhanger / next-episode hook rendered on the end card.' },
    aspectRatio: { type: 'string', enum: ['16:9', '9:16'], description: '"16:9" (1280x720 cinema widescreen, default) or "9:16" (720x1280 vertical short drama for mobile/Douyin).' },
    orientation: { type: 'string', enum: ['landscape', 'portrait', 'vertical', 'horizontal'] },
    theme: { type: 'string', enum: [...DRAMA_THEME_IDS] },
    visualStyle: { type: 'string', enum: [...DRAMA_VISUAL_STYLES], description: 'Switchable visual art style: "cinematic-real" (default, realistic film drama), "anime-cinema" (国漫电影感), "urban-webtoon" (都市情感条漫), or "cyber-neon" (赛博霓虹悬疑).' },
    dramaMode: { type: 'string', enum: [...DRAMA_MODES], description: 'Staging mode: "pure-human" (default, 100% real-human actors with scene-adaptive beat-scoped text/evidence cards ONLY on key proof/verdict beats + brief 2.4s time/location supers), "character" (actor-first with compact clues), "hybrid" (actors + panels), or "explainer" (diagram/code presentation).' },
    genre: { type: 'string', enum: [...DRAMA_GENRES], description: 'Optional drama genre archetype (workplace-reversal, cyber-thriller, tech-comedy, product-story, concept-explainer, general-drama).' },
    fps: { type: 'integer', minimum: 24, maximum: 30 },
    targetDurationSec: { type: 'number', minimum: 20, maximum: 240, description: 'Optional target total duration budget in seconds (e.g. 60). Tightens card durations, scene lead-ins, and inter-beat pauses automatically and flags over-budget dialogue.' },
    bgmMood: { type: 'string', enum: [...DRAMA_MOODS, 'cinematic', 'tech', 'emotional', 'none'] },
    bgm: { type: 'string', enum: [...DRAMA_MOODS, 'cinematic', 'tech', 'emotional', 'none'] },
    introCard: cardSchema,
    endCard: cardSchema,
    characterIds: {
      type: 'array',
      maxItems: MAX_DRAMA_CHARACTERS,
      items: { type: 'string', minLength: 1, maxLength: 32 },
      description: 'Optional list of recurring character IDs to hydrate automatically from the workspace Character Bible.'
    },
    characters: {
      type: 'array',
      maxItems: MAX_DRAMA_CHARACTERS,
      items: {
        type: 'object',
        required: ['id'],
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
          hairColor: { type: 'string', maxLength: 24, description: `Hair color preset (${DRAMA_HAIR_COLORS.join(', ')}) or #rrggbb hex.` },
          skinTone: { type: 'string', enum: [...DRAMA_SKIN_TONES] },
          eyeColor: { type: 'string', enum: [...DRAMA_EYE_COLORS] },
          ageGroup: { type: 'string', enum: [...DRAMA_AGE_GROUPS] },
          faceShape: { type: 'string', enum: [...DRAMA_FACE_SHAPES] },
          outfit: { type: 'string', enum: [...DRAMA_OUTFITS] },
          outfitColor: { type: 'string', maxLength: 24, description: 'Optional outfit color preset (ivory, white, sky, charcoal, navy, camel, burgundy, slate, black, emerald) or #rrggbb hex.' },
          glasses: { type: 'boolean' },
          accessory: { type: 'string', enum: [...DRAMA_ACCESSORIES] },
          seed: { type: 'integer', minimum: 1, maximum: 2147483647, description: 'Deterministic seed locking this character across scenes/episodes.' },
          referenceImagePath: { type: 'string', maxLength: 260, description: 'Optional workspace-relative portrait PNG/JPG/WebP anchoring this character face & wardrobe.' },
          appearance: { type: 'string', maxLength: 200, description: 'Visual character sheet prompt (age, wardrobe, hairstyle, lighting) for consistent AI storyboard generation.' },
          avatarStyle: { type: 'string', enum: ['humanoid', 'orb'], description: 'For AI characters: "humanoid" (digital human co-star) or "orb" (holographic AI core).' },
          desire: { type: 'string', maxLength: 120 },
          flawOrStance: { type: 'string', maxLength: 120 },
          voiceHabit: { type: 'string', maxLength: 100 },
          relationships: { type: 'string', maxLength: 160, description: 'Optional cross-episode character relationship note for continuity.' }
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
          dramaticGoal: { type: 'string', maxLength: 120, description: 'Optional dramatic turn / narrative goal of this scene (used by Script Doctor review).' },
          location: { type: 'string', maxLength: 64 },
          timecode: { type: 'string', maxLength: 32 },
          clock: { type: 'string', maxLength: 32 },
          setting: { type: 'string', enum: [...DRAMA_SETTINGS] },
          mood: { type: 'string', enum: [...DRAMA_MOODS] },
          bgm: { type: 'string', enum: [...DRAMA_MOODS, 'cinematic', 'tech', 'emotional', 'none'] },
          transition: { type: 'string', enum: [...DRAMA_TRANSITIONS] },
          imagePrompt: { type: 'string', maxLength: 420, description: 'Optional English/Chinese cinematic keyframe visual prompt for AI image generation when DDA_IMAGE_* is configured.' },
          imagePath: { type: 'string', maxLength: 320, description: 'Optional workspace-relative PNG/JPG/WebP keyframe image for this scene.' },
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
      enum: ['auto', 'offline', 'neural', 'tts', 'silent'],
      description: 'Voice synthesis mode: "auto" (default: local offline Windows TTS with technical pronunciation dictionary, unless DDA_TTS_PROVIDER is configured), "offline" (strictly local offline), "neural" (optional high-naturalness online Edge/OpenAI Neural TTS under governed network lease, with automatic offline fallback), "tts" (require voice synthesis), or "silent" (visual + BGM/SFX only).'
    },
    voiceProvider: {
      type: 'string',
      enum: ['auto', 'offline', 'edge', 'openai'],
      description: 'Optional neural TTS provider preference when voiceMode is "neural" or "auto": "auto" (default), "edge" (Microsoft Edge Neural TTS), "openai" (OpenAI-compatible /audio/speech), or "offline".'
    },
    theme: { type: 'string', enum: [...DRAMA_THEME_IDS] },
    visualStyle: { type: 'string', enum: [...DRAMA_VISUAL_STYLES] },
    dramaMode: { type: 'string', enum: [...DRAMA_MODES] },
    imageMode: {
      type: 'string',
      enum: ['auto', 'ai', 'illustrated', 'off'],
      description: 'Visual keyframe mode: "auto" (use workspace imagePath + AI image endpoint if DDA_IMAGE_* is configured, else multi-style character stage), "ai" (prefer AI storyboard images), "illustrated" / "off" (local multi-style character stage only).'
    },
    generateCharacterSheets: {
      type: 'string',
      enum: ['auto', 'on', 'off'],
      description: 'When AI image generation is active, generate deterministic 3/4 character reference portrait anchors before scene keyframes ("auto" default for >=2-scene dramas, "on", or "off").'
    },
    useCharacterBible: {
      type: 'boolean',
      description: 'Hydrate recurring characters automatically from workspace Character Bible if present (default true).'
    },
    lockCharacterBible: {
      type: 'boolean',
      description: 'When true, lock recurring characters visual/voice fields strictly to the workspace Character Bible.'
    },
    saveToCharacterBible: {
      type: 'boolean',
      description: 'When true, persist this drama cast (and any generated character reference portraits) into the workspace Character Bible for multi-episode consistency.'
    },
    characterBiblePath: {
      type: 'string',
      maxLength: 320,
      description: `Optional workspace-relative Character Bible JSON path (defaults to "${DEFAULT_CHARACTER_BIBLE_PATH}" or sibling character-bible.json).`
    },
    aspectRatio: { type: 'string', enum: ['16:9', '9:16'] },
    targetDurationSec: { type: 'number', minimum: 20, maximum: 240 },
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

const dramaPatchError = (message) => {
  const err = new Error(`DRAMA_PATCH_INVALID:${message}`);
  err.name = 'DramaPatchError';
  err.code = 'DRAMA_PATCH_INVALID';
  return err;
};

export function applyDramaPatchOps(baseSpec, ops) {
  if (!baseSpec || typeof baseSpec !== 'object' || Array.isArray(baseSpec)) {
    throw dramaPatchError('drama.patch base spec is missing');
  }
  if (!Array.isArray(ops) || ops.length === 0) {
    throw dramaPatchError('drama.patch ops must be a non-empty array');
  }
  const next = structuredClone(baseSpec);
  if (!Array.isArray(next.scenes)) next.scenes = [];
  if (!Array.isArray(next.characters)) next.characters = [];
  const applied = [];

  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    const kind = typeof op?.op === 'string' ? op.op.trim() : '';
    if (kind === 'update_meta') {
      const patch = op.meta ?? op.patch;
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw dramaPatchError(`drama.patch ops[${i}] update_meta requires meta/patch object`);
      for (const [k, v] of Object.entries(patch)) {
        if (k === 'scenes' || k === 'characters') continue;
        if (v === null) delete next[k];
        else next[k] = structuredClone(v);
      }
      applied.push('update_meta');
      continue;
    }
    if (kind === 'update_character') {
      const charId = typeof op.characterId === 'string' ? op.characterId.trim() : (typeof op.characterData?.id === 'string' ? op.characterData.id.trim() : '');
      const patch = op.characterData ?? op.patch;
      if (!charId || !patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw dramaPatchError(`drama.patch ops[${i}] update_character requires characterId and characterData/patch`);
      }
      const idx = next.characters.findIndex((c) => c?.id === charId);
      if (idx < 0) {
        if ((op.upsert === true || patch.name) && next.characters.length < MAX_DRAMA_CHARACTERS) {
          next.characters.push({ ...structuredClone(patch), id: charId });
          applied.push(`add_character:${charId}`);
          continue;
        }
        throw dramaPatchError(`drama.patch ops[${i}] character "${charId}" not found`);
      }
      next.characters[idx] = { ...next.characters[idx], ...structuredClone(patch), id: charId };
      applied.push(`update_character:${charId}`);
      continue;
    }
    if (kind === 'add_character') {
      const charPayload = op.characterData ?? op.character ?? op.patch ?? op.data;
      const charId = typeof (op.characterId || charPayload?.id) === 'string'
        ? String(op.characterId || charPayload.id).trim()
        : '';
      if (!charId || !charPayload || typeof charPayload !== 'object' || Array.isArray(charPayload)) {
        throw dramaPatchError(`drama.patch ops[${i}] add_character requires characterData with id`);
      }
      const idx = next.characters.findIndex((c) => c?.id === charId);
      if (idx >= 0) {
        next.characters[idx] = { ...next.characters[idx], ...structuredClone(charPayload), id: charId };
        applied.push(`update_character:${charId}`);
      } else {
        if (next.characters.length >= MAX_DRAMA_CHARACTERS) {
          throw dramaPatchError(`drama.patch ops[${i}] cannot exceed MAX_DRAMA_CHARACTERS (${MAX_DRAMA_CHARACTERS})`);
        }
        next.characters.push({ ...structuredClone(charPayload), id: charId });
        applied.push(`add_character:${charId}`);
      }
      continue;
    }
    if (kind === 'move_scene') {
      const fromNum = Number(op.fromScene ?? op.scene);
      const toNum = Number(op.toScene ?? op.index);
      if (!Number.isInteger(fromNum) || fromNum < 1 || fromNum > next.scenes.length) {
        throw dramaPatchError(`drama.patch ops[${i}] move_scene fromScene ${op.fromScene ?? op.scene} out of range 1..${next.scenes.length}`);
      }
      if (!Number.isInteger(toNum) || toNum < 1 || toNum > next.scenes.length) {
        throw dramaPatchError(`drama.patch ops[${i}] move_scene toScene ${op.toScene ?? op.index} out of range 1..${next.scenes.length}`);
      }
      const [moved] = next.scenes.splice(fromNum - 1, 1);
      next.scenes.splice(toNum - 1, 0, moved);
      applied.push(`move_scene:${fromNum}->${toNum}`);
      continue;
    }
    if (kind === 'apply_rewrites') {
      const list = Array.isArray(op.rewrites) ? op.rewrites : [];
      if (list.length === 0) {
        throw dramaPatchError(`drama.patch ops[${i}] apply_rewrites requires a non-empty rewrites array`);
      }
      let count = 0;
      for (let rIdx = 0; rIdx < list.length; rIdx += 1) {
        const rw = list[rIdx];
        const sNum = Number(rw?.scene);
        const bNum = Number(rw?.beat);
        if (!Number.isInteger(sNum) || sNum < 1 || sNum > next.scenes.length) {
          throw dramaPatchError(`drama.patch ops[${i}].rewrites[${rIdx}] scene ${rw?.scene} out of range 1..${next.scenes.length}`);
        }
        const scObj = next.scenes[sNum - 1];
        if (!Array.isArray(scObj.beats) || !Number.isInteger(bNum) || bNum < 1 || bNum > scObj.beats.length) {
          throw dramaPatchError(`drama.patch ops[${i}].rewrites[${rIdx}] beat ${rw?.beat} out of range 1..${scObj.beats?.length || 0}`);
        }
        const mergedBeat = { ...scObj.beats[bNum - 1] };
        const nextText = typeof rw.text === 'string' ? rw.text : (typeof rw.after === 'string' ? rw.after : undefined);
        if (nextText !== undefined && nextText.trim()) mergedBeat.text = nextText;
        for (const field of ['speaker', 'target', 'emotion', 'action', 'blocking', 'shot', 'camera', 'sfx', 'interrupt', 'emphasis', 'callout', 'impactText', 'subtext']) {
          if (rw[field] !== undefined) {
            if (rw[field] === null) delete mergedBeat[field];
            else mergedBeat[field] = structuredClone(rw[field]);
          }
        }
        scObj.beats[bNum - 1] = mergedBeat;
        count += 1;
      }
      applied.push(`apply_rewrites:${count}`);
      continue;
    }
    if (kind === 'update_scene' || kind === 'replace_scene' || kind === 'remove_scene') {
      const sceneNum = Number(op.scene);
      if (!Number.isInteger(sceneNum) || sceneNum < 1 || sceneNum > next.scenes.length) {
        throw dramaPatchError(`drama.patch ops[${i}] scene index ${op.scene} out of range 1..${next.scenes.length}`);
      }
      const idx = sceneNum - 1;
      if (kind === 'remove_scene') {
        if (next.scenes.length <= 1) {
          throw dramaPatchError('drama.patch cannot remove the last remaining scene');
        }
        next.scenes.splice(idx, 1);
        applied.push(`remove_scene:${sceneNum}`);
      } else if (kind === 'replace_scene') {
        const scenePayload = op.sceneData ?? op.data;
        if (!scenePayload || typeof scenePayload !== 'object' || Array.isArray(scenePayload)) {
          throw dramaPatchError(`drama.patch ops[${i}] replace_scene requires sceneData/data object`);
        }
        next.scenes[idx] = structuredClone(scenePayload);
        applied.push(`replace_scene:${sceneNum}`);
      } else {
        const patch = op.sceneData ?? op.patch;
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
          throw dramaPatchError(`drama.patch ops[${i}] update_scene requires sceneData/patch object`);
        }
        const merged = { ...next.scenes[idx] };
        for (const [k, v] of Object.entries(patch)) {
          if (v === null) delete merged[k];
          else merged[k] = structuredClone(v);
        }
        next.scenes[idx] = merged;
        applied.push(`update_scene:${sceneNum}`);
      }
      continue;
    }
    if (kind === 'insert_scene') {
      const scenePayload = op.sceneData ?? op.data;
      if (!scenePayload || typeof scenePayload !== 'object' || Array.isArray(scenePayload)) {
        throw dramaPatchError(`drama.patch ops[${i}] insert_scene requires sceneData/data object`);
      }
      const insertAt = op.index === undefined ? next.scenes.length : Number(op.index) - 1;
      if (!Number.isInteger(insertAt) || insertAt < 0 || insertAt > next.scenes.length) {
        throw dramaPatchError(`drama.patch ops[${i}] insert_scene index ${op.index} out of range 1..${next.scenes.length + 1}`);
      }
      next.scenes.splice(insertAt, 0, structuredClone(scenePayload));
      applied.push(`insert_scene:${insertAt + 1}`);
      continue;
    }
    if (kind === 'update_beat' || kind === 'insert_beat' || kind === 'remove_beat') {
      const sceneNum = Number(op.scene);
      if (!Number.isInteger(sceneNum) || sceneNum < 1 || sceneNum > next.scenes.length) {
        throw dramaPatchError(`drama.patch ops[${i}] scene index ${op.scene} out of range 1..${next.scenes.length}`);
      }
      const sceneObj = next.scenes[sceneNum - 1];
      if (!Array.isArray(sceneObj.beats)) sceneObj.beats = [];
      if (kind === 'insert_beat') {
        const beatPayload = op.beatData ?? op.data ?? op.patch;
        if (!beatPayload || typeof beatPayload !== 'object' || Array.isArray(beatPayload)) {
          throw dramaPatchError(`drama.patch ops[${i}] insert_beat requires beatData/data object`);
        }
        const rawPos = op.beat !== undefined ? op.beat : op.index;
        const insertAt = rawPos === undefined ? sceneObj.beats.length : Number(rawPos) - 1;
        if (!Number.isInteger(insertAt) || insertAt < 0 || insertAt > sceneObj.beats.length) {
          throw dramaPatchError(`drama.patch ops[${i}] insert_beat index ${rawPos} out of range 1..${sceneObj.beats.length + 1}`);
        }
        sceneObj.beats.splice(insertAt, 0, structuredClone(beatPayload));
        applied.push(`insert_beat:${sceneNum}:${insertAt + 1}`);
        continue;
      }
      const beatNum = Number(op.beat);
      if (!Number.isInteger(beatNum) || beatNum < 1 || beatNum > sceneObj.beats.length) {
        throw dramaPatchError(`drama.patch ops[${i}] beat index ${op.beat} out of range 1..${sceneObj.beats.length}`);
      }
      const bIdx = beatNum - 1;
      if (kind === 'remove_beat') {
        if (sceneObj.beats.length <= 1) {
          throw dramaPatchError(`drama.patch cannot remove the last remaining beat of scene ${sceneNum}`);
        }
        sceneObj.beats.splice(bIdx, 1);
        applied.push(`remove_beat:${sceneNum}:${beatNum}`);
      } else {
        const patch = op.beatData ?? op.patch ?? op.data;
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
          throw dramaPatchError(`drama.patch ops[${i}] update_beat requires beatData/patch object`);
        }
        const merged = { ...sceneObj.beats[bIdx] };
        for (const [k, v] of Object.entries(patch)) {
          if (v === null) delete merged[k];
          else merged[k] = structuredClone(v);
        }
        sceneObj.beats[bIdx] = merged;
        applied.push(`update_beat:${sceneNum}:${beatNum}`);
      }
      continue;
    }
    throw dramaPatchError(`drama.patch ops[${i}] unsupported op "${kind}"`);
  }
  return { spec: next, applied };
}

const dramaScenePatchSchema = {
  type: 'object',
  additionalProperties: false,
  properties: dramaSpecSchema.properties.scenes.items.properties
};

const dramaCharacterPatchSchema = {
  type: 'object',
  additionalProperties: false,
  properties: dramaSpecSchema.properties.characters.items.properties
};

const dramaMetaPatchSchema = {
  type: 'object',
  additionalProperties: false,
  properties: Object.fromEntries(
    Object.entries(dramaSpecSchema.properties).filter(([k]) => k !== 'scenes' && k !== 'characters')
  )
};

const dramaBeatPatchSchema = {
  type: 'object',
  additionalProperties: false,
  properties: beatSchema.properties
};

const dramaRewriteItemSchema = {
  type: 'object',
  required: ['scene', 'beat'],
  additionalProperties: false,
  properties: {
    scene: { type: 'integer', minimum: 1, maximum: 24 },
    beat: { type: 'integer', minimum: 1, maximum: 24 },
    text: { type: 'string', minLength: 1, maxLength: 180 },
    after: { type: 'string', minLength: 1, maxLength: 180 },
    speaker: { type: 'string', maxLength: 40 },
    target: { type: 'string', maxLength: 40 },
    emotion: { type: 'string', enum: [...DRAMA_EMOTIONS] },
    action: { type: 'string', enum: [...DRAMA_ACTIONS] },
    blocking: { type: 'string', enum: [...DRAMA_BLOCKING] },
    shot: { type: 'string', enum: [...DRAMA_SHOTS] },
    camera: { type: 'string', enum: [...DRAMA_CAMERAS] },
    sfx: { type: 'string', enum: [...DRAMA_SFX] },
    callout: { type: 'string', maxLength: 48 },
    impactText: { type: 'string', maxLength: 24 },
    interrupt: { type: 'boolean' },
    emphasis: beatSchema.properties.emphasis,
    subtext: { type: 'string', maxLength: 120 }
  }
};

const dramaPatchInputSchema = {
  type: 'object',
  required: ['path', 'ops'],
  additionalProperties: false,
  properties: {
    path: {
      type: 'string',
      minLength: 5,
      maxLength: 512,
      description: 'Workspace-relative path of the .mp4, .webm, or .html drama built earlier in this run or in a prior run (recovers screenplay automatically from the companion .html master).'
    },
    ops: {
      type: 'array',
      minItems: 1,
      maxItems: 24,
      description: 'Ordered incremental patch operations (1-based scene and beat indices).',
      items: {
        type: 'object',
        required: ['op'],
        additionalProperties: false,
        properties: {
          op: { type: 'string', enum: ['update_scene', 'replace_scene', 'insert_scene', 'remove_scene', 'move_scene', 'update_beat', 'insert_beat', 'remove_beat', 'update_character', 'add_character', 'apply_rewrites', 'update_meta'] },
          scene: { type: 'integer', minimum: 1, maximum: 24 },
          beat: { type: 'integer', minimum: 1, maximum: 24 },
          index: { type: 'integer', minimum: 1, maximum: 25 },
          fromScene: { type: 'integer', minimum: 1, maximum: 24 },
          toScene: { type: 'integer', minimum: 1, maximum: 24 },
          characterId: { type: 'string', minLength: 1, maxLength: 64 },
          upsert: { type: 'boolean' },
          sceneData: dramaScenePatchSchema,
          beatData: dramaBeatPatchSchema,
          characterData: dramaCharacterPatchSchema,
          rewrites: { type: 'array', minItems: 1, maxItems: 16, items: dramaRewriteItemSchema },
          meta: dramaMetaPatchSchema
        }
      }
    },
    voiceMode: { type: 'string', enum: ['auto', 'offline', 'neural', 'tts', 'silent'] },
    voiceProvider: { type: 'string', enum: ['auto', 'offline', 'edge', 'openai'] },
    imageMode: { type: 'string', enum: ['auto', 'ai', 'illustrated', 'off'] },
    generateCharacterSheets: { type: 'string', enum: ['auto', 'on', 'off'] },
    regenerateScenes: {
      type: 'array',
      maxItems: MAX_DRAMA_SCENES,
      items: { type: 'integer', minimum: 1, maximum: MAX_DRAMA_SCENES },
      description: 'Optional 1-based scene numbers whose AI keyframes should be re-generated with a fresh seed (e.g. after drama.visual_review flags drift).'
    },
    saveToCharacterBible: { type: 'boolean' },
    characterBiblePath: { type: 'string', maxLength: 320 },
    overwrite: { type: 'boolean', description: 'When patching a drama from a previous run, default false creates a new versioned file (<stem>-vN.<ext>); set true to overwrite in place.' },
    verify: { type: 'boolean' }
  }
};

function sanitizeObjectKeys(obj, allowedKeys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (allowedKeys.has(k)) out[k] = v;
  }
  return out;
}

const PROP_ALLOWED_KEYS = new Set(Object.keys(propSchema.properties));
const PROP_UPDATE_ALLOWED_KEYS = new Set(Object.keys(beatSchema.properties.propUpdate.properties));
const BEAT_ALLOWED_KEYS = new Set(Object.keys(beatSchema.properties));
const SCENE_ALLOWED_KEYS = new Set(Object.keys(dramaSpecSchema.properties.scenes.items.properties));

function normalizeBeatInput(rawBeat) {
  if (!rawBeat || typeof rawBeat !== 'object' || Array.isArray(rawBeat)) return rawBeat;
  const b = sanitizeObjectKeys(rawBeat, BEAT_ALLOWED_KEYS);
  if (typeof b.shot === 'string') b.shot = canonicalizeDramaAlias('shot', b.shot);
  if (b.propUpdate && typeof b.propUpdate === 'object' && !Array.isArray(b.propUpdate)) {
    const pu = sanitizeObjectKeys(b.propUpdate, PROP_UPDATE_ALLOWED_KEYS);
    if (typeof pu.status === 'string') pu.status = canonicalizeDramaAlias('status', pu.status);
    if (typeof pu.tone === 'string') {
      if (!pu.status) pu.status = canonicalizeDramaAlias('status', pu.tone);
      delete pu.tone;
    }
    if (pu.heading && !pu.title) { pu.title = pu.heading; delete pu.heading; }
    if (Array.isArray(pu.lines) && !pu.appendLines) { pu.appendLines = pu.lines; delete pu.lines; }
    if (Array.isArray(pu.items) && !pu.appendLines) { pu.appendLines = pu.items; delete pu.items; }
    b.propUpdate = pu;
  }
  return b;
}

function normalizeSceneInput(rawScene) {
  if (!rawScene || typeof rawScene !== 'object' || Array.isArray(rawScene)) return rawScene;
  const next = sanitizeObjectKeys(rawScene, SCENE_ALLOWED_KEYS);
  if (typeof next.transition === 'string') {
    next.transition = canonicalizeDramaAlias('transition', next.transition);
  }
  if (next.prop && typeof next.prop === 'object' && !Array.isArray(next.prop)) {
    const p = sanitizeObjectKeys(next.prop, PROP_ALLOWED_KEYS);
    if (typeof p.kind === 'string') p.kind = canonicalizeDramaAlias('propKind', p.kind);
    if (typeof p.type === 'string') p.type = canonicalizeDramaAlias('propKind', p.type);
    if (typeof p.status === 'string') p.status = canonicalizeDramaAlias('status', p.status);
    if (typeof p.tone === 'string' && !p.status) {
      p.status = canonicalizeDramaAlias('status', p.tone);
      delete p.tone;
    }
    next.prop = p;
  }
  if (Array.isArray(next.beats)) {
    next.beats = next.beats.map(normalizeBeatInput);
  }
  return next;
}

export function normalizeDramaBuildInput(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return rawInput;
  if (!rawInput.spec || typeof rawInput.spec !== 'object' || Array.isArray(rawInput.spec)) return rawInput;
  const spec = { ...rawInput.spec };
  if (Array.isArray(spec.characters)) {
    spec.characters = spec.characters.map((ch) => {
      if (!ch || typeof ch !== 'object' || Array.isArray(ch)) return ch;
      if (typeof ch.hairStyle === 'string') {
        return { ...ch, hairStyle: canonicalizeDramaAlias('hairStyle', ch.hairStyle) };
      }
      return ch;
    });
  }
  if (Array.isArray(spec.scenes)) {
    spec.scenes = spec.scenes.map(normalizeSceneInput);
  }
  return { ...rawInput, spec };
}

export function normalizeDramaPatchInput(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return rawInput;
  if (!Array.isArray(rawInput.ops)) return rawInput;
  let changed = false;
  const ops = rawInput.ops.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const next = { ...item };
    if (next.op === 'update_meta' && next.patch !== undefined) {
      next.meta ??= next.patch;
      delete next.patch;
      changed = true;
    } else if (next.op === 'update_character' || next.op === 'add_character') {
      if (next.patch !== undefined) {
        next.characterData ??= next.patch;
        delete next.patch;
        changed = true;
      }
      if (next.data !== undefined) {
        next.characterData ??= next.data;
        delete next.data;
        changed = true;
      }
      if (next.character !== undefined) {
        next.characterData ??= next.character;
        delete next.character;
        changed = true;
      }
      if (next.characterData && typeof next.characterData === 'object' && typeof next.characterData.hairStyle === 'string') {
        next.characterData = { ...next.characterData, hairStyle: canonicalizeDramaAlias('hairStyle', next.characterData.hairStyle) };
        changed = true;
      }
    } else if (next.op === 'apply_rewrites' && Array.isArray(next.rewrites)) {
      next.rewrites = next.rewrites.map((rw) => {
        if (!rw || typeof rw !== 'object') return rw;
        const copy = { ...rw };
        if (copy.after !== undefined && copy.text === undefined) {
          copy.text = copy.after;
          delete copy.after;
          changed = true;
        }
        if (typeof copy.shot === 'string') {
          copy.shot = canonicalizeDramaAlias('shot', copy.shot);
          changed = true;
        }
        return copy;
      });
    } else if (['update_scene', 'replace_scene', 'insert_scene'].includes(next.op)) {
      if (next.patch !== undefined) { next.sceneData ??= next.patch; delete next.patch; changed = true; }
      if (next.data !== undefined) { next.sceneData ??= next.data; delete next.data; changed = true; }
      if (next.sceneData && typeof next.sceneData === 'object') {
        next.sceneData = normalizeSceneInput(next.sceneData);
        changed = true;
      }
    } else if (['update_beat', 'insert_beat'].includes(next.op)) {
      if (next.patch !== undefined) { next.beatData ??= next.patch; delete next.patch; changed = true; }
      if (next.data !== undefined) { next.beatData ??= next.data; delete next.data; changed = true; }
      if (next.beatData && typeof next.beatData === 'object') {
        next.beatData = normalizeBeatInput(next.beatData);
        changed = true;
      }
    }
    return next;
  });
  return changed ? { ...rawInput, ops } : rawInput;
}

const DRAMA_BUILD_PROMPT_SCHEMA = {
  type: 'object',
  required: ['path', 'spec'],
  additionalProperties: false,
  properties: {
    path: { type: 'string', description: 'Output .mp4, .webm, or .html path relative to workspace root.' },
    htmlPath: { type: 'string' },
    srtPath: { type: 'string' },
    writeHtml: { type: 'boolean' },
    writeSrt: { type: 'boolean' },
    voiceMode: { type: 'string', enum: ['auto', 'offline', 'neural', 'tts', 'silent'] },
    voiceProvider: { type: 'string', enum: ['auto', 'offline', 'edge', 'openai'] },
    theme: { type: 'string', enum: [...DRAMA_THEME_IDS] },
    visualStyle: { type: 'string', enum: [...DRAMA_VISUAL_STYLES] },
    dramaMode: { type: 'string', enum: [...DRAMA_MODES] },
    imageMode: { type: 'string', enum: ['auto', 'ai', 'illustrated', 'off'] },
    generateCharacterSheets: { type: 'string', enum: ['auto', 'on', 'off'] },
    useCharacterBible: { type: 'boolean' },
    lockCharacterBible: { type: 'boolean' },
    saveToCharacterBible: { type: 'boolean' },
    characterBiblePath: { type: 'string' },
    aspectRatio: { type: 'string', enum: ['16:9', '9:16'] },
    targetDurationSec: { type: 'number', minimum: 20, maximum: 240 },
    verify: { type: 'boolean' },
    overwrite: { type: 'boolean' },
    spec: {
      type: 'object',
      required: ['title', 'scenes'],
      additionalProperties: true,
      description: 'Screenplay JSON: title, subtitle?, tagline?, episodeNumber?, totalEpisodes?, recap?, cliffhanger?, aspectRatio?, theme?, visualStyle?, dramaMode?, genre?, fps?, targetDurationSec?, bgmMood?/bgm?, introCard?, endCard?, characterIds?, characters[] ({ id, name?, role?, type?, gender?, voice?, hairStyle?, outfit?, appearance?, seed?, desire?, flawOrStance?, voiceHabit?, relationships? }), scenes[] ({ id?, title, dramaticGoal?, location?, timecode?, setting?, mood?, bgm?, transition?, imagePrompt?, imagePath?, prop?: { kind, title?, subtitle?, status?, stamp?, code?, lines?, nodes?, edges?, steps? } (object, never string), chapterCard?: { kicker?, title?, subtitle?, durationSec? }, beats[] ({ speaker, target?, text, emotion?, action?, blocking?, shot?, camera?, sfx?, callout?, impactText?, interrupt?, emphasis?, subtext?, propUpdate?: { status?, stamp?, title?, activeNode?, activeStep?, appendLines? }, pauseAfterSec? }) }).'
    }
  }
};

const DRAMA_PATCH_PROMPT_SCHEMA = {
  type: 'object',
  required: ['path', 'ops'],
  additionalProperties: false,
  properties: {
    path: { type: 'string', description: 'Workspace-relative .mp4, .webm, or .html drama path built earlier.' },
    ops: {
      type: 'array',
      minItems: 1,
      maxItems: 24,
      description: 'Ordered patch ops (1-based scene/beat indices).',
      items: {
        type: 'object',
        required: ['op'],
        additionalProperties: false,
        properties: {
          op: { type: 'string', enum: ['update_scene', 'replace_scene', 'insert_scene', 'remove_scene', 'move_scene', 'update_beat', 'insert_beat', 'remove_beat', 'update_character', 'add_character', 'apply_rewrites', 'update_meta'] },
          scene: { type: 'integer', minimum: 1, maximum: 24 },
          beat: { type: 'integer', minimum: 1, maximum: 24 },
          index: { type: 'integer', minimum: 1, maximum: 25 },
          fromScene: { type: 'integer', minimum: 1, maximum: 24 },
          toScene: { type: 'integer', minimum: 1, maximum: 24 },
          characterId: { type: 'string' },
          sceneData: { type: 'object', additionalProperties: true },
          beatData: { type: 'object', additionalProperties: true },
          characterData: { type: 'object', additionalProperties: true },
          rewrites: { type: 'array', items: { type: 'object', additionalProperties: true } },
          meta: { type: 'object', additionalProperties: true }
        }
      }
    },
    voiceMode: { type: 'string', enum: ['auto', 'offline', 'neural', 'tts', 'silent'] },
    voiceProvider: { type: 'string', enum: ['auto', 'offline', 'edge', 'openai'] },
    imageMode: { type: 'string', enum: ['auto', 'ai', 'illustrated', 'off'] },
    generateCharacterSheets: { type: 'string', enum: ['auto', 'on', 'off'] },
    regenerateScenes: { type: 'array', items: { type: 'integer', minimum: 1, maximum: MAX_DRAMA_SCENES } },
    saveToCharacterBible: { type: 'boolean' },
    characterBiblePath: { type: 'string' },
    overwrite: { type: 'boolean' },
    verify: { type: 'boolean' }
  }
};

export function registerDramaTools(registry, {
  leaseProvider,
  monitor,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed,
  contentReviewer,
  visionReviewer,
  getImageConfig,
  getModelConfig,
  resolveSecret
} = {}) {
  const getLease = typeof leaseProvider === 'function' ? leaseProvider : () => undefined;
  const available = typeof leaseProvider?.canLease === 'function'
    ? leaseProvider.canLease(CAPABILITIES.WRITE_FILE)
    : true;
  const createdPathsThisRun = new Set();
  const cachedSpecsThisRun = new Map();

  const readWorkspaceCharacterBible = async (explicitPath = '') => {
    const candidates = explicitPath && explicitPath.trim()
      ? [explicitPath.trim()]
      : [DEFAULT_CHARACTER_BIBLE_PATH, 'docs/artifacts/character-bible.json', 'character-bible.json'];
    for (const relPath of candidates) {
      try {
        const canonical = await monitor.canonicalPath(relPath, { forWrite: false });
        if (canonical.exists && !canonical.metadata?.isDirectory()) {
          const raw = JSON.parse(await readFile(canonical.absolutePath, 'utf8'));
          return {
            found: true,
            path: canonical.path,
            absolutePath: canonical.absolutePath,
            data: normalizeCharacterBibleData(raw)
          };
        }
      } catch {
        // Try next candidate
      }
    }
    return {
      found: false,
      path: (explicitPath && explicitPath.trim()) || DEFAULT_CHARACTER_BIBLE_PATH,
      data: normalizeCharacterBibleData(null)
    };
  };

  const resolveOrRecoverDramaState = async (targetPath, { seedVoiceCache = false } = {}) => {
    const ext = extname(targetPath).toLowerCase();
    const canonical = await monitor.canonicalPath(targetPath, { forWrite: true });
    const targetKey = normalizePathKey(canonical.absolutePath);
    const cached = cachedSpecsThisRun.get(targetKey);
    if (cached) {
      return { canonical, cached, recoveredFromDisk: false };
    }
    const masterHtmlRel = ext === '.html' ? canonical.path : siblingPathWithExt(canonical.path, '.html');
    try {
      const masterCanonical = await monitor.canonicalPath(masterHtmlRel, { forWrite: false });
      if (masterCanonical.exists && !masterCanonical.metadata?.isDirectory()) {
        const rawHtml = await readFile(masterCanonical.absolutePath, 'utf8');
        const marker = '<script id="drama-data" type="application/json">';
        const startIdx = rawHtml.indexOf(marker);
        const endIdx = startIdx >= 0 ? rawHtml.indexOf('</script>', startIdx + marker.length) : -1;
        if (startIdx >= 0 && endIdx > startIdx) {
          const parsed = JSON.parse(rawHtml.slice(startIdx + marker.length, endIdx));
          if (parsed?.spec && typeof parsed.spec === 'object' && Array.isArray(parsed.spec.scenes)) {
            const { width, height, theme, themeId, ...restSpec } = parsed.spec;
            const recoveredSpec = {
              ...restSpec,
              ...(themeId ? { theme: themeId } : {})
            };
            const engineKey = parsed.timeline?.voiceSummary?.engine;
            if (seedVoiceCache && engineKey && parsed.audioClips && Array.isArray(parsed.timeline?.beats)) {
              const charMap = new Map((recoveredSpec.characters || []).map((c) => [c.id, c]));
              const seedEntries = [];
              for (const beat of parsed.timeline.beats) {
                const b64 = parsed.audioClips[beat.id];
                if (!b64) continue;
                const ch = charMap.get(beat.speaker);
                const preset = beat.speaker === 'narrator'
                  ? resolveVoicePreset('narrator', { gender: 'male', type: 'human', role: 'narrator' })
                  : resolveVoicePreset(ch?.voice, { gender: ch?.gender, type: ch?.type, role: ch?.role });
                seedEntries.push({
                  id: beat.id,
                  text: beat.text,
                  emotion: beat.emotion,
                  preset,
                  wavBase64: b64,
                  durationSec: beat.speechDurationSec,
                  envelope: beat.envelope,
                  voiceName: beat.voiceName,
                  eq: beat.eq
                });
              }
              if (seedEntries.length > 0) seedVoiceClipCache(engineKey, seedEntries);
            }
            const inferredVoiceMode = engineKey === 'edge-neural-tts' || engineKey === 'openai-neural-tts'
              ? 'neural'
              : (engineKey === 'silent' ? 'silent' : 'auto');
            return {
              canonical,
              recoveredFromDisk: true,
              cached: {
                spec: recoveredSpec,
                timeline: parsed.timeline || null,
                html: rawHtml,
                characterRefs: parsed.characterRefs || {},
                audit: auditDramaSpec(normalizeDramaSpec(recoveredSpec), parsed.timeline || null),
                voiceMode: inferredVoiceMode,
                voiceProvider: 'auto',
                writeHtml: ext !== '.html',
                writeSrt: ext !== '.html'
              }
            };
          }
        }
      }
    } catch {
      // Fall through
    }
    return { canonical, cached: null, recoveredFromDisk: false };
  };

  const executeDramaBuild = async ({
    targetPath,
    mergedSpec,
    voiceMode = 'auto',
    voiceProvider = 'auto',
    imageMode = 'auto',
    generateCharacterSheets = 'auto',
    regenerateSceneIds = [],
    useCharacterBible = true,
    lockCharacterBible = false,
    saveToCharacterBible = false,
    characterBiblePath,
    shouldVerify = true,
    allowOverwrite = false,
    writeHtml = true,
    writeSrt = true,
    htmlPath,
    srtPath,
    actionName = 'build_drama',
    appliedOps,
    context
  }) => {
    const ext = extname(targetPath).toLowerCase();
    if (!targetPath || !['.mp4', '.webm', '.html'].includes(ext)) {
      throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'drama path must end with .mp4, .webm, or .html');
    }
    const signal = context?.signal;
    const toolName = actionName === 'patch_drama' ? 'drama.patch' : 'drama.build';

    // Optional automatic Character Bible hydration for cross-episode consistency
    let effectiveSpec = mergedSpec;
    let loadedBible = null;
    let hydratedInfo = { matchedIds: [], hydratedCount: 0 };
    if (useCharacterBible !== false) {
      loadedBible = await readWorkspaceCharacterBible(characterBiblePath || '');
      if (loadedBible.found) {
        const hyd = hydrateSpecFromCharacterBible(mergedSpec, loadedBible.data, { lockVisualIdentity: lockCharacterBible === true });
        effectiveSpec = hyd.spec;
        hydratedInfo = { matchedIds: hyd.matchedIds, hydratedCount: hyd.hydratedCount };
      }
    }

    // Helper for governed one-shot NETWORK lease (used by optional Neural TTS & optional AI Storyboard Image Gen)
    const requestGovernedNetLease = async (target) => {
      if (!target || typeof leaseProvider !== 'function') {
        return { authorized: undefined, lease: null, request: null, started: false };
      }
      const canNet = typeof leaseProvider.canLease === 'function' ? leaseProvider.canLease(CAPABILITIES.NETWORK) : true;
      if (!canNet) return { authorized: false, lease: null, request: null, started: false };
      const req = {
        scheme: target.scheme,
        host: target.host,
        port: target.port,
        method: target.method,
        path: target.path
      };
      const netContext = { ...context, toolName };
      let lease;
      let started = false;
      try {
        lease = await getLease({ capability: CAPABILITIES.NETWORK, request: req, context: netContext });
        if (!lease) return { authorized: false, lease: null, request: req, started: false };
        await onLeaseStarted?.({ capability: CAPABILITIES.NETWORK, request: req, lease, context: netContext });
        started = true;
        await monitor.authorize(ACTIONS.NETWORK, req, lease);
        return { authorized: true, lease, request: req, started: true };
      } catch (netError) {
        if (started) {
          await onLeaseFailed?.({ capability: CAPABILITIES.NETWORK, request: req, lease, error: netError, context: netContext }).catch(() => {});
        }
        return { authorized: false, lease: null, request: req, started: false };
      }
    };

    const resolvedImageConfig = typeof getImageConfig === 'function' ? getImageConfig() : null;
    const resolvedFallbackModelConfig = typeof getModelConfig === 'function' ? getModelConfig() : null;
    const neuralTarget = resolveNeuralTtsTarget({ voiceMode, voiceProvider });
    const imageTarget = resolveDramaImageTarget({
      imageMode,
      imageConfig: resolvedImageConfig,
      fallbackModelConfig: resolvedFallbackModelConfig,
      resolveSecret
    });
    const ttsNet = await requestGovernedNetLease(neuralTarget);
    const imgNet = await requestGovernedNetLease(imageTarget);

    // Fail-closed workspace image reader for explicit scene.imagePath / beat.imagePath
    const resolveWorkspaceImage = async (relPath) => {
      const clean = String(relPath || '').trim();
      if (!clean) return null;
      const canonical = await monitor.canonicalPath(clean, { forWrite: false });
      if (!canonical.exists || canonical.metadata?.isDirectory()) return null;
      const lower = canonical.absolutePath.toLowerCase();
      const mimeType = lower.endsWith('.jpg') || lower.endsWith('.jpeg')
        ? 'image/jpeg'
        : lower.endsWith('.webp')
          ? 'image/webp'
          : 'image/png';
      const bytes = await readFile(canonical.absolutePath);
      return { bytes, mimeType, path: canonical.path };
    };

    let compiled;
    try {
      compiled = await compileDrama(effectiveSpec, {
        voiceMode,
        voiceProvider,
        imageMode,
        imageConfig: resolvedImageConfig,
        fallbackModelConfig: resolvedFallbackModelConfig,
        resolveSecret,
        generateCharacterSheets,
        regenerateSceneIds,
        networkAuthorized: ttsNet.authorized,
        imageNetworkAuthorized: imgNet.authorized,
        resolveWorkspaceImage,
        signal
      });
      if (ttsNet.started && ttsNet.request) {
        await onLeaseConsumed?.({
          capability: CAPABILITIES.NETWORK,
          request: ttsNet.request,
          lease: ttsNet.lease,
          result: { ok: true, engine: compiled.timeline.voiceSummary.engine },
          context: { ...context, toolName }
        }).catch(() => {});
      }
      if (imgNet.started && imgNet.request) {
        await onLeaseConsumed?.({
          capability: CAPABILITIES.NETWORK,
          request: imgNet.request,
          lease: imgNet.lease,
          result: { ok: true, engine: compiled.timeline.imageSummary?.engine },
          context: { ...context, toolName }
        }).catch(() => {});
      }
    } catch (compileErr) {
      if (ttsNet.started && ttsNet.request) {
        await onLeaseFailed?.({
          capability: CAPABILITIES.NETWORK,
          request: ttsNet.request,
          lease: ttsNet.lease,
          error: compileErr,
          context: { ...context, toolName }
        }).catch(() => {});
      }
      if (imgNet.started && imgNet.request) {
        await onLeaseFailed?.({
          capability: CAPABILITIES.NETWORK,
          request: imgNet.request,
          lease: imgNet.lease,
          error: compileErr,
          context: { ...context, toolName }
        }).catch(() => {});
      }
      throw compileErr;
    }
    const html = renderDramaMasterHtml(compiled);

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

    const resolvedTarget = await resolveNextVersionedMonitorTarget(monitor, targetPath, {
      allowOverwrite,
      createdPathsThisRun
    });

    const requestedHtmlPath = isVideoTarget && writeHtml !== false
      ? (typeof htmlPath === 'string' && htmlPath.trim()
          ? htmlPath.trim()
          : siblingPathWithExt(resolvedTarget.targetPath, '.html'))
      : undefined;
    if (requestedHtmlPath && extname(requestedHtmlPath).toLowerCase() !== '.html') {
      throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'htmlPath must end with .html');
    }

    const requestedSrtPath = isVideoTarget && writeSrt !== false
      ? (typeof srtPath === 'string' && srtPath.trim()
          ? srtPath.trim()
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

    const imagePaths = [];
    for (const ch of compiled.spec.characters || []) {
      if (ch.referenceImagePath) imagePaths.push(ch.referenceImagePath);
    }
    for (const sc of compiled.spec.scenes || []) {
      if (sc.imagePath) imagePaths.push(sc.imagePath);
      for (const b of sc.beats || []) {
        if (b.imagePath) imagePaths.push(b.imagePath);
      }
    }

    // Determine optional governed Character Bible save path (respects existing parent directory)
    let resolvedBibleRel = null;
    let resolvedBibleCanonical = null;
    const extraWritePaths = [];
    if (saveToCharacterBible === true) {
      const explicitBible = typeof characterBiblePath === 'string' && characterBiblePath.trim() ? characterBiblePath.trim() : '';
      if (explicitBible) {
        resolvedBibleCanonical = await monitor.canonicalPath(explicitBible, { forWrite: true });
        resolvedBibleRel = resolvedBibleCanonical.path;
      } else if (loadedBible?.found) {
        resolvedBibleCanonical = await monitor.canonicalPath(loadedBible.path, { forWrite: true });
        resolvedBibleRel = resolvedBibleCanonical.path;
      } else {
        // Prefer docs/characters/character-bible.json if parent exists, else sibling of drama output
        try {
          resolvedBibleCanonical = await monitor.canonicalPath(DEFAULT_CHARACTER_BIBLE_PATH, { forWrite: true });
          resolvedBibleRel = resolvedBibleCanonical.path;
        } catch {
          const targetDir = dirname(resolvedTarget.targetPath).replace(/\\/g, '/');
          const fallbackRel = targetDir && targetDir !== '.' ? `${targetDir}/character-bible.json` : 'character-bible.json';
          resolvedBibleCanonical = await monitor.canonicalPath(fallbackRel, { forWrite: true });
          resolvedBibleRel = resolvedBibleCanonical.path;
        }
      }
      extraWritePaths.push(resolvedBibleRel);
      const bibleDir = dirname(resolvedBibleRel).replace(/\\/g, '/');
      for (const refFile of compiled.generatedCharacterRefFiles || []) {
        const refRel = bibleDir && bibleDir !== '.' ? `${bibleDir}/${refFile.charId}-ref.png` : `${refFile.charId}-ref.png`;
        extraWritePaths.push(refRel);
      }
    }

    const leaseRequest = {
      path: resolvedTarget.targetPath,
      format: ext.slice(1),
      sceneCount: compiled.timeline.scenes.length,
      beatCount: compiled.timeline.beats.length,
      durationSec: compiled.timeline.totalDurationSec,
      aspectRatio: compiled.spec.aspectRatio,
      theme: compiled.spec.themeId,
      visualStyle: compiled.spec.visualStyle,
      dramaMode: compiled.spec.dramaMode,
      bytes: primaryBuffer.byteLength,
      ...(imagePaths.length > 0 ? { imagePaths } : {}),
      ...(extraWritePaths.length > 0 ? { extraWritePaths } : {}),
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
      const targetKey = normalizePathKey(authorization.path.absolutePath);
      createdPathsThisRun.add(targetKey);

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

      let characterBibleSummary = hydratedInfo.matchedIds.length > 0
        ? { path: loadedBible?.path, matchedIds: hydratedInfo.matchedIds, hydratedCount: hydratedInfo.hydratedCount, saved: false }
        : undefined;
      if (saveToCharacterBible === true && resolvedBibleCanonical) {
        const bibleDir = dirname(resolvedBibleRel).replace(/\\/g, '/');
        const writtenRefPathsByCharId = {};
        const savedRefPaths = [];
        for (const refFile of compiled.generatedCharacterRefFiles || []) {
          if (!refFile?.bytes?.byteLength) continue;
          const refRel = bibleDir && bibleDir !== '.' ? `${bibleDir}/${refFile.charId}-ref.png` : `${refFile.charId}-ref.png`;
          const refCan = await monitor.canonicalPath(refRel, { forWrite: true });
          if (!refCan.exists || !refCan.metadata?.isDirectory()) {
            await atomicWriteBytes(refCan.absolutePath, refFile.bytes, { exclusive: false });
            createdPathsThisRun.add(normalizePathKey(refCan.absolutePath));
            writtenRefPathsByCharId[refFile.charId] = refCan.path;
            savedRefPaths.push(refCan.path);
          }
        }
        const refreshedBible = await monitor.canonicalPath(resolvedBibleRel, { forWrite: true });
        let prevBibleData = loadedBible?.found ? loadedBible.data : null;
        if (!prevBibleData && refreshedBible.exists && !refreshedBible.metadata?.isDirectory()) {
          try {
            prevBibleData = normalizeCharacterBibleData(JSON.parse(await readFile(refreshedBible.absolutePath, 'utf8')));
          } catch {}
        }
        const mergedBible = mergeCharactersIntoBible(prevBibleData, compiled.spec, { writtenRefPathsByCharId });
        const bibleBuf = Buffer.from(`${JSON.stringify(mergedBible, null, 2)}\n`, 'utf8');
        await atomicWriteBytes(refreshedBible.absolutePath, bibleBuf, { exclusive: false });
        createdPathsThisRun.add(normalizePathKey(refreshedBible.absolutePath));
        characterBibleSummary = {
          path: refreshedBible.path,
          characterCount: mergedBible.characters.length,
          matchedIds: hydratedInfo.matchedIds,
          hydratedCount: hydratedInfo.hydratedCount,
          saved: true,
          ...(savedRefPaths.length > 0 ? { savedRefPaths } : {})
        };
      }

      cachedSpecsThisRun.set(targetKey, {
        spec: structuredClone(effectiveSpec),
        timeline: compiled.timeline,
        html,
        characterRefs: compiled.characterRefs || {},
        audit: compiled.audit,
        voiceMode,
        voiceProvider,
        imageMode,
        generateCharacterSheets,
        writeHtml,
        writeSrt,
        htmlPath: writtenHtmlPath ?? htmlPath,
        srtPath: writtenSrtPath ?? srtPath
      });

      const result = {
        ok: true,
        action: actionName,
        path: authorization.path.path,
        absolutePath: authorization.path.absolutePath,
        ...(appliedOps ? { appliedOps } : {}),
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
        visualStyle: compiled.spec.visualStyle,
        dramaMode: compiled.spec.dramaMode,
        sceneCount: compiled.timeline.scenes.length,
        beatCount: compiled.timeline.beats.length,
        characterCount: compiled.spec.characters.length,
        hasAudioTrack: rendered ? rendered.hasAudioTrack : compiled.timeline.voiceSummary.synthesizedCount > 0,
        ...(rendered ? { mime: rendered.mime, renderedFrames: rendered.renderedFrames, renderEngine: rendered.engine } : {}),
        voiceSummary: compiled.timeline.voiceSummary,
        imageSummary: compiled.timeline.imageSummary,
        ...(compiled.timeline.imageSummary?.fallbackReason ? {
          imageWarning: `生图模型调用失败并已回退本地兜底（${compiled.timeline.imageSummary.fallbackReason}）。请检查「设置 → 模型 → 短剧与视觉生图模型」中的 Base URL、模型名与 API Key。`
        } : compiled.timeline.imageSummary?.engine === 'illustrated' ? {
          imageHint: '当前未配置生图模型，已使用本地纯真人舞台渲染；如需 35mm 真人实拍级画面，请在 dda「设置 → 模型 → 短剧与视觉生图模型」配置硅基流动 / 豆包 Seedream / 阿里百炼 / OpenAI。'
        } : {}),
        ...(characterBibleSummary ? { characterBible: characterBibleSummary } : {}),
        dramaAudit: compiled.audit,
        mediaCheck,
        ...(actionName === 'build_drama' ? {
          scriptReviewHint: `Call drama.script_review({ path: "${authorization.path.path}" }) once to audit dramatic tension, narrator ratio, and spoken dialogue naturalness, then apply readyPatchOps/lineRewrites via drama.patch (op="apply_rewrites" or "update_beat").`
        } : {}),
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
  };

  registry.register({
    name: 'drama.build',
    description: [
      'Compile a structured Short-Drama / Motion-Graphics Video Screenplay JSON into a complete audio-visual video: 30fps H.264+AAC .mp4 (or VP9+Opus .webm) + self-contained interactive HTML5 master + synced .srt subtitles.',
      'Built-in multi-role voice acting (pass voiceMode="neural" for natural human-like online Edge/OpenAI Neural TTS under governed network lease with automatic local offline fallback, or voiceMode="auto"/"offline" for local Windows TTS with technical pronunciation dictionary for dda/SHA-256/READ_ONLY/build.yml/CamelCase/acronyms), real audio-RMS lip-sync, warm cinematic WebAudio BGM with voice auto-ducking & auto-SFX, rich differentiated Canvas2D visual components (architecture diagrams with animated data pulses, flowchart pipelines, IDE code-editor & syntax diff, KPI metric-board tiles, audit timelines, terminal, approval-card, alert, chat-phone), 11 cinematic shot types including full-stage (zero-avatar full-screen diagram/code), spotlight, picture-in-picture, and kinetic-title, smooth cross-dissolve/iris/glitch-cut transitions, fast offline WebCodecs MP4 encoding, and automated mediaCheck verification.',
      `Aspect ratios: 16:9 (1280x720, default) or 9:16 (720x1280 vertical). Themes: ${DRAMA_THEME_IDS.join(', ')} (default ${DEFAULT_DRAMA_THEME}).`,
      `Settings: ${DRAMA_SETTINGS.join(', ')}. Prop kinds: ${DRAMA_PROP_KINDS.join(', ')}. Shots: ${DRAMA_SHOTS.join(', ')}. Voice presets: ${VOICE_PRESET_IDS.join(', ')}.`,
      'Always prefer drama.build over hand-writing static chat-bubble HTML or slow Playwright screenshot scripts whenever creating a short drama, explainer, or promo video. For targeted follow-up edits in this run, use drama.patch.'
    ].join(' '),
    inputSchema: dramaBuildInputSchema,
    promptSchema: DRAMA_BUILD_PROMPT_SCHEMA,
    normalizeInput: normalizeDramaBuildInput,
    readOnly: false,
    metadata: {
      actionClass: 'SIDE_EFFECT',
      capability: CAPABILITIES.WRITE_FILE,
      available
    },
    handler: async (input, context) => {
      const targetPath = typeof input?.path === 'string' ? input.path.trim() : '';
      const mergedSpec = {
        ...(input?.theme !== undefined ? { theme: input.theme } : {}),
        ...(input?.visualStyle !== undefined ? { visualStyle: input.visualStyle } : {}),
        ...(input?.dramaMode !== undefined ? { dramaMode: input.dramaMode } : {}),
        ...(input?.aspectRatio !== undefined ? { aspectRatio: input.aspectRatio } : {}),
        ...(input?.targetDurationSec !== undefined ? { targetDurationSec: input.targetDurationSec } : {}),
        ...input.spec
      };
      return executeDramaBuild({
        targetPath,
        mergedSpec,
        voiceMode: input?.voiceMode || 'auto',
        voiceProvider: input?.voiceProvider || 'auto',
        imageMode: input?.imageMode || 'auto',
        generateCharacterSheets: input?.generateCharacterSheets || 'auto',
        useCharacterBible: input?.useCharacterBible !== false,
        lockCharacterBible: input?.lockCharacterBible === true,
        saveToCharacterBible: input?.saveToCharacterBible === true,
        characterBiblePath: input?.characterBiblePath,
        shouldVerify: input?.verify !== false,
        allowOverwrite: input?.overwrite === true,
        writeHtml: input?.writeHtml !== false,
        writeSrt: input?.writeSrt !== false,
        htmlPath: input?.htmlPath,
        srtPath: input?.srtPath,
        actionName: 'build_drama',
        context
      });
    }
  });

  registry.register({
    name: 'drama.patch',
    description: 'Apply targeted incremental edits (update_scene, replace_scene, insert_scene, remove_scene, move_scene, update_beat, insert_beat, remove_beat, update_character, add_character, apply_rewrites, update_meta) to a short drama built earlier in this run or in a prior run (automatically recovering the screenplay and cached voice clips from the companion .html master). Scene and beat indices are 1-based.',
    inputSchema: dramaPatchInputSchema,
    promptSchema: DRAMA_PATCH_PROMPT_SCHEMA,
    normalizeInput: normalizeDramaPatchInput,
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
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'drama.patch path must end with .mp4, .webm, or .html');
      }
      const { canonical, cached, recoveredFromDisk } = await resolveOrRecoverDramaState(targetPath, { seedVoiceCache: true });

      if (!cached) {
        throw new SafetyError(
          SAFETY_ERROR_CODES.PATH_INVALID,
          `drama.patch requires a drama built earlier in this run or a companion .html master on disk (no cached spec or readable HTML master for "${targetPath}")`
        );
      }
      const { spec: patchedSpec, applied } = applyDramaPatchOps(cached.spec, input.ops);
      return executeDramaBuild({
        targetPath: canonical.path,
        mergedSpec: patchedSpec,
        voiceMode: input?.voiceMode ?? cached.voiceMode,
        voiceProvider: input?.voiceProvider ?? cached.voiceProvider ?? 'auto',
        imageMode: input?.imageMode ?? cached.imageMode ?? 'auto',
        generateCharacterSheets: input?.generateCharacterSheets ?? cached.generateCharacterSheets ?? 'auto',
        regenerateSceneIds: Array.isArray(input?.regenerateScenes) ? input.regenerateScenes : [],
        useCharacterBible: false,
        saveToCharacterBible: input?.saveToCharacterBible === true,
        characterBiblePath: input?.characterBiblePath,
        shouldVerify: input?.verify !== false,
        allowOverwrite: recoveredFromDisk ? input?.overwrite === true : false,
        writeHtml: cached.writeHtml,
        writeSrt: cached.writeSrt,
        htmlPath: recoveredFromDisk ? undefined : cached.htmlPath,
        srtPath: recoveredFromDisk ? undefined : cached.srtPath,
        actionName: 'patch_drama',
        appliedOps: applied,
        context
      });
    }
  });

  registry.register({
    name: 'drama.inspect',
    description: [
      'Read-only inspection of an existing short drama (.mp4, .webm, or .html) in the workspace.',
      'Recovers the compact structured screenplay summary (metadata, cast with voice/hair/outfit, per-scene 1-based beats, timings, props, voiceSummary, imageSummary, tensionCurve, and static audit warnings) directly from the companion .html master without truncating on base64 assets. Optionally pass renderKeyframes: true to capture up to 4 rendered scene screenshots via Playwright for visual inspection before calling drama.patch.'
    ].join(' '),
    inputSchema: {
      type: 'object',
      required: ['path'],
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          minLength: 5,
          maxLength: 512,
          description: 'Workspace-relative path of the .mp4, .webm, or .html drama to inspect.'
        },
        scenes: {
          type: 'array',
          maxItems: 12,
          items: { type: 'integer', minimum: 1, maximum: MAX_DRAMA_SCENES },
          description: 'Optional 1-based scene numbers to include in detail (defaults to all scenes).'
        },
        renderKeyframes: {
          type: 'boolean',
          description: 'When true, capture up to 4 rendered scene keyframes via Playwright as visual attachments (default false).'
        }
      }
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async (input, context) => {
      const targetPath = typeof input?.path === 'string' ? input.path.trim() : '';
      const ext = extname(targetPath).toLowerCase();
      if (!targetPath || !['.mp4', '.webm', '.html'].includes(ext)) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'drama.inspect path must end with .mp4, .webm, or .html');
      }
      const { canonical, cached } = await resolveOrRecoverDramaState(targetPath, { seedVoiceCache: false });
      if (!cached?.spec) {
        throw new SafetyError(
          SAFETY_ERROR_CODES.WORKSPACE_NOT_FOUND,
          `No readable drama screenplay master found for "${targetPath}" (expected cached spec or companion .html master with drama-data).`
        );
      }
      const normalized = normalizeDramaSpec(cached.spec);
      const timeline = cached.timeline || null;
      const audit = cached.audit || auditDramaSpec(normalized, timeline);
      const diag = computeDeterministicDramaDiagnostics(normalized, timeline, { genre: normalized.genre });
      const selectedScenes = Array.isArray(input?.scenes) && input.scenes.length > 0
        ? new Set(input.scenes.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= normalized.scenes.length))
        : null;
      const timedSceneByIdx = new Map((timeline?.scenes || []).map((s) => [s.index, s]));
      const scenesSummary = normalized.scenes
        .filter((s) => !selectedScenes || selectedScenes.has(s.index))
        .map((s) => {
          const ts = timedSceneByIdx.get(s.index);
          const timedBeatMap = new Map((ts?.beats || []).map((b) => [b.id, b]));
          return {
            scene: s.index,
            id: s.id,
            title: s.title,
            setting: s.setting,
            mood: s.mood,
            ...(ts ? { startSec: ts.startSec, endSec: ts.endSec } : {}),
            prop: s.prop ? { kind: s.prop.kind, title: s.prop.title, ...(s.prop.stamp ? { stamp: s.prop.stamp } : {}) } : null,
            beats: s.beats.map((b, bIdx) => {
              const tb = timedBeatMap.get(b.id);
              return {
                beat: bIdx + 1,
                id: b.id,
                speaker: b.speaker,
                ...(b.target ? { target: b.target } : {}),
                shot: b.shot,
                camera: b.camera,
                emotion: b.emotion,
                action: b.action,
                ...(b.interrupt ? { interrupt: true } : {}),
                showProp: Boolean(b.showProp || b.autoClue),
                ...(tb ? { startSec: tb.startSec, endSec: tb.endSec } : {}),
                text: b.text
              };
            })
          };
        });

      const dramaSummary = {
        title: normalized.title,
        ...(normalized.subtitle ? { subtitle: normalized.subtitle } : {}),
        ...(normalized.tagline ? { tagline: normalized.tagline } : {}),
        ...(normalized.episodeNumber !== undefined ? { episodeNumber: normalized.episodeNumber } : {}),
        ...(normalized.totalEpisodes !== undefined ? { totalEpisodes: normalized.totalEpisodes } : {}),
        ...(normalized.recap ? { recap: normalized.recap } : {}),
        ...(normalized.cliffhanger ? { cliffhanger: normalized.cliffhanger } : {}),
        aspectRatio: normalized.aspectRatio,
        width: normalized.width,
        height: normalized.height,
        dramaMode: normalized.dramaMode,
        visualStyle: normalized.visualStyle,
        theme: normalized.themeId,
        durationSec: timeline?.totalDurationSec ?? null,
        sceneCount: normalized.scenes.length,
        beatCount: audit.beatCount,
        voiceSummary: timeline?.voiceSummary ?? null,
        imageSummary: timeline?.imageSummary ?? null,
        characters: normalized.characters.map((c) => ({
          id: c.id,
          name: c.name,
          role: c.role,
          type: c.type,
          gender: c.gender,
          voice: c.voice,
          hairStyle: c.hairStyle,
          hairColor: c.hairColor,
          outfit: c.outfit,
          ...(c.outfitColor ? { outfitColor: c.outfitColor } : {})
        })),
        scenes: scenesSummary,
        tensionCurve: diag.metrics.tensionCurve,
        dramaturgyScore: diag.score,
        warnings: audit.warnings
      };

      let visualAttachments = [];
      let captureStatus = 'SKIPPED';
      if (input?.renderKeyframes === true && cached.html && timeline) {
        const cap = await captureDramaSceneKeyframes(cached.html, timeline, {
          width: normalized.width,
          height: normalized.height,
          maxScenes: 4,
          explicitScenes: input.scenes,
          signal: context?.signal
        });
        captureStatus = cap.status;
        visualAttachments = (cap.frames || []).map((frame) => ({
          scene: frame.scene,
          mimeType: frame.mimeType,
          dataBase64: frame.dataBase64,
          caption: `Scene ${frame.scene}: ${frame.title}`
        }));
      }

      return {
        ok: true,
        path: canonical.path,
        dramaSummary,
        ...(input?.renderKeyframes === true ? { captureStatus } : {}),
        ...(visualAttachments.length > 0 ? { _visualAttachments: visualAttachments } : {})
      };
    }
  });

  registry.register({
    name: 'drama.plan_script',
    description: [
      'Stage 1 read-only Short-Drama Beat-Sheet & Character-Conflict Planner + Linter. Call BEFORE drama.build on >=3-act short dramas to lock genre, 3-second concrete incitingHook, desire-vs-obstacle coreConflict, climaxTwist, contrasting character personas (desire, flawOrStance, voiceHabit), and per-act conflictTurn + visualAction.',
      'Rejects dry feature-brochure act lists, lecture/webinar cold opens, hollow corporate slogans, and mouthpiece characters before compiling video. Returns lint issues, 0-100 score, recommendedSpine, and blueprintMarkdown.'
    ].join(' '),
    inputSchema: {
      type: 'object',
      required: ['title', 'acts'],
      additionalProperties: false,
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 100 },
        genre: { type: 'string', enum: [...DRAMA_GENRES], description: 'workplace-reversal, cyber-thriller, tech-comedy, product-story, concept-explainer, or general-drama.' },
        visualStyle: { type: 'string', enum: [...DRAMA_VISUAL_STYLES], description: 'Switchable visual style: cinematic-real (default), anime-cinema, urban-webtoon, or cyber-neon.' },
        targetDurationSec: { type: 'number', minimum: 20, maximum: 240 },
        logline: { type: 'string', maxLength: 220, description: 'One-sentence story spine: protagonist + concrete stake + obstacle + reversal.' },
        incitingHook: { type: 'string', maxLength: 200, description: 'Concrete 3-second cold-open crisis, anomaly, or tense line (never a lecture greeting).' },
        coreConflict: { type: 'string', maxLength: 240, description: 'Protagonist desire/shortcut vs. hard boundary, antagonist, or hidden truth.' },
        climaxTwist: { type: 'string', maxLength: 240, description: 'Unexpected reveal, caught-red-handed interception, or emotional reversal.' },
        powerReversal: { type: 'string', maxLength: 200, description: 'How the power balance flips between protagonist and antagonist at the climax.' },
        payoffLine: { type: 'string', maxLength: 140, description: 'Earned final human callback / punchline (not a dry ad slogan).' },
        cliffhanger: { type: 'string', maxLength: 140, description: 'Optional next-episode cliffhanger hook for multi-episode series.' },
        characters: {
          type: 'array',
          maxItems: MAX_DRAMA_CHARACTERS,
          items: {
            type: 'object',
            required: ['name'],
            additionalProperties: false,
            properties: {
              id: { type: 'string', maxLength: 32 },
              name: { type: 'string', minLength: 1, maxLength: 32 },
              role: { type: 'string', maxLength: 48 },
              desire: { type: 'string', maxLength: 120 },
              flawOrStance: { type: 'string', maxLength: 120 },
              voiceHabit: { type: 'string', maxLength: 100 },
              appearance: { type: 'string', maxLength: 200 }
            }
          }
        },
        acts: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_DRAMA_SCENES,
          items: {
            type: 'object',
            required: ['title'],
            additionalProperties: false,
            properties: {
              title: { type: 'string', minLength: 1, maxLength: 64, description: 'Concise act title (<=64 chars).' },
              dramaticGoal: { type: 'string', maxLength: 160, description: 'Act narrative or emotional goal (<=160 chars).' },
              conflictTurn: { type: 'string', maxLength: 160, description: 'Status or emotion reversal within this act (<=160 chars).' },
              visualAction: { type: 'string', maxLength: 160, description: 'Concrete on-screen action or visual prop cue (<=160 chars).' },
              blockingAndStaging: { type: 'string', maxLength: 160, description: 'Character blocking, framing, or staging cue (<=160 chars).' },
              hookToNext: { type: 'string', maxLength: 140, description: 'Suspense hook bridging to the next act (<=140 chars).' }
            }
          }
        }
      }
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async (input) => ({
      ok: true,
      ...planDramaScript(input)
    })
  });

  registry.register({
    name: 'drama.script_review',
    description: [
      'Stage 2 read-only Chief Short-Drama Script Doctor & Dialogue Polish Critic for a .mp4, .webm, or .html drama built via drama.build (or existing on disk with a companion .html master). Works across all text-only and multimodal models.',
      'Audits 3-second hook power, desire-vs-obstacle conflict escalation, narrator overuse (Show Don\'t Tell), brochure/bullet recitation, character distinctness, and ending payoff.',
      'Returns exact scene/beat findings plus concrete ready-to-patch lineRewrites that can be applied directly via drama.patch (op="update_beat").'
    ].join(' '),
    inputSchema: {
      type: 'object',
      required: ['path'],
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          minLength: 5,
          maxLength: 512,
          description: 'Workspace-relative path of the .mp4, .webm, or .html drama to review.'
        },
        genre: { type: 'string', enum: [...DRAMA_GENRES] },
        focus: { type: 'string', maxLength: 600, description: 'Optional specific scene, character voice, or pacing concern to critique.' }
      }
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async (input, context) => {
      const targetPath = typeof input?.path === 'string' ? input.path.trim() : '';
      const ext = extname(targetPath).toLowerCase();
      if (!targetPath || !['.mp4', '.webm', '.html'].includes(ext)) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'drama.script_review path must end with .mp4, .webm, or .html');
      }
      const { canonical, cached } = await resolveOrRecoverDramaState(targetPath, { seedVoiceCache: false });
      if (!cached?.spec) {
        throw new SafetyError(
          SAFETY_ERROR_CODES.PATH_INVALID,
          `drama.script_review requires a drama built earlier in this run or a companion .html master on disk (no cached spec or readable HTML master for "${targetPath}")`
        );
      }
      const normalized = normalizeDramaSpec(cached.spec);
      const review = await reviewDramaScript({
        spec: normalized,
        timeline: cached.timeline || null,
        audit: cached.audit || auditDramaSpec(normalized, cached.timeline || null),
        contentReviewer,
        genre: input?.genre,
        focus: input?.focus,
        signal: context?.signal
      });
      return {
        ok: true,
        path: canonical.path,
        ...review
      };
    }
  });

  registry.register({
    name: 'drama.character_bible',
    description: [
      'Read-only workspace Short-Drama Character Bible inspector & cross-episode consistency checker.',
      'Lists saved recurring characters (appearance, hairColor, skinTone, eyeColor, ageGroup, faceShape, outfit, accessory, voice, seed, referenceImagePath, episodes) from docs/characters/character-bible.json (or custom biblePath), gets a single character card, or audits a draft characters array for CHARACTER_BIBLE_DRIFT before calling drama.build.'
    ].join(' '),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'check'], description: '"list" (default), "get" (single characterId), or "check" (audit draft characters against the Bible).' },
        characterId: { type: 'string', maxLength: 32 },
        biblePath: { type: 'string', maxLength: 320 },
        characters: {
          type: 'array',
          maxItems: MAX_DRAMA_CHARACTERS,
          items: dramaCharacterPatchSchema
        }
      }
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async (input) => {
      const action = String(input?.action || 'list').trim().toLowerCase();
      const loaded = await readWorkspaceCharacterBible(input?.biblePath || '');
      if (action === 'get') {
        const cid = String(input?.characterId || '').trim().toLowerCase();
        const card = loaded.data.characters.find((c) => c.id === cid || c.name.toLowerCase() === cid) || null;
        return {
          ok: true,
          found: loaded.found && Boolean(card),
          biblePath: loaded.path,
          character: card
        };
      }
      if (action === 'check') {
        const drifts = auditCharactersAgainstBible(input?.characters || [], loaded.data);
        return {
          ok: true,
          found: loaded.found,
          biblePath: loaded.path,
          consistent: drifts.length === 0,
          driftCount: drifts.length,
          drifts
        };
      }
      return {
        ok: true,
        found: loaded.found,
        biblePath: loaded.path,
        characterCount: loaded.data.characters.length,
        characters: loaded.data.characters
      };
    }
  });

  registry.register({
    name: 'drama.visual_review',
    description: [
      'Read-only Multimodal VLM & Deterministic Short-Drama Character Consistency Critic.',
      'Captures representative scene keyframes from the compiled .html master via Playwright, runs layoutAudit + deterministic character contrast & Character Bible drift checks, and (when a vision model such as deepseek-v4.1-flash is available) audits cross-scene face/hair/costume consistency and actor framing. Returns exact findings and regenerateScenes indices to patch via drama.patch.'
    ].join(' '),
    inputSchema: {
      type: 'object',
      required: ['path'],
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          minLength: 5,
          maxLength: 512,
          description: 'Workspace-relative path of the .mp4, .webm, or .html drama to visually audit.'
        },
        scenes: {
          type: 'array',
          maxItems: 10,
          items: { type: 'integer', minimum: 1, maximum: MAX_DRAMA_SCENES },
          description: 'Optional 1-based scene numbers to inspect (defaults to first 6 scenes).'
        },
        maxScenes: { type: 'integer', minimum: 1, maximum: 10 },
        focus: { type: 'string', maxLength: 600, description: 'Optional consistency or framing concern to inspect closely.' },
        biblePath: { type: 'string', maxLength: 320 },
        includeCapturedImages: { type: 'boolean' }
      }
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async (input, context) => {
      const targetPath = typeof input?.path === 'string' ? input.path.trim() : '';
      const ext = extname(targetPath).toLowerCase();
      if (!targetPath || !['.mp4', '.webm', '.html'].includes(ext)) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'drama.visual_review path must end with .mp4, .webm, or .html');
      }
      const { canonical, cached } = await resolveOrRecoverDramaState(targetPath, { seedVoiceCache: false });
      if (!cached?.spec) {
        throw new SafetyError(
          SAFETY_ERROR_CODES.PATH_INVALID,
          `drama.visual_review requires a drama built earlier in this run or a companion .html master on disk (no cached spec or readable HTML master for "${targetPath}")`
        );
      }
      const normalized = normalizeDramaSpec(cached.spec);
      let html = cached.html || '';
      if (!html) {
        const masterHtmlRel = ext === '.html' ? canonical.path : siblingPathWithExt(canonical.path, '.html');
        try {
          const masterCan = await monitor.canonicalPath(masterHtmlRel, { forWrite: false });
          if (masterCan.exists && !masterCan.metadata?.isDirectory()) {
            html = await readFile(masterCan.absolutePath, 'utf8');
          }
        } catch {}
      }
      const loadedBible = await readWorkspaceCharacterBible(input?.biblePath || '');
      const review = await reviewDramaVisualConsistency({
        spec: normalized,
        timeline: cached.timeline || null,
        html,
        characterRefs: cached.characterRefs || {},
        bibleData: loadedBible.found ? loadedBible.data : null,
        visionReviewer,
        focus: input?.focus || '',
        maxScenes: input?.maxScenes || 6,
        explicitScenes: input?.scenes,
        includeCapturedImages: input?.includeCapturedImages === true,
        signal: context?.signal
      });
      return {
        ok: true,
        path: canonical.path,
        ...review
      };
    }
  });
}

export async function runDramaCommand() {
  const operation = positionalOperation('themes');
  if (operation === 'themes') {
    return {
      ok: true,
      defaultTheme: DEFAULT_DRAMA_THEME,
      defaultVisualStyle: DEFAULT_DRAMA_VISUAL_STYLE,
      defaultAspectRatio: DEFAULT_DRAMA_ASPECT,
      visualStyles: [...DRAMA_VISUAL_STYLES],
      dramaModes: [...DRAMA_MODES],
      blocking: [...DRAMA_BLOCKING],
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

  if (operation === 'inspect') {
    const filePath = argValue('--path') || argValue('--output');
    if (!filePath) throw new Error('DRAMA_PATH_REQUIRED');
    const resolvedPath = resolve(filePath);
    const htmlPath = extname(resolvedPath).toLowerCase() === '.html' ? resolvedPath : siblingPathWithExt(resolvedPath, '.html');
    const rawHtml = await readFile(htmlPath, 'utf8');
    const marker = '<script id="drama-data" type="application/json">';
    const startIdx = rawHtml.indexOf(marker);
    const endIdx = startIdx >= 0 ? rawHtml.indexOf('</script>', startIdx + marker.length) : -1;
    if (startIdx < 0 || endIdx <= startIdx) throw new Error('DRAMA_HTML_DATA_MISSING');
    const parsed = JSON.parse(rawHtml.slice(startIdx + marker.length, endIdx));
    const normalized = normalizeDramaSpec(parsed.spec);
    const audit = auditDramaSpec(normalized, parsed.timeline || null);
    const diag = computeDeterministicDramaDiagnostics(normalized, parsed.timeline || null, { genre: normalized.genre });
    return {
      ok: true,
      path: resolvedPath,
      title: normalized.title,
      dramaMode: normalized.dramaMode,
      visualStyle: normalized.visualStyle,
      durationSec: parsed.timeline?.totalDurationSec ?? null,
      sceneCount: normalized.scenes.length,
      beatCount: audit.beatCount,
      characters: normalized.characters.map((c) => ({ id: c.id, name: c.name, type: c.type, gender: c.gender, voice: c.voice })),
      tensionCurve: diag.metrics.tensionCurve,
      dramaturgyScore: diag.score,
      warnings: audit.warnings
    };
  }

  const specPath = argValue('--spec');
  if (!specPath) throw new Error('DRAMA_SPEC_REQUIRED');
  let rawSpec;
  try {
    rawSpec = JSON.parse(await readFile(resolve(specPath), 'utf8'));
  } catch (error) {
    throw new Error(`DRAMA_SPEC_READ_FAILED:${error instanceof Error ? error.message : String(error)}`);
  }

  if (operation === 'plan') {
    return {
      ok: true,
      ...planDramaScript(rawSpec)
    };
  }

  if (operation === 'review') {
    const spec = normalizeDramaSpec(rawSpec);
    const audit = auditDramaSpec(spec);
    const review = await reviewDramaScript({ spec, audit });
    return {
      ok: true,
      title: spec.title,
      dramaAudit: audit,
      scriptReview: review
    };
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
    const voiceProvider = argValue('--voice-provider') || 'auto';
    const imageMode = argValue('--image-mode') || 'auto';
    const visualStyle = argValue('--visual-style');
    const dramaMode = argValue('--drama-mode');
    const verify = !hasFlag('--no-verify');

    const effectiveSpec = {
      ...rawSpec,
      ...(visualStyle ? { visualStyle } : {}),
      ...(dramaMode ? { dramaMode } : {})
    };
    const compiled = await compileDrama(effectiveSpec, { voiceMode, voiceProvider, imageMode });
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
