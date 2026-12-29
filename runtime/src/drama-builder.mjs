// Cinematic Canvas2D short-drama compiler, screenplay normalizer/auditor,
// SRT subtitle generator, and self-contained interactive HTML master renderer.
// Renders animated vector characters with real audio-RMS lip-sync, 7 illustrated
// environments, 7 cinematic shot types, dynamic camera moves, diegetic props,
// procedural WebAudio BGM (with voice auto-ducking) + SFX, and synchronized voices.

import {
  VOICE_PRESET_IDS,
  estimateSpeechDurationSec,
  resolveVoicePreset,
  synthesizeDramaVoices
} from './drama-voice.mjs';
import {
  DRAMA_GENRES,
  computeDeterministicDramaDiagnostics
} from './drama-script-review.mjs';
import {
  DEFAULT_DRAMA_VISUAL_STYLE,
  DRAMA_VISUAL_STYLES,
  resolveDramaVisualAssets
} from './drama-image.mjs';

export { DEFAULT_DRAMA_VISUAL_STYLE, DRAMA_VISUAL_STYLES };
export const DRAMA_MODES = Object.freeze(['pure-human', 'character', 'hybrid', 'explainer']);

export const DRAMA_ASPECT_RATIOS = Object.freeze({
  '16:9': Object.freeze({ id: '16:9', width: 1280, height: 720, label: '横屏影院 16:9 (1280×720)' }),
  '9:16': Object.freeze({ id: '9:16', width: 720, height: 1280, label: '竖屏微短剧 9:16 (720×1280)' })
});

export const DRAMA_THEMES = Object.freeze({
  'cyber-noir': Object.freeze({
    id: 'cyber-noir',
    name: '深蓝科技悬疑',
    bg0: '#050814',
    bg1: '#0b1429',
    bg2: '#181030',
    accent: '#38bdf8',
    secondary: '#a78bfa',
    warm: '#fbbf24',
    danger: '#fb7185',
    success: '#34d399',
    text: '#f1f5ff',
    muted: '#94a8c8'
  }),
  'midnight-thriller': Object.freeze({
    id: 'midnight-thriller',
    name: '深夜红蓝危机',
    bg0: '#07080d',
    bg1: '#111522',
    bg2: '#240b14',
    accent: '#60a5fa',
    secondary: '#ef4444',
    warm: '#f59e0b',
    danger: '#ef4444',
    success: '#22c55e',
    text: '#f3f6fc',
    muted: '#9aa7bd'
  }),
  'warm-cinema': Object.freeze({
    id: 'warm-cinema',
    name: '暖调电影质感',
    bg0: '#100c0a',
    bg1: '#1d1612',
    bg2: '#2b1c14',
    accent: '#f59e0b',
    secondary: '#fb7185',
    warm: '#fcd34d',
    danger: '#f43f5e',
    success: '#2dd4bf',
    text: '#fdf6ee',
    muted: '#bfa995'
  }),
  'corporate-drama': Object.freeze({
    id: 'corporate-drama',
    name: '硬核职场大片',
    bg0: '#0a0e18',
    bg1: '#151c2c',
    bg2: '#23131a',
    accent: '#e60012',
    secondary: '#93c5fd',
    warm: '#f59e0b',
    danger: '#e60012',
    success: '#10b981',
    text: '#f4f7fb',
    muted: '#9ba6b8'
  }),
  'sunrise-hope': Object.freeze({
    id: 'sunrise-hope',
    name: '破晓治愈晨光',
    bg0: '#100d1c',
    bg1: '#1d1833',
    bg2: '#33202a',
    accent: '#fb923c',
    secondary: '#38bdf8',
    warm: '#fde047',
    danger: '#fb7185',
    success: '#34d399',
    text: '#fff8f2',
    muted: '#bfb0c9'
  }),
  'comedy-pop': Object.freeze({
    id: 'comedy-pop',
    name: '高饱和轻喜剧',
    bg0: '#120b24',
    bg1: '#1f1540',
    bg2: '#2f143b',
    accent: '#22d3ee',
    secondary: '#f472b6',
    warm: '#fde047',
    danger: '#fb7185',
    success: '#4ade80',
    text: '#ffffff',
    muted: '#bdaee0'
  })
});

export const DRAMA_THEME_IDS = Object.freeze(Object.keys(DRAMA_THEMES));
export const DRAMA_SETTINGS = Object.freeze([
  'night-office',
  'server-room',
  'meeting-room',
  'morning-office',
  'terminal-hud',
  'street-night',
  'home-desk',
  'coffee-shop',
  'control-center',
  'city-rooftop',
  'apartment-living',
  'rainy-alley',
  'executive-office',
  'hospital-corridor'
]);
export const DRAMA_MOODS = Object.freeze(['tense', 'alert', 'calm', 'dramatic', 'hopeful', 'triumph', 'comedy']);
export const DRAMA_SHOTS = Object.freeze([
  'establishing',
  'two-shot',
  'medium',
  'close-up',
  'extreme-close-up',
  'low-angle',
  'over-shoulder',
  'split-screen',
  'prop-insert',
  'full-stage',
  'spotlight',
  'picture-in-picture',
  'kinetic-title'
]);
export const DRAMA_CAMERAS = Object.freeze([
  'static',
  'push-in',
  'pull-out',
  'pan-left',
  'pan-right',
  'shake',
  'dutch-left',
  'dutch-right',
  'dramatic-push'
]);
export const DRAMA_EMOTIONS = Object.freeze([
  'neutral',
  'anxious',
  'angry',
  'shocked',
  'thinking',
  'smirk',
  'relieved',
  'determined',
  'proud'
]);
export const DRAMA_ACTIONS = Object.freeze([
  'idle',
  'typing',
  'pointing',
  'thinking',
  'arms-crossed',
  'phone',
  'shocked-recoil',
  'present',
  'celebrate',
  'walk',
  'slam-desk',
  'hand-over',
  'look-away',
  'hold-document',
  'drink-coffee'
]);
export const DRAMA_BLOCKING = Object.freeze([
  'hold',
  'enter-left',
  'enter-right',
  'step-closer',
  'step-back',
  'turn-away',
  'lean-in',
  'pace'
]);
export const DRAMA_SFX = Object.freeze([
  'none',
  'whoosh',
  'alert',
  'keyboard',
  'boom',
  'chime',
  'stamp',
  'heartbeat',
  'glitch',
  'ding',
  'slam',
  'riser',
  'phone-ping',
  'thunder'
]);
export const DRAMA_TRANSITIONS = Object.freeze(['cut', 'fade', 'dissolve', 'wipe', 'flash', 'zoom-in', 'iris', 'glitch-cut']);
export const DRAMA_PROP_KINDS = Object.freeze([
  'none',
  'terminal',
  'alert',
  'diff',
  'code-editor',
  'approval-card',
  'chat-phone',
  'metric-board',
  'evidence-stamp',
  'architecture',
  'flowchart',
  'timeline'
]);
export const DRAMA_HAIR_STYLES = Object.freeze([
  'short',
  'side-part',
  'bob',
  'ponytail',
  'long',
  'wavy',
  'bangs',
  'bun',
  'textured',
  'ai-core'
]);
export const DRAMA_HAIR_COLORS = Object.freeze(['ink', 'chestnut', 'silver', 'auburn', 'blonde', 'navy']);
export const DRAMA_SKIN_TONES = Object.freeze(['porcelain', 'warm-ivory', 'honey', 'tan', 'olive']);
export const DRAMA_EYE_COLORS = Object.freeze(['default', 'obsidian', 'amber', 'ocean', 'emerald', 'violet']);
export const DRAMA_AGE_GROUPS = Object.freeze(['young', 'adult', 'mature']);
export const DRAMA_FACE_SHAPES = Object.freeze(['oval', 'sharp', 'round']);
export const DRAMA_ACCESSORIES = Object.freeze(['none', 'earrings', 'scarf', 'headset', 'necklace', 'badge']);
export const DRAMA_OUTFIT_COLORS = Object.freeze(['ivory', 'white', 'sky', 'charcoal', 'navy', 'camel', 'burgundy', 'slate', 'black', 'emerald']);
export const DRAMA_OUTFITS = Object.freeze([
  'hoodie',
  'suit',
  'shirt',
  'lab',
  'casual',
  'hologram',
  'trench',
  'blazer',
  'dress',
  'turtleneck'
]);

const HAIR_STYLE_ALIASES = Object.freeze({
  'long-wavy': 'wavy',
  waves: 'wavy',
  curly: 'wavy',
  curls: 'wavy',
  updo: 'bun',
  chignon: 'bun',
  'top-knot': 'bun',
  'bangs-long': 'bangs',
  fringe: 'bangs',
  layered: 'textured',
  'wolf-cut': 'textured',
  'textured-crop': 'textured',
  'parted-long': 'long'
});

const PROP_KIND_ALIASES = Object.freeze({
  diagram: 'architecture',
  topology: 'architecture',
  'system-architecture': 'architecture',
  arch: 'architecture',
  pipeline: 'flowchart',
  workflow: 'flowchart',
  flow: 'flowchart',
  process: 'flowchart',
  code: 'code-editor',
  editor: 'code-editor',
  ide: 'code-editor',
  'audit-log': 'timeline',
  history: 'timeline',
  trace: 'timeline',
  kpi: 'metric-board',
  dashboard: 'metric-board',
  metrics: 'metric-board'
});

const SHOT_ALIASES = Object.freeze({
  fullscreen: 'full-stage',
  'full-screen': 'full-stage',
  'diagram-focus': 'full-stage',
  stage: 'full-stage',
  'visual-only': 'full-stage',
  pip: 'picture-in-picture',
  'corner-avatar': 'picture-in-picture',
  quote: 'kinetic-title',
  'quote-card': 'kinetic-title',
  'title-card': 'kinetic-title'
});

const TRANSITION_ALIASES = Object.freeze({
  crossfade: 'dissolve',
  'cross-dissolve': 'dissolve',
  glitch: 'glitch-cut'
});

export function canonicalizeDramaAlias(category, value) {
  const s = String(value ?? '').trim().toLowerCase();
  if (!s) return s;
  if (category === 'propKind') return PROP_KIND_ALIASES[s] || s;
  if (category === 'shot') return SHOT_ALIASES[s] || s;
  if (category === 'transition') return TRANSITION_ALIASES[s] || s;
  if (category === 'hairStyle') return HAIR_STYLE_ALIASES[s] || s;
  if (category === 'status') {
    if (s === 'neutral' || s === 'dim') return 'info';
    if (s === 'success' || s === 'pass') return 'ok';
    if (s === 'error' || s === 'fail') return 'danger';
    if (s === 'warning') return 'warn';
    return s;
  }
  return s;
}

/**
 * Pure helper inferring subtle wardrobe color, hair texture, and maturity details
 * from a character's freeform appearance text and explicit outfitColor/ageGroup fields.
 */
export function inferAppearanceVisualHints(char = {}) {
  const text = String(char?.appearance || '');
  const outfitKind = String(char?.outfit || '').toLowerCase();
  const isOuterwear = ['blazer', 'suit', 'trench', 'hoodie'].includes(outfitKind);
  let outfitTone = '';
  const explicitColor = String(char?.outfitColor || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(explicitColor)) {
    outfitTone = explicitColor;
  } else if (DRAMA_OUTFIT_COLORS.includes(explicitColor.toLowerCase())) {
    outfitTone = explicitColor.toLowerCase();
  } else if (/(?:深灰|炭灰|铁灰|charcoal|dark\s+gr[ae]y)/iu.test(text)) {
    outfitTone = 'charcoal';
  } else if (/(?:卡其|驼色|米色风衣|camel|khaki|beige)/iu.test(text)) {
    outfitTone = 'camel';
  } else if (/(?:酒红|红裙|绯红|burgundy|crimson|wine\s+red)/iu.test(text)) {
    outfitTone = 'burgundy';
  } else if (/(?:纯黑|黑色西装|黑色外套|黑色风衣|黑色卫衣|all[- ]black|black\s+(?:suit|blazer|hoodie|coat|turtleneck))/iu.test(text)) {
    outfitTone = 'black';
  } else if (/(?:墨绿|祖母绿|emerald|forest\s+green)/iu.test(text)) {
    outfitTone = 'emerald';
  } else if (/(?:藏青|深蓝|navy)/iu.test(text)) {
    outfitTone = 'navy';
  } else if (!isOuterwear && /(?:白衬衫|白色衬衫|白衬衣|米白|浅色衬衫|浅色衬衣|浅色上衣|ivory|white\s+shirt|light\s+shirt|light\s+blouse)/iu.test(text)) {
    outfitTone = 'ivory';
  } else if (!isOuterwear && /(?:浅蓝|天蓝|冰蓝|sky\s+blue|light\s+blue)/iu.test(text)) {
    outfitTone = 'sky';
  }

  let hairStyleHint = '';
  if (/(?:大波浪|长卷发|波浪长发|微卷|wavy|curls)/iu.test(text)) {
    hairStyleHint = 'wavy';
  } else if (/(?:丸子头|盘发|高盘发|bun|updo)/iu.test(text)) {
    hairStyleHint = 'bun';
  } else if (/(?:齐刘海|空气刘海|法式刘海|bangs|fringe)/iu.test(text)) {
    hairStyleHint = 'bangs';
  } else if (/(?:狼尾|微分碎盖|碎发|层次短发|wolf[- ]cut|textured)/iu.test(text)) {
    hairStyleHint = 'textured';
  }

  const saltAndPepper = Boolean(
    /(?:微白|花白|两鬓微白|鬓角微白|灰白|salt[- ]and[- ]pepper|silver[- ]streaked)/iu.test(text)
    || (char?.ageGroup === 'mature' && char?.hairColor === 'silver')
  );
  const stubble = Boolean(/(?:胡茬|胡须|络腮胡|stubble|goatee|beard)/iu.test(text));
  const rimlessGlasses = Boolean(/(?:金丝眼镜|细框|无框|rimless|wire[- ]frame|gold[- ]frame)/iu.test(text));
  const darkRimGlasses = Boolean(/(?:黑框眼镜|粗框|horn[- ]rim|black[- ]frame)/iu.test(text));

  return {
    outfitTone,
    hairStyleHint,
    saltAndPepper,
    stubble,
    rimlessGlasses,
    darkRimGlasses
  };
}

export const DEFAULT_DRAMA_THEME = 'cyber-noir';
export const DEFAULT_DRAMA_ASPECT = '16:9';
export const MAX_DRAMA_SCENES = 12;
export const MAX_DRAMA_BEATS_PER_SCENE = 12;
export const MAX_DRAMA_CHARACTERS = 6;

const CHARACTER_COLORS = ['#fbbf24', '#a78bfa', '#34d399', '#38bdf8', '#fb7185', '#fb923c'];

export function deriveCharacterSeed(charId, name = '') {
  const input = `${String(charId || 'char').trim().toLowerCase()}:${String(name || '').trim()}`;
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const unsigned = (h >>> 0) % 2147383647;
  return 100000 + unsigned;
}

function clampText(value, maxLen, fallback = '') {
  const s = String(value ?? '').replace(/\r\n?/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return fallback;
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function pickEnum(value, allowed, fallback) {
  const s = String(value ?? '').trim().toLowerCase();
  return allowed.includes(s) ? s : fallback;
}

function normalizePropLineItem(line) {
  if (typeof line === 'string') return { label: '', text: clampText(line, 110), tone: 'neutral' };
  return {
    label: clampText(line?.label || line?.key || '', 32),
    text: clampText(line?.text || line?.value || line?.detail || '', 110),
    tone: pickEnum(line?.tone || line?.status, ['neutral', 'ok', 'danger', 'warn', 'info', 'dim'], 'neutral')
  };
}

function inferSemanticPropStatus(stamp, title = '') {
  const probe = `${String(stamp ?? '')} ${String(title ?? '')}`.trim();
  if (!probe) return 'info';
  if (/(?:驳回|拒绝|越界|拦截|违规|失败|告警|未授权|denied|reject(?:ed)?|fail[-_\s]?closed|blocked|violation)/iu.test(probe)) {
    return 'danger';
  }
  if (/(?:验收通过|已批准|已脱敏|已验证|零打扰|留证|verified|approved|audited|passed)/iu.test(probe)) {
    return 'ok';
  }
  return 'info';
}

function normalizeProp(rawProp) {
  if (!rawProp || typeof rawProp !== 'object') return null;
  const rawKind = canonicalizeDramaAlias('propKind', rawProp.kind || rawProp.type);
  const kind = pickEnum(rawKind, DRAMA_PROP_KINDS, 'terminal');
  if (kind === 'none') return null;
  const rawLines = Array.isArray(rawProp.lines) ? rawProp.lines : (Array.isArray(rawProp.items) ? rawProp.items : []);
  const lines = rawLines
    .slice(0, 8)
    .map(normalizePropLineItem)
    .filter((l) => l.text || l.label);

  const language = clampText(rawProp.language || rawProp.lang || '', 20);
  const rawCode = typeof rawProp.code === 'string'
    ? rawProp.code.replace(/\r\n?/g, '\n').split('\n')
    : (Array.isArray(rawProp.code) ? rawProp.code : []);
  const code = rawCode
    .slice(0, 12)
    .map((line) => String(line ?? '').replace(/\t/g, '  ').slice(0, 110))
    .filter((l) => l.trim().length > 0);

  let nodes = Array.isArray(rawProp.nodes)
    ? rawProp.nodes
      .slice(0, 8)
      .map((n, idx) => ({
        id: clampText(n?.id || `n${idx + 1}`, 32),
        label: clampText(n?.label || n?.name || n?.title || `Node ${idx + 1}`, 36),
        sublabel: clampText(n?.sublabel || n?.detail || n?.text || '', 48),
        layer: Math.max(0, Math.min(3, Number.isInteger(n?.layer) ? n.layer : Math.floor(idx / 3))),
        tone: pickEnum(n?.tone || n?.status, ['neutral', 'ok', 'danger', 'warn', 'info', 'dim'], 'info')
      }))
      .filter((n) => n.label)
    : [];

  let edges = Array.isArray(rawProp.edges)
    ? rawProp.edges
      .slice(0, 10)
      .map((e) => ({
        from: clampText(e?.from || '', 32),
        to: clampText(e?.to || '', 32),
        label: clampText(e?.label || '', 28)
      }))
      .filter((e) => e.from && e.to)
    : [];

  // Weak-model auto-synthesis: if kind === 'architecture' and only lines were provided, derive layered nodes & edges
  if (kind === 'architecture' && nodes.length === 0 && lines.length > 0) {
    const perLayer = Math.max(1, Math.ceil(lines.length / Math.min(3, Math.max(2, lines.length))));
    nodes = lines.slice(0, 8).map((l, idx) => ({
      id: `n${idx + 1}`,
      label: clampText(l.label || l.text, 32),
      sublabel: l.label ? clampText(l.text, 44) : '',
      layer: Math.min(2, Math.floor(idx / perLayer)),
      tone: l.tone === 'neutral' ? 'info' : l.tone
    }));
    if (edges.length === 0 && nodes.length >= 2) {
      for (let i = 0; i < nodes.length - 1; i += 1) {
        edges.push({ from: nodes[i].id, to: nodes[i + 1].id, label: '' });
      }
    }
  }

  let steps = Array.isArray(rawProp.steps)
    ? rawProp.steps
      .slice(0, 7)
      .map((s, idx) => (typeof s === 'string'
        ? { id: `s${idx + 1}`, label: clampText(s, 36), detail: '', tone: 'info' }
        : {
            id: clampText(s?.id || `s${idx + 1}`, 32),
            label: clampText(s?.label || s?.title || s?.name || `Step ${idx + 1}`, 36),
            detail: clampText(s?.detail || s?.text || s?.subtitle || '', 56),
            tone: pickEnum(s?.tone || s?.status, ['neutral', 'ok', 'danger', 'warn', 'info', 'dim'], 'info')
          }))
      .filter((s) => s.label)
    : [];

  // Weak-model auto-synthesis: if kind === 'flowchart' and only lines were provided, derive pipeline steps
  if (kind === 'flowchart' && steps.length === 0 && lines.length > 0) {
    steps = lines.slice(0, 7).map((l, idx) => ({
      id: `s${idx + 1}`,
      label: clampText(l.label || l.text, 34),
      detail: l.label ? clampText(l.text, 52) : '',
      tone: l.tone === 'neutral' ? 'info' : l.tone
    }));
  }

  // Weak-model auto-synthesis: if kind === 'timeline' and only steps were provided, derive timeline lines
  if (kind === 'timeline' && lines.length === 0 && steps.length > 0) {
    for (let idx = 0; idx < Math.min(7, steps.length); idx += 1) {
      const s = steps[idx];
      lines.push({
        label: (s.id && !/^s\d+$/iu.test(s.id)) ? clampText(s.id, 24) : `STEP ${String(idx + 1).padStart(2, '0')}`,
        text: clampText(s.detail ? `${s.label} · ${s.detail}` : s.label, 110),
        tone: s.tone === 'neutral' ? 'info' : (s.tone || 'info')
      });
    }
  }

  const activeNode = clampText(rawProp.activeNode || '', 32);
  const activeStep = rawProp.activeStep !== undefined && rawProp.activeStep !== null
    ? (typeof rawProp.activeStep === 'number' ? rawProp.activeStep : clampText(rawProp.activeStep, 32))
    : undefined;

  const rawStatus = rawProp.status || rawProp.tone;
  const inferredStatus = rawStatus
    ? pickEnum(canonicalizeDramaAlias('status', rawStatus), ['info', 'ok', 'danger', 'warn'], 'info')
    : inferSemanticPropStatus(rawProp.stamp, rawProp.title || rawProp.heading);

  return {
    kind,
    title: clampText(rawProp.title || rawProp.heading || 'SYSTEM', 48),
    subtitle: clampText(rawProp.subtitle || '', 64),
    status: inferredStatus,
    stamp: clampText(rawProp.stamp || '', 32),
    lines,
    ...(language ? { language } : {}),
    ...(code.length ? { code } : {}),
    ...(nodes.length ? { nodes } : {}),
    ...(edges.length ? { edges } : {}),
    ...(steps.length ? { steps } : {}),
    ...(activeNode ? { activeNode } : {}),
    ...(activeStep !== undefined ? { activeStep } : {})
  };
}

export function normalizeDramaSpec(rawSpec) {
  if (!rawSpec || typeof rawSpec !== 'object' || Array.isArray(rawSpec)) {
    throw new Error('DRAMA_SPEC_INVALID:spec must be an object');
  }
  const title = clampText(rawSpec.title, 80);
  if (!title) throw new Error('DRAMA_SPEC_INVALID:title is required');

  const rawScenes = Array.isArray(rawSpec.scenes) ? rawSpec.scenes : [];
  if (rawScenes.length === 0) throw new Error('DRAMA_SPEC_INVALID:at least one scene is required');
  if (rawScenes.length > MAX_DRAMA_SCENES) {
    throw new Error(`DRAMA_SPEC_INVALID:scenes must be <= ${MAX_DRAMA_SCENES}`);
  }

  const aspectKey = rawSpec.aspectRatio === '9:16' || rawSpec.orientation === 'portrait' || rawSpec.orientation === 'vertical'
    ? '9:16'
    : '16:9';
  const aspect = DRAMA_ASPECT_RATIOS[aspectKey];
  const themeId = pickEnum(rawSpec.theme, DRAMA_THEME_IDS, DEFAULT_DRAMA_THEME);
  const theme = DRAMA_THEMES[themeId];
  const fps = Math.max(24, Math.min(30, Number.parseInt(rawSpec.fps ?? 30, 10) || 30));
  const bgmMood = pickEnum(rawSpec.bgmMood || rawSpec.bgm, [...DRAMA_MOODS, 'cinematic', 'tech', 'emotional', 'none'], 'cinematic');
  const rawTargetDuration = Number(rawSpec.targetDurationSec);
  const targetDurationSec = Number.isFinite(rawTargetDuration) && rawTargetDuration > 0
    ? Number(Math.max(20, Math.min(240, rawTargetDuration)).toFixed(1))
    : undefined;
  const genre = rawSpec.genre ? pickEnum(rawSpec.genre, DRAMA_GENRES, '') : '';
  const visualStyle = pickEnum(rawSpec.visualStyle, DRAMA_VISUAL_STYLES, DEFAULT_DRAMA_VISUAL_STYLE);
  const hasExplicitStageProp = rawScenes.some((s) => {
    if (!s?.prop || typeof s.prop !== 'object') return false;
    const k = canonicalizeDramaAlias('propKind', s.prop.kind || s.prop.type);
    return k !== 'none';
  });
  const defaultDramaMode = genre === 'concept-explainer'
    ? 'explainer'
    : (hasExplicitStageProp ? 'hybrid' : 'pure-human');
  const dramaMode = pickEnum(rawSpec.dramaMode, DRAMA_MODES, defaultDramaMode);
  const isPureHuman = dramaMode === 'pure-human';
  const isActorFirst = dramaMode === 'pure-human' || dramaMode === 'character';

  // Normalize characters
  const rawChars = Array.isArray(rawSpec.characters) ? rawSpec.characters.slice(0, MAX_DRAMA_CHARACTERS) : [];
  const characters = [];
  const charMap = new Map();
  const explicitHairColorSet = new Set();
  const explicitVoiceSet = new Set();

  rawChars.forEach((c, idx) => {
    const id = clampText(c?.id || `char${idx + 1}`, 32).toLowerCase().replace(/[^a-z0-9_-]/g, '') || `char${idx + 1}`;
    if (charMap.has(id)) return;
    const rawIsAi = c?.type === 'ai' || c?.gender === 'ai';
    const type = (isPureHuman && rawIsAi) ? 'human' : (rawIsAi ? 'ai' : 'human');
    const existingMales = characters.filter((ch) => ch.gender === 'male').length;
    const existingFemales = characters.filter((ch) => ch.gender === 'female').length;
    const fallbackHumanGender = existingFemales < existingMales ? 'female' : (idx % 2 === 0 ? 'male' : 'female');
    const gender = type === 'ai'
      ? 'ai'
      : pickEnum(c?.gender, ['male', 'female'], fallbackHumanGender);
    const rawVoice = typeof c?.voice === 'string' ? c.voice.trim().toLowerCase() : '';
    const effectiveVoiceHint = (isPureHuman && ((!rawVoice && rawIsAi) || rawVoice === 'ai'))
      ? (gender === 'female' ? 'female-warm' : 'male-deep')
      : rawVoice;
    const preset = resolveVoicePreset(effectiveVoiceHint, { gender, type, role: c?.role });
    if (rawVoice && (rawVoice !== 'ai' || !isPureHuman)) {
      explicitVoiceSet.add(id);
    }
    const explicitAiCore = c?.hairStyle === 'ai-core' || c?.avatarStyle === 'orb';
    // In pure-human and character modes, NEVER render a spinning radar orb!
    const avatarStyle = isActorFirst
      ? 'humanoid'
      : (type === 'ai' ? pickEnum(c?.avatarStyle, ['humanoid', 'orb'], explicitAiCore ? 'orb' : 'orb') : 'humanoid');
    const defaultHair = type === 'ai'
      ? (avatarStyle === 'humanoid' ? 'bob' : 'ai-core')
      : (gender === 'female' ? (idx % 2 === 0 ? 'bob' : 'ponytail') : (idx % 2 === 0 ? 'short' : 'side-part'));
    const rawHairStyle = (isActorFirst && c?.hairStyle === 'ai-core')
      ? defaultHair
      : canonicalizeDramaAlias('hairStyle', c?.hairStyle);
    const defaultOutfit = type === 'ai' ? 'hologram' : (rawIsAi ? 'blazer' : (idx === 0 ? 'hoodie' : 'shirt'));
    const rawOutfit = (isPureHuman && c?.outfit === 'hologram') ? 'blazer' : c?.outfit;
    const rawOutfitColor = String(c?.outfitColor || '').trim();
    const outfitColor = /^#[0-9a-f]{6}$/i.test(rawOutfitColor)
      ? rawOutfitColor
      : pickEnum(rawOutfitColor, DRAMA_OUTFIT_COLORS, '');
    const rawHairColor = String(c?.hairColor || '').trim();
    const hairColor = /^#[0-9a-f]{6}$/i.test(rawHairColor)
      ? rawHairColor
      : pickEnum(rawHairColor, DRAMA_HAIR_COLORS, 'ink');
    if (rawHairColor) explicitHairColorSet.add(id);
    const skinTone = pickEnum(c?.skinTone, DRAMA_SKIN_TONES, 'warm-ivory');
    const eyeColor = pickEnum(c?.eyeColor, DRAMA_EYE_COLORS, 'default');
    const ageGroup = pickEnum(c?.ageGroup, DRAMA_AGE_GROUPS, 'adult');
    const faceShape = pickEnum(c?.faceShape, DRAMA_FACE_SHAPES, 'oval');
    const accessory = pickEnum(c?.accessory, DRAMA_ACCESSORIES, 'none');
    const name = clampText(c?.name || id, 24);
    const rawSeed = Number(c?.seed);
    const seed = Number.isInteger(rawSeed) && rawSeed > 0 ? rawSeed : deriveCharacterSeed(id, name);
    const referenceImagePath = typeof c?.referenceImagePath === 'string' && c.referenceImagePath.trim()
      ? c.referenceImagePath.trim().slice(0, 260)
      : '';
    const charObj = {
      id,
      name,
      role: clampText(c?.role || '', 40),
      type,
      gender,
      avatarStyle,
      ...(c?.appearance ? { appearance: clampText(c.appearance, 200) } : {}),
      ...(referenceImagePath ? { referenceImagePath } : {}),
      ...(c?.desire ? { desire: clampText(c.desire, 120) } : {}),
      ...(c?.flawOrStance ? { flawOrStance: clampText(c.flawOrStance, 120) } : {}),
      ...(c?.voiceHabit ? { voiceHabit: clampText(c.voiceHabit, 100) } : {}),
      ...(c?.relationships ? { relationships: clampText(c.relationships, 160) } : {}),
      seed,
      voice: preset.id,
      voicePreset: preset,
      accentColor: /^#[0-9a-f]{6}$/i.test(String(c?.accentColor || '')) ? String(c.accentColor) : CHARACTER_COLORS[idx % CHARACTER_COLORS.length],
      hairStyle: pickEnum(rawHairStyle, DRAMA_HAIR_STYLES, defaultHair),
      hairColor,
      skinTone,
      eyeColor,
      ageGroup,
      faceShape,
      outfit: pickEnum(rawOutfit, DRAMA_OUTFITS, defaultOutfit),
      ...(outfitColor ? { outfitColor } : {}),
      glasses: Boolean(c?.glasses),
      accessory
    };
    characters.push(charObj);
    charMap.set(id, charObj);
  });

  // Auto-contrast guard: differentiate colliding human characters when hairColor was omitted
  const contrastColors = ['chestnut', 'navy', 'auburn', 'silver'];
  const seenVisualKeys = new Map();
  let contrastCursor = 0;
  for (const ch of characters) {
    if (ch.type !== 'human') continue;
    const key = `${ch.gender}|${ch.hairStyle}|${ch.hairColor}|${ch.outfit}`;
    if (seenVisualKeys.has(key) && !explicitHairColorSet.has(ch.id)) {
      ch.hairColor = contrastColors[contrastCursor % contrastColors.length];
      contrastCursor += 1;
    }
    seenVisualKeys.set(`${ch.gender}|${ch.hairStyle}|${ch.hairColor}|${ch.outfit}`, ch.id);
  }

  // Auto-voice decollision: assign distinct gender-matched voice presets when human cast omit explicit voice
  const maleVoiceRotation = ['male-lead', 'male-deep', 'male-urgent', 'male-young'];
  const femaleVoiceRotation = ['female-lead', 'female-warm', 'female-sharp', 'female-sweet'];
  const usedHumanVoices = new Set();
  for (const ch of characters) {
    if (ch.type !== 'human') continue;
    if (explicitVoiceSet.has(ch.id)) {
      usedHumanVoices.add(ch.voice);
    }
  }
  for (const ch of characters) {
    if (ch.type !== 'human' || explicitVoiceSet.has(ch.id)) continue;
    if (usedHumanVoices.has(ch.voice)) {
      const rotation = ch.gender === 'female' ? femaleVoiceRotation : maleVoiceRotation;
      const altId = rotation.find((vid) => !usedHumanVoices.has(vid));
      if (altId) {
        const altPreset = resolveVoicePreset(altId, { gender: ch.gender, type: ch.type, role: ch.role });
        ch.voice = altPreset.id;
        ch.voicePreset = altPreset;
      }
    }
    usedHumanVoices.add(ch.voice);
  }

  // Always allow 'narrator' even if not declared
  const narratorPreset = resolveVoicePreset('narrator', { gender: 'male', type: 'human', role: 'narrator' });
  const authorAssignedAnySfx = rawScenes.some(
    (s) => Array.isArray(s?.beats) && s.beats.some((b) => typeof b?.sfx === 'string' && b.sfx.trim() && b.sfx.trim().toLowerCase() !== 'none')
  );
  const shotShowsProp = (shot, hasProp) => Boolean(hasProp && !['close-up', 'split-screen', 'kinetic-title'].includes(shot));

  const scenes = rawScenes.map((rawScene, sIdx) => {
    const rawBeats = Array.isArray(rawScene?.beats) ? rawScene.beats : [];
    if (rawBeats.length === 0) {
      throw new Error(`DRAMA_SPEC_INVALID:scene ${sIdx + 1} must have at least one beat`);
    }
    if (rawBeats.length > MAX_DRAMA_BEATS_PER_SCENE) {
      throw new Error(`DRAMA_SPEC_INVALID:scene ${sIdx + 1} beats must be <= ${MAX_DRAMA_BEATS_PER_SCENE}`);
    }
    const sceneMood = pickEnum(rawScene.mood, DRAMA_MOODS, sIdx === 0 ? 'tense' : (sIdx === rawScenes.length - 1 ? 'hopeful' : 'dramatic'));
    const sceneProp = normalizeProp(rawScene.prop);

    const beats = rawBeats.map((b, bIdx) => {
      const rawSpeaker = clampText(b?.speaker || b?.who || 'narrator', 32).toLowerCase();
      let speakerId = rawSpeaker;
      if (speakerId !== 'narrator' && !charMap.has(speakerId)) {
        // Auto-create missing character so screenplay never fails silently
        const autoIdx = characters.length;
        const autoGender = autoIdx % 2 === 0 ? 'male' : 'female';
        const autoPreset = resolveVoicePreset(undefined, { gender: autoGender, type: 'human', role: rawSpeaker });
        const autoChar = {
          id: speakerId,
          name: clampText(b?.speakerName || b?.speaker || b?.who || speakerId, 24),
          role: '',
          type: 'human',
          gender: autoGender,
          voice: autoPreset.id,
          voicePreset: autoPreset,
          accentColor: CHARACTER_COLORS[autoIdx % CHARACTER_COLORS.length],
          hairStyle: autoGender === 'female' ? 'bob' : 'short',
          outfit: 'casual',
          glasses: false
        };
        characters.push(autoChar);
        charMap.set(speakerId, autoChar);
      }
      const text = clampText(b?.text || b?.line || '', 160);
      if (!text) throw new Error(`DRAMA_SPEC_INVALID:scene ${sIdx + 1} beat ${bIdx + 1} text is required`);
      const emotion = pickEnum(b?.emotion, DRAMA_EMOTIONS, 'neutral');
      const rawPropUpd = b?.propUpdate && typeof b.propUpdate === 'object' ? b.propUpdate : null;
      const rawAppend = rawPropUpd
        ? (Array.isArray(rawPropUpd.appendLines) ? rawPropUpd.appendLines
          : (Array.isArray(rawPropUpd.lines) ? rawPropUpd.lines
            : (Array.isArray(rawPropUpd.items) ? rawPropUpd.items : null)))
        : null;
      const rawReplace = rawPropUpd && Array.isArray(rawPropUpd.replaceLines) ? rawPropUpd.replaceLines : null;
      const rawPropUpdStatus = rawPropUpd?.status || rawPropUpd?.tone;
      const inferredUpdStatus = rawPropUpd
        ? (rawPropUpdStatus
            ? pickEnum(canonicalizeDramaAlias('status', rawPropUpdStatus), ['info', 'ok', 'danger', 'warn'], 'info')
            : (rawPropUpd.stamp ? inferSemanticPropStatus(rawPropUpd.stamp, rawPropUpd.title || rawPropUpd.heading) : undefined))
        : undefined;
      const propUpdate = rawPropUpd ? {
        ...((rawPropUpd.title || rawPropUpd.heading) ? { title: clampText(rawPropUpd.title || rawPropUpd.heading, 48) } : {}),
        ...(rawPropUpd.subtitle !== undefined ? { subtitle: clampText(rawPropUpd.subtitle, 64) } : {}),
        ...(inferredUpdStatus && (rawPropUpdStatus || inferredUpdStatus !== 'info') ? { status: inferredUpdStatus } : {}),
        ...(rawPropUpd.stamp !== undefined ? { stamp: clampText(rawPropUpd.stamp, 32) } : {}),
        ...(rawPropUpd.activeNode !== undefined ? { activeNode: clampText(rawPropUpd.activeNode, 32) } : {}),
        ...(rawPropUpd.activeStep !== undefined ? { activeStep: typeof rawPropUpd.activeStep === 'number' ? rawPropUpd.activeStep : clampText(rawPropUpd.activeStep, 32) } : {}),
        ...(rawAppend ? { appendLines: rawAppend.slice(0, 4).map(normalizePropLineItem).filter((l) => l.text || l.label) } : {}),
        ...(rawReplace ? { replaceLines: rawReplace.slice(0, 8).map(normalizePropLineItem).filter((l) => l.text || l.label) } : {})
      } : null;

      // Smart auto-director shot choreography when beat.shot is omitted
      const isRichVisualProp = Boolean(sceneProp && ['architecture', 'flowchart', 'code-editor', 'diff', 'timeline', 'metric-board'].includes(sceneProp.kind));
      const hasProminentPropUpdate = Boolean(sceneProp && propUpdate && (propUpdate.stamp || propUpdate.activeStep !== undefined || propUpdate.activeNode));
      let defaultShot;
      if (isActorFirst && !isRichVisualProp) {
        // Character-first cinema framing: keep actors on stage with dynamic shot-reverse-shot & close-ups
        if (bIdx === 0) {
          defaultShot = characters.length >= 2 ? 'establishing' : 'medium';
        } else if (hasProminentPropUpdate) {
          defaultShot = 'spotlight';
        } else if (['angry', 'shocked'].includes(emotion) || Boolean(b?.impactText || b?.impact)) {
          defaultShot = bIdx % 2 === 0 ? 'close-up' : 'over-shoulder';
        } else if (characters.length >= 2) {
          const cycle = emotion === 'determined'
            ? ['over-shoulder', 'two-shot', 'close-up', 'split-screen']
            : ['two-shot', 'over-shoulder', 'medium', 'close-up'];
          defaultShot = cycle[bIdx % cycle.length];
        } else {
          defaultShot = bIdx % 2 === 0 ? 'medium' : 'close-up';
        }
      } else if (bIdx === 0) {
        defaultShot = (isRichVisualProp && speakerId === 'narrator') ? 'full-stage' : 'establishing';
      } else if (!sceneProp && (b?.impactText || b?.impact) && text.length <= 22) {
        defaultShot = 'kinetic-title';
      } else if (hasProminentPropUpdate) {
        defaultShot = (Boolean(b?.impactText || b?.impact) || ['angry', 'shocked', 'determined', 'proud'].includes(emotion))
          ? 'spotlight'
          : 'prop-insert';
      } else if (sceneProp && (b?.focusProp || (isRichVisualProp && (speakerId === 'narrator' || (propUpdate && bIdx % 2 === 1))))) {
        defaultShot = bIdx % 2 === 1 ? 'full-stage' : 'picture-in-picture';
      } else if (['angry', 'shocked'].includes(emotion) || Boolean(b?.impactText || b?.impact)) {
        defaultShot = bIdx % 2 === 0 ? 'spotlight' : 'close-up';
      } else if (characters.length >= 2) {
        const cycle = emotion === 'determined' ? ['over-shoulder', 'split-screen', 'two-shot', 'medium'] : ['two-shot', 'over-shoulder', 'medium'];
        defaultShot = cycle[bIdx % cycle.length];
      } else {
        defaultShot = bIdx % 2 === 0 ? 'medium' : 'close-up';
      }

      let chosenShot = pickEnum(canonicalizeDramaAlias('shot', b?.shot), DRAMA_SHOTS, defaultShot);
      if (isPureHuman && chosenShot === 'kinetic-title') {
        chosenShot = ['angry', 'shocked'].includes(emotion)
          ? 'close-up'
          : (characters.length >= 2 ? (bIdx % 2 === 0 ? 'two-shot' : 'over-shoulder') : 'medium');
      }
      if (chosenShot === 'close-up' && sceneProp && propUpdate?.stamp) {
        chosenShot = 'spotlight';
      }
      if (speakerId === 'narrator' && chosenShot === 'picture-in-picture' && sceneProp) {
        chosenShot = 'full-stage';
      }

      const inferredAction = emotion === 'shocked'
        ? 'shocked-recoil'
        : emotion === 'thinking'
          ? 'thinking'
          : emotion === 'angry' || emotion === 'determined'
            ? 'pointing'
            : emotion === 'proud'
              ? 'celebrate'
              : sceneProp?.kind === 'chat-phone'
                ? 'phone'
                : (sceneProp && (b?.focusProp || b?.shot === 'prop-insert'))
                  ? 'present'
                  : 'idle';
      const chosenAction = pickEnum(b?.action || b?.pose, DRAMA_ACTIONS, inferredAction);
      const chosenCamera = pickEnum(b?.camera, DRAMA_CAMERAS, bIdx === 0 ? 'push-in' : 'static');
      const sceneTransition = pickEnum(canonicalizeDramaAlias('transition', rawScene.transition), DRAMA_TRANSITIONS, sIdx === 0 ? 'fade' : 'dissolve');
      const rawSfxStr = typeof b?.sfx === 'string' ? b.sfx.trim().toLowerCase() : '';
      let chosenSfx = pickEnum(rawSfxStr, DRAMA_SFX, 'none');
      if (!rawSfxStr || (!authorAssignedAnySfx && rawSfxStr === 'none')) {
        if (propUpdate?.stamp) {
          chosenSfx = 'stamp';
        } else if (b?.impactText || b?.impact) {
          chosenSfx = (['angry', 'shocked'].includes(emotion) || propUpdate?.status === 'danger') ? 'boom' : 'chime';
        } else if (b?.camera === 'shake') {
          chosenSfx = 'alert';
        } else if ((b?.action || b?.pose) === 'slam-desk') {
          chosenSfx = 'slam';
        } else if ((b?.action || b?.pose) === 'typing') {
          chosenSfx = 'keyboard';
        } else if (bIdx === 0 && sceneProp?.kind === 'chat-phone') {
          chosenSfx = 'phone-ping';
        } else if (emotion === 'shocked') {
          chosenSfx = 'alert';
        } else if (bIdx === 0 && sIdx > 0 && sceneTransition === 'glitch-cut') {
          chosenSfx = 'glitch';
        } else if (bIdx === 0 && sIdx > 0 && ['wipe', 'zoom-in', 'flash', 'iris'].includes(sceneTransition)) {
          chosenSfx = 'whoosh';
        } else if (sIdx === rawScenes.length - 1 && bIdx === rawBeats.length - 1 && ['relieved', 'proud'].includes(emotion)) {
          chosenSfx = 'ding';
        }
      }
      const rawTarget = clampText(b?.target || b?.to || '', 32).toLowerCase();
      const targetId = rawTarget && rawTarget !== speakerId && charMap.has(rawTarget) ? rawTarget : '';
      const interrupt = Boolean(b?.interrupt) || /[—…]{1,2}$/u.test(text);
      const rawEmphasis = Array.isArray(b?.emphasis)
        ? b.emphasis
        : (typeof b?.emphasis === 'string' && b.emphasis.trim() ? [b.emphasis] : []);
      const emphasis = rawEmphasis.map((kw) => clampText(kw, 24)).filter(Boolean).slice(0, 4);
      const defaultPause = interrupt
        ? 0.10
        : ((Boolean(b?.impactText || b?.impact) || ['shocked', 'angry'].includes(emotion))
            ? 0.46
            : (dramaMode === 'character' ? 0.28 : 0.36));
      const rawPause = b?.pauseAfterSec !== undefined ? Number(b.pauseAfterSec) : defaultPause;
      const pauseAfterSec = Math.max(0.05, Math.min(2.5, Number.isFinite(rawPause) ? rawPause : defaultPause));

      return {
        id: `s${sIdx + 1}b${bIdx + 1}`,
        speaker: speakerId,
        target: targetId,
        text,
        subtitle: clampText(b?.subtitle || text, 160),
        emotion,
        action: chosenAction,
        blocking: pickEnum(b?.blocking || b?.movement, DRAMA_BLOCKING, bIdx === 0 && sIdx > 0 && isActorFirst ? 'step-closer' : 'hold'),
        shot: chosenShot,
        camera: chosenCamera,
        sfx: chosenSfx,
        callout: clampText(b?.callout || b?.badge || '', 36),
        impactText: clampText(b?.impactText || b?.impact || '', 24),
        interrupt,
        ...(emphasis.length ? { emphasis } : {}),
        ...(b?.subtext ? { subtext: clampText(b.subtext, 120) } : {}),
        ...(b?.imagePath ? { imagePath: clampText(b.imagePath, 260) } : {}),
        focusProp: Boolean(b?.focusProp),
        showProp: !isPureHuman && Boolean(sceneProp),
        propUpdate,
        pauseAfterSec,
        voicePreset: speakerId === 'narrator' ? narratorPreset : charMap.get(speakerId).voicePreset
      };
    });

    // Defer initial scene.prop.stamp when a later beat in this scene triggers propUpdate.stamp,
    // so the rubber stamp slams on cue at the climax beat rather than spoiling the punchline early.
    if (sceneProp?.stamp && beats.some((b, idx) => idx > 0 && b.propUpdate?.stamp)) {
      sceneProp.stamp = '';
    }

    const chapterCard = (!isPureHuman && rawScene.chapterCard && typeof rawScene.chapterCard === 'object') ? {
      kicker: clampText(rawScene.chapterCard.kicker || `第 ${sIdx + 1} 幕`, 28),
      title: clampText(rawScene.chapterCard.title || rawScene.title || '', 44),
      subtitle: clampText(rawScene.chapterCard.subtitle || '', 64),
      durationSec: Math.max(1.4, Math.min(3.5, Number(rawScene.chapterCard.durationSec ?? 2.1) || 2.1))
    } : null;

    return {
      id: clampText(rawScene.id || `scene-${sIdx + 1}`, 32),
      index: sIdx + 1,
      title: clampText(rawScene.title || `第 ${sIdx + 1} 幕`, 48),
      ...(rawScene.dramaticGoal ? { dramaticGoal: clampText(rawScene.dramaticGoal, 120) } : {}),
      location: clampText(rawScene.location || '', 48),
      timecode: clampText(rawScene.timecode || rawScene.clock || '', 24),
      setting: pickEnum(rawScene.setting, DRAMA_SETTINGS, sIdx === rawScenes.length - 1 ? 'morning-office' : 'night-office'),
      mood: sceneMood,
      bgm: pickEnum(rawScene.bgm, [...DRAMA_MOODS, 'cinematic', 'tech', 'emotional', 'none'], sceneMood),
      transition: pickEnum(canonicalizeDramaAlias('transition', rawScene.transition), DRAMA_TRANSITIONS, sIdx === 0 ? 'fade' : 'dissolve'),
      prop: sceneProp,
      ...(rawScene.imagePrompt ? { imagePrompt: clampText(rawScene.imagePrompt, 260) } : {}),
      ...(rawScene.imagePath ? { imagePath: clampText(rawScene.imagePath, 260) } : {}),
      chapterCard,
      beats
    };
  });

  // Scene- & Beat-Adaptive Text / Evidence Staging in pure-human mode:
  // Show diegetic text cards ONLY on the exact evidence/verdict beats that need them (never glued across every dialogue beat!).
  if (isPureHuman) {
    const EVIDENCE_TEXT_CUE_RE = /(?:你看|看这|这一行|就这一行|diff|租约|审批|ActionIntent|PolicyLease|Verifier|日志|摘要|SHA-?256|快照|消息|短信|微信|截图|合同|证据|告警|红灯|报错|驳回|FAIL\s*CLOSED|四道防线|架构|轨迹|脱敏归档)/iu;
    const INTERACT_ACTIONS = new Set(['hold-document', 'present', 'phone', 'typing']);
    const allBeatRefs = [];
    for (const sc of scenes) {
      for (let bIdx = 0; bIdx < sc.beats.length; bIdx += 1) {
        allBeatRefs.push({ sc, b: sc.beats[bIdx], bIdx });
      }
    }
    const totalBeats = allBeatRefs.length;

    // 1. Beat-scoped visibility for author-provided scene.prop (max 2 beats per >=3-beat scene)
    for (const sc of scenes) {
      if (!sc.prop) continue;
      const scored = sc.beats.map((b, bIdx) => {
        let score = 0;
        if (b.propUpdate) score += 50 + (b.propUpdate.stamp ? 25 : 0);
        if (b.focusProp) score += 40;
        if (['prop-insert', 'full-stage', 'picture-in-picture'].includes(b.shot)) score += 35;
        if (EVIDENCE_TEXT_CUE_RE.test(b.text)) score += 22;
        if (INTERACT_ACTIONS.has(b.action)) score += 12;
        if (b.speaker === 'narrator') score += 8;
        return { b, bIdx, score };
      });
      const maxPerScene = sc.beats.length >= 3 ? 2 : 1;
      const positive = scored.filter((x) => x.score > 0).sort((a, c) => c.score - a.score);
      if (positive.length > 0) {
        for (const pick of positive.slice(0, maxPerScene)) {
          pick.b.showProp = true;
        }
      } else if (sc.beats.length > 0) {
        // Fallback: show prop only on the single most relevant beat of that scene
        const fallbackIdx = ['alert', 'chat-phone'].includes(sc.prop.kind) ? 0 : sc.beats.length - 1;
        sc.beats[fallbackIdx].showProp = true;
      }
    }

    // 2. Cap full/insert prop shots across the drama (<= 22%, min 2) so actors dominate >=78% of frames
    const maxInsertShots = Math.max(2, Math.floor(totalBeats * 0.22));
    const insertCandidates = allBeatRefs
      .filter(({ b }) => ['prop-insert', 'full-stage', 'picture-in-picture'].includes(b.shot))
      .map((item) => {
        const heavyKind = item.sc.prop && ['architecture', 'flowchart', 'diff', 'code-editor', 'approval-card'].includes(item.sc.prop.kind);
        const weight = (item.b.propUpdate?.stamp ? 40 : 0) + (heavyKind ? 30 : 0) + (item.b.focusProp ? 20 : 0) + (EVIDENCE_TEXT_CUE_RE.test(item.b.text) ? 15 : 0);
        return { ...item, weight };
      })
      .sort((a, c) => c.weight - a.weight);
    const keepInsertSet = new Set(insertCandidates.slice(0, maxInsertShots).map((x) => x.b.id));
    for (const { sc, b, bIdx } of insertCandidates) {
      if (!keepInsertSet.has(b.id) || !sc.prop) {
        b.shot = ['angry', 'shocked'].includes(b.emotion)
          ? 'close-up'
          : (characters.length >= 2 ? (bIdx % 2 === 0 ? 'two-shot' : 'over-shoulder') : 'medium');
      }
    }

    // 3. Cap drama-wide callout (<= 3) and impactText (<= 2) to peak dramatic moments
    const calloutCands = allBeatRefs
      .filter(({ b }) => Boolean(b.callout))
      .sort((a, c) => ((c.b.propUpdate?.stamp ? 20 : 0) + (['angry', 'shocked', 'determined'].includes(c.b.emotion) ? 15 : 0))
        - ((a.b.propUpdate?.stamp ? 20 : 0) + (['angry', 'shocked', 'determined'].includes(a.b.emotion) ? 15 : 0)));
    const keepCallouts = new Set(calloutCands.slice(0, 3).map((x) => x.b.id));
    for (const { b } of calloutCands) {
      if (!keepCallouts.has(b.id)) b.callout = '';
    }
    const impactCands = allBeatRefs
      .filter(({ b }) => Boolean(b.impactText))
      .sort((a, c) => ((['angry', 'shocked', 'determined'].includes(c.b.emotion) ? 20 : 0) + (c.b.propUpdate?.stamp ? 20 : 0))
        - ((['angry', 'shocked', 'determined'].includes(a.b.emotion) ? 20 : 0) + (a.b.propUpdate?.stamp ? 20 : 0)));
    const keepImpacts = new Set(impactCands.slice(0, 2).map((x) => x.b.id));
    for (const { b } of impactCands) {
      if (!keepImpacts.has(b.id)) b.impactText = '';
    }

    // 4. Auto-diegetic micro-clue synthesis when a scene has no explicit prop but dialogue/action explicitly displays key text proof
    const explicitPropSceneCount = scenes.filter((s) => Boolean(s.prop)).length;
    if (explicitPropSceneCount <= 1) {
      let autoCount = 0;
      for (const sc of scenes) {
        if (sc.prop || autoCount >= 5) continue;
        let sceneAutoCount = 0;
        const maxPerSceneAuto = sc.beats.length >= 5 ? 2 : 1;
        for (const b of sc.beats) {
          if (autoCount >= 5 || sceneAutoCount >= maxPerSceneAuto) break;
          const txt = String(b.text || '');
          let clue = null;
          if (/(?:请核\s*diff|改动只有一行|只有一行.*(?:缓存|代码)|最小\s*diff)/iu.test(txt)) {
            clue = {
              kind: 'diff',
              title: '最小变更 · Diff',
              status: 'ok',
              stamp: '',
              lines: [
                { label: '范围', text: clampText(txt, 38), tone: 'ok' },
                { label: '状态', text: '仅 1 处改动 · 等待确认', tone: 'info' }
              ]
            };
          } else if (/(?:驳回[。！!]|口头授权.*不能替代|FAIL[\s_-]?CLOSED)/iu.test(txt)) {
            clue = {
              kind: 'evidence-stamp',
              title: '安全门禁 · 驳回',
              status: 'danger',
              stamp: 'FAIL CLOSED',
              lines: [
                { label: '结论', text: '口头授权无效', tone: 'danger' },
                { label: '要求', text: '须逐项审批留证', tone: 'warn' }
              ]
            };
          } else if (/(?:申请一次性租约|一次性租约|ActionIntent|PolicyLease)/iu.test(txt)) {
            clue = {
              kind: 'approval-card',
              title: 'ActionIntent · 租约申请',
              status: 'warn',
              stamp: '',
              lines: [
                { label: '意图', text: clampText(txt, 38), tone: 'info' },
                { label: '权限', text: '单次作用域 · 限时生效', tone: 'warn' }
              ]
            };
          } else if (/(?:SHA-?256|只读.*快照|当前状态[：:]\s*只读)/iu.test(txt)) {
            clue = {
              kind: 'alert',
              title: 'READ_ONLY · 证据快照',
              status: 'info',
              stamp: '',
              lines: [
                { label: '模式', text: '只读探索 · 零副作用', tone: 'ok' },
                { label: '摘要', text: 'SHA-256 快照已锁定', tone: 'info' }
              ]
            };
          } else if (/(?:校验通过.*脱敏归档|轨迹已脱敏归档|Verifier\s*PASS)/iu.test(txt)) {
            clue = {
              kind: 'evidence-stamp',
              title: 'Verifier · 脱敏归档',
              status: 'ok',
              stamp: 'VERIFIED',
              lines: [
                { label: '验收', text: '规则与证据校验通过', tone: 'ok' },
                { label: '轨迹', text: '敏感字段已脱敏归档', tone: 'info' }
              ]
            };
          }
          if (clue) {
            b.autoClue = clue;
            autoCount += 1;
            sceneAutoCount += 1;
          }
        }
      }
    }
  }

  // Auto-diversify monotonous identical settings in pure-human dramas (all same OR 3+ consecutive acts identical)
  if (isPureHuman && scenes.length >= 3) {
    const distinctSettings = new Set(scenes.map((s) => s.setting));
    if (distinctSettings.size === 1) {
      const rotation = ['night-office', 'meeting-room', 'executive-office', 'city-rooftop', 'coffee-shop', 'morning-office'];
      scenes.forEach((sc, idx) => {
        if (idx === 0 || sc.imagePath) return;
        if (idx === scenes.length - 1 && ['hopeful', 'relieved', 'triumph', 'calm'].includes(sc.mood)) {
          sc.setting = 'morning-office';
        } else {
          sc.setting = rotation[idx % (rotation.length - 1)];
        }
      });
    } else {
      const ADJACENT_FALLBACKS = {
        'night-office': ['meeting-room', 'control-center', 'executive-office'],
        'meeting-room': ['executive-office', 'night-office', 'coffee-shop'],
        'executive-office': ['meeting-room', 'city-rooftop', 'night-office'],
        'coffee-shop': ['apartment-living', 'city-rooftop', 'street-night']
      };
      const generalRotation = ['meeting-room', 'executive-office', 'city-rooftop', 'coffee-shop', 'control-center'];
      for (let idx = 1; idx < scenes.length - 1; idx += 1) {
        const prevSet = scenes[idx - 1].setting;
        const curSet = scenes[idx].setting;
        const nextSet = scenes[idx + 1].setting;
        if (curSet === prevSet && curSet === nextSet && !scenes[idx].imagePath) {
          const candidates = [...(ADJACENT_FALLBACKS[curSet] || []), ...generalRotation];
          const picked = candidates.find((s) => s !== prevSet && s !== nextSet);
          if (picked) scenes[idx].setting = picked;
        }
      }
    }
  }

  const rawEpNum = Number(rawSpec.episodeNumber);
  const episodeNumber = Number.isInteger(rawEpNum) && rawEpNum >= 1 && rawEpNum <= 99 ? rawEpNum : undefined;
  const rawTotalEps = Number(rawSpec.totalEpisodes);
  const totalEpisodes = Number.isInteger(rawTotalEps) && rawTotalEps >= 1 && rawTotalEps <= 99 ? rawTotalEps : undefined;
  const recap = clampText(rawSpec.recap || rawSpec.previousRecap || '', 180);
  const defaultIntroKicker = episodeNumber !== undefined
    ? `EP ${String(episodeNumber).padStart(2, '0')}${totalEpisodes ? ` / ${String(totalEpisodes).padStart(2, '0')}` : ''} · MICRO DRAMA`
    : 'DDA MICRO DRAMA';

  const recapCard = recap ? {
    kicker: '前情提要 · RECAP',
    title: clampText(recap, 96),
    subtitle: episodeNumber !== undefined ? `第 ${episodeNumber} 集` : '',
    isRecap: true,
    durationSec: 1.8
  } : null;

  const introCard = rawSpec.introCard === false ? null : {
    kicker: clampText(rawSpec.introCard?.kicker || defaultIntroKicker, 36),
    title: clampText(rawSpec.introCard?.title || title, 56),
    subtitle: clampText(rawSpec.introCard?.subtitle || rawSpec.subtitle || '', 72),
    durationSec: Math.max(1.2, Math.min(3.2, Number(rawSpec.introCard?.durationSec ?? 2.0) || 2.0))
  };

  const cliffhanger = clampText(rawSpec.cliffhanger || rawSpec.endCard?.cliffhanger || '', 110);
  const endCard = rawSpec.endCard === false ? null : {
    kicker: clampText(rawSpec.endCard?.kicker || (cliffhanger ? '未完待续' : 'THE END'), 36),
    title: clampText(rawSpec.endCard?.title || rawSpec.tagline || title, 56),
    subtitle: clampText(rawSpec.endCard?.subtitle || rawSpec.subtitle || '', 72),
    ...(cliffhanger ? { cliffhanger } : {}),
    credits: clampText(rawSpec.endCard?.credits || 'Powered by dda Short-Drama Engine', 72),
    durationSec: Math.max(1.8, Math.min(4.0, Number(rawSpec.endCard?.durationSec ?? (cliffhanger ? 3.0 : 2.6)) || 2.6))
  };

  return {
    title,
    subtitle: clampText(rawSpec.subtitle || '', 96),
    tagline: clampText(rawSpec.tagline || '', 72),
    ...(episodeNumber !== undefined ? { episodeNumber } : {}),
    ...(totalEpisodes !== undefined ? { totalEpisodes } : {}),
    ...(recap ? { recap } : {}),
    ...(cliffhanger ? { cliffhanger } : {}),
    aspectRatio: aspect.id,
    width: aspect.width,
    height: aspect.height,
    fps,
    themeId,
    theme,
    bgmMood,
    visualStyle,
    dramaMode,
    ...(genre ? { genre } : {}),
    ...(targetDurationSec !== undefined ? { targetDurationSec } : {}),
    characters,
    scenes,
    ...(recapCard ? { recapCard } : {}),
    introCard,
    endCard
  };
}

/**
 * Audit screenplay craft & pacing before/after voice synthesis.
 */
export function auditDramaSpec(spec, timeline = null) {
  const warnings = [];
  const totalBeats = spec.scenes.reduce((acc, s) => acc + s.beats.length, 0);
  const uniqueShots = new Set();
  const uniqueEmotions = new Set();
  const uniqueActions = new Set();
  const uniqueSettings = new Set();
  const activeSpeakers = new Set();
  let longLines = 0;
  let propCount = 0;
  let sparseProps = 0;
  let sfxCount = 0;
  let maxConsecutiveSameShot = 1;
  let prevShot = null;
  let sameShotRun = 0;

  const zhNumMap = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  const parseSmallNum = (token) => {
    if (!token) return null;
    if (/^\d+$/u.test(token)) return Number.parseInt(token, 10);
    if (token in zhNumMap) return zhNumMap[token];
    if (token.startsWith('十') && token.length === 2 && token[1] in zhNumMap) return 10 + zhNumMap[token[1]];
    return null;
  };
  const extractPropRatios = (scene) => {
    const texts = [];
    if (scene.prop?.lines) {
      for (const line of scene.prop.lines) {
        texts.push(`${line.label || ''} ${line.text || line.value || ''}`);
      }
    }
    for (const beat of scene.beats) {
      for (const line of beat.propUpdate?.appendLines || []) {
        texts.push(`${line.label || ''} ${line.text || line.value || ''}`);
      }
    }
    const ratios = [];
    for (const text of texts) {
      for (const match of text.matchAll(/(\d+)\s*\/\s*(\d+)\s*(失败|错误|通过|成功)/gu)) {
        const num = Number.parseInt(match[1], 10);
        const den = Number.parseInt(match[2], 10);
        const kind = (match[3] === '失败' || match[3] === '错误') ? 'fail' : 'pass';
        if (den > 0 && num <= den) ratios.push({ num, den, kind, raw: match[0] });
      }
    }
    return ratios;
  };

  for (const scene of spec.scenes) {
    uniqueSettings.add(scene.setting);
    if (scene.prop) {
      propCount += 1;
      const appended = scene.beats.reduce((sum, b) => sum + (b.propUpdate?.appendLines?.length || 0), 0);
      const lineBasedKinds = new Set(['terminal', 'alert', 'approval-card', 'chat-phone', 'metric-board', 'timeline', 'evidence-stamp']);
      const renderableLines = (scene.prop.lines?.length || 0) + appended;
      if (lineBasedKinds.has(scene.prop.kind) && renderableLines === 0) {
        warnings.push(`Scene "${scene.title}" prop (${scene.prop.kind}) has 0 renderable lines; provide prop.lines (or steps for timeline).`);
      }
      const structuredCount = Math.max(
        renderableLines,
        scene.prop.nodes?.length || 0,
        scene.prop.steps?.length || 0,
        scene.prop.code?.length || 0
      );
      if (structuredCount < 2) sparseProps += 1;
    }
    // Cross-check scene title time vs clock/timecode badge (e.g. "早上八点" vs "08:30")
    const sceneClock = scene.timecode || scene.clock || '';
    if (scene.title && sceneClock) {
      const clockMatch = /^(\d{1,2}):(\d{2})$/u.exec(String(sceneClock).trim());
      const titleHourMatch = /(?:早上|上午|清晨|凌晨|中午|下午|晚上)?([零一二两三四五六七八九十\d]{1,2})点(半)?/u.exec(scene.title);
      if (clockMatch && titleHourMatch) {
        const titleHour = parseSmallNum(titleHourMatch[1]);
        const titleHalf = Boolean(titleHourMatch[2]);
        const clockHour = Number.parseInt(clockMatch[1], 10);
        const clockMin = Number.parseInt(clockMatch[2], 10);
        if (titleHour !== null) {
          const hourMatches = (clockHour % 12) === (titleHour % 12);
          const expectedMin = titleHalf ? 30 : 0;
          if (!hourMatches || Math.abs(clockMin - expectedMin) >= 15) {
            warnings.push(`Scene "${scene.title}" mentions ${titleHourMatch[0]} but clock badge shows "${sceneClock}"; align scene title and clock.`);
          }
        }
      }
    }
    // Cross-check prop card ratios vs spoken dialogue counts in the same scene
    const propRatios = extractPropRatios(scene);
    if (propRatios.length > 0) {
      for (const beat of scene.beats) {
        for (const m of beat.text.matchAll(/([零一二两三四五六七八九十\d]{1,2})条(?:里|中)?(?:错|失败|挂|过|通过)(?:了)?([零一二两三四五六七八九十\d]{1,2})条/gu)) {
          const den = parseSmallNum(m[1]);
          const num = parseSmallNum(m[2]);
          const isFail = /错|失败|挂/u.test(m[0]);
          if (den === null || num === null || num > den) continue;
          const mismatch = propRatios.find((r) => r.den === den && (
            (isFail && r.kind === 'fail' && r.num !== num)
            || (!isFail && r.kind === 'pass' && r.num !== num)
          ));
          if (mismatch) {
            warnings.push(`Scene "${scene.title}" prop shows "${mismatch.raw}" but dialogue says "${m[0]}"; reconcile on-screen prop numbers with spoken lines.`);
          }
        }
      }
    }
    for (const beat of scene.beats) {
      uniqueShots.add(beat.shot);
      uniqueEmotions.add(beat.emotion);
      if (beat.action) uniqueActions.add(beat.action);
      activeSpeakers.add(beat.speaker);
      if (beat.sfx && beat.sfx !== 'none') sfxCount += 1;
      if (scene.prop && beat.propUpdate?.stamp && ['close-up', 'split-screen', 'kinetic-title'].includes(beat.shot)) {
        warnings.push(`Scene "${scene.title}" beat ${beat.id} applies stamp "${beat.propUpdate.stamp}" while shot "${beat.shot}" hides the prop; use spotlight or prop-insert.`);
      }
      if (beat.text.length > 38) longLines += 1;
      if (beat.shot === prevShot) {
        sameShotRun += 1;
        if (sameShotRun > maxConsecutiveSameShot) maxConsecutiveSameShot = sameShotRun;
      } else {
        prevShot = beat.shot;
        sameShotRun = 1;
      }
    }
  }

  if (spec.scenes.length < 2) warnings.push('Short drama has only 1 scene; 3-6 acts create stronger narrative arc and pacing.');
  if (uniqueShots.size < 2 && totalBeats >= 4) warnings.push(`Low shot variety (${uniqueShots.size} shot type); mix establishing, two-shot, close-up, over-shoulder, split-screen, and prop-insert.`);
  if (maxConsecutiveSameShot >= 4 && totalBeats >= 6) warnings.push(`${maxConsecutiveSameShot} consecutive beats reuse the exact same shot; alternate framing (close-up, over-shoulder, two-shot, prop-insert) to sustain visual momentum.`);
  if (uniqueEmotions.size < 2 && totalBeats >= 4) warnings.push('Characters keep a single emotion throughout; vary expressions across conflict and resolution.');
  if (longLines > 0) warnings.push(`${longLines} dialogue line(s) exceed 38 characters; keep spoken short-drama lines punchy (8-28 chars).`);
  if (sparseProps > 0) warnings.push(`${sparseProps} scene prop(s) have fewer than 2 lines; add concrete visual evidence lines or propUpdate entries.`);
  if (sfxCount === 0 && totalBeats >= 4) warnings.push('No sound effects (sfx) assigned; adding stingers like boom/alert/stamp/chime sharpens dramatic beats.');
  if (timeline && timeline.totalDurationSec > 160) warnings.push(`Duration is ${timeline.totalDurationSec.toFixed(1)}s (>160s); consider tightening lines for snappy short-drama retention.`);
  if (timeline && spec.targetDurationSec && timeline.totalDurationSec > spec.targetDurationSec * 1.05) {
    const overSec = (timeline.totalDurationSec - spec.targetDurationSec).toFixed(1);
    warnings.push(`Duration ${timeline.totalDurationSec.toFixed(1)}s exceeds targetDurationSec (${spec.targetDurationSec}s) by ${overSec}s; trim ~${Math.ceil(Number(overSec) * 4.5)} spoken characters via drama.patch.`);
  }

  const dramaturgyDiag = computeDeterministicDramaDiagnostics(spec, timeline, { genre: spec.genre });
  for (const w of dramaturgyDiag.deterministicWarnings) {
    warnings.push(w);
  }

  return {
    ok: warnings.length === 0,
    sceneCount: spec.scenes.length,
    beatCount: totalBeats,
    characterCount: spec.characters.length,
    activeSpeakerCount: activeSpeakers.size,
    uniqueShots: [...uniqueShots],
    uniqueEmotions: [...uniqueEmotions],
    uniqueActions: [...uniqueActions],
    uniqueSettings: [...uniqueSettings],
    propSceneCount: propCount,
    sfxBeatCount: sfxCount,
    dramaturgy: {
      score: dramaturgyDiag.score,
      narratorRatio: dramaturgyDiag.metrics.narratorRatio,
      sloganBeatCount: dramaturgyDiag.metrics.sloganBeatCount
    },
    ...(timeline ? {
      totalDurationSec: timeline.totalDurationSec,
      synthesizedVoiceCount: timeline.voiceSummary.synthesizedCount,
      voiceEngine: timeline.voiceSummary.engine
    } : {}),
    warnings
  };
}

function formatSrtTime(sec) {
  const msTotal = Math.max(0, Math.round(sec * 1000));
  const hours = Math.floor(msTotal / 3600000);
  const mins = Math.floor((msTotal % 3600000) / 60000);
  const secs = Math.floor((msTotal % 60000) / 1000);
  const ms = msTotal % 1000;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function generateSrtSubtitles(compiled) {
  const charNames = new Map(compiled.spec.characters.map((c) => [c.id, c.name]));
  const blocks = [];
  let idx = 1;
  for (const beat of compiled.timeline.beats) {
    const who = beat.speaker === 'narrator' ? '' : `${charNames.get(beat.speaker) || beat.speaker}：`;
    blocks.push(`${idx}\n${formatSrtTime(beat.startSec)} --> ${formatSrtTime(beat.speechEndSec)}\n${who}${beat.subtitle}\n`);
    idx += 1;
  }
  return blocks.join('\n');
}

/**
 * Compile normalized DramaSpec + synthesized voices into a deterministic
 * master timeline ready for HTML compilation and MP4 rendering.
 */
export async function compileDrama(rawSpec, {
  voiceMode = 'auto',
  voiceProvider = 'auto',
  imageMode = 'auto',
  imageConfig = null,
  fallbackModelConfig = null,
  resolveSecret,
  generateCharacterSheets = 'auto',
  regenerateSceneIds = [],
  networkAuthorized = undefined,
  imageNetworkAuthorized = undefined,
  resolveWorkspaceImage,
  env = process.env,
  fetchImpl,
  imageFetchImpl,
  edgeSynthesizeLine,
  ttsTimeoutMs = 45000,
  signal
} = {}) {
  const spec = normalizeDramaSpec(rawSpec);
  const flatVoiceRequests = [];
  for (const scene of spec.scenes) {
    for (const beat of scene.beats) {
      flatVoiceRequests.push({
        id: beat.id,
        text: beat.text,
        preset: beat.voicePreset,
        emotion: beat.emotion
      });
    }
  }

  const [voiceResult, imageResult] = await Promise.all([
    synthesizeDramaVoices(flatVoiceRequests, {
      voiceMode,
      voiceProvider,
      networkAuthorized,
      env,
      ...(fetchImpl ? { fetchImpl } : {}),
      ...(edgeSynthesizeLine ? { edgeSynthesizeLine } : {}),
      timeoutMs: ttsTimeoutMs,
      signal
    }),
    resolveDramaVisualAssets(spec, {
      imageMode,
      imageConfig,
      fallbackModelConfig,
      resolveSecret,
      generateCharacterSheets,
      regenerateSceneIds,
      networkAuthorized: imageNetworkAuthorized !== undefined ? imageNetworkAuthorized : networkAuthorized,
      resolveWorkspaceImage,
      ...(imageFetchImpl || fetchImpl ? { fetchImpl: imageFetchImpl || fetchImpl } : {}),
      signal,
      env
    })
  ]);

  // Optional targetDurationSec budget compression (tighten cards, lead-ins, and inter-beat pauses without clipping speech)
  let sceneLeadInSec = (spec.dramaMode === 'pure-human' || spec.dramaMode === 'character') ? 0.24 : 0.35;
  let effectiveRecapDur = spec.recapCard ? spec.recapCard.durationSec : 0;
  let effectiveIntroDur = spec.introCard ? spec.introCard.durationSec : 0;
  let effectiveEndDur = spec.endCard ? spec.endCard.durationSec : 0;
  let pauseScale = 1.0;

  if (spec.targetDurationSec) {
    let rawSpeechSum = 0;
    let rawPauseSum = 0;
    let rawChapterSum = 0;
    for (const scene of spec.scenes) {
      if (scene.chapterCard) rawChapterSum += scene.chapterCard.durationSec;
      for (const beat of scene.beats) {
        const voice = voiceResult.byId.get(beat.id);
        rawSpeechSum += voice?.durationSec || estimateSpeechDurationSec(beat.text, beat.voicePreset?.rate);
        rawPauseSum += beat.pauseAfterSec;
      }
    }
    const rawTotal = effectiveRecapDur + effectiveIntroDur + effectiveEndDur + rawChapterSum + spec.scenes.length * sceneLeadInSec + rawSpeechSum + rawPauseSum;
    if (rawTotal > spec.targetDurationSec) {
      const overage = rawTotal - spec.targetDurationSec;
      const minRecap = spec.recapCard ? Math.min(effectiveRecapDur, 1.2) : 0;
      const minIntro = spec.introCard ? Math.min(effectiveIntroDur, 1.1) : 0;
      const minEnd = spec.endCard ? Math.min(effectiveEndDur, 1.5) : 0;
      const minLeadIn = 0.18;
      const minPauseSum = spec.scenes.reduce((acc, s) => acc + s.beats.length * 0.14, 0);
      const reducible = (effectiveRecapDur - minRecap)
        + (effectiveIntroDur - minIntro)
        + (effectiveEndDur - minEnd)
        + spec.scenes.length * (sceneLeadInSec - minLeadIn)
        + Math.max(0, rawPauseSum - minPauseSum);
      const ratio = reducible > 0 ? Math.min(1, overage / reducible) : 1;
      if (spec.recapCard) effectiveRecapDur = Number((effectiveRecapDur - (effectiveRecapDur - minRecap) * ratio).toFixed(3));
      if (spec.introCard) effectiveIntroDur = Number((effectiveIntroDur - (effectiveIntroDur - minIntro) * ratio).toFixed(3));
      if (spec.endCard) effectiveEndDur = Number((effectiveEndDur - (effectiveEndDur - minEnd) * ratio).toFixed(3));
      sceneLeadInSec = Number((sceneLeadInSec - (sceneLeadInSec - minLeadIn) * ratio).toFixed(3));
      if (rawPauseSum > minPauseSum) {
        const targetPauseSum = rawPauseSum - (rawPauseSum - minPauseSum) * ratio;
        pauseScale = Math.max(0.35, Math.min(1, targetPauseSum / rawPauseSum));
      }
    }
  }

  let cursor = 0;
  const recapCard = spec.recapCard ? {
    ...spec.recapCard,
    durationSec: effectiveRecapDur,
    startSec: cursor,
    endSec: Number((cursor + effectiveRecapDur).toFixed(3))
  } : null;
  if (recapCard) cursor = recapCard.endSec;

  const intro = spec.introCard ? {
    ...spec.introCard,
    durationSec: effectiveIntroDur,
    startSec: cursor,
    endSec: Number((cursor + effectiveIntroDur).toFixed(3))
  } : null;
  if (intro) cursor = intro.endSec;

  const timedScenes = [];
  const flatBeats = [];
  const audioClips = {};

  for (const scene of spec.scenes) {
    const sceneStart = cursor;
    // Brief scene establishing lead-in (0.35s default, tightened under targetDurationSec)
    cursor = Number((cursor + sceneLeadInSec).toFixed(3));
    const sceneBeats = [];

    for (const beat of scene.beats) {
      const voice = voiceResult.byId.get(beat.id);
      const speechDur = voice?.durationSec || estimateSpeechDurationSec(beat.text, beat.voicePreset?.rate);
      const effectivePause = pauseScale < 1
        ? Number(Math.max(0.14, beat.pauseAfterSec * pauseScale).toFixed(3))
        : beat.pauseAfterSec;
      const beatStart = cursor;
      const speechEnd = Number((beatStart + speechDur).toFixed(3));
      const beatEnd = Number((speechEnd + effectivePause).toFixed(3));
      cursor = beatEnd;

      if (voice?.wavBase64) {
        audioClips[beat.id] = voice.wavBase64;
      }

      const timedBeat = {
        id: beat.id,
        sceneIndex: scene.index,
        speaker: beat.speaker,
        target: beat.target,
        text: beat.text,
        subtitle: beat.subtitle,
        emotion: beat.emotion,
        action: beat.action,
        blocking: beat.blocking || 'hold',
        shot: beat.shot,
        camera: beat.camera,
        sfx: beat.sfx,
        callout: beat.callout,
        impactText: beat.impactText,
        interrupt: Boolean(beat.interrupt),
        ...(beat.emphasis?.length ? { emphasis: beat.emphasis } : {}),
        focusProp: beat.focusProp,
        showProp: Boolean(beat.showProp),
        ...(beat.autoClue ? { autoClue: beat.autoClue } : {}),
        propUpdate: beat.propUpdate,
        startSec: beatStart,
        speechEndSec: speechEnd,
        endSec: beatEnd,
        durationSec: Number((beatEnd - beatStart).toFixed(3)),
        speechDurationSec: speechDur,
        hasVoice: Boolean(voice?.wavBase64),
        voiceName: voice?.voiceName || null,
        eq: voice?.eq || beat.voicePreset?.eq || 'warm',
        envelope: voice?.envelope || [40, 65, 55, 30]
      };
      sceneBeats.push(timedBeat);
      flatBeats.push(timedBeat);
    }

    let chapterCard = null;
    if (scene.chapterCard) {
      const cardStart = cursor;
      const cardEnd = Number((cardStart + scene.chapterCard.durationSec).toFixed(3));
      chapterCard = {
        ...scene.chapterCard,
        startSec: cardStart,
        endSec: cardEnd
      };
      cursor = cardEnd;
    }

    timedScenes.push({
      id: scene.id,
      index: scene.index,
      title: scene.title,
      location: scene.location,
      timecode: scene.timecode,
      setting: scene.setting,
      mood: scene.mood,
      bgm: scene.bgm,
      transition: scene.transition,
      prop: scene.prop,
      startSec: sceneStart,
      endSec: cursor,
      chapterCard,
      beats: sceneBeats
    });
  }

  const endCard = spec.endCard ? {
    ...spec.endCard,
    durationSec: effectiveEndDur,
    startSec: cursor,
    endSec: Number((cursor + effectiveEndDur).toFixed(3))
  } : null;
  if (endCard) cursor = endCard.endSec;

  const totalDurationSec = Number(cursor.toFixed(3));
  const timeline = {
    totalDurationSec,
    ...(recapCard ? { recapCard } : {}),
    intro,
    endCard,
    scenes: timedScenes,
    beats: flatBeats,
    voiceSummary: {
      engine: voiceResult.engine,
      synthesizedCount: voiceResult.synthesizedCount,
      totalLines: voiceResult.totalLines,
      availableVoices: voiceResult.availableVoices.map((v) => v.name),
      ...(voiceResult.fallbackFrom ? { fallbackFrom: voiceResult.fallbackFrom } : {}),
      ...(voiceResult.fallbackReason ? { fallbackReason: voiceResult.fallbackReason } : {}),
      ...(voiceResult.note ? { note: voiceResult.note } : {})
    },
    imageSummary: {
      engine: imageResult.engine,
      visualStyle: imageResult.visualStyle,
      generatedCount: imageResult.generatedCount,
      workspaceImageCount: imageResult.workspaceImageCount,
      characterSheetCount: imageResult.characterSheetCount || 0,
      workspaceRefCount: imageResult.workspaceRefCount || 0,
      referenceConditionedCount: imageResult.referenceConditionedCount || 0,
      seedLocked: imageResult.seedLocked === true,
      totalScenes: imageResult.totalScenes,
      ...(imageResult.fallbackFrom ? { fallbackFrom: imageResult.fallbackFrom } : {}),
      ...(imageResult.fallbackReason ? { fallbackReason: imageResult.fallbackReason } : {})
    }
  };

  const compiled = {
    spec: {
      ...spec,
      characters: spec.characters.map(({ voicePreset, ...rest }) => rest),
      scenes: spec.scenes.map((s) => ({
        ...s,
        beats: s.beats.map(({ voicePreset, ...rest }) => rest)
      }))
    },
    timeline,
    audioClips,
    sceneImages: imageResult.imagesByKey || {},
    characterRefs: imageResult.characterRefs || {},
    generatedCharacterRefFiles: imageResult.generatedCharacterRefFiles || [],
    audit: auditDramaSpec(spec, timeline)
  };
  compiled.srt = generateSrtSubtitles(compiled);
  return compiled;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

/**
 * Render a 100% self-contained, zero-external-request interactive HTML5 short-drama
 * player with embedded voice WAVs, procedural WebAudio BGM+SFX, and 60fps Canvas2D
 * cinematic animation engine. Also exposes window.__dramaController for MP4 recording.
 */
export function renderDramaMasterHtml(compiled) {
  const payload = {
    spec: compiled.spec,
    timeline: compiled.timeline,
    audioClips: compiled.audioClips,
    sceneImages: compiled.sceneImages || {},
    characterRefs: compiled.characterRefs || {},
    srt: compiled.srt
  };
  const isPortrait = compiled.spec.aspectRatio === '9:16';
  const stageMaxW = isPortrait ? '460px' : '1280px';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(compiled.spec.title)} · dda 微短剧</title>
<style>
:root{
  --bg:${compiled.spec.theme.bg0};
  --panel:${compiled.spec.theme.bg1};
  --accent:${compiled.spec.theme.accent};
  --sec:${compiled.spec.theme.secondary};
  --txt:${compiled.spec.theme.text};
  --muted:${compiled.spec.theme.muted};
}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%;background:#04060d;color:var(--txt);
  font-family:"Microsoft YaHei","PingFang SC","Segoe UI",system-ui,sans-serif}
.shell{max-width:${isPortrait ? '640px' : '1340px'};margin:0 auto;padding:16px 20px 28px;display:flex;flex-direction:column;align-items:center}
.topbar{width:100%;display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}
.brand{display:flex;align-items:center;gap:10px;font-weight:800;font-size:15px;letter-spacing:.3px}
.logo{width:28px;height:28px;border-radius:8px;background:linear-gradient(135deg,var(--accent),var(--sec));
  display:grid;place-items:center;font-size:14px;color:#050814;box-shadow:0 0 20px color-mix(in srgb,var(--accent) 45%,transparent)}
.brand em{font-style:normal;color:var(--muted);font-weight:500;font-size:13px}
.meta{font-size:12px;color:var(--muted)}
.frame{width:100%;max-width:${stageMaxW};border-radius:16px;overflow:hidden;border:1px solid #1c2842;
  background:#000;box-shadow:0 28px 80px rgba(0,0,0,.78);position:relative}
canvas#stage{display:block;width:100%;height:auto;aspect-ratio:${compiled.spec.width}/${compiled.spec.height};background:#050814}
.overlay-play{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;
  gap:14px;background:radial-gradient(circle at 50% 45%,rgba(10,16,32,.55),rgba(4,6,13,.88));cursor:pointer;transition:opacity .3s}
.overlay-play.hidden{opacity:0;pointer-events:none}
.play-circle{width:76px;height:76px;border-radius:50%;background:linear-gradient(135deg,var(--accent),var(--sec));
  color:#040814;display:grid;place-items:center;font-size:28px;font-weight:900;box-shadow:0 0 40px color-mix(in srgb,var(--accent) 55%,transparent)}
.play-tip{font-size:13px;color:var(--txt);letter-spacing:.08em;opacity:.92}
.controls{width:100%;max-width:${stageMaxW};display:flex;align-items:center;gap:10px;margin-top:12px;color:var(--muted);font-size:12px;flex-wrap:wrap}
.controls button{background:#10192b;color:var(--txt);border:1px solid #22304d;border-radius:9px;padding:7px 12px;cursor:pointer;font-size:13px}
.controls button:hover{border-color:var(--accent)}
.track{flex:1;min-width:120px;height:7px;background:#19253d;border-radius:99px;cursor:pointer;overflow:hidden}
#bar{height:100%;width:0;background:linear-gradient(90deg,var(--accent),var(--sec));border-radius:99px}
.scenes-nav{width:100%;max-width:${stageMaxW};display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.scene-pill{background:#0d1526;color:var(--muted);border:1px solid #1d2942;border-radius:999px;padding:5px 12px;font-size:12px;cursor:pointer}
.scene-pill.on{color:var(--txt);border-color:var(--accent);background:#12223d}
body.render-mode{background:#000;overflow:hidden}
body.render-mode .shell{padding:0;max-width:none}
body.render-mode .topbar,body.render-mode .controls,body.render-mode .scenes-nav,body.render-mode .overlay-play{display:none!important}
body.render-mode .frame{max-width:none;border:none;border-radius:0;box-shadow:none}
</style>
</head>
<body>
<div class="shell">
  <div class="topbar">
    <div class="brand"><span class="logo">▶</span><span>${escapeHtml(compiled.spec.title)}</span><em>${escapeHtml(compiled.spec.subtitle || 'dda 短剧母版')}</em></div>
    <div class="meta">${compiled.spec.width}×${compiled.spec.height} · ${compiled.spec.fps}fps · ${compiled.timeline.scenes.length} 幕 · ${compiled.timeline.voiceSummary.synthesizedCount}/${compiled.timeline.voiceSummary.totalLines} 句配音</div>
  </div>
  <div class="frame">
    <canvas id="stage" width="${compiled.spec.width}" height="${compiled.spec.height}"></canvas>
    <div id="overlayPlay" class="overlay-play">
      <div class="play-circle">▶</div>
      <div class="play-tip">点击播放有声短剧（含角色配音 + 配乐 + 音效）</div>
    </div>
  </div>
  <div class="controls">
    <button id="btnPlay" title="播放/暂停 (Space)">▶ 播放</button>
    <button id="btnReplay" title="重播">⟲</button>
    <button id="btnMute" title="静音">🔊</button>
    <div id="track" class="track"><div id="bar"></div></div>
    <span id="timeLabel">00:00 / 00:00</span>
    <button id="btnSrt" title="导出 SRT 字幕">SRT</button>
  </div>
  <div id="scenesNav" class="scenes-nav"></div>
</div>
<script id="drama-data" type="application/json">${safeJsonForScript(payload)}</script>
<script>
(() => {
  const DATA = JSON.parse(document.getElementById('drama-data').textContent);
  const { spec, timeline, audioClips, sceneImages = {}, characterRefs = {}, srt } = DATA;
  const W = spec.width;
  const H = spec.height;
  const IS_PORTRAIT = W < H;
  const THEME = spec.theme;
  const VISUAL_STYLE = spec.visualStyle || 'cinematic-real';
  const DRAMA_MODE = spec.dramaMode || 'character';
  const CHAR_MAP = Object.fromEntries(spec.characters.map(c => [c.id, c]));
  const FIRST_APPEARANCE_BEAT = {};
  for (const b of timeline.beats || []) {
    if (b.speaker && b.speaker !== 'narrator' && !FIRST_APPEARANCE_BEAT[b.speaker]) {
      FIRST_APPEARANCE_BEAT[b.speaker] = b.id;
    }
    if (b.target && !FIRST_APPEARANCE_BEAT[b.target]) {
      FIRST_APPEARANCE_BEAT[b.target] = b.id;
    }
  }

  // Preload AI/workspace storyboard keyframe images AND character reference portraits/cutouts (data URIs)
  const loadedImages = {};
  const loadedCharRefs = {};
  const loadedCharRefAlpha = {};
  let imagesReadyPromise = null;
  function probeImageHasAlphaCorners(img) {
    try {
      const pc = document.createElement('canvas');
      pc.width = 8; pc.height = 8;
      const pctx = pc.getContext('2d', { willReadFrequently: true });
      pctx.clearRect(0, 0, 8, 8);
      pctx.drawImage(img, 0, 0, 8, 8);
      const d = pctx.getImageData(0, 0, 8, 8).data;
      const corners = [0, 7, 56, 63];
      let transparentCorners = 0;
      for (const idx of corners) {
        if (d[idx * 4 + 3] < 220) transparentCorners += 1;
      }
      return transparentCorners >= 2;
    } catch {
      return false;
    }
  }
  function ensureImages() {
    if (imagesReadyPromise) return imagesReadyPromise;
    const sceneEntries = Object.entries(sceneImages || {});
    const refEntries = Object.entries(characterRefs || {});
    if (!sceneEntries.length && !refEntries.length) {
      imagesReadyPromise = Promise.resolve(loadedImages);
      return imagesReadyPromise;
    }
    const jobs = [
      ...sceneEntries.map(([key, src]) => new Promise((resolve) => {
        if (!src || typeof src !== 'string') { resolve(); return; }
        const img = new Image();
        img.onload = () => {
          loadedImages[key] = img;
          resolve();
        };
        img.onerror = () => resolve();
        img.src = src;
      })),
      ...refEntries.map(([charId, src]) => new Promise((resolve) => {
        if (!src || typeof src !== 'string') { resolve(); return; }
        const img = new Image();
        img.onload = () => {
          loadedCharRefs[charId] = img;
          loadedCharRefAlpha[charId] = probeImageHasAlphaCorners(img);
          resolve();
        };
        img.onerror = () => resolve();
        img.src = src;
      }))
    ];
    imagesReadyPromise = Promise.all(jobs).then(() => loadedImages);
    return imagesReadyPromise;
  }

  const canvas = document.getElementById('stage');
  const ctx = canvas.getContext('2d', { alpha: false });
  const barEl = document.getElementById('bar');
  const timeEl = document.getElementById('timeLabel');
  const btnPlay = document.getElementById('btnPlay');
  const btnReplay = document.getElementById('btnReplay');
  const btnMute = document.getElementById('btnMute');
  const btnSrt = document.getElementById('btnSrt');
  const overlayPlay = document.getElementById('overlayPlay');
  const trackEl = document.getElementById('track');
  const scenesNav = document.getElementById('scenesNav');

  // Build scene pills
  timeline.scenes.forEach((sc, idx) => {
    const b = document.createElement('button');
    b.className = 'scene-pill';
    b.textContent = (idx + 1) + '. ' + sc.title;
    b.onclick = () => seekTo(sc.startSec, true);
    scenesNav.appendChild(b);
  });

  // Deterministic pseudo-random helper for rain, bokeh, particles, blinks
  function hash(n) {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return x - Math.floor(x);
  }
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeOutCubic = t => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
  const easeInOut = t => {
    const x = clamp(t, 0, 1);
    return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  };
  function hexToRgba(hex, alpha) {
    const h = String(hex || '#38bdf8').replace('#', '');
    const r = parseInt(h.slice(0, 2), 16) || 56;
    const g = parseInt(h.slice(2, 4), 16) || 189;
    const b = parseInt(h.slice(4, 6), 16) || 248;
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
  }
  function shadeHex(hex, factor) {
    const h = String(hex || '#1e293b').replace('#', '');
    if (h.length < 6) return hex;
    const r = Math.max(0, Math.min(255, Math.round((parseInt(h.slice(0, 2), 16) || 0) * factor)));
    const g = Math.max(0, Math.min(255, Math.round((parseInt(h.slice(2, 4), 16) || 0) * factor)));
    const b = Math.max(0, Math.min(255, Math.round((parseInt(h.slice(4, 6), 16) || 0) * factor)));
    return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
  }
  function fmtTime(s) {
    const t = Math.max(0, Math.floor(s));
    return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
  }
  function roundRectPath(c, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + rr, y);
    c.arcTo(x + w, y, x + w, y + h, rr);
    c.arcTo(x + w, y + h, x, y + h, rr);
    c.arcTo(x, y + h, x, y, rr);
    c.arcTo(x, y, x + w, y, rr);
    c.closePath();
  }
  function wrapLines(c, text, maxW, maxLines = 3) {
    const chars = Array.from(String(text || ''));
    const lines = [];
    let cur = '';
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const next = cur + ch;
      if (c.measureText(next).width > maxW && cur.length > 0) {
        lines.push(cur);
        if (lines.length >= maxLines - 1) {
          cur = chars.slice(i).join('');
          break;
        }
        cur = ch;
      } else {
        cur = next;
      }
    }
    if (cur) lines.push(cur);
    if (lines.length > maxLines) lines.length = maxLines;
    let last = lines[lines.length - 1] || '';
    while (last.length > 2 && c.measureText(last).width > maxW) {
      last = last.slice(0, -2) + '…';
    }
    if (lines.length) lines[lines.length - 1] = last;
    return lines;
  }

  // ==================== AUDIO ENGINE (VOICE + BGM + SFX) ====================
  let audioCtx = null;
  let masterGain = null;
  let voiceBus = null;
  let bgmBus = null;
  let sfxBus = null;
  let mediaDest = null;
  let decodedBuffers = new Map();
  let audioReady = false;
  let muted = false;
  let activeNodes = [];

  function createCinemaReverbImpulse(ac, durationSec = 1.55, decay = 2.6) {
    const len = Math.max(1024, Math.floor(ac.sampleRate * durationSec));
    const buf = ac.createBuffer(2, len, ac.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const env = Math.pow(1 - i / len, decay);
        data[i] = (hash(i * 1.13 + ch * 977) * 2 - 1) * env * 0.48;
      }
    }
    return buf;
  }

  function connectCinemaReverb(ac, bBusNode, sBusNode, destComp) {
    try {
      if (typeof ac.createConvolver !== 'function') return;
      const conv = ac.createConvolver();
      conv.buffer = createCinemaReverbImpulse(ac, 1.55, 2.6);
      const wet = ac.createGain();
      wet.gain.value = 0.28;
      bBusNode.connect(conv);
      const sfxSend = ac.createGain();
      sfxSend.gain.value = 0.22;
      sBusNode.connect(sfxSend);
      sfxSend.connect(conv);
      conv.connect(wet);
      wet.connect(destComp);
    } catch {}
  }

  async function ensureAudio(forRecording = false) {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AC({ sampleRate: 48000 });
      const comp = audioCtx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.ratio.value = 3.5;
      masterGain = audioCtx.createGain();
      masterGain.gain.value = 0.95;
      voiceBus = audioCtx.createGain();
      voiceBus.gain.value = 1.05;
      bgmBus = audioCtx.createGain();
      bgmBus.gain.value = 0.24;
      sfxBus = audioCtx.createGain();
      sfxBus.gain.value = 0.45;
      voiceBus.connect(comp);
      bgmBus.connect(comp);
      sfxBus.connect(comp);
      connectCinemaReverb(audioCtx, bgmBus, sfxBus, comp);
      comp.connect(masterGain);
      masterGain.connect(audioCtx.destination);
      mediaDest = audioCtx.createMediaStreamDestination();
      masterGain.connect(mediaDest);
    }
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    if (!audioReady) {
      const beatById = Object.fromEntries(timeline.beats.map(b => [b.id, b]));
      for (const [id, b64] of Object.entries(audioClips || {})) {
        try {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const decoded = await audioCtx.decodeAudioData(bytes.buffer.slice(0));
          decodedBuffers.set(id, decoded);
          // Recompute frame-accurate 50ms PCM RMS lip-sync envelope from decoded waveform (works for both WAV & MP3)
          const targetBeat = beatById[id];
          if (targetBeat && decoded.length > 0) {
            const ch = decoded.getChannelData(0);
            const step = Math.max(1, Math.round(decoded.sampleRate * 0.05));
            const raw = [];
            let maxRms = 1e-4;
            for (let s = 0; s < ch.length; s += step) {
              const e = Math.min(ch.length, s + step);
              let sq = 0;
              for (let j = s; j < e; j++) sq += ch[j] * ch[j];
              const rms = Math.sqrt(sq / Math.max(1, e - s));
              if (rms > maxRms) maxRms = rms;
              raw.push(rms);
            }
            if (raw.length >= 2) {
              targetBeat.envelope = raw.map(v => Math.round(Math.pow(Math.min(1, v / (maxRms * 0.85)), 0.72) * 100));
            }
          }
        } catch {}
      }
      audioReady = true;
    }
    return { audioCtx, mediaDest };
  }

  function stopScheduledAudio() {
    for (const node of activeNodes) {
      try { node.stop?.(); } catch {}
      try { node.disconnect?.(); } catch {}
    }
    activeNodes = [];
  }

  function playSfxAt(sfx, when) {
    if (!audioCtx || !sfx || sfx === 'none') return;
    const g = audioCtx.createGain();
    g.connect(sfxBus);
    if (sfx === 'boom') {
      const osc = audioCtx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(115, when);
      osc.frequency.exponentialRampToValueAtTime(34, when + 0.55);
      g.gain.setValueAtTime(0.001, when);
      g.gain.linearRampToValueAtTime(0.85, when + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.65);
      osc.connect(g);
      osc.start(when);
      osc.stop(when + 0.7);
      activeNodes.push(osc, g);
    } else if (sfx === 'alert') {
      [0, 0.22].forEach(off => {
        const osc = audioCtx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(840, when + off);
        osc.frequency.setValueAtTime(620, when + off + 0.09);
        const og = audioCtx.createGain();
        og.gain.setValueAtTime(0.001, when + off);
        og.gain.linearRampToValueAtTime(0.24, when + off + 0.015);
        og.gain.exponentialRampToValueAtTime(0.001, when + off + 0.18);
        osc.connect(og); og.connect(sfxBus);
        osc.start(when + off); osc.stop(when + off + 0.2);
        activeNodes.push(osc, og);
      });
    } else if (sfx === 'chime' || sfx === 'ding') {
      const freqs = sfx === 'chime' ? [523.25, 659.25, 783.99] : [880, 1318.5];
      freqs.forEach((f, i) => {
        const osc = audioCtx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, when + i * 0.06);
        const og = audioCtx.createGain();
        og.gain.setValueAtTime(0.001, when + i * 0.06);
        og.gain.linearRampToValueAtTime(0.26, when + i * 0.06 + 0.02);
        og.gain.exponentialRampToValueAtTime(0.001, when + i * 0.06 + 0.55);
        osc.connect(og); og.connect(sfxBus);
        osc.start(when + i * 0.06); osc.stop(when + i * 0.06 + 0.6);
        activeNodes.push(osc, og);
      });
    } else if (sfx === 'stamp') {
      const osc = audioCtx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(160, when);
      osc.frequency.exponentialRampToValueAtTime(42, when + 0.18);
      g.gain.setValueAtTime(0.9, when);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.24);
      osc.connect(g);
      osc.start(when); osc.stop(when + 0.26);
      activeNodes.push(osc, g);
    } else if (sfx === 'heartbeat') {
      [0, 0.24].forEach((off, i) => {
        const osc = audioCtx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(i === 0 ? 68 : 54, when + off);
        osc.frequency.exponentialRampToValueAtTime(34, when + off + 0.16);
        const og = audioCtx.createGain();
        og.gain.setValueAtTime(0.001, when + off);
        og.gain.linearRampToValueAtTime(i === 0 ? 0.65 : 0.45, when + off + 0.02);
        og.gain.exponentialRampToValueAtTime(0.001, when + off + 0.19);
        osc.connect(og); og.connect(sfxBus);
        osc.start(when + off); osc.stop(when + off + 0.22);
        activeNodes.push(osc, og);
      });
    } else if (sfx === 'keyboard' || sfx === 'glitch' || sfx === 'whoosh') {
      const len = sfx === 'whoosh' ? 0.35 : 0.24;
      const buf = audioCtx.createBuffer(1, Math.floor(audioCtx.sampleRate * len), audioCtx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        if (sfx === 'keyboard') {
          const click = (i % Math.floor(audioCtx.sampleRate * 0.055)) < 280 ? 1 : 0.05;
          data[i] = (Math.random() * 2 - 1) * click * 0.55;
        } else {
          data[i] = (Math.random() * 2 - 1) * 0.45;
        }
      }
      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      const filter = audioCtx.createBiquadFilter();
      filter.type = sfx === 'whoosh' ? 'bandpass' : 'highpass';
      filter.frequency.setValueAtTime(sfx === 'whoosh' ? 320 : 1400, when);
      if (sfx === 'whoosh') filter.frequency.exponentialRampToValueAtTime(1900, when + len);
      g.gain.setValueAtTime(0.001, when);
      g.gain.linearRampToValueAtTime(0.32, when + 0.04);
      g.gain.exponentialRampToValueAtTime(0.001, when + len);
      src.connect(filter); filter.connect(g);
      src.start(when); src.stop(when + len + 0.02);
      activeNodes.push(src, filter, g);
    } else if (sfx === 'slam') {
      const osc = audioCtx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(150, when);
      osc.frequency.exponentialRampToValueAtTime(34, when + 0.22);
      g.gain.setValueAtTime(0.001, when);
      g.gain.linearRampToValueAtTime(0.95, when + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.30);
      osc.connect(g);
      osc.start(when); osc.stop(when + 0.32);
      activeNodes.push(osc, g);
    } else if (sfx === 'riser') {
      const dur = 0.52;
      const osc = audioCtx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(175, when);
      osc.frequency.exponentialRampToValueAtTime(1280, when + dur);
      const flt = audioCtx.createBiquadFilter();
      flt.type = 'bandpass';
      flt.frequency.setValueAtTime(260, when);
      flt.frequency.exponentialRampToValueAtTime(2200, when + dur);
      flt.Q.value = 2.2;
      g.gain.setValueAtTime(0.001, when);
      g.gain.linearRampToValueAtTime(0.32, when + dur * 0.88);
      g.gain.exponentialRampToValueAtTime(0.001, when + dur + 0.06);
      osc.connect(flt); flt.connect(g);
      osc.start(when); osc.stop(when + dur + 0.08);
      activeNodes.push(osc, flt, g);
    } else if (sfx === 'phone-ping') {
      [1046.5, 1567.98].forEach((f, i) => {
        const osc = audioCtx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, when + i * 0.075);
        const og = audioCtx.createGain();
        og.gain.setValueAtTime(0.001, when + i * 0.075);
        og.gain.linearRampToValueAtTime(0.30, when + i * 0.075 + 0.012);
        og.gain.exponentialRampToValueAtTime(0.001, when + i * 0.075 + 0.32);
        osc.connect(og); og.connect(sfxBus);
        osc.start(when + i * 0.075); osc.stop(when + i * 0.075 + 0.35);
        activeNodes.push(osc, og);
      });
    } else if (sfx === 'thunder') {
      const len = 0.95;
      const buf = audioCtx.createBuffer(1, Math.floor(audioCtx.sampleRate * len), audioCtx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = (hash(i * 3.7) * 2 - 1) * 0.72;
      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      const lp = audioCtx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 220;
      g.gain.setValueAtTime(0.001, when);
      g.gain.linearRampToValueAtTime(0.65, when + 0.08);
      g.gain.exponentialRampToValueAtTime(0.001, when + len);
      src.connect(lp); lp.connect(g);
      src.start(when); src.stop(when + len + 0.05);
      activeNodes.push(src, lp, g);
    }
  }

  function scheduleBgm(fromSec, baseAudioTime) {
    if (!audioCtx || spec.bgmMood === 'none') return;
    const total = timeline.totalDurationSec;
    // Chord progressions by mood (Hz)
    const MOOD_CHORDS = {
      tense: [[110, 130.81, 164.81, 196], [98, 123.47, 146.83, 196]],
      alert: [[110, 130.81, 155.56, 196], [103.83, 123.47, 155.56, 185]],
      dramatic: [[110, 164.81, 196, 246.94], [130.81, 196, 246.94, 293.66], [146.83, 220, 261.63, 329.63], [123.47, 185, 246.94, 293.66]],
      cinematic: [[130.81, 196, 246.94, 293.66], [110, 164.81, 220, 246.94], [146.83, 220, 261.63, 329.63], [98, 146.83, 196, 246.94]],
      tech: [[130.81, 196, 246.94, 293.66], [146.83, 220, 261.63, 329.63]],
      calm: [[130.81, 164.81, 196, 246.94], [110, 130.81, 164.81, 196]],
      hopeful: [[130.81, 164.81, 196, 246.94], [146.83, 185, 220, 277.18], [164.81, 196, 246.94, 329.63], [174.61, 220, 261.63, 329.63]],
      triumph: [[130.81, 196, 261.63, 329.63], [174.61, 220, 261.63, 349.23], [196, 246.94, 293.66, 392]],
      comedy: [[261.63, 329.63, 392, 493.88], [293.66, 349.23, 440, 523.25], [246.94, 293.66, 392, 493.88]]
    };

    // Schedule warm atmospheric cinema pads across the drama
    const stepSec = 2.6;
    let barIdx = 0;
    for (let t = Math.floor(fromSec / stepSec) * stepSec; t < total; t += stepSec) {
      const startOffset = Math.max(0, t - fromSec);
      const dur = Math.min(stepSec + 0.45, total - Math.max(fromSec, t));
      if (dur <= 0.15) continue;
      const sc = timeline.scenes.find(s => t >= s.startSec && t < s.endSec);
      const mood = (sc && sc.bgm !== 'none' ? sc.bgm : spec.bgmMood) || 'cinematic';
      if (mood === 'none') continue;
      const chords = MOOD_CHORDS[mood] || MOOD_CHORDS.cinematic;
      const notes = chords[barIdx % chords.length];
      barIdx += 1;
      const when = baseAudioTime + startOffset;

      const filter = audioCtx.createBiquadFilter();
      filter.type = 'lowpass';
      const baseCut = (mood === 'tense' || mood === 'alert') ? 640 : 1020;
      filter.frequency.setValueAtTime(baseCut * 0.78, when);
      filter.frequency.linearRampToValueAtTime(baseCut * 1.15, when + dur * 0.55);
      filter.frequency.linearRampToValueAtTime(baseCut * 0.85, when + dur);
      filter.Q.value = 0.85;
      const padGain = audioCtx.createGain();
      padGain.gain.setValueAtTime(0.001, when);
      padGain.gain.linearRampToValueAtTime(0.20, when + 0.55);
      padGain.gain.setValueAtTime(0.18, when + Math.max(0.6, dur - 0.65));
      padGain.gain.exponentialRampToValueAtTime(0.001, when + dur);
      filter.connect(padGain);
      padGain.connect(bgmBus);
      activeNodes.push(filter, padGain);

      notes.forEach((freq, ni) => {
        const osc = audioCtx.createOscillator();
        osc.type = ni === 0 ? 'sine' : 'triangle';
        osc.frequency.setValueAtTime(freq, when);
        osc.detune.setValueAtTime(ni % 2 === 0 ? -4 : 5, when);
        const ng = audioCtx.createGain();
        ng.gain.value = ni === 0 ? 0.42 : (ni === 1 ? 0.22 : 0.14);
        osc.connect(ng);
        ng.connect(filter);
        osc.start(when);
        osc.stop(when + dur + 0.08);
        activeNodes.push(osc, ng);
      });

      // Gentle cinematic harmonic pluck motif (softer, non-fatiguing)
      const arpSteps = (mood === 'tense' || mood === 'alert') ? 4 : 3;
      const arpInterval = stepSec / arpSteps;
      for (let a = 0; a < arpSteps; a++) {
        const at = when + a * arpInterval;
        if (at >= baseAudioTime + (total - fromSec)) break;
        const noteFreq = notes[(a + barIdx) % notes.length] * (mood === 'comedy' || mood === 'hopeful' || mood === 'triumph' ? 2 : 1);
        const arp = audioCtx.createOscillator();
        arp.type = 'sine';
        arp.frequency.setValueAtTime(noteFreq, at);
        const ag = audioCtx.createGain();
        ag.gain.setValueAtTime(0.001, at);
        ag.gain.linearRampToValueAtTime(0.085, at + 0.025);
        ag.gain.exponentialRampToValueAtTime(0.001, at + Math.min(0.55, arpInterval * 0.92));
        arp.connect(ag); ag.connect(bgmBus);
        arp.start(at); arp.stop(at + Math.min(0.6, arpInterval));
        activeNodes.push(arp, ag);
      }

      // Subtle rhythmic sub-pulse for tense/alert/tech/dramatic
      if (mood === 'tense' || mood === 'alert' || mood === 'tech' || mood === 'dramatic') {
        for (let p = 0; p < 4; p++) {
          const pt = when + p * (stepSec / 4);
          if (pt >= baseAudioTime + (total - fromSec)) break;
          const pulse = audioCtx.createOscillator();
          pulse.type = 'sine';
          pulse.frequency.setValueAtTime(notes[0] * 0.5, pt);
          const pg = audioCtx.createGain();
          pg.gain.setValueAtTime(0.001, pt);
          pg.gain.linearRampToValueAtTime(0.18, pt + 0.03);
          pg.gain.exponentialRampToValueAtTime(0.001, pt + 0.28);
          pulse.connect(pg); pg.connect(bgmBus);
          pulse.start(pt); pulse.stop(pt + 0.32);
          activeNodes.push(pulse, pg);
          // Crisp tension clock tick on tense/alert quarter-beats
          if (mood === 'tense' || mood === 'alert') {
            const tick = audioCtx.createOscillator();
            tick.type = 'triangle';
            tick.frequency.setValueAtTime(p % 2 === 0 ? 1850 : 1420, pt);
            const tg = audioCtx.createGain();
            tg.gain.setValueAtTime(0.001, pt);
            tg.gain.linearRampToValueAtTime(0.045, pt + 0.004);
            tg.gain.exponentialRampToValueAtTime(0.001, pt + 0.032);
            tick.connect(tg); tg.connect(bgmBus);
            tick.start(pt); tick.stop(pt + 0.04);
            activeNodes.push(tick, tg);
          }
        }
      }
      // Warm cinema sub-bass root anchor for hopeful/triumph/cinematic/calm
      if (mood === 'hopeful' || mood === 'triumph' || mood === 'cinematic' || mood === 'calm') {
        const sub = audioCtx.createOscillator();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(notes[0] * 0.5, when);
        const sg = audioCtx.createGain();
        sg.gain.setValueAtTime(0.001, when);
        sg.gain.linearRampToValueAtTime(0.14, when + 0.35);
        sg.gain.exponentialRampToValueAtTime(0.001, when + dur);
        sub.connect(sg); sg.connect(bgmBus);
        sub.start(when); sub.stop(when + dur + 0.05);
        activeNodes.push(sub, sg);
      }
    }

    // Subtle rain ambient foley bed on rainy-alley / night-office / street-night scenes
    for (const sc of timeline.scenes) {
      if (!['rainy-alley', 'street-night', 'night-office'].includes(sc.setting)) continue;
      if (sc.endSec <= fromSec) continue;
      const startOff = Math.max(0, sc.startSec - fromSec);
      const foleyDur = Math.min(18, sc.endSec - Math.max(fromSec, sc.startSec));
      if (foleyDur < 0.4) continue;
      try {
        const len = Math.floor(audioCtx.sampleRate * Math.min(2.2, foleyDur));
        const rbuf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
        const rdata = rbuf.getChannelData(0);
        for (let i = 0; i < len; i++) rdata[i] = (hash(i * 2.17 + sc.index * 53) * 2 - 1) * 0.14;
        const rsrc = audioCtx.createBufferSource();
        rsrc.buffer = rbuf;
        rsrc.loop = true;
        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass'; bp.frequency.value = sc.setting === 'rainy-alley' ? 1650 : 1200; bp.Q.value = 0.7;
        const rg = audioCtx.createGain();
        const fWhen = baseAudioTime + startOff;
        rg.gain.setValueAtTime(0.001, fWhen);
        rg.gain.linearRampToValueAtTime(sc.setting === 'rainy-alley' ? 0.11 : 0.055, fWhen + 0.45);
        rg.gain.setValueAtTime(sc.setting === 'rainy-alley' ? 0.10 : 0.05, fWhen + Math.max(0.5, foleyDur - 0.45));
        rg.gain.exponentialRampToValueAtTime(0.001, fWhen + foleyDur);
        rsrc.connect(bp); bp.connect(rg); rg.connect(bgmBus);
        rsrc.start(fWhen); rsrc.stop(fWhen + foleyDur + 0.05);
        activeNodes.push(rsrc, bp, rg);
      } catch {}
    }

    // Auto-duck BGM during every spoken beat
    const now = baseAudioTime;
    bgmBus.gain.cancelScheduledValues(now);
    bgmBus.gain.setValueAtTime(0.26, now);
    for (const beat of timeline.beats) {
      if (beat.speechEndSec <= fromSec) continue;
      const duckStart = now + Math.max(0, beat.startSec - fromSec - 0.08);
      const duckEnd = now + Math.max(0, beat.speechEndSec - fromSec + 0.1);
      bgmBus.gain.setTargetAtTime(0.10, duckStart, 0.06);
      bgmBus.gain.setTargetAtTime(0.25, duckEnd, 0.14);
    }
  }

  function scheduleAllAudioFrom(fromSec, baseOverride = null) {
    stopScheduledAudio();
    if (!audioCtx) return;
    const base = typeof baseOverride === 'number' ? baseOverride : (audioCtx.currentTime + 0.03);

    // Schedule BGM
    scheduleBgm(fromSec, base);

    // Schedule voices & beat SFX
    for (const beat of timeline.beats) {
      if (beat.endSec <= fromSec) continue;
      const when = base + Math.max(0, beat.startSec - fromSec);
      const offsetInClip = Math.max(0, fromSec - beat.startSec);

      if (beat.sfx && beat.sfx !== 'none' && beat.startSec >= fromSec - 0.05) {
        playSfxAt(beat.sfx, when);
      }
      const buf = decodedBuffers.get(beat.id);
      if (buf && offsetInClip < buf.duration) {
        const src = audioCtx.createBufferSource();
        src.buffer = buf;
        let tail = src;
        if (beat.eq === 'ai') {
          const bp = audioCtx.createBiquadFilter();
          bp.type = 'peaking';
          bp.frequency.value = 2600;
          bp.Q.value = 1.4;
          bp.gain.value = 4.5;
          const hs = audioCtx.createBiquadFilter();
          hs.type = 'highshelf';
          hs.frequency.value = 4200;
          hs.gain.value = 2.5;
          src.connect(bp);
          bp.connect(hs);
          tail = hs;
          activeNodes.push(bp, hs);
        } else if (beat.eq === 'cinema' || beat.eq === 'deep') {
          const low = audioCtx.createBiquadFilter();
          low.type = 'lowshelf';
          low.frequency.value = 220;
          low.gain.value = 3.5;
          src.connect(low);
          tail = low;
          activeNodes.push(low);
        } else {
          const pres = audioCtx.createBiquadFilter();
          pres.type = 'peaking';
          pres.frequency.value = 3100;
          pres.gain.value = 2.0;
          src.connect(pres);
          tail = pres;
          activeNodes.push(pres);
        }
        // Subtle spatial stereo panning by character index
        if (typeof audioCtx.createStereoPanner === 'function') {
          const charIdx = spec.characters.findIndex(c => c.id === beat.speaker);
          const spkChar = CHAR_MAP[beat.speaker];
          const panVal = (!spkChar || spkChar.type === 'ai' || beat.speaker === 'narrator')
            ? 0
            : (charIdx % 2 === 0 ? -0.22 : 0.22);
          const panner = audioCtx.createStereoPanner();
          panner.pan.setValueAtTime(panVal, when);
          tail.connect(panner);
          tail = panner;
          activeNodes.push(panner);
        }
        tail.connect(voiceBus);
        src.start(when, offsetInClip);
        activeNodes.push(src);
      }
    }

    // Chapter card subtle boom/whoosh
    for (const sc of timeline.scenes) {
      if (sc.chapterCard && sc.chapterCard.startSec >= fromSec - 0.05) {
        playSfxAt('whoosh', base + Math.max(0, sc.chapterCard.startSec - fromSec));
      }
    }
    return base;
  }

  // ==================== SCENE STATE & PROP EVOLUTION ====================
  function resolveSceneState(t) {
    if (timeline.recapCard && t < timeline.recapCard.endSec) {
      return { phase: 'recap', card: timeline.recapCard, localT: t - timeline.recapCard.startSec };
    }
    if (timeline.intro && t < timeline.intro.endSec) {
      return { phase: 'intro', card: timeline.intro, localT: t - timeline.intro.startSec };
    }
    if (timeline.endCard && t >= timeline.endCard.startSec) {
      return { phase: 'end', card: timeline.endCard, localT: t - timeline.endCard.startSec };
    }
    const sc = timeline.scenes.find(s => t >= s.startSec && t < s.endSec) || timeline.scenes[timeline.scenes.length - 1];
    if (sc.chapterCard && t >= sc.chapterCard.startSec) {
      return { phase: 'chapter', scene: sc, card: sc.chapterCard, localT: t - sc.chapterCard.startSec };
    }
    let activeBeat = sc.beats[0];
    let prevBeat = null;
    for (let i = 0; i < sc.beats.length; i++) {
      if (t >= sc.beats[i].startSec) {
        prevBeat = i > 0 ? sc.beats[i - 1] : null;
        activeBeat = sc.beats[i];
      }
    }
    // Merge prop updates up to current time
    let effectiveProp = sc.prop ? {
      ...sc.prop,
      lines: [...(sc.prop.lines || [])],
      nodes: sc.prop.nodes ? sc.prop.nodes.map(n => ({ ...n })) : undefined,
      edges: sc.prop.edges ? sc.prop.edges.map(e => ({ ...e })) : undefined,
      steps: sc.prop.steps ? sc.prop.steps.map(s => ({ ...s })) : undefined,
      code: sc.prop.code ? [...sc.prop.code] : undefined
    } : null;
    let stampAge = 99;
    let lastUpdateAge = 99;
    if (effectiveProp) {
      for (const b of sc.beats) {
        if (t >= b.startSec && b.propUpdate) {
          lastUpdateAge = Math.min(lastUpdateAge, t - b.startSec);
          if (b.propUpdate.title) effectiveProp.title = b.propUpdate.title;
          if (b.propUpdate.subtitle !== undefined) effectiveProp.subtitle = b.propUpdate.subtitle;
          if (b.propUpdate.status) effectiveProp.status = b.propUpdate.status;
          if (b.propUpdate.activeNode !== undefined) effectiveProp.activeNode = b.propUpdate.activeNode;
          if (b.propUpdate.activeStep !== undefined) effectiveProp.activeStep = b.propUpdate.activeStep;
          if (b.propUpdate.stamp !== undefined) {
            effectiveProp.stamp = b.propUpdate.stamp;
            stampAge = Math.min(stampAge, t - b.startSec);
          }
          if (Array.isArray(b.propUpdate.replaceLines)) {
            effectiveProp.lines = [...b.propUpdate.replaceLines];
          }
          if (b.propUpdate.appendLines) {
            effectiveProp.lines.push(...b.propUpdate.appendLines);
          }
        }
      }
    }
    const activeProp = DRAMA_MODE === 'pure-human'
      ? (activeBeat.showProp ? effectiveProp : (activeBeat.autoClue || null))
      : effectiveProp;
    return {
      phase: 'scene',
      scene: sc,
      beat: activeBeat,
      prevBeat,
      prop: activeProp,
      stampAge,
      lastUpdateAge,
      sceneLocalT: t - sc.startSec,
      beatLocalT: Math.max(0, t - activeBeat.startSec)
    };
  }

  function sampleMouthOpen(beat, t) {
    if (!beat || t < beat.startSec || t > beat.speechEndSec) return 0;
    const env = beat.envelope || [];
    if (!env.length) return 0.3;
    const local = t - beat.startSec;
    const idx = clamp(Math.floor(local / 0.05), 0, env.length - 1);
    return clamp((env[idx] || 0) / 100, 0, 1);
  }

  // ==================== CINEMATIC BACKGROUNDS (CACHED STATIC LAYERS + LIVE PARALLAX FX) ====================
  const bgLayerCache = new Map();
  let vignetteCanvas = null;

  function getVignetteCanvas() {
    if (vignetteCanvas) return vignetteCanvas;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    const vig = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.36, W / 2, H / 2, Math.max(W, H) * 0.74);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(2,4,10,0.44)');
    g.fillStyle = vig;
    g.fillRect(0, 0, W, H);
    vignetteCanvas = c;
    return c;
  }

  function getCachedBgLayer(setting, mood) {
    const key = setting + ':' + mood;
    if (bgLayerCache.has(key)) return bgLayerCache.get(key);
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d', { alpha: false });

    const grad = g.createLinearGradient(0, 0, W * 0.35, H);
    if (setting === 'morning-office') {
      grad.addColorStop(0, '#1c2b4a');
      grad.addColorStop(0.45, '#47314c');
      grad.addColorStop(0.82, '#7c4333');
      grad.addColorStop(1, '#261b24');
    } else if (setting === 'server-room') {
      grad.addColorStop(0, '#040812');
      grad.addColorStop(0.55, mood === 'alert' ? '#2a0914' : '#0a1930');
      grad.addColorStop(1, '#050810');
    } else if (setting === 'street-night') {
      grad.addColorStop(0, '#07061a');
      grad.addColorStop(0.48, '#1a113c');
      grad.addColorStop(0.82, '#13203d');
      grad.addColorStop(1, '#070b18');
    } else if (setting === 'home-desk') {
      grad.addColorStop(0, '#100d18');
      grad.addColorStop(0.55, '#251a18');
      grad.addColorStop(1, '#0e0b12');
    } else if (setting === 'coffee-shop') {
      grad.addColorStop(0, '#16100e');
      grad.addColorStop(0.55, '#2d1d16');
      grad.addColorStop(1, '#120d0c');
    } else if (setting === 'control-center') {
      grad.addColorStop(0, '#050b18');
      grad.addColorStop(0.55, '#0c1c36');
      grad.addColorStop(1, '#060c18');
    } else if (setting === 'city-rooftop') {
      grad.addColorStop(0, '#080a1c');
      grad.addColorStop(0.45, mood === 'hopeful' || mood === 'triumph' ? '#2c1e3e' : '#121836');
      grad.addColorStop(0.78, mood === 'hopeful' || mood === 'triumph' ? '#6c3a44' : '#1b2848');
      grad.addColorStop(1, '#090c18');
    } else if (setting === 'apartment-living') {
      grad.addColorStop(0, '#14111c');
      grad.addColorStop(0.52, '#2a1f24');
      grad.addColorStop(1, '#120e14');
    } else if (setting === 'rainy-alley') {
      grad.addColorStop(0, '#060712');
      grad.addColorStop(0.50, '#141028');
      grad.addColorStop(0.84, '#0c1828');
      grad.addColorStop(1, '#05080f');
    } else if (setting === 'executive-office') {
      grad.addColorStop(0, '#0c101b');
      grad.addColorStop(0.48, '#1b2030');
      grad.addColorStop(0.82, '#231b1c');
      grad.addColorStop(1, '#0a0b12');
    } else if (setting === 'hospital-corridor') {
      grad.addColorStop(0, '#0b1822');
      grad.addColorStop(0.48, '#132a36');
      grad.addColorStop(0.84, '#0e1f2a');
      grad.addColorStop(1, '#071018');
    } else {
      grad.addColorStop(0, THEME.bg0);
      grad.addColorStop(0.56, THEME.bg1);
      grad.addColorStop(1, THEME.bg2);
    }
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);

    // Key atmospheric light pools
    const glowColor = mood === 'alert' ? THEME.danger : mood === 'hopeful' || mood === 'triumph' ? THEME.warm : THEME.accent;
    const rg = g.createRadialGradient(W * 0.24, H * 0.22, 10, W * 0.24, H * 0.22, Math.max(W, H) * 0.65);
    rg.addColorStop(0, hexToRgba(glowColor, 0.24));
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, W, H);

    const rg2 = g.createRadialGradient(W * 0.80, H * 0.72, 10, W * 0.80, H * 0.72, Math.max(W, H) * 0.52);
    rg2.addColorStop(0, hexToRgba(THEME.secondary, 0.18));
    rg2.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg2;
    g.fillRect(0, 0, W, H);

    if (setting === 'night-office' || setting === 'meeting-room') {
      // Far horizon mist
      const mist = g.createLinearGradient(0, H * 0.42, 0, H * 0.78);
      mist.addColorStop(0, 'rgba(56,189,248,0)');
      mist.addColorStop(1, hexToRgba(THEME.accent, 0.14));
      g.fillStyle = mist;
      g.fillRect(0, H * 0.42, W, H * 0.36);

      // Layered city skyline outside glass curtain wall
      for (let layer = 0; layer < 2; layer++) {
        const count = layer === 0 ? 18 : 13;
        for (let i = 0; i < count; i++) {
          const bw = W * (0.045 + hash(i * 5 + layer * 41) * 0.06);
          const bh = H * ((layer === 0 ? 0.26 : 0.18) + hash(i * 9 + layer * 17) * (layer === 0 ? 0.42 : 0.30));
          const bx = (i / count) * W - 10;
          const by = H * 0.74 - bh;
          g.fillStyle = layer === 0 ? 'rgba(10,17,34,0.68)' : 'rgba(15,24,46,0.88)';
          g.fillRect(bx, by, bw, bh);
          // Rooftop antenna/beacon on tall towers
          if (layer === 0 && bh > H * 0.48 && i % 3 === 0) {
            g.fillStyle = 'rgba(255,255,255,0.16)';
            g.fillRect(bx + bw * 0.5, by - 22, 2, 22);
            g.fillStyle = THEME.danger;
            g.beginPath(); g.arc(bx + bw * 0.5 + 1, by - 23, 2.5, 0, Math.PI * 2); g.fill();
          }
          // Lit office windows
          for (let wy = 10; wy < bh - 16; wy += 16) {
            for (let wx = 7; wx < bw - 10; wx += 12) {
              const r = hash(i * 97 + wy * 3 + wx + layer * 131);
              if (r > 0.62) {
                g.fillStyle = r > 0.88 ? hexToRgba(THEME.warm, 0.36) : hexToRgba(THEME.accent, 0.24);
                g.fillRect(bx + wx, by + wy, 6, 7);
              }
            }
          }
        }
      }
      // Architectural glass mullions & horizontal transom
      g.strokeStyle = 'rgba(148,175,215,0.12)';
      g.lineWidth = 4;
      for (let m = 1; m <= 4; m++) {
        g.beginPath(); g.moveTo((W / 5) * m, 0); g.lineTo((W / 5) * m, H * 0.78); g.stroke();
      }
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, H * 0.74); g.lineTo(W, H * 0.74); g.stroke();

      // Foreground desk / conference table silhouette
      const deskY = H * 0.74;
      const deskGrad = g.createLinearGradient(0, deskY, 0, H);
      deskGrad.addColorStop(0, setting === 'meeting-room' ? '#131d33' : '#0d1526');
      deskGrad.addColorStop(1, '#050812');
      g.fillStyle = deskGrad;
      g.fillRect(0, deskY, W, H - deskY);
      g.strokeStyle = hexToRgba(THEME.accent, 0.25);
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, deskY); g.lineTo(W, deskY); g.stroke();

      if (setting === 'night-office') {
        // Subtle glowing dual-monitor silhouette on far right desk
        g.fillStyle = '#091122';
        roundRectPath(g, W * 0.83, deskY - 68, 92, 54, 6); g.fill();
        g.strokeStyle = hexToRgba(THEME.accent, 0.42); g.lineWidth = 1.6; g.stroke();
        g.fillStyle = hexToRgba(THEME.accent, 0.14);
        g.fillRect(W * 0.83 + 6, deskY - 62, 80, 42);
        g.fillStyle = '#142038';
        g.fillRect(W * 0.83 + 40, deskY - 14, 12, 14);
        // Coffee mug silhouette on left desk
        g.fillStyle = '#1b2740';
        roundRectPath(g, W * 0.08, deskY - 26, 22, 26, 4); g.fill();
        g.strokeStyle = 'rgba(255,255,255,0.16)'; g.lineWidth = 2;
        g.beginPath(); g.arc(W * 0.08 + 23, deskY - 14, 6, -Math.PI * 0.5, Math.PI * 0.5); g.stroke();
      } else {
        // Meeting-room overhead linear ceiling lights
        for (let l = 0; l < 3; l++) {
          const lx = W * (0.18 + l * 0.26);
          g.fillStyle = 'rgba(226,240,255,0.20)';
          roundRectPath(g, lx, 44, W * 0.14, 5, 3); g.fill();
        }
      }
    } else if (setting === 'server-room') {
      // 3D-perspective server corridor floor & ceiling
      const vx = W * 0.5, vy = H * 0.44;
      g.strokeStyle = hexToRgba(mood === 'alert' ? THEME.danger : THEME.accent, 0.14);
      g.lineWidth = 1.2;
      for (let i = -6; i <= 6; i++) {
        g.beginPath(); g.moveTo(vx + i * 32, vy + 90); g.lineTo(vx + i * 260, H); g.stroke();
      }
      // Server racks receding in depth
      for (let i = 0; i < 7; i++) {
        const rx = W * 0.04 + i * (W * 0.138);
        const rw = W * 0.11;
        const rackGrad = g.createLinearGradient(rx, H * 0.08, rx + rw, H * 0.80);
        rackGrad.addColorStop(0, 'rgba(10,18,34,0.88)');
        rackGrad.addColorStop(1, 'rgba(4,8,18,0.94)');
        g.fillStyle = rackGrad;
        g.fillRect(rx, H * 0.08, rw, H * 0.72);
        g.strokeStyle = hexToRgba(mood === 'alert' ? THEME.danger : THEME.accent, 0.16);
        g.lineWidth = 1.2;
        g.strokeRect(rx, H * 0.08, rw, H * 0.72);
        g.fillStyle = 'rgba(148,163,184,0.12)';
        for (let row = 0; row < 12; row++) {
          g.fillRect(rx + 26, H * 0.12 + row * (H * 0.054), rw - 38, 4);
        }
      }
      // Reflective floor band
      const fl = g.createLinearGradient(0, H * 0.78, 0, H);
      fl.addColorStop(0, 'rgba(6,12,24,0.88)');
      fl.addColorStop(1, 'rgba(2,5,12,0.98)');
      g.fillStyle = fl;
      g.fillRect(0, H * 0.78, W, H * 0.22);
    } else if (setting === 'morning-office') {
      // Warm golden sunrise glow at horizon
      const sun = g.createRadialGradient(W * 0.72, H * 0.56, 12, W * 0.72, H * 0.56, W * 0.52);
      sun.addColorStop(0, 'rgba(254,240,138,0.42)');
      sun.addColorStop(0.35, 'rgba(251,146,60,0.22)');
      sun.addColorStop(1, 'rgba(251,146,60,0)');
      g.fillStyle = sun;
      g.fillRect(0, 0, W, H);
      // Warm distant skyline silhouette
      for (let i = 0; i < 15; i++) {
        const bw = W * (0.045 + hash(i * 7) * 0.055);
        const bh = H * (0.14 + hash(i * 11) * 0.28);
        g.fillStyle = 'rgba(42,26,38,0.52)';
        g.fillRect((i / 15) * W, H * 0.74 - bh, bw, bh);
      }
      // Volumetric morning god-rays
      for (let i = 0; i < 5; i++) {
        const bx = W * (0.12 + i * 0.19);
        const beamGrad = g.createLinearGradient(bx, 0, bx + W * 0.22, H);
        beamGrad.addColorStop(0, 'rgba(254,240,138,0.18)');
        beamGrad.addColorStop(0.55, 'rgba(251,146,60,0.07)');
        beamGrad.addColorStop(1, 'rgba(251,146,60,0)');
        g.fillStyle = beamGrad;
        g.beginPath();
        g.moveTo(bx, 0); g.lineTo(bx + W * 0.10, 0);
        g.lineTo(bx + W * 0.30, H); g.lineTo(bx + W * 0.15, H);
        g.closePath(); g.fill();
      }
      // Window frames + sunlit desk
      g.strokeStyle = 'rgba(255,235,205,0.14)';
      g.lineWidth = 3;
      for (let m = 1; m <= 3; m++) {
        g.beginPath(); g.moveTo((W / 4) * m, 0); g.lineTo((W / 4) * m, H * 0.75); g.stroke();
      }
      g.fillStyle = '#1d151d';
      g.fillRect(0, H * 0.75, W, H * 0.25);
      g.strokeStyle = 'rgba(253,224,71,0.30)';
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, H * 0.75); g.lineTo(W, H * 0.75); g.stroke();
    } else if (setting === 'home-desk') {
      // Moonlight window on left + warm lamp cone on right
      g.fillStyle = 'rgba(14,24,48,0.65)';
      roundRectPath(g, W * 0.06, H * 0.12, W * 0.24, H * 0.44, 8); g.fill();
      g.strokeStyle = 'rgba(148,185,235,0.18)'; g.lineWidth = 3; g.stroke();
      const cone = g.createRadialGradient(W * 0.82, H * 0.18, 12, W * 0.74, H * 0.56, W * 0.52);
      cone.addColorStop(0, 'rgba(251,191,36,0.28)');
      cone.addColorStop(0.5, 'rgba(245,158,11,0.09)');
      cone.addColorStop(1, 'rgba(251,191,36,0)');
      g.fillStyle = cone;
      g.fillRect(0, 0, W, H);
      // Warm wooden desk
      g.fillStyle = '#1a1210';
      g.fillRect(0, H * 0.75, W, H * 0.25);
      g.strokeStyle = 'rgba(251,191,36,0.28)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, H * 0.75); g.lineTo(W, H * 0.75); g.stroke();
    } else if (setting === 'coffee-shop') {
      // Warm hanging pendant lamps
      for (let i = 0; i < 3; i++) {
        const px = W * (0.22 + i * 0.28);
        const py = H * (0.16 + (i % 2) * 0.05);
        g.strokeStyle = 'rgba(255,220,180,0.25)'; g.lineWidth = 2;
        g.beginPath(); g.moveTo(px, 0); g.lineTo(px, py); g.stroke();
        const lg = g.createRadialGradient(px, py + 8, 4, px, py + 8, 130);
        lg.addColorStop(0, 'rgba(253,224,71,0.34)');
        lg.addColorStop(0.5, 'rgba(251,146,60,0.10)');
        lg.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = lg; g.fillRect(px - 130, py - 122, 260, 260);
        g.fillStyle = '#fef08a';
        g.beginPath(); g.arc(px, py + 4, 6, 0, Math.PI * 2); g.fill();
      }
      g.fillStyle = '#1b110d';
      g.fillRect(0, H * 0.76, W, H * 0.24);
    } else if (setting === 'control-center') {
      // Curved multi-screen tactical command wall
      for (let s = 0; s < 5; s++) {
        const sx = W * (0.06 + s * 0.18);
        const sw = W * 0.16;
        g.fillStyle = 'rgba(9,20,40,0.82)';
        roundRectPath(g, sx, H * 0.12, sw, H * 0.36, 8); g.fill();
        g.strokeStyle = hexToRgba(s === 2 ? THEME.warm : THEME.accent, 0.34);
        g.lineWidth = 1.5; g.stroke();
        g.fillStyle = hexToRgba(THEME.accent, 0.12);
        for (let r = 0; r < 5; r++) g.fillRect(sx + 10, H * 0.16 + r * 26, sw - 20, 8);
      }
      g.fillStyle = '#070e1d';
      g.fillRect(0, H * 0.74, W, H * 0.26);
    } else if (setting === 'city-rooftop') {
      // Distant glowing city skyline beneath rooftop parapet
      for (let i = 0; i < 20; i++) {
        const bw = W * (0.04 + hash(i * 7 + 3) * 0.055);
        const bh = H * (0.14 + hash(i * 13 + 5) * 0.34);
        const bx = (i / 20) * W - 8;
        const by = H * 0.70 - bh;
        g.fillStyle = i % 2 === 0 ? 'rgba(11,17,36,0.78)' : 'rgba(18,26,50,0.88)';
        g.fillRect(bx, by, bw, bh);
        for (let wy = 10; wy < bh - 12; wy += 16) {
          for (let wx = 6; wx < bw - 8; wx += 11) {
            const r = hash(i * 71 + wy * 5 + wx);
            if (r > 0.64) {
              g.fillStyle = r > 0.86 ? hexToRgba(THEME.warm, 0.42) : hexToRgba(THEME.accent, 0.28);
              g.fillRect(bx + wx, by + wy, 5, 6);
            }
          }
        }
      }
      // Rooftop safety railing & concrete parapet wall
      g.strokeStyle = 'rgba(148,175,215,0.28)';
      g.lineWidth = 3;
      g.beginPath(); g.moveTo(0, H * 0.64); g.lineTo(W, H * 0.64); g.stroke();
      for (let p = 0; p <= 10; p++) {
        const rx = (W / 10) * p;
        g.beginPath(); g.moveTo(rx, H * 0.64); g.lineTo(rx, H * 0.74); g.stroke();
      }
      g.fillStyle = '#0e1424';
      g.fillRect(0, H * 0.74, W, H * 0.26);
      g.strokeStyle = hexToRgba(THEME.accent, 0.26);
      g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, H * 0.74); g.lineTo(W, H * 0.74); g.stroke();
    } else if (setting === 'apartment-living') {
      // Balcony glass doors looking out onto warm evening city bokeh
      g.fillStyle = 'rgba(12,18,36,0.76)';
      roundRectPath(g, W * 0.22, H * 0.08, W * 0.56, H * 0.62, 6); g.fill();
      g.strokeStyle = 'rgba(215,195,180,0.18)'; g.lineWidth = 4; g.stroke();
      g.beginPath(); g.moveTo(W * 0.50, H * 0.08); g.lineTo(W * 0.50, H * 0.70); g.stroke();
      for (let i = 0; i < 16; i++) {
        const bx = W * 0.25 + hash(i * 19) * W * 0.50;
        const by = H * 0.16 + hash(i * 31) * H * 0.44;
        g.fillStyle = i % 2 === 0 ? 'rgba(251,191,36,0.22)' : 'rgba(125,211,252,0.18)';
        g.beginPath(); g.arc(bx, by, 6 + hash(i * 11) * 14, 0, Math.PI * 2); g.fill();
      }
      // Warm standing floor lamp on left
      const lamp = g.createRadialGradient(W * 0.12, H * 0.28, 8, W * 0.12, H * 0.34, W * 0.28);
      lamp.addColorStop(0, 'rgba(253,224,71,0.34)');
      lamp.addColorStop(0.5, 'rgba(251,146,60,0.12)');
      lamp.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = lamp; g.fillRect(0, 0, W * 0.45, H * 0.78);
      g.fillStyle = '#1b1418';
      g.fillRect(0, H * 0.73, W, H * 0.27);
    } else if (setting === 'rainy-alley') {
      // Narrow converging alley walls + overhanging neon vertical signs
      g.fillStyle = 'rgba(9,11,22,0.92)';
      g.beginPath(); g.moveTo(0, 0); g.lineTo(W * 0.28, H * 0.16); g.lineTo(W * 0.28, H * 0.76); g.lineTo(0, H); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(W, 0); g.lineTo(W * 0.72, H * 0.16); g.lineTo(W * 0.72, H * 0.76); g.lineTo(W, H); g.closePath(); g.fill();
      const signs = [
        { x: W * 0.16, y: H * 0.18, w: 32, h: 120, col: THEME.danger },
        { x: W * 0.22, y: H * 0.30, w: 26, h: 90, col: THEME.accent },
        { x: W * 0.78, y: H * 0.20, w: 34, h: 128, col: THEME.secondary },
        { x: W * 0.73, y: H * 0.36, w: 24, h: 82, col: THEME.warm }
      ];
      signs.forEach(s => {
        const sg = g.createRadialGradient(s.x + s.w / 2, s.y + s.h / 2, 4, s.x + s.w / 2, s.y + s.h / 2, 110);
        sg.addColorStop(0, hexToRgba(s.col, 0.34));
        sg.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = sg; g.fillRect(s.x - 90, s.y - 60, s.w + 180, s.h + 120);
        g.fillStyle = hexToRgba(s.col, 0.22);
        roundRectPath(g, s.x, s.y, s.w, s.h, 5); g.fill();
        g.strokeStyle = hexToRgba(s.col, 0.85); g.lineWidth = 2; g.stroke();
      });
      g.fillStyle = '#070a14';
      g.fillRect(0, H * 0.76, W, H * 0.24);
    } else if (setting === 'executive-office') {
      // Floor-to-ceiling panoramic skyline + warm wood architectural fins
      for (let i = 0; i < 16; i++) {
        const bw = W * (0.045 + hash(i * 11) * 0.055);
        const bh = H * (0.18 + hash(i * 17) * 0.38);
        g.fillStyle = 'rgba(13,18,32,0.82)';
        g.fillRect((i / 16) * W, H * 0.72 - bh, bw, bh);
      }
      g.fillStyle = 'rgba(56,36,28,0.45)';
      g.fillRect(0, 0, W * 0.08, H * 0.76);
      g.fillRect(W * 0.92, 0, W * 0.08, H * 0.76);
      // Warm overhead cove light strip
      g.fillStyle = 'rgba(253,224,71,0.22)';
      roundRectPath(g, W * 0.18, 36, W * 0.64, 5, 3); g.fill();
      // Polished executive desk foreground
      const ed = g.createLinearGradient(0, H * 0.74, 0, H);
      ed.addColorStop(0, '#241816');
      ed.addColorStop(1, '#0c0808');
      g.fillStyle = ed; g.fillRect(0, H * 0.74, W, H * 0.26);
      g.strokeStyle = 'rgba(245,158,11,0.30)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, H * 0.74); g.lineTo(W, H * 0.74); g.stroke();
    } else if (setting === 'hospital-corridor') {
      // 1-point perspective clinical hallway
      const vx = W * 0.50, vy = H * 0.45;
      g.strokeStyle = 'rgba(125,211,252,0.18)';
      g.lineWidth = 1.6;
      [0, W].forEach(ex => {
        [0, H * 0.78, H].forEach(ey => {
          g.beginPath(); g.moveTo(vx, vy); g.lineTo(ex, ey); g.stroke();
        });
      });
      // Recessed fluorescent ceiling panels
      for (let i = 0; i < 4; i++) {
        const p = (i + 1) / 5;
        const cw = W * (0.08 + p * 0.28);
        const cy = lerp(vy - 34, 18, p);
        g.fillStyle = 'rgba(224,242,254,' + (0.14 + p * 0.20).toFixed(2) + ')';
        roundRectPath(g, vx - cw / 2, cy, cw, 6 + p * 8, 3); g.fill();
      }
      g.fillStyle = 'rgba(14,32,42,0.88)';
      g.fillRect(0, H * 0.76, W, H * 0.24);
      g.strokeStyle = 'rgba(56,189,248,0.22)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, H * 0.76); g.lineTo(W, H * 0.76); g.stroke();
    }

    bgLayerCache.set(key, c);
    return c;
  }

  function drawEnvironment(setting, mood, t, parallaxX = 0, parallaxY = 0) {
    ctx.save();
    ctx.translate(parallaxX * 0.45, parallaxY * 0.45);
    ctx.drawImage(getCachedBgLayer(setting, mood), -24, -14, W + 48, H + 28);
    ctx.restore();

    if (setting === 'night-office' || setting === 'coffee-shop') {
      // Animated rain streaks on window glass
      ctx.save();
      ctx.strokeStyle = setting === 'coffee-shop' ? 'rgba(255,220,180,0.12)' : 'rgba(180,220,255,0.14)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let r = 0; r < 30; r++) {
        const rx = ((hash(r * 13) * W) + t * 24) % W;
        const ry = ((hash(r * 29) * H * 0.74) + t * (240 + hash(r) * 150)) % (H * 0.74);
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx - 5, ry + 24);
      }
      ctx.stroke();
      // Rising coffee steam on night-office desk
      if (setting === 'night-office') {
        ctx.strokeStyle = 'rgba(220,235,255,0.16)';
        ctx.lineWidth = 2;
        for (let s = 0; s < 2; s++) {
          const sx = W * 0.08 + 7 + s * 8;
          const sy = H * 0.74 - 30;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.quadraticCurveTo(sx + Math.sin(t * 2.4 + s) * 8, sy - 16, sx - Math.sin(t * 1.9 + s) * 6, sy - 34);
          ctx.stroke();
        }
      }
      ctx.restore();
    } else if (setting === 'server-room') {
      ctx.save();
      for (let i = 0; i < 7; i++) {
        const rx = W * 0.04 + i * (W * 0.138);
        for (let row = 0; row < 12; row++) {
          const blink = Math.sin(t * (3.2 + (i + row) % 4) + row * 1.7 + i) > 0.08;
          const isRed = mood === 'alert' && (row + i) % 3 === 0;
          ctx.fillStyle = isRed ? (blink ? '#ff3b5c' : '#551220') : (blink ? '#34d399' : '#13322a');
          ctx.fillRect(rx + 12, H * 0.12 + row * (H * 0.054), 8, 5);
        }
      }
      if (mood === 'alert') {
        const pulse = 0.07 + 0.09 * Math.abs(Math.sin(t * 5.0));
        ctx.fillStyle = 'rgba(239,68,68,' + pulse.toFixed(3) + ')';
        ctx.fillRect(0, 0, W, H);
      }
      ctx.restore();
    } else if (setting === 'terminal-hud' || setting === 'control-center') {
      ctx.save();
      ctx.strokeStyle = hexToRgba(THEME.accent, 0.14);
      ctx.lineWidth = 1;
      const horizon = H * 0.62;
      ctx.beginPath();
      for (let i = -7; i <= 7; i++) {
        ctx.moveTo(W * 0.5 + i * 40, horizon);
        ctx.lineTo(W * 0.5 + i * 240, H);
      }
      for (let r = 0; r < 6; r++) {
        const y = horizon + Math.pow((r + ((t * 0.42) % 1)) / 6, 1.8) * (H - horizon);
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
      }
      ctx.stroke();
      // Rotating subtle HUD radar ring
      ctx.save();
      ctx.translate(W * 0.5, H * 0.44);
      ctx.rotate(t * 0.25);
      ctx.strokeStyle = hexToRgba(THEME.accent, 0.09);
      ctx.setLineDash([28, 18]);
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(0, 0, Math.min(W, H) * 0.34, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
      ctx.restore();
    } else if (setting === 'street-night' || setting === 'rainy-alley') {
      ctx.save();
      for (let i = 0; i < 14; i++) {
        const bx = hash(i * 19) * W;
        const by = H * (0.14 + hash(i * 37) * 0.52);
        const br = 16 + hash(i * 53) * 38;
        const col = i % 3 === 0 ? THEME.accent : i % 3 === 1 ? THEME.secondary : THEME.warm;
        ctx.fillStyle = hexToRgba(col, 0.11 + 0.04 * Math.sin(t * 2.2 + i));
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.fill();
      }
      // Wet road horizontal shimmer reflections
      for (let i = 0; i < 8; i++) {
        const ry = H * (0.76 + (i / 8) * 0.22);
        const col = i % 2 === 0 ? THEME.accent : THEME.secondary;
        ctx.fillStyle = hexToRgba(col, 0.08 + 0.04 * Math.sin(t * 3 + i));
        ctx.fillRect(W * (0.15 + hash(i * 17) * 0.5), ry, 80 + hash(i * 23) * 140, 3);
      }
      if (setting === 'rainy-alley') {
        ctx.strokeStyle = 'rgba(186,230,253,0.22)';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        for (let r = 0; r < 52; r++) {
          const rx = ((hash(r * 17) * W) - t * 68 + W * 10) % W;
          const ry = ((hash(r * 31) * H) + t * (420 + hash(r) * 180)) % H;
          ctx.moveTo(rx, ry);
          ctx.lineTo(rx - 8, ry + 32);
        }
        ctx.stroke();
      }
      ctx.restore();
    } else if (setting === 'city-rooftop') {
      // Subtle night wind streaks & twinkling skyline stars
      ctx.save();
      ctx.strokeStyle = 'rgba(200,225,255,0.10)';
      ctx.lineWidth = 1.4;
      for (let w = 0; w < 6; w++) {
        const wx = ((hash(w * 29) * W) + t * (160 + w * 28)) % (W + 180) - 90;
        const wy = H * (0.14 + hash(w * 43) * 0.42);
        ctx.beginPath();
        ctx.moveTo(wx, wy);
        ctx.lineTo(wx + 72 + w * 14, wy - 4);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Floating cinema atmosphere dust motes (foreground parallax)
    ctx.fillStyle = mood === 'hopeful' || mood === 'triumph' ? 'rgba(254,240,138,0.22)' : 'rgba(255,255,255,0.14)';
    for (let i = 0; i < 18; i++) {
      const px = ((hash(i * 11) * W) + Math.sin(t * 0.5 + i) * 24 + parallaxX * 1.3 + W) % W;
      const py = ((hash(i * 23) * H) - t * (10 + hash(i) * 14) + H * 10) % H;
      const pr = 1.4 + hash(i * 5) * 2.2;
      ctx.fillRect(px, py, pr, pr);
    }
  }

  function drawKeyframeBackdrop(img, beat, scene, t, sceneLocalT, beatLocalT, { isSceneLevel = false, speakerSide = 0 } = {}) {
    const beatP = clamp(beatLocalT / Math.max(0.25, beat.durationSec), 0, 1);
    const iw = img.naturalWidth || img.width || W;
    const ih = img.naturalHeight || img.height || H;
    const baseScale = Math.max(W / iw, H / ih) * 1.07;
    let kbScale = 1.0;
    let kbX = 0;
    let kbY = 0;
    let kbRot = 0;

    // Shot-aware virtual multi-camera framing when multiple beats share one scene-level keyframe
    const shot = beat.shot || 'two-shot';
    const isExtremeCloseUp = isSceneLevel && shot === 'extreme-close-up';
    if (isSceneLevel) {
      if (shot === 'extreme-close-up') {
        kbScale *= 1.38;
        kbX += -speakerSide * W * 0.08;
        kbY += H * 0.12;
      } else if (shot === 'close-up') {
        kbScale *= 1.26;
        kbX += -speakerSide * W * 0.09;
        kbY += H * 0.05;
      } else if (shot === 'low-angle') {
        kbScale *= 1.22;
        kbX += -speakerSide * W * 0.07;
        kbY += H * 0.08;
      } else if (shot === 'over-shoulder' || shot === 'medium') {
        kbScale *= 1.14;
        kbX += -speakerSide * W * 0.06;
        kbY += H * 0.03;
      }
    }

    if (beat.camera === 'push-in') kbScale *= lerp(1.0, 1.09, easeInOut(beatP));
    else if (beat.camera === 'dramatic-push') kbScale *= lerp(1.0, 1.15, easeOutCubic(clamp(beatP * 1.6, 0, 1)));
    else if (beat.camera === 'pull-out') kbScale *= lerp(1.09, 1.0, easeInOut(beatP));
    else if (beat.camera === 'pan-left') kbX += lerp(28, -28, easeInOut(beatP));
    else if (beat.camera === 'pan-right') kbX += lerp(-28, 28, easeInOut(beatP));
    else if (beat.camera === 'dutch-left') { kbRot = -0.036; kbScale *= 1.06; }
    else if (beat.camera === 'dutch-right') { kbRot = 0.036; kbScale *= 1.06; }
    else if (beat.camera === 'shake' && beatLocalT < 0.45) {
      const decay = 1 - beatLocalT / 0.45;
      kbX += Math.sin(beatLocalT * 65) * 12 * decay;
      kbY += Math.cos(beatLocalT * 54) * 8 * decay;
    } else {
      kbScale *= lerp(1.0, 1.045, easeInOut(clamp(sceneLocalT / 6, 0, 1)));
      kbX += Math.sin(t * 0.35) * 10;
    }

    const drawScaled = () => {
      const dw = iw * baseScale * kbScale;
      const dh = ih * baseScale * kbScale;
      // Clamp translation so image edges never pull inside the canvas
      const maxOffX = Math.max(0, (dw - W) * 0.48);
      const maxOffY = Math.max(0, (dh - H) * 0.48);
      const offX = clamp(kbX, -maxOffX, maxOffX);
      const offY = clamp(kbY, -maxOffY, maxOffY);
      ctx.save();
      ctx.translate(W / 2, H / 2);
      if (kbRot !== 0) ctx.rotate(kbRot);
      ctx.drawImage(img, -dw / 2 + offX, -dh / 2 + offY, dw, dh);
      ctx.restore();
    };

    ctx.save();
    if (isExtremeCloseUp) {
      const bandY = H * 0.22;
      const bandH = H * 0.48;
      ctx.fillStyle = '#03060e';
      ctx.fillRect(0, 0, W, H);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, bandY, W, bandH);
      ctx.clip();
      drawScaled();
      ctx.strokeStyle = hexToRgba(THEME.accent, 0.24);
      ctx.lineWidth = 2.0;
      for (let i = 0; i < 16; i++) {
        const sy = bandY + (i / 16) * bandH;
        const sx = ((hash(i * 37) * W) + t * 280) % W;
        ctx.beginPath(); ctx.moveTo(sx - 90, sy); ctx.lineTo(sx + 130, sy); ctx.stroke();
      }
      ctx.restore();
      ctx.fillStyle = hexToRgba(THEME.danger, 0.85);
      ctx.fillRect(0, bandY - 2, W, 3);
      ctx.fillRect(0, bandY + bandH - 1, W, 3);
    } else {
      drawScaled();
      if (isSceneLevel && shot === 'close-up') {
        const focusVig = ctx.createRadialGradient(W / 2, H * 0.46, Math.min(W, H) * 0.20, W / 2, H * 0.46, Math.max(W, H) * 0.62);
        focusVig.addColorStop(0, 'rgba(0,0,0,0)');
        focusVig.addColorStop(1, 'rgba(2,5,12,0.42)');
        ctx.fillStyle = focusVig;
        ctx.fillRect(0, 0, W, H);
      }
    }
    // Cinematic color grade + lower subtitle readability gradient
    const grade = ctx.createLinearGradient(0, 0, 0, H);
    grade.addColorStop(0, 'rgba(3,6,14,0.22)');
    grade.addColorStop(0.55, 'rgba(3,6,14,0.04)');
    grade.addColorStop(1, 'rgba(3,6,14,0.58)');
    ctx.fillStyle = grade;
    ctx.fillRect(0, 0, W, H);
    if (scene.mood === 'alert') {
      ctx.fillStyle = 'rgba(239,68,68,' + (0.06 + 0.05 * Math.abs(Math.sin(t * 4.5))).toFixed(3) + ')';
      ctx.fillRect(0, 0, W, H);
    }
    // Subtle living dust motes over keyframe
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    for (let i = 0; i < 14; i++) {
      const px = ((hash(i * 11) * W) + Math.sin(t * 0.45 + i) * 20 + W) % W;
      const py = ((hash(i * 23) * H) - t * (8 + hash(i) * 12) + H * 10) % H;
      ctx.fillRect(px, py, 2, 2);
    }
    ctx.restore();
  }

  // ==================== ILLUSTRATED CHARACTER RIGS (CEL-SHADED + ACTING POSES) ====================
  function drawAiAvatar(char, cx, cy, scale, { speaking, mouthOpen, emotion, t, dimmed, showNameplate = true }) {
    ctx.save();
    const bob = Math.sin(t * 2.4) * 6 * scale;
    ctx.translate(cx, cy + bob);
    ctx.globalAlpha = dimmed ? 0.45 : 1;

    const col = emotion === 'angry' || emotion === 'shocked' ? THEME.danger
      : emotion === 'anxious' ? THEME.warm
      : char.accentColor || THEME.success;

    // Volumetric holographic aura
    const aura = ctx.createRadialGradient(0, 0, 14 * scale, 0, 0, 152 * scale);
    aura.addColorStop(0, hexToRgba(col, speaking ? 0.40 : 0.22));
    aura.addColorStop(0.55, hexToRgba(col, speaking ? 0.12 : 0.06));
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(0, 0, 152 * scale, 0, Math.PI * 2);
    ctx.fill();

    // Rotating orbital telemetry rings + micro nodes
    [1, -1.35, 0.58].forEach((spd, idx) => {
      const r = (64 + idx * 19) * scale;
      ctx.save();
      ctx.rotate(t * spd + idx * 1.15);
      ctx.strokeStyle = hexToRgba(col, idx === 0 ? 0.78 : idx === 1 ? 0.42 : 0.26);
      ctx.lineWidth = (idx === 0 ? 3.0 : 1.7) * scale;
      ctx.setLineDash(idx === 1 ? [14 * scale, 10 * scale] : idx === 2 ? [6 * scale, 12 * scale] : [46 * scale, 16 * scale]);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      // Orbital data node
      ctx.fillStyle = '#eafff8';
      ctx.beginPath();
      ctx.arc(r, 0, (idx === 0 ? 4.2 : 2.8) * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });

    // Audio-reactive radial spectrum bars (36 smooth bars)
    const bars = 36;
    for (let i = 0; i < bars; i++) {
      const ang = (i / bars) * Math.PI * 2 + t * 0.35;
      const amp = speaking
        ? (0.22 + mouthOpen * 0.88) * (0.5 + 0.5 * Math.abs(Math.sin(t * 13 + i * 0.75)))
        : 0.10 + 0.05 * Math.sin(t * 2.8 + i * 0.8);
      const r0 = 51 * scale;
      const r1 = r0 + (7 + amp * 30) * scale;
      ctx.strokeStyle = hexToRgba(col, 0.55 + amp * 0.4);
      ctx.lineWidth = 2.8 * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(Math.cos(ang) * r0, Math.sin(ang) * r0);
      ctx.lineTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
      ctx.stroke();
    }

    // Core dark glass disc + hexagonal energy lattice
    const coreGrad = ctx.createRadialGradient(-12 * scale, -14 * scale, 4 * scale, 0, 0, 47 * scale);
    coreGrad.addColorStop(0, '#12293e');
    coreGrad.addColorStop(1, '#050c17');
    ctx.fillStyle = coreGrad;
    ctx.beginPath();
    ctx.arc(0, 0, 47 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = col;
    ctx.lineWidth = 2.4 * scale;
    ctx.stroke();

    // Inner rotating hexagonal prism + diamond core
    const pulse = 1 + (speaking ? mouthOpen * 0.15 : 0.04 * Math.sin(t * 3));
    ctx.save();
    ctx.scale(pulse, pulse);
    ctx.save();
    ctx.rotate(-t * 0.45);
    ctx.strokeStyle = hexToRgba(col, 0.45);
    ctx.lineWidth = 1.6 * scale;
    ctx.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      const px = Math.cos(a) * 32 * scale, py = Math.sin(a) * 32 * scale;
      if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.restore();

    const diaGrad = ctx.createLinearGradient(0, -24 * scale, 0, 24 * scale);
    diaGrad.addColorStop(0, '#ffffff');
    diaGrad.addColorStop(0.35, col);
    diaGrad.addColorStop(1, hexToRgba(col, 0.72));
    ctx.fillStyle = diaGrad;
    ctx.beginPath();
    ctx.moveTo(0, -23 * scale);
    ctx.lineTo(20 * scale, 0);
    ctx.lineTo(0, 23 * scale);
    ctx.lineTo(-20 * scale, 0);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(0, 0, 5.5 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Safe compact nameplate positioned cleanly above subtitle zone
    if (showNameplate) {
      const ny = Math.min(108 * scale, (IS_PORTRAIT ? H - 255 : H - 148) - (cy + bob) - 22);
      ctx.fillStyle = hexToRgba('#060c18', 0.88);
      roundRectPath(ctx, -58 * scale, ny, 116 * scale, 26 * scale, 13 * scale);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(col, speaking ? 0.92 : 0.55);
      ctx.lineWidth = 1.5 * scale;
      ctx.stroke();
      ctx.fillStyle = '#eef7ff';
      ctx.font = '700 ' + Math.round(14 * scale) + 'px "Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(char.name, 0, ny + 13 * scale);
    }
    ctx.restore();
  }

  function inferClientAppearanceHints(char) {
    const text = String(char?.appearance || '');
    const outfitKind = String(char?.outfit || '').toLowerCase();
    const isOuterwear = ['blazer', 'suit', 'trench', 'hoodie'].includes(outfitKind);
    const explicit = String(char?.outfitColor || '').trim();
    let outfitTone = '';
    if (/^#[0-9a-f]{6}$/i.test(explicit)) outfitTone = explicit;
    else if (explicit) outfitTone = explicit.toLowerCase();
    else if (/(?:深灰|炭灰|铁灰|charcoal|dark\\s+gr[ae]y)/iu.test(text)) outfitTone = 'charcoal';
    else if (/(?:卡其|驼色|米色风衣|camel|khaki|beige)/iu.test(text)) outfitTone = 'camel';
    else if (/(?:酒红|红裙|绯红|burgundy|crimson|wine\\s+red)/iu.test(text)) outfitTone = 'burgundy';
    else if (/(?:纯黑|黑色西装|黑色外套|黑色风衣|黑色卫衣|all[- ]black|black\\s+(?:suit|blazer|hoodie|coat|turtleneck))/iu.test(text)) outfitTone = 'black';
    else if (/(?:墨绿|祖母绿|emerald|forest\\s+green)/iu.test(text)) outfitTone = 'emerald';
    else if (/(?:藏青|深蓝|navy)/iu.test(text)) outfitTone = 'navy';
    else if (!isOuterwear && /(?:白衬衫|白色衬衫|白衬衣|米白|浅色衬衫|浅色衬衣|浅色上衣|ivory|white\\s+shirt|light\\s+shirt|light\\s+blouse)/iu.test(text)) outfitTone = 'ivory';
    else if (!isOuterwear && /(?:浅蓝|天蓝|冰蓝|sky\\s+blue|light\\s+blue)/iu.test(text)) outfitTone = 'sky';

    let hairStyleHint = '';
    if (/(?:大波浪|长卷发|波浪长发|微卷|wavy|curls)/iu.test(text)) hairStyleHint = 'wavy';
    else if (/(?:丸子头|盘发|高盘发|bun|updo)/iu.test(text)) hairStyleHint = 'bun';
    else if (/(?:齐刘海|空气刘海|法式刘海|bangs|fringe)/iu.test(text)) hairStyleHint = 'bangs';
    else if (/(?:狼尾|微分碎盖|碎发|层次短发|wolf[- ]cut|textured)/iu.test(text)) hairStyleHint = 'textured';

    const saltAndPepper = Boolean(
      /(?:微白|花白|两鬓微白|鬓角微白|灰白|salt[- ]and[- ]pepper|silver[- ]streaked)/iu.test(text)
      || (char?.ageGroup === 'mature' && char?.hairColor === 'silver')
    );
    const stubble = Boolean(/(?:胡茬|胡须|络腮胡|stubble|goatee|beard)/iu.test(text));
    const rimlessGlasses = Boolean(/(?:金丝眼镜|细框|无框|rimless|wire[- ]frame|gold[- ]frame)/iu.test(text));
    const darkRimGlasses = Boolean(/(?:黑框眼镜|粗框|horn[- ]rim|black[- ]frame)/iu.test(text));
    return { outfitTone, hairStyleHint, saltAndPepper, stubble, rimlessGlasses, darkRimGlasses };
  }

  function drawArticulatedArm(sx, sy, ex, ey, wx, wy, upperW, lowerW, {
    bodyTop,
    bodyBot,
    cuffCol,
    rimCol,
    isWebtoon,
    silhouette,
    scale
  }) {
    const drawSegment = (x0, y0, x1, y1, r0, r1, isForearm) => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const segGrad = ctx.createLinearGradient(x0 + nx * r0, y0 + ny * r0, x0 - nx * r0, y0 - ny * r0);
      segGrad.addColorStop(0, bodyTop);
      segGrad.addColorStop(0.68, bodyBot);
      segGrad.addColorStop(1, shadeHex(bodyBot, 0.78));
      ctx.fillStyle = segGrad;
      ctx.beginPath();
      ctx.moveTo(x0 + nx * r0, y0 + ny * r0);
      ctx.lineTo(x1 + nx * r1, y1 + ny * r1);
      ctx.arc(x1, y1, r1, Math.atan2(ny, nx), Math.atan2(-ny, -nx), true);
      ctx.lineTo(x0 - nx * r0, y0 - ny * r0);
      ctx.arc(x0, y0, r0, Math.atan2(-ny, -nx), Math.atan2(ny, nx), true);
      ctx.closePath();
      ctx.fill();
      if (!silhouette) {
        ctx.strokeStyle = isWebtoon ? 'rgba(12,15,26,0.72)' : 'rgba(4,8,18,0.34)';
        ctx.lineWidth = (isWebtoon ? 1.8 : 1.2) * scale;
        ctx.stroke();
        // Subtle lit outer edge
        if (rimCol) {
          ctx.strokeStyle = rimCol;
          ctx.lineWidth = 1.6 * scale;
          ctx.beginPath();
          ctx.moveTo(x0 + nx * r0 * 0.92, y0 + ny * r0 * 0.92);
          ctx.lineTo(x1 + nx * r1 * 0.92, y1 + ny * r1 * 0.92);
          ctx.stroke();
        }
        // Subtle cuff band at wrist
        if (isForearm && cuffCol) {
          const ux = dx / len;
          const uy = dy / len;
          const cx0 = x1 - ux * 5.5 * scale;
          const cy0 = y1 - uy * 5.5 * scale;
          ctx.fillStyle = cuffCol;
          ctx.beginPath();
          ctx.moveTo(cx0 + nx * (r1 + 0.6 * scale), cy0 + ny * (r1 + 0.6 * scale));
          ctx.lineTo(x1 + nx * (r1 + 0.4 * scale), y1 + ny * (r1 + 0.4 * scale));
          ctx.lineTo(x1 - nx * (r1 + 0.4 * scale), y1 - ny * (r1 + 0.4 * scale));
          ctx.lineTo(cx0 - nx * (r1 + 0.6 * scale), cy0 - ny * (r1 + 0.6 * scale));
          ctx.closePath();
          ctx.fill();
        }
      }
    };
    const elbowR = (upperW + lowerW) * 0.48;
    drawSegment(sx, sy, ex, ey, upperW, elbowR, false);
    drawSegment(ex, ey, wx, wy, elbowR * 0.96, lowerW, true);
    // Subtle inner-elbow fabric fold crease
    if (!silhouette) {
      ctx.strokeStyle = 'rgba(0,0,0,0.22)';
      ctx.lineWidth = 1.4 * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(ex - 4 * scale, ey - 2 * scale);
      ctx.quadraticCurveTo(ex, ey + 3 * scale, ex + 5 * scale, ey - 1 * scale);
      ctx.stroke();
    }
  }

  function drawSculptedHand(wx, wy, angle, pose, facingDir, { skinLight, skinMid, skinShadow, scale }) {
    ctx.save();
    ctx.translate(wx, wy);
    ctx.rotate(angle);
    const hg = ctx.createLinearGradient(0, -6 * scale, 14 * scale, 8 * scale);
    hg.addColorStop(0, skinLight);
    hg.addColorStop(0.65, skinMid);
    hg.addColorStop(1, skinShadow);
    ctx.fillStyle = hg;
    ctx.strokeStyle = hexToRgba(skinShadow, 0.55);
    ctx.lineWidth = 1.1 * scale;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (pose === 'fist') {
      // Compact clenched fist with subtle knuckle ridge
      roundRectPath(ctx, -2 * scale, -7 * scale, 14 * scale, 14 * scale, 5 * scale);
      ctx.fill(); ctx.stroke();
      ctx.strokeStyle = hexToRgba(skinShadow, 0.65);
      ctx.beginPath();
      ctx.moveTo(4 * scale, -4 * scale); ctx.lineTo(4 * scale, 4 * scale);
      ctx.moveTo(8 * scale, -4 * scale); ctx.lineTo(8 * scale, 4 * scale);
      ctx.stroke();
    } else if (pose === 'pointing') {
      // Sculpted palm + extended index finger + curled fingers
      ctx.beginPath();
      ctx.moveTo(-1 * scale, -5.5 * scale);
      ctx.lineTo(19 * scale, -4.8 * scale);
      ctx.quadraticCurveTo(22 * scale, -3.2 * scale, 19 * scale, -1.3 * scale);
      ctx.lineTo(11 * scale, -0.6 * scale);
      ctx.quadraticCurveTo(13 * scale, 3.8 * scale, 8.5 * scale, 6.8 * scale);
      ctx.quadraticCurveTo(3 * scale, 7.6 * scale, -1 * scale, 5.2 * scale);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      // Thumb tuck
      ctx.beginPath();
      ctx.ellipse(4 * scale, -5.8 * scale, 4.5 * scale, 2.4 * scale, -0.25, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
    } else if (pose === 'chin') {
      // Graceful resting hand under chin (extended index + relaxed thumb)
      ctx.beginPath();
      ctx.moveTo(-2 * scale, -4 * scale);
      ctx.quadraticCurveTo(6 * scale, -7.5 * scale, 14 * scale, -5.5 * scale);
      ctx.quadraticCurveTo(16 * scale, -3.2 * scale, 13 * scale, -1.6 * scale);
      ctx.lineTo(10 * scale, 0.8 * scale);
      ctx.quadraticCurveTo(11 * scale, 4.8 * scale, 6 * scale, 6.2 * scale);
      ctx.quadraticCurveTo(1 * scale, 6.2 * scale, -2 * scale, 3.6 * scale);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
    } else if (pose === 'grip') {
      // Relaxed gripping hand (for cup / phone / document)
      ctx.beginPath();
      ctx.ellipse(5 * scale, 0, 8.2 * scale, 6.4 * scale, 0, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(3 * scale, -facingDir * 5.2 * scale, 4.8 * scale, 2.4 * scale, facingDir * 0.2, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
    } else {
      // Open expressive palm with tapered finger cluster + thumb
      ctx.beginPath();
      ctx.moveTo(-1 * scale, -5.2 * scale);
      ctx.quadraticCurveTo(5 * scale, -7.2 * scale, 15 * scale, -5.0 * scale);
      ctx.quadraticCurveTo(18 * scale, -2.5 * scale, 16.5 * scale, 0.8 * scale);
      ctx.quadraticCurveTo(15.5 * scale, 4.5 * scale, 11 * scale, 6.2 * scale);
      ctx.quadraticCurveTo(4 * scale, 7.2 * scale, -1 * scale, 4.8 * scale);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      // Subtle finger separation lines
      ctx.strokeStyle = hexToRgba(skinShadow, 0.42);
      ctx.lineWidth = 0.9 * scale;
      ctx.beginPath();
      ctx.moveTo(9 * scale, -2.0 * scale); ctx.lineTo(15.5 * scale, -1.8 * scale);
      ctx.moveTo(9 * scale, 1.4 * scale); ctx.lineTo(14.8 * scale, 1.8 * scale);
      ctx.stroke();
      // Thumb
      ctx.fillStyle = hg;
      ctx.beginPath();
      ctx.ellipse(3.5 * scale, -6.2 * scale, 4.6 * scale, 2.3 * scale, -0.45, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }

  function drawHumanCharacter(char, cx, cy, scale, {
    facing = 1,
    speaking = false,
    mouthOpen = 0,
    emotion = 'neutral',
    action = 'idle',
    t = 0,
    dimmed = false,
    silhouette = false,
    showNameplate = true,
    listeningToEmotion = null
  }) {
    ctx.save();
    const breath = Math.sin(t * 2.0 + cx * 0.01) * 2.4 * scale;
    const talkBob = speaking ? Math.sin(t * 9.5) * Math.min(0.8, mouthOpen) * 2.0 * scale : 0;
    const listenNod = (!speaking && dimmed && (listeningToEmotion === 'relieved' || listeningToEmotion === 'proud'))
      ? Math.sin(t * 3.0) * 1.8 * scale : 0;
    const listenRecoilX = (!speaking && dimmed && (listeningToEmotion === 'angry' || listeningToEmotion === 'shocked'))
      ? -facing * 4.0 * scale : 0;
    const recoilX = (action === 'shocked-recoil' ? -facing * 10 * scale : (action === 'pointing' || emotion === 'angry' ? facing * 6 * scale : 0)) + listenRecoilX;
    const tilt = action === 'thinking' ? -facing * 0.032 : (action === 'shocked-recoil' ? -facing * 0.042 : (speaking ? Math.sin(t * 3.8) * 0.014 : (dimmed && (listeningToEmotion === 'angry' || listeningToEmotion === 'shocked') ? -facing * 0.018 : 0)));
    ctx.translate(cx + recoilX, cy + breath - talkBob + listenNod);
    ctx.rotate(tilt);
    ctx.globalAlpha = silhouette ? 0.88 : 1;

    const accent = char.accentColor || THEME.accent;
    const isFem = char.gender === 'female';
    const isWebtoon = VISUAL_STYLE === 'urban-webtoon';
    const isAnime = VISUAL_STYLE === 'anime-cinema';
    const isCyber = VISUAL_STYLE === 'cyber-neon';
    const isReal = !isWebtoon && !isAnime && !isCyber;
    const hints = inferClientAppearanceHints(char);

    // Optional transparent-background custom character cutout sprite from characterRefs
    const refImg = loadedCharRefs[char.id];
    if (!silhouette && refImg && loadedCharRefAlpha[char.id]) {
      const targetH = 315 * scale;
      const aspect = (refImg.naturalWidth || 1) / Math.max(1, refImg.naturalHeight || 1);
      const targetW = Math.min(280 * scale, targetH * aspect);
      const halo = ctx.createRadialGradient(0, -24 * scale, 16 * scale, 0, -14 * scale, 168 * scale);
      halo.addColorStop(0, hexToRgba(accent, speaking ? 0.30 : 0.12));
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = halo;
      ctx.beginPath(); ctx.arc(0, -14 * scale, 168 * scale, 0, Math.PI * 2); ctx.fill();
      ctx.save();
      if (dimmed) ctx.filter = 'brightness(0.66) saturate(0.86)';
      if (facing < 0) ctx.scale(-1, 1);
      ctx.drawImage(refImg, -targetW / 2, -124 * scale, targetW, targetH);
      ctx.restore();
      if (showNameplate) {
        const ny = Math.min(120 * scale, (IS_PORTRAIT ? H - 255 : H - 148) - (cy + breath) - 22);
        ctx.fillStyle = hexToRgba('#060c18', 0.88);
        roundRectPath(ctx, -58 * scale, ny, 116 * scale, 26 * scale, 13 * scale);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(accent, speaking ? 0.95 : 0.42);
        ctx.lineWidth = (speaking ? 2.0 : 1.3) * scale;
        ctx.stroke();
        ctx.fillStyle = '#f1f5ff';
        ctx.font = '700 ' + Math.round(14 * scale) + 'px "Microsoft YaHei",sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(char.name, 0, ny + 13 * scale);
      }
      ctx.restore();
      return;
    }

    const effectiveHairStyle = (hints.hairStyleHint && (char.hairStyle === 'short' || char.hairStyle === 'long' || !char.hairStyle))
      ? hints.hairStyleHint
      : (char.hairStyle || (isFem ? 'bob' : 'short'));
    const turnX = facing * (action === 'look-away' ? -7.0 : 7.0) * scale;
    const SKIN_TONE_PALETTES = {
      porcelain: ['#fff4ee', '#f7ddd0', '#dfb7a4'],
      'warm-ivory': isFem ? ['#fff1e8', '#f5d4c2', '#d9aa93'] : ['#f9e2d2', '#e7bfa5', '#c8987c'],
      honey: ['#f2cb9f', '#dca87c', '#b98259'],
      tan: ['#dca880', '#c28962', '#9b6542'],
      olive: ['#e7d1ae', '#cfb48e', '#a98d68']
    };
    const HAIR_COLOR_PALETTES = {
      ink: isFem ? ['#322b44', '#1d192b', '#12101c'] : ['#283042', '#171c29', '#0e121c'],
      chestnut: ['#7a4d36', '#4c2c1e', '#2d1810'],
      silver: hints.saltAndPepper ? ['#8d9aae', '#4a5568', '#252d3a'] : ['#cbd5e1', '#8896ab', '#4b5568'],
      auburn: ['#8c3743', '#591e28', '#331017'],
      blonde: ['#e0bc78', '#b08a46', '#735624'],
      navy: ['#2c436b', '#172644', '#0c1528']
    };
    const EYE_COLOR_MAP = {
      obsidian: '#2b3448',
      amber: '#d97706',
      ocean: '#0ea5e9',
      emerald: '#10b981',
      violet: '#8b5cf6'
    };
    const dimFactor = (!silhouette && dimmed) ? 0.64 : 1.0;
    const rawSkin = silhouette
      ? ['#0e1422', '#090e19', '#060a12']
      : (SKIN_TONE_PALETTES[char.skinTone] || SKIN_TONE_PALETTES['warm-ivory']);
    const [skinLight, skinMid, skinShadow] = dimFactor < 1 ? rawSkin.map(c => shadeHex(c, dimFactor)) : rawSkin;
    const rawHair = silhouette
      ? ['#0b101d', '#070b14', '#04070e']
      : (/^#[0-9a-f]{6}$/i.test(String(char.hairColor || ''))
          ? [char.hairColor, shadeHex(char.hairColor, 0.65), shadeHex(char.hairColor, 0.42)]
          : (HAIR_COLOR_PALETTES[char.hairColor] || HAIR_COLOR_PALETTES.ink));
    const [hairLight, hairMid, hairDark] = dimFactor < 1 ? rawHair.map(c => shadeHex(c, 0.72)) : rawHair;

    const OUTFIT_TONE_PALETTES = {
      ivory: ['#eef3f9', '#cfd9e6'],
      white: ['#f6f8fc', '#d7e0ec'],
      sky: ['#cfe3f7', '#9bb9da'],
      charcoal: ['#384152', '#1f2633'],
      navy: ['#23324d', '#131c2e'],
      camel: ['#9a7b5c', '#695039'],
      burgundy: ['#6b273c', '#3c1320'],
      slate: ['#3b4558', '#222938'],
      black: ['#222732', '#11141c'],
      emerald: ['#1f4b44', '#102b27']
    };
    const outfitPalettes = {
      hoodie: ['#25324a', '#161f31'],
      suit: ['#232c3f', '#131926'],
      shirt: isFem ? ['#e7eff9', '#c4d3e6'] : ['#324768', '#1e2c45'],
      lab: ['#eef4fc', '#cbd6e8'],
      casual: ['#343c52', '#1f2536'],
      trench: ['#85684d', '#543f2d'],
      blazer: ['#2d364a', '#191f2d'],
      dress: ['#4a2540', '#271222'],
      turtleneck: ['#232936', '#121620']
    };
    const baseBody = silhouette
      ? ['#0b101c', '#050811']
      : (hints.outfitTone && /^#[0-9a-f]{6}$/i.test(hints.outfitTone)
          ? [hints.outfitTone, shadeHex(hints.outfitTone, 0.62)]
          : (OUTFIT_TONE_PALETTES[hints.outfitTone] || outfitPalettes[char.outfit] || ['#2a364d', '#161f30']));
    const [bodyTop, bodyBot] = dimFactor < 1 ? baseBody.map(c => shadeHex(c, 0.68)) : baseBody;
    const isLightOutfit = !silhouette && (hints.outfitTone === 'ivory' || hints.outfitTone === 'white' || hints.outfitTone === 'sky' || char.outfit === 'lab' || (char.outfit === 'shirt' && isFem && !hints.outfitTone));

    // Anatomical gender/age proportions
    const shoulderX = (isFem ? 66 : 86) * scale;
    const waistX = (isFem ? 54 : 74) * scale;
    const shoulderY = (isFem ? 52 : 50) * scale;
    const neckHalfW = (isFem ? 11.5 : 15.5) * scale;
    const jawWidth = (char.faceShape === 'sharp' ? (isFem ? 14 : 17) : (char.faceShape === 'round' ? (isFem ? 21 : 24) : (isFem ? 17 : 20))) * scale;
    const cheekWidth = (char.faceShape === 'sharp' ? (isFem ? 36 : 40) : (char.faceShape === 'round' ? (isFem ? 43 : 46) : (isFem ? 39 : 42))) * scale;
    const chinY = (isFem ? 13.5 : 15.5) * scale;
    const ageEyeMult = (char.ageGroup === 'young' ? 1.07 : (char.ageGroup === 'mature' ? 0.90 : 1.0));
    const rimCol = !silhouette ? hexToRgba(accent, speaking ? (isCyber ? 0.85 : 0.56) : 0.24) : null;
    const cuffCol = isLightOutfit ? '#f8fafc' : (char.outfit === 'suit' || char.outfit === 'blazer' ? '#e8eef7' : shadeHex(bodyTop, 0.86));
    const armOpts = { bodyTop, bodyBot, cuffCol, rimCol, isWebtoon, silhouette, scale };
    const handOpts = { skinLight, skinMid, skinShadow, scale };

    // Soft grounded floor contact shadow & cinematic backlight halo
    if (!silhouette) {
      const floorSh = ctx.createRadialGradient(0, 182 * scale, 10 * scale, 0, 182 * scale, 114 * scale);
      floorSh.addColorStop(0, 'rgba(2,5,12,0.50)');
      floorSh.addColorStop(1, 'rgba(2,5,12,0)');
      ctx.fillStyle = floorSh;
      ctx.beginPath();
      ctx.ellipse(0, 182 * scale, 110 * scale, 20 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      const halo = ctx.createRadialGradient(-facing * 14 * scale, -34 * scale, 16 * scale, 0, -18 * scale, 166 * scale);
      halo.addColorStop(0, hexToRgba(accent, speaking ? 0.26 : 0.11));
      halo.addColorStop(0.58, hexToRgba(accent, speaking ? 0.06 : 0.02));
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, -18 * scale, 166 * scale, 0, Math.PI * 2);
      ctx.fill();
    }

    // 1. BACK HAIR LAYER (behind shoulders & neck with natural volume & sway)
    const hairSway = Math.sin(t * 2.1 + cx * 0.01) * 2.5 * scale;
    const backHairGrad = ctx.createLinearGradient(-44 * scale, -118 * scale, 44 * scale, 105 * scale);
    backHairGrad.addColorStop(0, hairMid);
    backHairGrad.addColorStop(0.65, hairDark);
    backHairGrad.addColorStop(1, shadeHex(hairDark, 0.82));
    ctx.fillStyle = backHairGrad;
    if (effectiveHairStyle === 'long' || effectiveHairStyle === 'bangs') {
      ctx.beginPath();
      ctx.moveTo(-54 * scale, -96 * scale);
      ctx.bezierCurveTo(-68 * scale, -26 * scale, -66 * scale + hairSway, 46 * scale, -56 * scale + hairSway, 112 * scale);
      ctx.quadraticCurveTo(-24 * scale, 122 * scale, 0, 116 * scale);
      ctx.quadraticCurveTo(24 * scale, 122 * scale, 56 * scale + hairSway, 112 * scale);
      ctx.bezierCurveTo(66 * scale + hairSway, 46 * scale, 68 * scale, -26 * scale, 54 * scale, -96 * scale);
      ctx.closePath();
      ctx.fill();
    } else if (effectiveHairStyle === 'wavy') {
      ctx.beginPath();
      ctx.moveTo(-54 * scale, -96 * scale);
      ctx.bezierCurveTo(-72 * scale, -44 * scale, -56 * scale, -4 * scale, -68 * scale + hairSway, 42 * scale);
      ctx.bezierCurveTo(-74 * scale + hairSway, 74 * scale, -54 * scale + hairSway, 102 * scale, -48 * scale + hairSway, 122 * scale);
      ctx.quadraticCurveTo(0, 130 * scale, 48 * scale + hairSway, 122 * scale);
      ctx.bezierCurveTo(54 * scale + hairSway, 102 * scale, 74 * scale + hairSway, 74 * scale, 68 * scale + hairSway, 42 * scale);
      ctx.bezierCurveTo(56 * scale, -4 * scale, 72 * scale, -44 * scale, 54 * scale, -96 * scale);
      ctx.closePath();
      ctx.fill();
    } else if (effectiveHairStyle === 'bob') {
      ctx.beginPath();
      ctx.moveTo(-54 * scale, -96 * scale);
      ctx.bezierCurveTo(-68 * scale, -40 * scale, -64 * scale, 8 * scale, -44 * scale + hairSway * 0.4, 28 * scale);
      ctx.quadraticCurveTo(0, 34 * scale, 44 * scale + hairSway * 0.4, 28 * scale);
      ctx.bezierCurveTo(64 * scale, 8 * scale, 68 * scale, -40 * scale, 54 * scale, -96 * scale);
      ctx.closePath();
      ctx.fill();
    } else if (effectiveHairStyle === 'ponytail') {
      // High natural cascading ponytail on back side of head
      const px = -facing;
      ctx.beginPath();
      ctx.moveTo(px * 34 * scale, -84 * scale);
      ctx.bezierCurveTo(px * 76 * scale + hairSway, -82 * scale, px * 86 * scale + hairSway * 1.2, -26 * scale, px * 62 * scale + hairSway * 1.5, 44 * scale);
      ctx.quadraticCurveTo(px * 48 * scale + hairSway, 16 * scale, px * 50 * scale, -24 * scale);
      ctx.quadraticCurveTo(px * 44 * scale, -54 * scale, px * 28 * scale, -62 * scale);
      ctx.closePath();
      ctx.fill();
      if (!silhouette) {
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.ellipse(px * 41 * scale, -74 * scale, 6.5 * scale, 9.5 * scale, px * -0.25, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (effectiveHairStyle === 'bun') {
      // Elegant high sculpted chignon/bun behind crown
      ctx.beginPath();
      ctx.ellipse(-facing * 16 * scale, -116 * scale, 22 * scale, 18 * scale, -facing * 0.2, 0, Math.PI * 2);
      ctx.fill();
      if (!silhouette) {
        ctx.strokeStyle = hexToRgba(accent, 0.85);
        ctx.lineWidth = 3.0 * scale;
        ctx.beginPath();
        ctx.arc(-facing * 16 * scale, -110 * scale, 15 * scale, Math.PI * 0.12, Math.PI * 0.88);
        ctx.stroke();
      }
    } else if (effectiveHairStyle === 'textured') {
      // Subtle nape hair tips peeking behind neck
      ctx.beginPath();
      ctx.moveTo(-42 * scale, -32 * scale);
      ctx.quadraticCurveTo(-48 * scale, 4 * scale, -30 * scale, 20 * scale);
      ctx.lineTo(30 * scale, 20 * scale);
      ctx.quadraticCurveTo(48 * scale, 4 * scale, 42 * scale, -32 * scale);
      ctx.closePath();
      ctx.fill();
    }

    // 2. BACK / RELAXED ARMS (drawn behind torso where appropriate)
    const backSide = -facing;
    const isTwoArmAction = ['slam-desk', 'arms-crossed', 'typing', 'shocked-recoil', 'walk'].includes(action);
    if (!isTwoArmAction) {
      // Natural resting non-active arm
      drawArticulatedArm(
        backSide * (shoulderX - 6 * scale), shoulderY + 6 * scale,
        backSide * (shoulderX + 4 * scale), 118 * scale,
        backSide * (shoulderX - 2 * scale), 182 * scale,
        (isFem ? 12.5 : 15.5) * scale, (isFem ? 10.5 : 13.0) * scale,
        armOpts
      );
    }
    if (action === 'idle' || action === 'look-away') {
      // Natural resting active-side arm
      drawArticulatedArm(
        facing * (shoulderX - 6 * scale), shoulderY + 6 * scale,
        facing * (shoulderX + 5 * scale), 118 * scale,
        facing * (shoulderX - 1 * scale), 182 * scale,
        (isFem ? 12.5 : 15.5) * scale, (isFem ? 10.5 : 13.0) * scale,
        armOpts
      );
    }

    // 3. TAILORED ANATOMICAL TORSO & SHOULDERS (gender- & outfit-differentiated!)
    const torsoGrad = ctx.createLinearGradient(-facing * shoulderX, 32 * scale, facing * shoulderX, 186 * scale);
    torsoGrad.addColorStop(0, bodyTop);
    torsoGrad.addColorStop(0.65, bodyBot);
    torsoGrad.addColorStop(1, shadeHex(bodyBot, 0.80));
    ctx.fillStyle = torsoGrad;
    ctx.beginPath();
    ctx.moveTo(-waistX, 186 * scale);
    ctx.bezierCurveTo(-waistX - 4 * scale, 134 * scale, -shoulderX - 2 * scale, 82 * scale, -shoulderX, shoulderY);
    ctx.quadraticCurveTo(-shoulderX * 0.62, 36 * scale, -neckHalfW - 8 * scale, 32 * scale);
    ctx.lineTo(neckHalfW + 8 * scale, 32 * scale);
    ctx.quadraticCurveTo(shoulderX * 0.62, 36 * scale, shoulderX, shoulderY);
    ctx.bezierCurveTo(shoulderX + 2 * scale, 82 * scale, waistX + 4 * scale, 134 * scale, waistX, 186 * scale);
    ctx.closePath();
    ctx.fill();

    // Directional garment shadow on far side of torso
    ctx.fillStyle = isLightOutfit ? 'rgba(30,45,75,0.12)' : 'rgba(0,0,0,0.22)';
    ctx.beginPath();
    ctx.moveTo(facing * (neckHalfW + 6 * scale), 33 * scale);
    ctx.quadraticCurveTo(facing * shoulderX * 0.64, 38 * scale, facing * shoulderX, shoulderY);
    ctx.bezierCurveTo(facing * (shoulderX + 2 * scale), 82 * scale, facing * (waistX + 4 * scale), 134 * scale, facing * waistX, 186 * scale);
    ctx.lineTo(facing * (waistX * 0.42), 186 * scale);
    ctx.quadraticCurveTo(facing * (waistX * 0.56), 104 * scale, facing * (neckHalfW + 6 * scale), 33 * scale);
    ctx.closePath();
    ctx.fill();

    // Subtle tailored silhouette linework & cinema rim highlight on lit shoulder
    if (!silhouette) {
      if (isWebtoon || isLightOutfit) {
        ctx.strokeStyle = isWebtoon ? 'rgba(14,18,30,0.78)' : 'rgba(20,30,48,0.28)';
        ctx.lineWidth = (isWebtoon ? 2.2 : 1.4) * scale;
        ctx.stroke();
      }
      ctx.strokeStyle = hexToRgba(accent, speaking ? (isCyber ? 0.92 : 0.62) : 0.28);
      ctx.lineWidth = (isCyber ? 3.2 : 2.2) * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-facing * (waistX + 1 * scale), 166 * scale);
      ctx.bezierCurveTo(-facing * (shoulderX + 1 * scale), 92 * scale, -facing * shoulderX, 56 * scale, -facing * (neckHalfW + 9 * scale), 34 * scale);
      ctx.stroke();
      if (isCyber) {
        ctx.strokeStyle = hexToRgba(THEME.secondary, speaking ? 0.72 : 0.28);
        ctx.lineWidth = 2.4 * scale;
        ctx.beginPath();
        ctx.moveTo(facing * (waistX + 1 * scale), 166 * scale);
        ctx.bezierCurveTo(facing * (shoulderX + 1 * scale), 92 * scale, facing * shoulderX, 56 * scale, facing * (neckHalfW + 9 * scale), 34 * scale);
        ctx.stroke();
      }
    }

    // 4. NECK, COLLARBONES & ANATOMICAL UNDER-JAW SHADOW
    const neckGrad = ctx.createLinearGradient(-neckHalfW, 10 * scale, neckHalfW, 44 * scale);
    neckGrad.addColorStop(0, skinMid);
    neckGrad.addColorStop(0.55, skinLight);
    neckGrad.addColorStop(1, skinShadow);
    ctx.fillStyle = neckGrad;
    ctx.beginPath();
    ctx.moveTo(-neckHalfW, 8 * scale);
    ctx.lineTo(neckHalfW, 8 * scale);
    ctx.quadraticCurveTo(neckHalfW + 2 * scale, 28 * scale, neckHalfW + 9 * scale, 40 * scale);
    ctx.quadraticCurveTo(0, 50 * scale, -neckHalfW - 9 * scale, 40 * scale);
    ctx.quadraticCurveTo(-neckHalfW - 2 * scale, 28 * scale, -neckHalfW, 8 * scale);
    ctx.closePath();
    ctx.fill();

    // Clean diagonal chin cast shadow on neck (no ugly double-chin semicircle!)
    ctx.fillStyle = hexToRgba(skinShadow, silhouette ? 0.5 : 0.72);
    ctx.beginPath();
    ctx.moveTo(-neckHalfW, 8 * scale);
    ctx.lineTo(neckHalfW, 8 * scale);
    ctx.lineTo(neckHalfW + 1 * scale, 20 * scale);
    ctx.quadraticCurveTo(turnX * 0.4, 24 * scale, -neckHalfW, 16 * scale);
    ctx.closePath();
    ctx.fill();

    // Delicate collarbone hint on open-neck outfits
    if (!silhouette && ['shirt', 'dress', 'casual', 'blazer'].includes(char.outfit)) {
      ctx.strokeStyle = hexToRgba(skinShadow, 0.45);
      ctx.lineWidth = 1.3 * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-4 * scale, 40 * scale); ctx.quadraticCurveTo(-14 * scale, 42 * scale, -24 * scale, 38 * scale);
      ctx.moveTo(4 * scale, 40 * scale); ctx.quadraticCurveTo(14 * scale, 42 * scale, 24 * scale, 38 * scale);
      ctx.stroke();
    }

    // 5. DETAILED TAILORED OUTFIT COLLARS, LAPELS & ACCESSORIES
    if (!silhouette) {
      if (char.outfit === 'suit' || char.outfit === 'blazer') {
        // Crisp inner dress shirt V-opening
        ctx.fillStyle = '#f4f7fb';
        ctx.beginPath();
        ctx.moveTo(-18 * scale, 32 * scale); ctx.lineTo(0, 96 * scale); ctx.lineTo(18 * scale, 32 * scale);
        ctx.closePath(); ctx.fill();
        // Inner shirt collar wings
        ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 1.4 * scale;
        ctx.beginPath();
        ctx.moveTo(-17 * scale, 34 * scale); ctx.lineTo(-4 * scale, 54 * scale); ctx.lineTo(0, 46 * scale);
        ctx.lineTo(4 * scale, 54 * scale); ctx.lineTo(17 * scale, 34 * scale);
        ctx.stroke();
        // Tailored notched jacket lapels
        const lapelCol = shadeHex(bodyTop, 1.18);
        ctx.fillStyle = lapelCol;
        ctx.beginPath();
        ctx.moveTo(-22 * scale, 32 * scale); ctx.lineTo(-37 * scale, 68 * scale); ctx.lineTo(-27 * scale, 72 * scale);
        ctx.lineTo(-34 * scale, 82 * scale); ctx.lineTo(-2 * scale, 108 * scale); ctx.lineTo(-14 * scale, 44 * scale);
        ctx.closePath(); ctx.fill();
        ctx.beginPath();
        ctx.moveTo(22 * scale, 32 * scale); ctx.lineTo(37 * scale, 68 * scale); ctx.lineTo(27 * scale, 72 * scale);
        ctx.lineTo(34 * scale, 82 * scale); ctx.lineTo(2 * scale, 108 * scale); ctx.lineTo(14 * scale, 44 * scale);
        ctx.closePath(); ctx.fill();
        // Center jacket seam + button
        ctx.strokeStyle = 'rgba(0,0,0,0.28)'; ctx.lineWidth = 1.4 * scale;
        ctx.beginPath(); ctx.moveTo(0, 106 * scale); ctx.lineTo(0, 184 * scale); ctx.stroke();
        ctx.fillStyle = '#0f172a';
        ctx.beginPath(); ctx.arc(4 * scale, 126 * scale, 3.4 * scale, 0, Math.PI * 2); ctx.fill();
        if (char.outfit === 'suit') {
          ctx.fillStyle = accent;
          ctx.beginPath();
          ctx.moveTo(-5 * scale, 45 * scale); ctx.lineTo(5 * scale, 45 * scale);
          ctx.lineTo(7.5 * scale, 102 * scale); ctx.lineTo(0, 112 * scale); ctx.lineTo(-7.5 * scale, 102 * scale);
          ctx.closePath(); ctx.fill();
        }
      } else if (char.outfit === 'trench') {
        ctx.fillStyle = '#1a1c24';
        ctx.beginPath();
        ctx.moveTo(-18 * scale, 32 * scale); ctx.lineTo(0, 98 * scale); ctx.lineTo(18 * scale, 32 * scale);
        ctx.closePath(); ctx.fill();
        const stormLapel = shadeHex(bodyTop, 1.15);
        ctx.fillStyle = stormLapel;
        ctx.beginPath();
        ctx.moveTo(-24 * scale, 32 * scale); ctx.lineTo(-46 * scale, 76 * scale); ctx.lineTo(-8 * scale, 112 * scale); ctx.lineTo(-14 * scale, 44 * scale);
        ctx.closePath(); ctx.fill();
        ctx.beginPath();
        ctx.moveTo(24 * scale, 32 * scale); ctx.lineTo(46 * scale, 76 * scale); ctx.lineTo(8 * scale, 112 * scale); ctx.lineTo(14 * scale, 44 * scale);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#3b2b1e';
        [-16, 16].forEach(bx => {
          [116, 146].forEach(by => {
            ctx.beginPath(); ctx.arc(bx * scale, by * scale, 3.8 * scale, 0, Math.PI * 2); ctx.fill();
          });
        });
      } else if (char.outfit === 'dress') {
        ctx.fillStyle = skinMid;
        ctx.beginPath();
        ctx.moveTo(-26 * scale, 34 * scale); ctx.quadraticCurveTo(0, 76 * scale, 26 * scale, 34 * scale);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = hexToRgba(accent, 0.72); ctx.lineWidth = 1.6 * scale;
        ctx.beginPath(); ctx.moveTo(-24 * scale, 36 * scale); ctx.quadraticCurveTo(0, 74 * scale, 24 * scale, 36 * scale); ctx.stroke();
      } else if (char.outfit === 'turtleneck') {
        ctx.fillStyle = shadeHex(bodyTop, 1.12);
        roundRectPath(ctx, -(neckHalfW + 4 * scale), 18 * scale, (neckHalfW + 4 * scale) * 2, 24 * scale, 7 * scale); ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.09)'; ctx.lineWidth = 1.3 * scale;
        ctx.beginPath(); ctx.moveTo(-neckHalfW, 27 * scale); ctx.lineTo(neckHalfW, 27 * scale); ctx.stroke();
      } else if (char.outfit === 'hoodie') {
        // Structured layered hood collar + natural drawstrings with metal aglets
        ctx.fillStyle = shadeHex(bodyBot, 0.92);
        ctx.beginPath();
        ctx.moveTo(-36 * scale, 38 * scale);
        ctx.quadraticCurveTo(0, 62 * scale, 36 * scale, 38 * scale);
        ctx.quadraticCurveTo(28 * scale, 24 * scale, 0, 28 * scale);
        ctx.quadraticCurveTo(-28 * scale, 24 * scale, -36 * scale, 38 * scale);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.10)'; ctx.lineWidth = 1.4 * scale; ctx.stroke();
        ctx.strokeStyle = hexToRgba(accent, 0.72);
        ctx.lineWidth = 2.0 * scale; ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-11 * scale, 50 * scale); ctx.quadraticCurveTo(-13 * scale, 74 * scale, -12 * scale, 96 * scale);
        ctx.moveTo(11 * scale, 50 * scale); ctx.quadraticCurveTo(13 * scale, 74 * scale, 12 * scale, 96 * scale);
        ctx.stroke();
        ctx.fillStyle = '#cbd5e1';
        ctx.fillRect(-13.2 * scale, 95 * scale, 2.4 * scale, 5.5 * scale);
        ctx.fillRect(10.8 * scale, 95 * scale, 2.4 * scale, 5.5 * scale);
      } else if (char.outfit === 'shirt') {
        // Crisp tailored collared blouse / button-down shirt
        ctx.fillStyle = skinMid;
        ctx.beginPath();
        ctx.moveTo(-14 * scale, 34 * scale); ctx.lineTo(0, 60 * scale); ctx.lineTo(14 * scale, 34 * scale);
        ctx.closePath(); ctx.fill();
        const collarFill = isLightOutfit ? '#ffffff' : '#dce7f7';
        ctx.fillStyle = collarFill;
        ctx.beginPath();
        ctx.moveTo(-22 * scale, 33 * scale); ctx.lineTo(-14 * scale, 56 * scale); ctx.lineTo(-1 * scale, 48 * scale); ctx.lineTo(-12 * scale, 33 * scale);
        ctx.closePath(); ctx.fill();
        ctx.beginPath();
        ctx.moveTo(22 * scale, 33 * scale); ctx.lineTo(14 * scale, 56 * scale); ctx.lineTo(1 * scale, 48 * scale); ctx.lineTo(12 * scale, 33 * scale);
        ctx.closePath(); ctx.fill();
        // Button placket + subtle buttons
        ctx.strokeStyle = isLightOutfit ? 'rgba(51,65,85,0.22)' : 'rgba(255,255,255,0.16)';
        ctx.lineWidth = 1.2 * scale;
        ctx.beginPath(); ctx.moveTo(0, 54 * scale); ctx.lineTo(0, 182 * scale); ctx.stroke();
        ctx.fillStyle = isLightOutfit ? '#94a3b8' : '#cbd5e1';
        [76, 108, 140].forEach(by => {
          ctx.beginPath(); ctx.arc(0, by * scale, 2.1 * scale, 0, Math.PI * 2); ctx.fill();
        });
      } else if (char.outfit === 'lab') {
        ctx.fillStyle = '#1e293b';
        ctx.beginPath();
        ctx.moveTo(-16 * scale, 34 * scale); ctx.lineTo(0, 86 * scale); ctx.lineTo(16 * scale, 34 * scale);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1.6 * scale;
        ctx.beginPath();
        ctx.moveTo(-22 * scale, 34 * scale); ctx.lineTo(-28 * scale, 88 * scale); ctx.lineTo(0, 102 * scale);
        ctx.moveTo(22 * scale, 34 * scale); ctx.lineTo(28 * scale, 88 * scale); ctx.lineTo(0, 102 * scale);
        ctx.stroke();
      } else {
        // Refined crew/V-neck casual top
        ctx.strokeStyle = hexToRgba(accent, 0.35); ctx.lineWidth = 2.0 * scale;
        ctx.beginPath();
        ctx.moveTo(-20 * scale, 34 * scale); ctx.quadraticCurveTo(0, 56 * scale, 20 * scale, 34 * scale);
        ctx.stroke();
      }

      // Signature character accessories on torso/neck
      if (char.accessory === 'scarf') {
        ctx.fillStyle = hexToRgba(accent, 0.88);
        roundRectPath(ctx, -28 * scale, 26 * scale, 56 * scale, 18 * scale, 9 * scale); ctx.fill();
        roundRectPath(ctx, facing * 6 * scale, 40 * scale, 15 * scale, 48 * scale, 6 * scale); ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = 1.4 * scale;
        ctx.beginPath(); ctx.moveTo(-22 * scale, 35 * scale); ctx.lineTo(22 * scale, 35 * scale); ctx.stroke();
      } else if (char.accessory === 'necklace') {
        ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 1.4 * scale;
        ctx.beginPath(); ctx.moveTo(-14 * scale, 36 * scale); ctx.quadraticCurveTo(0, 56 * scale, 14 * scale, 36 * scale); ctx.stroke();
        ctx.fillStyle = '#fde68a';
        ctx.beginPath(); ctx.arc(0, 50 * scale, 3.2 * scale, 0, Math.PI * 2); ctx.fill();
      } else if (char.accessory === 'badge') {
        const bx = -facing * (isFem ? 28 : 34) * scale;
        ctx.fillStyle = '#f8fafc';
        roundRectPath(ctx, bx - 9 * scale, 78 * scale, 18 * scale, 24 * scale, 3.5 * scale); ctx.fill();
        ctx.strokeStyle = 'rgba(15,23,42,0.28)'; ctx.lineWidth = 1.0 * scale; ctx.stroke();
        ctx.fillStyle = accent;
        ctx.fillRect(bx - 9 * scale, 78 * scale, 18 * scale, 5 * scale);
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(bx - 5 * scale, 88 * scale, 10 * scale, 2.2 * scale);
        ctx.fillRect(bx - 5 * scale, 93 * scale, 7 * scale, 2.2 * scale);
      }
    }

    // 6. SCULPTED 3/4-PERSPECTIVE HEAD, JAWLINE & EARS
    // Ears (shaded smoothly with inner antihelix)
    const nearEarSide = -facing;
    const earGrad = ctx.createLinearGradient(nearEarSide * 40 * scale, -48 * scale, nearEarSide * 52 * scale, -28 * scale);
    earGrad.addColorStop(0, skinMid);
    earGrad.addColorStop(1, skinShadow);
    ctx.fillStyle = earGrad;
    ctx.beginPath();
    ctx.ellipse(nearEarSide * 43 * scale, -39 * scale, 6.4 * scale, 11.2 * scale, nearEarSide * 0.14, 0, Math.PI * 2);
    ctx.fill();
    if (!silhouette) {
      ctx.strokeStyle = hexToRgba(skinShadow, 0.65); ctx.lineWidth = 1.2 * scale;
      ctx.beginPath();
      ctx.arc(nearEarSide * 43.5 * scale, -39 * scale, 4.2 * scale, nearEarSide > 0 ? -Math.PI * 0.4 : Math.PI * 0.6, nearEarSide > 0 ? Math.PI * 0.5 : Math.PI * 1.4);
      ctx.stroke();
    }
    ctx.fillStyle = skinShadow;
    ctx.beginPath();
    ctx.ellipse(-nearEarSide * 41 * scale, -39 * scale, 3.6 * scale, 8.6 * scale, -nearEarSide * 0.1, 0, Math.PI * 2);
    ctx.fill();

    // Ear accessories (delicate earrings / sleek headset)
    if (!silhouette && char.accessory === 'earrings') {
      ctx.fillStyle = '#fde68a';
      ctx.beginPath();
      ctx.arc(nearEarSide * 44 * scale, -28 * scale, 2.8 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 1.4 * scale;
      ctx.beginPath(); ctx.moveTo(nearEarSide * 44 * scale, -25.5 * scale); ctx.lineTo(nearEarSide * 44 * scale, -19.5 * scale); ctx.stroke();
    } else if (!silhouette && char.accessory === 'headset') {
      ctx.fillStyle = '#1e293b';
      roundRectPath(ctx, nearEarSide * 39 * scale - 5 * scale, -47 * scale, 10 * scale, 16 * scale, 4 * scale); ctx.fill();
      ctx.strokeStyle = accent; ctx.lineWidth = 1.8 * scale;
      ctx.beginPath();
      ctx.moveTo(nearEarSide * 40 * scale, -33 * scale);
      ctx.quadraticCurveTo(nearEarSide * 26 * scale, -14 * scale, turnX + facing * 12 * scale, -11 * scale);
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.beginPath(); ctx.arc(turnX + facing * 12 * scale, -11 * scale, 2.6 * scale, 0, Math.PI * 2); ctx.fill();
    }

    // 3/4-perspective sculpted cranium, cheek & jawline
    const headGrad = ctx.createRadialGradient(-facing * 16 * scale, -64 * scale, 8 * scale, facing * 4 * scale, -40 * scale, 68 * scale);
    headGrad.addColorStop(0, skinLight);
    headGrad.addColorStop(0.68, skinMid);
    headGrad.addColorStop(1, skinShadow);
    ctx.fillStyle = headGrad;
    ctx.beginPath();
    ctx.moveTo(turnX * 0.18, -104 * scale);
    ctx.bezierCurveTo(42 * scale + turnX * 0.12, -104 * scale, 47 * scale, -70 * scale, 43 * scale, -34 * scale);
    ctx.bezierCurveTo(cheekWidth, -8 * scale, jawWidth + turnX * 0.30, chinY - 2 * scale, turnX * 0.32, chinY);
    ctx.bezierCurveTo(-jawWidth + turnX * 0.30, chinY - 2 * scale, -cheekWidth, -8 * scale, -43 * scale, -34 * scale);
    ctx.bezierCurveTo(-47 * scale, -70 * scale, -42 * scale + turnX * 0.12, -104 * scale, turnX * 0.18, -104 * scale);
    ctx.closePath();
    ctx.fill();
    if (!silhouette) {
      ctx.strokeStyle = isWebtoon ? 'rgba(20,18,28,0.74)' : hexToRgba(skinShadow, 0.42);
      ctx.lineWidth = (isWebtoon ? 2.0 : 1.1) * scale;
      ctx.stroke();
    }

    if (!silhouette) {
      // Subtle jaw rim light on key-light cheek
      ctx.strokeStyle = hexToRgba(accent, speaking ? 0.34 : 0.15);
      ctx.lineWidth = 1.6 * scale;
      ctx.beginPath();
      ctx.moveTo(-facing * 41 * scale, -36 * scale);
      ctx.quadraticCurveTo(-facing * cheekWidth * 0.92, -6 * scale, -facing * jawWidth * 0.85, chinY - 3 * scale);
      ctx.stroke();

      // Gender-aware cheek shading: ultra-soft radial warmth on female/young ONLY (zero pink stickers on adult men!)
      if (isFem || char.ageGroup === 'young' || emotion === 'anxious') {
        const blushCol = emotion === 'anxious' ? 'rgba(235,96,120,' : 'rgba(244,132,148,';
        const blushAlpha = isFem ? (emotion === 'anxious' ? 0.16 : 0.11) : 0.08;
        [-22, 22].forEach((bx) => {
          const cxB = bx * scale + turnX * 0.65;
          const cyB = -24 * scale;
          const bg = ctx.createRadialGradient(cxB, cyB, 1 * scale, cxB, cyB, 13 * scale);
          bg.addColorStop(0, blushCol + blushAlpha + ')');
          bg.addColorStop(1, blushCol + '0)');
          ctx.fillStyle = bg;
          ctx.beginPath(); ctx.arc(cxB, cyB, 13 * scale, 0, Math.PI * 2); ctx.fill();
        });
      }
      if (char.ageGroup === 'mature') {
        // Subtle cheekbone & nasolabial maturity contour
        ctx.strokeStyle = hexToRgba(skinShadow, 0.44);
        ctx.lineWidth = 1.25 * scale;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-facing * 24 * scale + turnX * 0.6, -24 * scale);
        ctx.quadraticCurveTo(-facing * 18 * scale + turnX * 0.6, -15 * scale, -facing * 14 * scale + turnX * 0.65, -8 * scale);
        ctx.stroke();
      }
      if (!isFem && hints.stubble) {
        ctx.fillStyle = hexToRgba(hairDark, 0.14);
        ctx.beginPath();
        ctx.ellipse(turnX * 0.45, 5 * scale, 16 * scale, 7.5 * scale, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // 7. LUMINOUS ALMOND MULTI-LAYER CINEMA EYES (clipped iris + upper-lid cast shadow!)
      const blinkCycle = (t + (char.id.charCodeAt(0) % 5) * 0.7) % 3.8;
      const blinking = blinkCycle > 3.66;
      const eyeY = -46.5 * scale;
      const eyeShiftX = turnX * 0.95;
      const styleEyeScale = (isAnime ? 1.12 : (isWebtoon ? 1.04 : 0.90)) * ageEyeMult;
      const baseOpenH = (emotion === 'shocked' ? 8.8 : emotion === 'smirk' || emotion === 'determined' ? 5.6 : (isFem ? 7.2 : 6.4)) * styleEyeScale * scale;
      const irisCoreCol = EYE_COLOR_MAP[char.eyeColor] || (isReal ? '#384660' : (isFem ? '#4a3d6b' : '#2f3d59'));
      const irisGlowCol = EYE_COLOR_MAP[char.eyeColor] || (isAnime || isWebtoon ? accent : '#64748b');

      [-18.2, 18.2].forEach((exBase) => {
        const side = Math.sign(exBase);
        const isFarEye = side === Math.sign(turnX || facing);
        const ew = (isFarEye ? 9.6 : 11.2) * scale;
        const eh = baseOpenH;
        const ex = exBase * (isFarEye ? 0.90 : 1.0) * scale + eyeShiftX;

        if (blinking || emotion === 'relieved') {
          ctx.strokeStyle = '#1b1d2c';
          ctx.lineWidth = (isFem ? 2.6 : 2.2) * scale;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(ex - ew * 0.85, eyeY + 1.5 * scale);
          ctx.quadraticCurveTo(ex, eyeY - (emotion === 'relieved' ? 4.2 : -2.2) * scale, ex + ew * 0.85, eyeY + 1.5 * scale);
          ctx.stroke();
        } else {
          // Almond eye path helper
          const traceAlmondEye = () => {
            const innerX = ex - side * ew;
            const outerX = ex + side * ew;
            const topLift = (emotion === 'angry' || emotion === 'determined') ? 0.65 : 1.0;
            const outerLift = isFem ? -1.4 * scale : -0.4 * scale;
            ctx.beginPath();
            ctx.moveTo(innerX, eyeY + 1.2 * scale);
            ctx.bezierCurveTo(
              ex - side * ew * 0.45, eyeY - eh * 1.18 * topLift,
              ex + side * ew * 0.48, eyeY - eh * 1.12 * topLift + outerLift,
              outerX, eyeY + outerLift
            );
            ctx.bezierCurveTo(
              ex + side * ew * 0.55, eyeY + eh * 0.92,
              ex - side * ew * 0.48, eyeY + eh * 0.88,
              innerX, eyeY + 1.2 * scale
            );
            ctx.closePath();
          };

          // Soft top-shaded sclera (never staring bright-white bug eyes!)
          ctx.save();
          traceAlmondEye();
          ctx.clip();
          const scGrad = ctx.createLinearGradient(ex, eyeY - eh, ex, eyeY + eh);
          scGrad.addColorStop(0, dimmed ? '#94a3b8' : '#cbd5e1');
          scGrad.addColorStop(0.32, dimmed ? '#bcc6d6' : '#f4f7fb');
          scGrad.addColorStop(1, dimmed ? '#b8c3d4' : '#ffffff');
          ctx.fillStyle = scGrad;
          ctx.fillRect(ex - ew - 2 * scale, eyeY - eh - 2 * scale, ew * 2 + 4 * scale, eh * 2 + 4 * scale);

          // Gaze-tracked 4-layer jewel/cinema iris
          const gazeDir = action === 'look-away' ? -facing : facing;
          const gazeShift = (action === 'present' || action === 'pointing')
            ? gazeDir * 2.4 * scale
            : gazeDir * 1.5 * scale + Math.sin(t * 1.2 + cx * 0.01) * 0.5 * scale;
          const px = ex + gazeShift;
          const py = eyeY + 0.3 * scale;
          const irisR = (emotion === 'shocked' ? 4.4 : (isFem ? 6.1 : 5.5)) * styleEyeScale * scale;

          const irisGrad = ctx.createLinearGradient(px, py - irisR, px, py + irisR);
          irisGrad.addColorStop(0, '#0f1626');
          irisGrad.addColorStop(0.38, irisCoreCol);
          irisGrad.addColorStop(0.82, irisGlowCol);
          irisGrad.addColorStop(1, '#1a2338');
          ctx.fillStyle = irisGrad;
          ctx.beginPath(); ctx.arc(px, py, irisR, 0, Math.PI * 2); ctx.fill();

          // Dark limbal ring
          ctx.strokeStyle = 'rgba(10,14,26,0.78)';
          ctx.lineWidth = 1.2 * scale;
          ctx.stroke();

          // Lower iris luminous crescent
          ctx.fillStyle = hexToRgba(irisGlowCol, dimmed ? 0.25 : 0.48);
          ctx.beginPath();
          ctx.arc(px, py + irisR * 0.26, irisR * 0.54, 0.15 * Math.PI, 0.85 * Math.PI);
          ctx.fill();

          // Pupil
          ctx.fillStyle = '#080c16';
          ctx.beginPath(); ctx.arc(px, py, irisR * 0.42, 0, Math.PI * 2); ctx.fill();

          // Primary + secondary specular catchlights
          ctx.fillStyle = dimmed ? 'rgba(255,255,255,0.68)' : '#ffffff';
          ctx.beginPath();
          ctx.arc(px - 2.0 * scale, py - 2.2 * scale, (isAnime ? 2.1 : 1.7) * scale, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(px + 2.0 * scale, py + 1.8 * scale, 0.95 * scale, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();

          // Sculpted tapered upper eyelash arch + subtle outer wing
          const innerX = ex - side * ew;
          const outerX = ex + side * ew;
          const topLift = (emotion === 'angry' || emotion === 'determined') ? 0.65 : 1.0;
          const outerLift = isFem ? -1.4 * scale : -0.4 * scale;
          ctx.strokeStyle = '#141724';
          ctx.lineWidth = (isFem ? 2.9 : 2.3) * scale;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(innerX, eyeY + 1.0 * scale);
          ctx.bezierCurveTo(
            ex - side * ew * 0.45, eyeY - eh * 1.18 * topLift,
            ex + side * ew * 0.48, eyeY - eh * 1.12 * topLift + outerLift,
            outerX + side * (isFem ? 1.8 : 0.6) * scale, eyeY + outerLift - (isFem ? 0.6 : 0) * scale
          );
          ctx.stroke();

          // Subtle lower lash hint
          ctx.strokeStyle = 'rgba(24,28,44,0.34)';
          ctx.lineWidth = 1.0 * scale;
          ctx.beginPath();
          ctx.moveTo(ex - side * ew * 0.35, eyeY + eh * 0.85);
          ctx.quadraticCurveTo(ex + side * ew * 0.18, eyeY + eh * 0.88, outerX - side * 1.2 * scale, eyeY + outerLift + 2.2 * scale);
          ctx.stroke();

          // Delicate upper eyelid crease (双眼皮线)
          ctx.strokeStyle = hexToRgba(skinShadow, 0.62);
          ctx.lineWidth = 1.05 * scale;
          ctx.beginPath();
          ctx.moveTo(innerX + side * 2.5 * scale, eyeY - eh * 0.68 - 2.6 * scale);
          ctx.quadraticCurveTo(ex, eyeY - eh * 1.15 - 3.6 * scale, outerX - side * 1.0 * scale, eyeY - eh * 0.55 - 2.6 * scale);
          ctx.stroke();
        }
      });

      // 8. TAPERED SCULPTED EYEBROWS (filled arch, zero stick segments!)
      const browCol = hints.saltAndPepper ? '#475569' : hairDark;
      ctx.fillStyle = browCol;
      [-1, 1].forEach((side) => {
        const isFar = side === Math.sign(turnX || facing);
        const bx = side * (isFar ? 16.5 : 18.5) * scale + eyeShiftX;
        const bw = (isFar ? 10.5 : 12.2) * scale;
        const by = -62.5 * scale;
        let innerDy = 0, archDy = -2.4 * scale, outerDy = 0.6 * scale;
        if (emotion === 'angry' || emotion === 'determined') { innerDy = 4.2 * scale; archDy = -1.2 * scale; outerDy = -3.2 * scale; }
        else if (emotion === 'anxious') { innerDy = -4.2 * scale; archDy = -1.4 * scale; outerDy = 3.2 * scale; }
        else if (emotion === 'shocked') { innerDy = -5.5 * scale; archDy = -6.8 * scale; outerDy = -4.2 * scale; }
        else if (emotion === 'thinking' && side === 1) { innerDy = -3.8 * scale; archDy = -5.4 * scale; outerDy = -2.2 * scale; }
        else if (emotion === 'smirk' && side === 1) { innerDy = -1.5 * scale; archDy = -4.8 * scale; outerDy = -3.6 * scale; }
        const ix = bx - side * bw * 0.88;
        const ax = bx + side * bw * 0.25;
        const ox = bx + side * bw * 1.02;
        const thick = (isFem ? 2.4 : 3.4) * scale;
        ctx.beginPath();
        ctx.moveTo(ix, by + innerDy - thick * 0.52);
        ctx.quadraticCurveTo(ax, by + archDy - thick * 0.55, ox, by + outerDy);
        ctx.quadraticCurveTo(ax, by + archDy + thick * 0.45, ix, by + innerDy + thick * 0.55);
        ctx.closePath();
        ctx.fill();
      });

      // 9. SLEEK GLASSES (respects rimless / dark-rim appearance cues)
      if (char.glasses) {
        const frameCol = hints.rimlessGlasses ? '#d4af37' : (hints.darkRimGlasses ? '#1e293b' : '#cbd5e1');
        const frameW = hints.rimlessGlasses ? 1.4 * scale : (hints.darkRimGlasses ? 2.4 * scale : 1.8 * scale);
        ctx.fillStyle = 'rgba(210,238,255,0.09)';
        roundRectPath(ctx, -33 * scale + eyeShiftX, eyeY - 10 * scale, 27 * scale, 19 * scale, 5.5 * scale); ctx.fill();
        roundRectPath(ctx, 6 * scale + eyeShiftX, eyeY - 10 * scale, 27 * scale, 19 * scale, 5.5 * scale); ctx.fill();
        ctx.strokeStyle = frameCol;
        ctx.lineWidth = frameW;
        roundRectPath(ctx, -33 * scale + eyeShiftX, eyeY - 10 * scale, 27 * scale, 19 * scale, 5.5 * scale); ctx.stroke();
        roundRectPath(ctx, 6 * scale + eyeShiftX, eyeY - 10 * scale, 27 * scale, 19 * scale, 5.5 * scale); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-6 * scale + eyeShiftX, eyeY - 1.5 * scale); ctx.lineTo(6 * scale + eyeShiftX, eyeY - 1.5 * scale); ctx.stroke();
        // Subtle diagonal lens sheen
        ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = 1.6 * scale;
        ctx.beginPath();
        ctx.moveTo(-29 * scale + eyeShiftX, eyeY - 6 * scale); ctx.lineTo(-22 * scale + eyeShiftX, eyeY + 5 * scale);
        ctx.moveTo(10 * scale + eyeShiftX, eyeY - 6 * scale); ctx.lineTo(17 * scale + eyeShiftX, eyeY + 5 * scale);
        ctx.stroke();
      }

      // 10. REFINED 3D NOSE (bridge highlight + delicate under-tip shadow, no harsh < polyline!)
      const nx = eyeShiftX + facing * 0.8 * scale;
      ctx.strokeStyle = hexToRgba(skinLight, dimmed ? 0.25 : 0.55);
      ctx.lineWidth = 1.6 * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(nx - facing * 1.4 * scale, -40 * scale);
      ctx.lineTo(nx + facing * 0.8 * scale, -29 * scale);
      ctx.stroke();
      // Soft under-nose cast shadow wedge
      ctx.fillStyle = hexToRgba(skinShadow, 0.58);
      ctx.beginPath();
      ctx.moveTo(nx + facing * 1.6 * scale, -27.5 * scale);
      ctx.lineTo(nx - facing * 2.8 * scale, -25.2 * scale);
      ctx.lineTo(nx + facing * 0.4 * scale, -24.2 * scale);
      ctx.closePath();
      ctx.fill();

      // 11. SCULPTED NATURAL LIPS & CONVERSATIONAL VISEME LIP-SYNC (goodbye screaming :O oval!)
      const mouthY = -10.5 * scale;
      const mx = eyeShiftX;
      const lipTint = isFem ? '#c46b7c' : '#a6686e';
      const lipLine = isFem ? '#8e3d4f' : '#7a454d';

      if (speaking && mouthOpen > 0.08) {
        const isShouting = emotion === 'angry' || emotion === 'shocked';
        const syllableWave = 0.5 + 0.5 * Math.sin(t * 16.5 + mouthOpen * 5.0);
        const clampedAmp = clamp(mouthOpen, 0, 1);
        const maxOpenH = isShouting ? 8.6 : 6.4;
        const openH = (1.6 + clampedAmp * (maxOpenH * (0.68 + 0.32 * syllableWave))) * scale;
        const openW = (7.2 + clampedAmp * (4.4 - 1.6 * syllableWave)) * scale;

        const traceMouthOpening = () => {
          ctx.beginPath();
          ctx.moveTo(mx - openW, mouthY);
          ctx.bezierCurveTo(mx - openW * 0.48, mouthY - openH * 0.62, mx + openW * 0.48, mouthY - openH * 0.62, mx + openW, mouthY);
          ctx.bezierCurveTo(mx + openW * 0.62, mouthY + openH * 1.15, mx - openW * 0.62, mouthY + openH * 1.15, mx - openW, mouthY);
          ctx.closePath();
        };

        // Clipped mouth interior (natural dark palate + curved upper teeth + soft tongue)
        ctx.save();
        traceMouthOpening();
        ctx.clip();
        ctx.fillStyle = '#4c1c28';
        ctx.fillRect(mx - openW - 2 * scale, mouthY - openH - 2 * scale, openW * 2 + 4 * scale, openH * 2.6 + 4 * scale);
        // Subtle warm tongue gradient at bottom
        ctx.fillStyle = '#b45a6b';
        ctx.beginPath();
        ctx.ellipse(mx, mouthY + openH * 0.85, openW * 0.68, openH * 0.52, 0, 0, Math.PI * 2);
        ctx.fill();
        // Curved natural upper teeth edge
        if (openH > 2.6 * scale) {
          ctx.fillStyle = '#f4f6fa';
          ctx.beginPath();
          ctx.ellipse(mx, mouthY - openH * 0.34, openW * 0.72, openH * 0.38, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

        // Subtle sculpted upper lip contour
        ctx.strokeStyle = lipLine;
        ctx.lineWidth = (isFem ? 1.8 : 1.4) * scale;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(mx - openW, mouthY);
        ctx.bezierCurveTo(mx - openW * 0.45, mouthY - openH * 0.62, mx + openW * 0.45, mouthY - openH * 0.62, mx + openW, mouthY);
        ctx.stroke();

        // Delicate lower lip highlight & under-lip shadow
        ctx.strokeStyle = hexToRgba(lipTint, 0.65);
        ctx.lineWidth = 1.4 * scale;
        ctx.beginPath();
        ctx.moveTo(mx - openW * 0.65, mouthY + openH * 0.92);
        ctx.quadraticCurveTo(mx, mouthY + openH * 1.24, mx + openW * 0.65, mouthY + openH * 0.92);
        ctx.stroke();
      } else {
        // Resting / expressive sculpted lip line
        if (isFem) {
          // Soft upper-lip tint
          ctx.fillStyle = hexToRgba(lipTint, 0.36);
          ctx.beginPath();
          ctx.moveTo(mx - 8.5 * scale, mouthY + 0.5 * scale);
          ctx.quadraticCurveTo(mx - 3 * scale, mouthY - 2.6 * scale, mx, mouthY - 1.2 * scale);
          ctx.quadraticCurveTo(mx + 3 * scale, mouthY - 2.6 * scale, mx + 8.5 * scale, mouthY + 0.5 * scale);
          ctx.quadraticCurveTo(mx, mouthY + 2.8 * scale, mx - 8.5 * scale, mouthY + 0.5 * scale);
          ctx.fill();
        }
        ctx.strokeStyle = lipLine;
        ctx.lineWidth = (isFem ? 2.0 : 2.2) * scale;
        ctx.lineCap = 'round';
        ctx.beginPath();
        if (emotion === 'relieved' || emotion === 'proud' || emotion === 'smirk') {
          ctx.moveTo(mx - 9.5 * scale, mouthY - 0.5 * scale);
          ctx.quadraticCurveTo(mx, mouthY + 4.8 * scale, mx + 11 * scale, mouthY - 2.4 * scale);
        } else if (emotion === 'angry' || emotion === 'anxious') {
          ctx.moveTo(mx - 9.5 * scale, mouthY + 2.4 * scale);
          ctx.quadraticCurveTo(mx, mouthY - 2.4 * scale, mx + 9.5 * scale, mouthY + 2.4 * scale);
        } else if (emotion === 'shocked') {
          ctx.fillStyle = '#56202e';
          ctx.ellipse(mx, mouthY + 1.2 * scale, 5.2 * scale, 4.6 * scale, 0, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.moveTo(mx - 9 * scale, mouthY + 0.4 * scale);
          ctx.quadraticCurveTo(mx, mouthY + 1.8 * scale, mx + 9 * scale, mouthY + 0.2 * scale);
        }
        ctx.stroke();
        // Subtle lower-lip shadow dab
        ctx.strokeStyle = hexToRgba(skinShadow, 0.55);
        ctx.lineWidth = 1.5 * scale;
        ctx.beginPath();
        ctx.moveTo(mx - 4.5 * scale, mouthY + 5.2 * scale);
        ctx.quadraticCurveTo(mx, mouthY + 6.4 * scale, mx + 4.5 * scale, mouthY + 5.2 * scale);
        ctx.stroke();
      }

      // Expressive anime/drama emotion cue (sweat drop on anxious)
      if (emotion === 'anxious' && (isAnime || isWebtoon)) {
        ctx.fillStyle = 'rgba(125,211,252,0.85)';
        ctx.beginPath();
        ctx.moveTo(35 * scale, -72 * scale);
        ctx.quadraticCurveTo(40 * scale, -62 * scale, 35 * scale, -59 * scale);
        ctx.quadraticCurveTo(30 * scale, -62 * scale, 35 * scale, -72 * scale);
        ctx.fill();
      }
    }

    // 12. VOLUMINOUS LAYERED STRAND-SCULPTED FRONT HAIR & ANISOTROPIC SHEEN
    const frontHairGrad = ctx.createLinearGradient(-48 * scale, -124 * scale, 48 * scale, 20 * scale);
    frontHairGrad.addColorStop(0, hairLight);
    frontHairGrad.addColorStop(0.52, hairMid);
    frontHairGrad.addColorStop(1, hairDark);
    ctx.fillStyle = frontHairGrad;

    if (effectiveHairStyle === 'side-part') {
      // Executive 7:3 sculpted side-part with natural crown lift & swept forelock
      ctx.beginPath();
      ctx.moveTo(-48 * scale, -44 * scale);
      ctx.bezierCurveTo(-56 * scale, -88 * scale, -34 * scale, -120 * scale, 4 * scale, -120 * scale);
      ctx.bezierCurveTo(38 * scale, -120 * scale, 56 * scale, -88 * scale, 48 * scale, -44 * scale);
      ctx.quadraticCurveTo(44 * scale, -68 * scale, 34 * scale, -76 * scale);
      ctx.quadraticCurveTo(facing * 22 * scale, -60 * scale, facing * 6 * scale, -72 * scale);
      ctx.quadraticCurveTo(-facing * 12 * scale, -92 * scale, -facing * 32 * scale, -70 * scale);
      ctx.quadraticCurveTo(-42 * scale, -60 * scale, -48 * scale, -44 * scale);
      ctx.closePath();
      ctx.fill();
    } else if (effectiveHairStyle === 'bob') {
      // Layered chin-framing bob with airy crown & face-framing side locks
      ctx.beginPath();
      ctx.moveTo(-50 * scale, -54 * scale);
      ctx.bezierCurveTo(-56 * scale, -96 * scale, -34 * scale, -120 * scale, 0, -120 * scale);
      ctx.bezierCurveTo(34 * scale, -120 * scale, 56 * scale, -96 * scale, 50 * scale, -54 * scale);
      ctx.bezierCurveTo(56 * scale, -16 * scale, 50 * scale, 10 * scale, 39 * scale, 22 * scale);
      ctx.quadraticCurveTo(40 * scale, -16 * scale, 38 * scale, -54 * scale);
      ctx.quadraticCurveTo(22 * scale, -78 * scale, 12 * scale, -56 * scale);
      ctx.quadraticCurveTo(2 * scale, -82 * scale, -10 * scale, -58 * scale);
      ctx.quadraticCurveTo(-24 * scale, -82 * scale, -38 * scale, -54 * scale);
      ctx.quadraticCurveTo(-40 * scale, -16 * scale, -39 * scale, 22 * scale);
      ctx.bezierCurveTo(-50 * scale, 10 * scale, -56 * scale, -16 * scale, -50 * scale, -54 * scale);
      ctx.closePath();
      ctx.fill();
    } else if (effectiveHairStyle === 'long' || effectiveHairStyle === 'wavy') {
      // Softly parted crown + cascading shoulder-draped front tresses + wispy bangs
      const waveOff = effectiveHairStyle === 'wavy' ? 6 * scale : 0;
      ctx.beginPath();
      ctx.moveTo(-50 * scale, -56 * scale);
      ctx.bezierCurveTo(-56 * scale, -96 * scale, -34 * scale, -121 * scale, 0, -121 * scale);
      ctx.bezierCurveTo(34 * scale, -121 * scale, 56 * scale, -96 * scale, 50 * scale, -56 * scale);
      ctx.bezierCurveTo(58 * scale + waveOff, -4 * scale, 52 * scale - waveOff, 54 * scale, 48 * scale + hairSway * 0.5, 102 * scale);
      ctx.quadraticCurveTo(39 * scale, 46 * scale, 39 * scale, -52 * scale);
      ctx.quadraticCurveTo(24 * scale, -78 * scale, 10 * scale, -56 * scale);
      ctx.quadraticCurveTo(-2 * scale, -84 * scale, -16 * scale, -58 * scale);
      ctx.quadraticCurveTo(-28 * scale, -80 * scale, -39 * scale, -52 * scale);
      ctx.quadraticCurveTo(-39 * scale, 46 * scale, -48 * scale + hairSway * 0.5, 102 * scale);
      ctx.bezierCurveTo(-52 * scale + waveOff, 54 * scale, -58 * scale - waveOff, -4 * scale, -50 * scale, -56 * scale);
      ctx.closePath();
      ctx.fill();
    } else if (effectiveHairStyle === 'bangs') {
      // Airy feathered full bangs + long temple locks
      ctx.beginPath();
      ctx.moveTo(-50 * scale, -56 * scale);
      ctx.bezierCurveTo(-56 * scale, -96 * scale, -34 * scale, -121 * scale, 0, -121 * scale);
      ctx.bezierCurveTo(34 * scale, -121 * scale, 56 * scale, -96 * scale, 50 * scale, -56 * scale);
      ctx.bezierCurveTo(56 * scale, -10 * scale, 52 * scale, 48 * scale, 46 * scale + hairSway * 0.5, 96 * scale);
      ctx.quadraticCurveTo(38 * scale, 36 * scale, 38 * scale, -56 * scale);
      ctx.lineTo(28 * scale, -54 * scale); ctx.lineTo(22 * scale, -66 * scale);
      ctx.lineTo(12 * scale, -52 * scale); ctx.lineTo(2 * scale, -66 * scale);
      ctx.lineTo(-10 * scale, -52 * scale); ctx.lineTo(-20 * scale, -66 * scale);
      ctx.lineTo(-30 * scale, -54 * scale); ctx.lineTo(-38 * scale, -56 * scale);
      ctx.quadraticCurveTo(-38 * scale, 36 * scale, -46 * scale + hairSway * 0.5, 96 * scale);
      ctx.bezierCurveTo(-52 * scale, 48 * scale, -56 * scale, -10 * scale, -50 * scale, -56 * scale);
      ctx.closePath();
      ctx.fill();
    } else if (effectiveHairStyle === 'ponytail' || effectiveHairStyle === 'bun') {
      // Sleek pulled-back crown + delicate face-framing temple tendrils
      ctx.beginPath();
      ctx.moveTo(-48 * scale, -54 * scale);
      ctx.bezierCurveTo(-54 * scale, -94 * scale, -32 * scale, -119 * scale, 0, -119 * scale);
      ctx.bezierCurveTo(32 * scale, -119 * scale, 54 * scale, -94 * scale, 48 * scale, -54 * scale);
      ctx.bezierCurveTo(49 * scale, -28 * scale, 46 * scale, -8 * scale, 39 * scale, 2 * scale);
      ctx.quadraticCurveTo(38 * scale, -34 * scale, 35 * scale, -64 * scale);
      ctx.quadraticCurveTo(18 * scale, -82 * scale, 4 * scale, -62 * scale);
      ctx.quadraticCurveTo(-12 * scale, -86 * scale, -35 * scale, -64 * scale);
      ctx.quadraticCurveTo(-38 * scale, -34 * scale, -39 * scale, 2 * scale);
      ctx.bezierCurveTo(-46 * scale, -8 * scale, -49 * scale, -28 * scale, -48 * scale, -54 * scale);
      ctx.closePath();
      ctx.fill();
    } else if (effectiveHairStyle === 'textured') {
      // Modern layered textured crop / wolf-cut with dynamic feathered bangs
      ctx.beginPath();
      ctx.moveTo(-48 * scale, -42 * scale);
      ctx.bezierCurveTo(-56 * scale, -86 * scale, -36 * scale, -122 * scale, 2 * scale, -122 * scale);
      ctx.bezierCurveTo(38 * scale, -122 * scale, 56 * scale, -86 * scale, 48 * scale, -42 * scale);
      ctx.lineTo(39 * scale, -58 * scale); ctx.lineTo(28 * scale, -50 * scale);
      ctx.lineTo(18 * scale, -68 * scale); ctx.lineTo(4 * scale, -52 * scale);
      ctx.lineTo(-8 * scale, -72 * scale); ctx.lineTo(-22 * scale, -52 * scale);
      ctx.lineTo(-34 * scale, -66 * scale); ctx.lineTo(-42 * scale, -50 * scale);
      ctx.closePath();
      ctx.fill();
    } else {
      // Refined contemporary layered short hair with crown lift & clean sideburns
      ctx.beginPath();
      ctx.moveTo(-48 * scale, -44 * scale);
      ctx.bezierCurveTo(-55 * scale, -88 * scale, -34 * scale, -120 * scale, 0, -120 * scale);
      ctx.bezierCurveTo(34 * scale, -120 * scale, 55 * scale, -88 * scale, 48 * scale, -44 * scale);
      ctx.lineTo(40 * scale, -62 * scale);
      ctx.quadraticCurveTo(26 * scale, -80 * scale, 12 * scale, -60 * scale);
      ctx.quadraticCurveTo(-2 * scale, -86 * scale, -18 * scale, -60 * scale);
      ctx.quadraticCurveTo(-32 * scale, -78 * scale, -41 * scale, -60 * scale);
      ctx.closePath();
      ctx.fill();
    }

    // Subtle salt-and-pepper temple streaks + soft anisotropic angel-ring hair sheen
    if (!silhouette) {
      if (hints.saltAndPepper) {
        ctx.strokeStyle = 'rgba(226,232,240,0.48)';
        ctx.lineWidth = 2.0 * scale;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-44 * scale, -62 * scale); ctx.quadraticCurveTo(-41 * scale, -50 * scale, -43 * scale, -42 * scale);
        ctx.moveTo(44 * scale, -62 * scale); ctx.quadraticCurveTo(41 * scale, -50 * scale, 43 * scale, -42 * scale);
        ctx.stroke();
      }
      // Broken soft specular hair highlight segments (never a bowling-ball thick ring!)
      ctx.strokeStyle = dimmed ? 'rgba(255,255,255,0.08)' : (isAnime || isWebtoon ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.14)');
      ctx.lineWidth = 2.8 * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(-4 * scale, -76 * scale, 32 * scale, Math.PI * 1.18, Math.PI * 1.38);
      ctx.stroke();
      ctx.lineWidth = 2.0 * scale;
      ctx.beginPath();
      ctx.arc(-4 * scale, -76 * scale, 32 * scale, Math.PI * 1.48, Math.PI * 1.66);
      ctx.stroke();
    }

    // 13. FOREGROUND ARTICULATED ACTING ARMS & SCULPTED HANDS (originating from real shoulder joints!)
    if (!silhouette) {
      // Soft lower-torso grounding shadow
      const groundFade = ctx.createLinearGradient(0, 152 * scale, 0, 190 * scale);
      groundFade.addColorStop(0, 'rgba(3,6,14,0)');
      groundFade.addColorStop(1, 'rgba(3,6,14,0.72)');
      ctx.fillStyle = groundFade;
      ctx.fillRect(-108 * scale, 152 * scale, 216 * scale, 38 * scale);

      const upperR = (isFem ? 12.2 : 15.2) * scale;
      const lowerR = (isFem ? 9.8 : 12.4) * scale;
      const handWave = speaking ? Math.sin(t * 7.2) * 3.2 * scale : Math.sin(t * 2.1) * 1.2 * scale;
      const actShX = facing * (shoulderX - 6 * scale);
      const actShY = shoulderY + 6 * scale;

      if (action === 'pointing' || action === 'present') {
        const ex = facing * (shoulderX + 8 * scale);
        const ey = 108 * scale;
        const wx = facing * (shoulderX + (action === 'pointing' ? 28 : 22) * scale);
        const wy = (action === 'pointing' ? 66 : 78) * scale + handWave;
        drawArticulatedArm(actShX, actShY, ex, ey, wx, wy, upperR, lowerR, armOpts);
        const ang = Math.atan2(wy - ey, wx - ex);
        drawSculptedHand(wx, wy, ang, action === 'pointing' ? 'pointing' : 'open', facing, handOpts);
      } else if (action === 'thinking') {
        // Routed cleanly from outer shoulder -> side elbow -> forearm up to BELOW chin (never blocks mouth!)
        const ex = facing * (shoulderX - 2 * scale);
        const ey = 122 * scale;
        const wx = turnX + facing * 14 * scale;
        const wy = 24 * scale;
        drawArticulatedArm(actShX, actShY, ex, ey, wx, wy, upperR, lowerR, armOpts);
        const ang = Math.atan2(chinY - wy, turnX - wx);
        drawSculptedHand(wx, wy, ang, 'chin', facing, handOpts);
      } else if (action === 'arms-crossed') {
        const lShX = -(shoulderX - 6 * scale);
        const rShX = (shoulderX - 6 * scale);
        drawArticulatedArm(lShX, actShY, -(shoulderX - 4 * scale), 116 * scale, 30 * scale, 108 * scale, upperR, lowerR, armOpts);
        drawSculptedHand(32 * scale, 108 * scale, -0.1, 'grip', 1, handOpts);
        drawArticulatedArm(rShX, actShY, (shoulderX - 4 * scale), 118 * scale, -30 * scale, 118 * scale, upperR, lowerR, armOpts);
        drawSculptedHand(-32 * scale, 118 * scale, Math.PI + 0.1, 'grip', -1, handOpts);
      } else if (action === 'phone') {
        // Routed from outer shoulder -> outer elbow -> ear/cheek level (mouth stays 100% clear!)
        const ex = facing * (shoulderX + 14 * scale);
        const ey = 114 * scale;
        const wx = facing * 52 * scale;
        const wy = -6 * scale;
        drawArticulatedArm(actShX, actShY, ex, ey, wx, wy, upperR, lowerR, armOpts);
        // Sleek angled smartphone held beside cheek/ear
        ctx.save();
        ctx.translate(facing * 53 * scale, -22 * scale);
        ctx.rotate(-facing * 0.22);
        ctx.fillStyle = '#0f172a';
        roundRectPath(ctx, -8.5 * scale, -17 * scale, 17 * scale, 32 * scale, 3.5 * scale); ctx.fill();
        ctx.strokeStyle = hexToRgba(THEME.accent, 0.78); ctx.lineWidth = 1.4 * scale; ctx.stroke();
        ctx.fillStyle = hexToRgba(THEME.accent, 0.22);
        ctx.fillRect(-6 * scale, -13 * scale, 12 * scale, 22 * scale);
        ctx.restore();
        drawSculptedHand(wx, wy, -Math.PI * 0.5, 'grip', facing, handOpts);
      } else if (action === 'typing') {
        const tap = Math.sin(t * 20) * 2.5 * scale;
        drawArticulatedArm(-(shoulderX - 6 * scale), actShY, -(shoulderX + 6 * scale), 120 * scale, -32 * scale, 136 * scale + tap, upperR, lowerR, armOpts);
        drawArticulatedArm((shoulderX - 6 * scale), actShY, (shoulderX + 6 * scale), 120 * scale, 32 * scale, 136 * scale - tap, upperR, lowerR, armOpts);
        // Sleek low-profile workstation laptop/keyboard
        ctx.fillStyle = 'rgba(15,23,42,0.92)';
        roundRectPath(ctx, -56 * scale, 138 * scale, 112 * scale, 18 * scale, 5 * scale); ctx.fill();
        ctx.strokeStyle = hexToRgba(THEME.accent, 0.65); ctx.lineWidth = 1.4 * scale; ctx.stroke();
        drawSculptedHand(-30 * scale, 136 * scale + tap, 0.18, 'open', 1, handOpts);
        drawSculptedHand(30 * scale, 136 * scale - tap, Math.PI - 0.18, 'open', -1, handOpts);
      } else if (action === 'shocked-recoil') {
        [-1, 1].forEach((side) => {
          const sx = side * (shoulderX - 6 * scale);
          const ex = side * (shoulderX + 16 * scale);
          const ey = 108 * scale;
          const wx = side * (shoulderX + 2 * scale);
          const wy = 48 * scale;
          drawArticulatedArm(sx, actShY, ex, ey, wx, wy, upperR, lowerR, armOpts);
          drawSculptedHand(wx, wy, -Math.PI * 0.5 + side * 0.2, 'open', side, handOpts);
        });
      } else if (action === 'celebrate') {
        const ex = facing * (shoulderX + 14 * scale);
        const ey = 86 * scale;
        const wx = facing * (shoulderX + 8 * scale);
        const wy = 20 * scale + handWave;
        drawArticulatedArm(actShX, actShY, ex, ey, wx, wy, upperR, lowerR, armOpts);
        drawSculptedHand(wx, wy, -Math.PI * 0.5, 'fist', facing, handOpts);
      } else if (action === 'slam-desk') {
        [-1, 1].forEach((side) => {
          const sx = side * (shoulderX - 6 * scale);
          const ex = side * (shoulderX + 16 * scale);
          const ey = 106 * scale;
          const wx = side * 50 * scale;
          const wy = 152 * scale;
          drawArticulatedArm(sx, actShY, ex, ey, wx, wy, upperR, lowerR, armOpts);
          drawSculptedHand(wx, wy, Math.PI * 0.5 - side * 0.25, 'fist', side, handOpts);
        });
      } else if (action === 'hand-over' || action === 'hold-document') {
        const ex = facing * (shoulderX + 8 * scale);
        const ey = 114 * scale;
        const wx = facing * (action === 'hand-over' ? shoulderX + 22 : 42) * scale;
        const wy = (action === 'hand-over' ? 82 : 96) * scale + handWave * 0.5;
        drawArticulatedArm(actShX, actShY, ex, ey, wx, wy, upperR, lowerR, armOpts);
        // Crisp physical contract/folder prop
        ctx.save();
        ctx.translate(wx + facing * 6 * scale, wy - 12 * scale);
        ctx.rotate(facing * 0.12);
        ctx.fillStyle = '#f8fafc';
        roundRectPath(ctx, -16 * scale, -22 * scale, 32 * scale, 42 * scale, 3 * scale); ctx.fill();
        ctx.strokeStyle = hexToRgba(accent, 0.72); ctx.lineWidth = 1.4 * scale; ctx.stroke();
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(-10 * scale, -12 * scale, 20 * scale, 2.6 * scale);
        ctx.fillRect(-10 * scale, -5 * scale, 16 * scale, 2.6 * scale);
        ctx.fillRect(-10 * scale, 2 * scale, 12 * scale, 2.6 * scale);
        ctx.restore();
        drawSculptedHand(wx, wy, facing > 0 ? -0.15 : Math.PI + 0.15, 'grip', facing, handOpts);
      } else if (action === 'drink-coffee') {
        // Held cleanly at chest/collarbone height (never blocks mouth!)
        const ex = facing * (shoulderX + 8 * scale);
        const ey = 116 * scale;
        const wx = facing * 34 * scale;
        const wy = 48 * scale;
        drawArticulatedArm(actShX, actShY, ex, ey, wx, wy, upperR, lowerR, armOpts);
        ctx.save();
        ctx.translate(wx - facing * 4 * scale, wy - 8 * scale);
        ctx.fillStyle = '#f1f5f9';
        roundRectPath(ctx, -9 * scale, -11 * scale, 18 * scale, 22 * scale, 3 * scale); ctx.fill();
        ctx.fillStyle = accent;
        ctx.fillRect(-9 * scale, -4 * scale, 18 * scale, 6 * scale);
        ctx.strokeStyle = 'rgba(226,232,240,0.45)'; ctx.lineWidth = 1.3 * scale;
        ctx.beginPath();
        ctx.moveTo(-2 * scale, -14 * scale); ctx.quadraticCurveTo(2 * scale, -21 * scale, -1 * scale, -26 * scale);
        ctx.stroke();
        ctx.restore();
        drawSculptedHand(wx, wy, facing > 0 ? Math.PI : 0, 'grip', facing, handOpts);
      } else if (action === 'walk') {
        const swing = Math.sin(t * 7.0) * 14 * scale;
        drawArticulatedArm(-(shoulderX - 6 * scale), actShY, -(shoulderX + 5 * scale) + swing * 0.4, 118 * scale, -(shoulderX + 2 * scale) + swing, 178 * scale, upperR, lowerR, armOpts);
        drawArticulatedArm((shoulderX - 6 * scale), actShY, (shoulderX + 5 * scale) - swing * 0.4, 118 * scale, (shoulderX + 2 * scale) - swing, 178 * scale, upperR, lowerR, armOpts);
      }

      // Safe compact nameplate (never collides with subtitle bar!)
      if (showNameplate) {
        const ny = Math.min(120 * scale, (IS_PORTRAIT ? H - 255 : H - 148) - (cy + breath) - 22);
        ctx.fillStyle = hexToRgba('#060c18', 0.88);
        roundRectPath(ctx, -58 * scale, ny, 116 * scale, 26 * scale, 13 * scale);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(accent, speaking ? 0.95 : 0.42);
        ctx.lineWidth = (speaking ? 2.0 : 1.3) * scale;
        ctx.stroke();
        ctx.fillStyle = '#f1f5ff';
        ctx.font = '700 ' + Math.round(14 * scale) + 'px "Microsoft YaHei",sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(char.name, 0, ny + 13 * scale);
      }
    }

    ctx.restore();
  }

  function drawDigitalHumanAi(char, cx, cy, scale, opts) {
    // Sleek holographic digital-human co-star (reuses human rig with translucent holo aura + telemetry ring)
    const { speaking = false, mouthOpen = 0, t = 0, dimmed = false } = opts || {};
    const col = char.accentColor || THEME.success;
    ctx.save();
    // Subtle orbital holo ring behind shoulders
    ctx.save();
    ctx.translate(cx, cy - 20 * scale);
    ctx.globalAlpha = dimmed ? 0.28 : 0.65;
    ctx.rotate(t * 0.45);
    ctx.strokeStyle = hexToRgba(col, 0.55);
    ctx.lineWidth = 2.0 * scale;
    ctx.setLineDash([22 * scale, 14 * scale]);
    ctx.beginPath();
    ctx.arc(0, 0, 112 * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    drawHumanCharacter({
      ...char,
      outfit: char.outfit === 'suit' || char.outfit === 'blazer' || char.outfit === 'turtleneck' ? char.outfit : 'turtleneck',
      hairStyle: char.hairStyle === 'ai-core' ? 'bob' : char.hairStyle
    }, cx, cy, scale, opts);

    // Holographic scanline shimmer + glowing audio bar accent
    ctx.save();
    ctx.globalAlpha = dimmed ? 0.14 : (speaking ? 0.24 + mouthOpen * 0.14 : 0.16);
    ctx.fillStyle = hexToRgba(col, 0.35);
    for (let sy = -96; sy < 160; sy += 14) {
      const yPos = cy + (sy + ((t * 28) % 14)) * scale;
      ctx.fillRect(cx - 88 * scale, yPos, 176 * scale, 1.6 * scale);
    }
    ctx.restore();
    ctx.restore();
  }

  function drawCharacterIntroSuper(char, cx, cy, scale, beatLocalT) {
    if (!char || beatLocalT > 2.2) return;
    const inP = easeOutCubic(clamp(beatLocalT / 0.28, 0, 1));
    const outP = beatLocalT > 1.75 ? 1 - clamp((beatLocalT - 1.75) / 0.45, 0, 1) : 1;
    const alpha = inP * outP;
    if (alpha <= 0.02) return;
    const accent = char.accentColor || THEME.accent;
    const hasRole = Boolean(char.role);
    const refPortrait = loadedCharRefs[char.id] && !loadedCharRefAlpha[char.id] ? loadedCharRefs[char.id] : null;
    const avatarPad = refPortrait ? 44 : 0;
    const cardW = (hasRole ? 186 : 128) + avatarPad;
    const cardH = Math.max(refPortrait ? 52 : 34, hasRole ? 48 : 34);
    const placeLeft = cx < W * 0.5;
    const bx = clamp(placeLeft ? (cx - 112 * scale - cardW) : (cx + 106 * scale), 24, W - cardW - 24);
    const by = clamp(cy + 34 * scale, 110, (IS_PORTRAIT ? H - 280 : H - 175) - cardH);
    const slideX = (placeLeft ? 18 : -18) * (1 - inP);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(bx + slideX, by);
    ctx.fillStyle = 'rgba(5,10,22,0.86)';
    roundRectPath(ctx, 0, 0, cardW, cardH, 8); ctx.fill();
    ctx.fillStyle = accent;
    roundRectPath(ctx, 0, 0, 4.5, cardH, 3); ctx.fill();
    ctx.strokeStyle = hexToRgba(accent, 0.45);
    ctx.lineWidth = 1.2;
    roundRectPath(ctx, 0, 0, cardW, cardH, 8); ctx.stroke();
    if (refPortrait) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(28, cardH / 2, 17, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(refPortrait, 11, cardH / 2 - 17, 34, 34);
      ctx.restore();
      ctx.strokeStyle = hexToRgba(accent, 0.78);
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(28, cardH / 2, 17, 0, Math.PI * 2); ctx.stroke();
    }
    const textX = 14 + avatarPad;
    ctx.fillStyle = '#f8fbff';
    ctx.font = '800 15px "Microsoft YaHei",sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(char.name, textX, hasRole ? cardH * 0.35 : cardH / 2, cardW - textX - 8);
    if (hasRole) {
      ctx.fillStyle = THEME.muted;
      ctx.font = '500 11.5px "Microsoft YaHei",sans-serif';
      ctx.fillText(char.role, textX, cardH * 0.70, cardW - textX - 8);
    }
    ctx.restore();
  }

  function drawCharacter(char, cx, cy, scale, opts) {
    if (!char) return;
    if (DRAMA_MODE === 'pure-human') {
      drawHumanCharacter(char, cx, cy, scale, opts);
      return;
    }
    if (char.type === 'ai') {
      if (char.avatarStyle === 'humanoid' && char.hairStyle !== 'ai-core') {
        drawDigitalHumanAi(char, cx, cy, scale, opts);
      } else {
        drawAiAvatar(char, cx, cy, scale, opts);
      }
    } else {
      drawHumanCharacter(char, cx, cy, scale, opts);
    }
  }

  function computeBlockingTransform(blocking, beatP, facing, t) {
    const p = easeOutCubic(clamp(beatP * 1.45, 0, 1));
    if (blocking === 'enter-left') {
      return { dx: lerp(-W * 0.24, 0, p), dy: Math.abs(Math.sin(beatP * Math.PI * 4)) * -8 * (1 - p), dScale: 1, facingMult: 1 };
    }
    if (blocking === 'enter-right') {
      return { dx: lerp(W * 0.24, 0, p), dy: Math.abs(Math.sin(beatP * Math.PI * 4)) * -8 * (1 - p), dScale: 1, facingMult: 1 };
    }
    if (blocking === 'step-closer') {
      return { dx: lerp(0, facing * 42, p), dy: 0, dScale: lerp(1.0, 1.08, p), facingMult: 1 };
    }
    if (blocking === 'step-back') {
      return { dx: lerp(0, -facing * 44, p), dy: 0, dScale: lerp(1.0, 0.92, p), facingMult: 1 };
    }
    if (blocking === 'turn-away') {
      return { dx: lerp(0, -facing * 18, p), dy: 0, dScale: 1, facingMult: beatP > 0.22 ? -1 : 1 };
    }
    if (blocking === 'lean-in') {
      return { dx: lerp(0, facing * 26, p), dy: lerp(0, 8, p), dScale: lerp(1.0, 1.07, p), facingMult: 1 };
    }
    if (blocking === 'pace') {
      return { dx: Math.sin(t * 2.1) * 34, dy: Math.abs(Math.sin(t * 4.2)) * -5, dScale: 1, facingMult: Math.cos(t * 2.1) >= 0 ? 1 : -1 };
    }
    return { dx: 0, dy: 0, dScale: 1, facingMult: 1 };
  }

  // ==================== DISTINCT, AUTO-SIZED DIEGETIC PROP & DIAGRAM RENDERERS ====================
  function toneToColor(tone) {
    return tone === 'danger' ? '#fda4af'
      : tone === 'ok' ? '#6ee7b7'
      : tone === 'warn' ? '#fde68a'
      : tone === 'info' ? '#7dd3fc'
      : tone === 'dim' ? '#8b9db8'
      : '#e2ecff';
  }

  function toneToBorder(tone) {
    return tone === 'danger' ? THEME.danger
      : tone === 'ok' ? THEME.success
      : tone === 'warn' ? THEME.warm
      : tone === 'dim' ? '#475569'
      : THEME.accent;
  }

  function drawArchitecturePropBody(prop, px, py, pw, ph, headerH, footerH, t, sceneLocalT) {
    const nodes = (prop.nodes && prop.nodes.length) ? prop.nodes : (prop.lines || []).slice(0, 8).map((l, idx) => ({
      id: 'n' + (idx + 1),
      label: l.label || l.text,
      sublabel: l.label ? l.text : '',
      layer: Math.min(2, Math.floor(idx / Math.max(1, Math.ceil((prop.lines || []).length / 3)))),
      tone: l.tone || 'info'
    }));
    const edges = (prop.edges && prop.edges.length) ? prop.edges : nodes.slice(0, -1).map((n, i) => ({
      from: n.id, to: nodes[i + 1].id, label: ''
    }));
    if (!nodes.length) return;

    const areaX = px + 20;
    const areaY = py + headerH + 14;
    const areaW = pw - 40;
    const areaH = Math.max(120, ph - headerH - footerH - 22);

    // Group nodes by layer (0..3)
    const layerMap = new Map();
    nodes.forEach((n, idx) => {
      const lyr = Number.isInteger(n.layer) ? n.layer : Math.floor(idx / 3);
      if (!layerMap.has(lyr)) layerMap.set(lyr, []);
      layerMap.get(lyr).push({ ...n, _idx: idx });
    });
    const layers = [...layerMap.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]);
    const useTwoRowGrid = layers.length >= 4 && (areaW / layers.length) < 158;
    const horizontalFlow = !useTwoRowGrid && areaW > areaH * 1.15 && layers.length >= 2;
    const posMap = new Map();

    // Subtle blueprint grid inside architecture stage
    ctx.save();
    ctx.strokeStyle = hexToRgba(THEME.accent, 0.06);
    ctx.lineWidth = 1;
    for (let gx = areaX; gx <= areaX + areaW; gx += 32) {
      ctx.beginPath(); ctx.moveTo(gx, areaY); ctx.lineTo(gx, areaY + areaH); ctx.stroke();
    }
    for (let gy = areaY; gy <= areaY + areaH; gy += 32) {
      ctx.beginPath(); ctx.moveTo(areaX, gy); ctx.lineTo(areaX + areaW, gy); ctx.stroke();
    }
    ctx.restore();

    if (useTwoRowGrid) {
      const ordered = layers.flat();
      const topCount = Math.ceil(ordered.length / 2);
      const rows = [ordered.slice(0, topCount), ordered.slice(topCount)];
      const rowGap = 32;
      const nh = Math.min(82, Math.max(54, (areaH - rowGap) / 2));
      rows.forEach((rowNodes, ri) => {
        if (!rowNodes.length) return;
        const gapX = 24;
        const nw = Math.min(210, Math.max(128, (areaW - gapX * (rowNodes.length - 1)) / rowNodes.length));
        const totalRowW = nw * rowNodes.length + gapX * (rowNodes.length - 1);
        const startX = areaX + (areaW - totalRowW) / 2;
        const cy = areaY + (ri === 0 ? nh * 0.5 + 8 : areaH - nh * 0.5 - 8);
        rowNodes.forEach((node, ci) => {
          const cx = startX + ci * (nw + gapX) + nw / 2;
          posMap.set(node.id, { x: cx - nw / 2, y: cy - nh / 2, w: nw, h: nh, cx, cy, node });
        });
      });
    } else {
      layers.forEach((group, li) => {
        const colCount = layers.length;
        group.forEach((node, ni) => {
          const nw = horizontalFlow
            ? Math.min(210, Math.max(122, (areaW - (colCount - 1) * 34) / colCount))
            : Math.min(220, Math.max(120, (areaW - (group.length - 1) * 18) / group.length));
          const nh = horizontalFlow
            ? Math.min(82, Math.max(52, (areaH - (group.length - 1) * 20) / group.length))
            : Math.min(72, Math.max(48, (areaH - (colCount - 1) * 26) / colCount));
          const cx = horizontalFlow
            ? areaX + (li + 0.5) * (areaW / colCount)
            : areaX + (ni + 0.5) * (areaW / group.length);
          const cy = horizontalFlow
            ? areaY + (ni + 0.5) * (areaH / group.length)
            : areaY + (li + 0.5) * (areaH / colCount);
          posMap.set(node.id, { x: cx - nw / 2, y: cy - nh / 2, w: nw, h: nh, cx, cy, node });
        });
      });
    }

    // Draw animated Bezier edges + glowing signal pulses (collect labels for top pass AFTER nodes!)
    const edgeLabels = [];
    edges.forEach((edge, ei) => {
      const a = posMap.get(edge.from);
      const b = posMap.get(edge.to);
      if (!a || !b) return;
      const dx = b.cx - a.cx;
      const dy = b.cy - a.cy;
      let sx = a.cx, sy = a.cy, ex = b.cx, ey = b.cy;
      if (Math.abs(dx) >= Math.abs(dy)) {
        sx = dx >= 0 ? a.x + a.w : a.x;
        ex = dx >= 0 ? b.x : b.x + b.w;
      } else {
        sy = dy >= 0 ? a.y + a.h : a.y;
        ey = dy >= 0 ? b.y : b.y + b.h;
      }
      const c1x = lerp(sx, ex, 0.45);
      const c1y = Math.abs(dx) >= Math.abs(dy) ? sy : lerp(sy, ey, 0.45);
      const c2x = lerp(sx, ex, 0.55);
      const c2y = Math.abs(dx) >= Math.abs(dy) ? ey : lerp(sy, ey, 0.55);

      ctx.save();
      ctx.strokeStyle = hexToRgba(THEME.accent, 0.52);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, ex, ey);
      ctx.stroke();

      // Arrowhead
      const ang = Math.atan2(ey - c2y, ex - c2x);
      ctx.fillStyle = THEME.accent;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - Math.cos(ang - 0.42) * 9, ey - Math.sin(ang - 0.42) * 9);
      ctx.lineTo(ex - Math.cos(ang + 0.42) * 9, ey - Math.sin(ang + 0.42) * 9);
      ctx.closePath();
      ctx.fill();

      // Animated data pulse traveling along Bezier curve
      const pt = (t * 0.65 + ei * 0.27) % 1;
      const inv = 1 - pt;
      const bx = inv * inv * inv * sx + 3 * inv * inv * pt * c1x + 3 * inv * pt * pt * c2x + pt * pt * pt * ex;
      const by = inv * inv * inv * sy + 3 * inv * inv * pt * c1y + 3 * inv * pt * pt * c2y + pt * pt * pt * ey;
      ctx.shadowColor = THEME.accent;
      ctx.shadowBlur = 12;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(bx, by, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;

      if (edge.label) {
        const mx = 0.125 * sx + 0.375 * c1x + 0.375 * c2x + 0.125 * ex;
        const my = 0.125 * sy + 0.375 * c1y + 0.375 * c2y + 0.125 * ey;
        edgeLabels.push({ mx, my, label: edge.label });
      }
      ctx.restore();
    });

    // Draw glassmorphic module cards with wrapped multi-line sublabels (zero horizontal glyph crushing!)
    posMap.forEach(({ x, y, w, h, node }) => {
      const revealP = clamp((sceneLocalT - node._idx * 0.1) / 0.28, 0, 1);
      const isActive = Boolean(prop.activeNode && (prop.activeNode === node.id || prop.activeNode === node.label));
      const col = toneToBorder(node.tone);
      ctx.save();
      ctx.globalAlpha = 0.25 + 0.75 * revealP;
      if (isActive) {
        ctx.shadowColor = hexToRgba(col, 0.75);
        ctx.shadowBlur = 22 + 8 * Math.sin(t * 6);
      }
      const nGrad = ctx.createLinearGradient(x, y, x, y + h);
      nGrad.addColorStop(0, isActive ? hexToRgba(col, 0.26) : 'rgba(16,28,52,0.92)');
      nGrad.addColorStop(1, 'rgba(7,13,26,0.96)');
      ctx.fillStyle = nGrad;
      roundRectPath(ctx, x, y, w, h, 11);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = hexToRgba(col, isActive ? 0.98 : 0.65);
      ctx.lineWidth = isActive ? 2.4 : 1.5;
      ctx.stroke();

      // Top tone bar
      ctx.fillStyle = col;
      roundRectPath(ctx, x + 10, y + 6, Math.min(34, w * 0.25), 3.5, 2);
      ctx.fill();

      ctx.fillStyle = '#f8fbff';
      const titleFont = w > 165 ? 13.5 : 12.5;
      ctx.font = '800 ' + titleFont + 'px "Microsoft YaHei","Consolas",sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      const maxTxtW = Math.max(60, w - 20);
      const titleLine = wrapLines(ctx, node.label, maxTxtW, 1)[0] || node.label;
      ctx.fillText(titleLine, x + 10, y + (node.sublabel ? Math.min(26, h * 0.34) : h * 0.56));
      if (node.sublabel) {
        ctx.fillStyle = toneToColor(node.tone);
        ctx.font = '500 ' + (w > 165 ? 11.5 : 10.5) + 'px "Consolas","Microsoft YaHei",sans-serif';
        const subLines = wrapLines(ctx, node.sublabel, maxTxtW, 2);
        const subStartY = subLines.length > 1 ? y + h * 0.60 : y + h * 0.72;
        subLines.forEach((sl, si) => ctx.fillText(sl, x + 10, subStartY + si * 14));
      }
      ctx.restore();
    });

    // Dedicated top pass for edge label pills so labels are NEVER occluded behind node boxes!
    edgeLabels.forEach(({ mx, my, label }) => {
      ctx.save();
      ctx.font = '700 11px "Consolas","Microsoft YaHei",sans-serif';
      const lw = ctx.measureText(label).width + 14;
      const lh = 20;
      let lx = clamp(mx, areaX + lw / 2 + 2, areaX + areaW - lw / 2 - 2);
      let ly = clamp(my - 2, areaY + lh / 2 + 2, areaY + areaH - lh / 2 - 2);
      // Nudge pill vertically if its center sits inside any node bounding box
      for (const box of posMap.values()) {
        if (lx + lw / 2 > box.x - 2 && lx - lw / 2 < box.x + box.w + 2 && ly + lh / 2 > box.y - 2 && ly - lh / 2 < box.y + box.h + 2) {
          ly = (ly <= box.cy) ? Math.max(areaY + lh / 2, box.y - lh / 2 - 4) : Math.min(areaY + areaH - lh / 2, box.y + box.h + lh / 2 + 4);
        }
      }
      ctx.fillStyle = 'rgba(5,10,22,0.94)';
      roundRectPath(ctx, lx - lw / 2, ly - lh / 2, lw, lh, 7); ctx.fill();
      ctx.strokeStyle = hexToRgba(THEME.accent, 0.58);
      ctx.lineWidth = 1.1; ctx.stroke();
      ctx.fillStyle = '#e0f2fe';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(label, lx, ly + 0.5);
      ctx.restore();
    });
  }

  function drawFlowchartPropBody(prop, px, py, pw, ph, headerH, footerH, t, sceneLocalT) {
    const steps = (prop.steps && prop.steps.length) ? prop.steps : (prop.lines || []).slice(0, 7).map((l, idx) => ({
      id: 's' + (idx + 1),
      label: l.label || l.text,
      detail: l.label ? l.text : '',
      tone: l.tone || 'info'
    }));
    if (!steps.length) return;

    const areaX = px + 20;
    const areaY = py + headerH + 16;
    const areaW = pw - 40;
    const areaH = Math.max(120, ph - headerH - footerH - 24);
    const activeIdx = typeof prop.activeStep === 'number'
      ? Math.max(0, Math.min(steps.length - 1, prop.activeStep - 1))
      : (prop.activeStep ? steps.findIndex(s => s.id === prop.activeStep || s.label === prop.activeStep) : -1);
    const horizontal = areaW > 540 && steps.length <= 5;

    if (horizontal) {
      const gap = 24;
      const cw = Math.min(188, (areaW - gap * (steps.length - 1)) / steps.length);
      const totalW = cw * steps.length + gap * (steps.length - 1);
      const startX = areaX + (areaW - totalW) / 2;
      const ch = Math.min(156, areaH * 0.72);
      const cy = areaY + (areaH - ch) / 2;

      steps.forEach((step, idx) => {
        const sx = startX + idx * (cw + gap);
        const isActive = activeIdx >= 0 ? idx === activeIdx : idx === steps.length - 1;
        const isDone = activeIdx >= 0 ? idx < activeIdx : step.tone === 'ok';
        const col = isDone ? THEME.success : toneToBorder(step.tone);

        if (idx < steps.length - 1) {
          const lx0 = sx + cw + 2;
          const lx1 = sx + cw + gap - 2;
          const ly = cy + ch * 0.45;
          ctx.strokeStyle = hexToRgba(isDone ? THEME.success : THEME.accent, 0.55);
          ctx.lineWidth = 2.5;
          ctx.beginPath(); ctx.moveTo(lx0, ly); ctx.lineTo(lx1, ly); ctx.stroke();
          const pulseX = lerp(lx0, lx1, (t * 1.1 + idx * 0.25) % 1);
          ctx.fillStyle = '#ffffff';
          ctx.beginPath(); ctx.arc(pulseX, ly, 3.2, 0, Math.PI * 2); ctx.fill();
        }

        const revealP = clamp((sceneLocalT - idx * 0.12) / 0.26, 0, 1);
        ctx.save();
        ctx.globalAlpha = 0.25 + 0.75 * revealP;
        if (isActive) {
          ctx.shadowColor = hexToRgba(col, 0.68);
          ctx.shadowBlur = 20;
        }
        ctx.fillStyle = isActive ? hexToRgba(col, 0.22) : 'rgba(13,24,45,0.92)';
        roundRectPath(ctx, sx, cy, cw, ch, 12); ctx.fill();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = hexToRgba(col, isActive ? 0.98 : 0.55);
        ctx.lineWidth = isActive ? 2.4 : 1.5;
        ctx.stroke();

        // Step number badge
        ctx.fillStyle = col;
        roundRectPath(ctx, sx + 12, cy + 12, 34, 22, 6); ctx.fill();
        ctx.fillStyle = '#040814';
        ctx.font = '900 12px "Consolas",sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(isDone ? '✓' : String(idx + 1).padStart(2, '0'), sx + 29, cy + 23);

        ctx.fillStyle = '#f8fbff';
        ctx.font = '800 14px "Microsoft YaHei",sans-serif';
        ctx.textAlign = 'left';
        const titleLines = wrapLines(ctx, step.label, cw - 24, 2);
        titleLines.forEach((tl, ti) => ctx.fillText(tl, sx + 12, cy + 54 + ti * 20));
        if (step.detail) {
          ctx.fillStyle = toneToColor(step.tone);
          ctx.font = '500 11.5px "Consolas","Microsoft YaHei",sans-serif';
          const detLines = wrapLines(ctx, step.detail, cw - 24, 2);
          detLines.forEach((dl, di) => ctx.fillText(dl, sx + 12, cy + 102 + di * 16));
        }
        ctx.restore();
      });
    } else {
      const rowH = Math.min(54, areaH / Math.max(1, steps.length));
      steps.forEach((step, idx) => {
        const sy = areaY + idx * rowH;
        const isActive = activeIdx >= 0 ? idx === activeIdx : idx === steps.length - 1;
        const isDone = activeIdx >= 0 ? idx < activeIdx : step.tone === 'ok';
        const col = isDone ? THEME.success : toneToBorder(step.tone);
        if (idx < steps.length - 1) {
          ctx.strokeStyle = hexToRgba(col, 0.45);
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(areaX + 16, sy + 30); ctx.lineTo(areaX + 16, sy + rowH + 6); ctx.stroke();
        }
        ctx.fillStyle = isActive ? hexToRgba(col, 0.22) : 'rgba(255,255,255,0.05)';
        roundRectPath(ctx, areaX + 38, sy + 2, areaW - 42, rowH - 10, 9); ctx.fill();
        ctx.strokeStyle = hexToRgba(col, isActive ? 0.92 : 0.35);
        ctx.lineWidth = isActive ? 1.8 : 1.1; ctx.stroke();
        ctx.fillStyle = col;
        ctx.beginPath(); ctx.arc(areaX + 16, sy + (rowH - 8) / 2, 11, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#040814';
        ctx.font = '900 11px "Consolas",sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(isDone ? '✓' : String(idx + 1), areaX + 16, sy + (rowH - 8) / 2);
        ctx.fillStyle = '#f1f5ff';
        ctx.font = '700 13.5px "Microsoft YaHei",sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(step.label, areaX + 50, sy + (rowH - 8) / 2, areaW * 0.42);
        if (step.detail) {
          ctx.fillStyle = toneToColor(step.tone);
          ctx.font = '600 12.5px "Consolas","Microsoft YaHei",monospace';
          ctx.textAlign = 'right';
          ctx.fillText(step.detail, areaX + areaW - 14, sy + (rowH - 8) / 2, areaW * 0.48);
        }
      });
    }
  }

  function drawCodeDiffPropBody(prop, px, py, pw, ph, headerH, footerH, t, sceneLocalT) {
    const isDiff = prop.kind === 'diff';
    const rawRows = (prop.code && prop.code.length)
      ? prop.code.map((text, idx) => {
          const trimmed = text.trimStart();
          const marker = trimmed.startsWith('+') ? '+' : trimmed.startsWith('-') ? '-' : '';
          return {
            lineNo: String(idx + 1),
            marker,
            text: marker ? trimmed.slice(1).trimStart() : text,
            tone: marker === '+' ? 'ok' : marker === '-' ? 'danger' : 'neutral'
          };
        })
      : (prop.lines || []).slice(0, 10).map((l, idx) => {
          const lbl = String(l.label || '').trim();
          const rawText = String(l.text || '');
          const trimmed = rawText.trimStart();
          const hasPlusPrefix = (isDiff || prop.kind === 'code-editor') && trimmed.startsWith('+') && !trimmed.startsWith('+++');
          const hasMinusPrefix = (isDiff || prop.kind === 'code-editor') && trimmed.startsWith('-') && !trimmed.startsWith('---');
          let marker = '';
          let text = rawText;
          let tone = l.tone || 'neutral';
          let isStatusNote = false;
          const isViolationText = isDiff && /(?:路径越界|越界|证据缺失|[:：]\\s*缺失|结论[:：]\\s*驳回|默认拒绝|违规|未授权)/u.test(text);
          if (hasPlusPrefix) {
            if (l.tone === 'danger' || l.tone === 'warn' || isViolationText) {
              marker = '!';
              text = trimmed.slice(1).trimStart();
              tone = l.tone === 'warn' ? 'warn' : 'danger';
            } else {
              marker = '+';
              text = trimmed.slice(1).trimStart();
              if (tone === 'neutral') tone = 'ok';
            }
          } else if (hasMinusPrefix) {
            marker = '-';
            text = trimmed.slice(1).trimStart();
            if (tone === 'neutral') tone = 'danger';
          } else if (lbl === '+' || lbl === '-' || lbl === '!') {
            marker = (lbl === '+' && (l.tone === 'danger' || l.tone === 'warn' || isViolationText)) ? '!' : lbl;
            if (tone === 'neutral') tone = marker === '+' ? 'ok' : marker === '-' || marker === '!' ? 'danger' : 'warn';
          } else {
            text = lbl ? (lbl + ': ' + rawText) : rawText;
            if (isViolationText && tone === 'neutral') tone = 'danger';
            isStatusNote = isDiff && (tone === 'ok' || tone === 'danger' || tone === 'warn');
          }
          const lineNo = isStatusNote
            ? (tone === 'ok' ? '✓' : '!')
            : String(idx + 12);
          return { lineNo, marker, text, tone };
        });

    const areaX = px + 14;
    const areaY = py + headerH + 10;
    const areaW = pw - 28;
    const availH = Math.max(90, ph - headerH - footerH - 16);
    const rowH = Math.min(34, Math.max(24, Math.floor(availH / Math.max(1, rawRows.length))));
    const gutterW = 46;

    // Editor dark code well
    ctx.fillStyle = 'rgba(4,8,18,0.86)';
    roundRectPath(ctx, areaX, areaY, areaW, availH, 8); ctx.fill();
    ctx.fillStyle = 'rgba(15,24,42,0.85)';
    ctx.fillRect(areaX, areaY, gutterW, availH);

    const fontSize = Math.max(12, Math.min(14.5, Math.floor(pw / 44)));
    rawRows.forEach((row, idx) => {
      const ry = areaY + 6 + idx * rowH;
      if (ry + rowH > areaY + availH + 2) return;
      const revealP = clamp((sceneLocalT - idx * 0.08) / 0.22, 0, 1);
      ctx.save();
      ctx.globalAlpha = 0.25 + 0.75 * revealP;

      if (row.marker === '-' || row.tone === 'danger') {
        ctx.fillStyle = 'rgba(244,63,94,0.20)';
        ctx.fillRect(areaX + gutterW, ry, areaW - gutterW, rowH - 2);
        ctx.fillStyle = '#fb7185';
        ctx.fillRect(areaX + gutterW, ry, 3.5, rowH - 2);
      } else if (row.marker === '+' && row.tone !== 'warn') {
        ctx.fillStyle = 'rgba(16,185,129,0.20)';
        ctx.fillRect(areaX + gutterW, ry, areaW - gutterW, rowH - 2);
        ctx.fillStyle = '#34d399';
        ctx.fillRect(areaX + gutterW, ry, 3.5, rowH - 2);
      } else if (row.tone === 'ok') {
        ctx.fillStyle = 'rgba(16,185,129,0.20)';
        ctx.fillRect(areaX + gutterW, ry, areaW - gutterW, rowH - 2);
        ctx.fillStyle = '#34d399';
        ctx.fillRect(areaX + gutterW, ry, 3.5, rowH - 2);
      } else if (row.tone === 'warn') {
        ctx.fillStyle = 'rgba(251,191,36,0.14)';
        ctx.fillRect(areaX + gutterW, ry, areaW - gutterW, rowH - 2);
      }

      // Gutter line number
      ctx.fillStyle = '#64748b';
      ctx.font = '600 ' + (fontSize - 1) + 'px "Consolas",monospace';
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(row.lineNo, areaX + gutterW - 10, ry + (rowH - 2) / 2);

      // Diff marker + code text
      const codeX = areaX + gutterW + 12;
      if (row.marker) {
        ctx.fillStyle = row.marker === '+' ? '#34d399' : row.marker === '-' ? '#fb7185' : (row.tone === 'danger' ? '#fb7185' : '#fbbf24');
        ctx.font = '900 ' + fontSize + 'px "Consolas",monospace';
        ctx.textAlign = 'left';
        ctx.fillText(row.marker, codeX, ry + (rowH - 2) / 2);
      }
      ctx.fillStyle = row.tone === 'danger' ? '#fecdd3' : row.marker === '+' ? '#a7f3d0' : row.marker === '-' ? '#fecdd3' : toneToColor(row.tone);
      ctx.font = '600 ' + fontSize + 'px "Consolas","Microsoft YaHei",monospace';
      ctx.textAlign = 'left';
      ctx.fillText(row.text, codeX + (row.marker ? 16 : 0), ry + (rowH - 2) / 2, areaW - gutterW - 34);
      ctx.restore();
    });
  }

  function drawMetricBoardPropBody(prop, px, py, pw, ph, headerH, footerH, t, sceneLocalT) {
    const items = (prop.lines || []).slice(0, 6);
    if (!items.length) return;
    const areaX = px + 18;
    const areaY = py + headerH + 14;
    const areaW = pw - 36;
    const areaH = Math.max(110, ph - headerH - footerH - 22);
    const cols = (areaW > 460 && items.length >= 2) ? (items.length >= 3 ? Math.min(3, items.length) : 2) : 1;
    const rows = Math.ceil(items.length / cols);
    const gap = 14;
    const tileW = (areaW - gap * (cols - 1)) / cols;
    const tileH = Math.min(118, (areaH - gap * (rows - 1)) / rows);

    items.forEach((item, idx) => {
      const c = idx % cols;
      const r = Math.floor(idx / cols);
      const tx = areaX + c * (tileW + gap);
      const ty = areaY + r * (tileH + gap);
      const col = toneToBorder(item.tone);
      const revealP = easeOutCubic(clamp((sceneLocalT - idx * 0.1) / 0.35, 0, 1));

      ctx.save();
      ctx.globalAlpha = 0.25 + 0.75 * revealP;
      ctx.fillStyle = 'rgba(13,23,44,0.86)';
      roundRectPath(ctx, tx, ty, tileW, tileH, 11); ctx.fill();
      ctx.strokeStyle = hexToRgba(col, 0.52);
      ctx.lineWidth = 1.4; ctx.stroke();

      ctx.fillStyle = '#94a8c8';
      ctx.font = '700 12.5px "Microsoft YaHei",sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(item.label || ('METRIC ' + (idx + 1)), tx + 14, ty + 22, tileW - 28);

      ctx.fillStyle = toneToColor(item.tone);
      ctx.font = '900 ' + (tileW > 200 ? 24 : 19) + 'px "Consolas","Microsoft YaHei",sans-serif';
      ctx.fillText(item.text, tx + 14, ty + tileH * 0.54, tileW - 28);

      // Auto progress bar when percentage or N/M ratio is detected
      let frac = 0.65;
      const pctM = /(\\d+(?:\\.\\d+)?)\\s*%/u.exec(item.text);
      const ratioM = /(\\d+)\\s*\\/\\s*(\\d+)/u.exec(item.text);
      if (pctM) frac = clamp(Number(pctM[1]) / 100, 0.05, 1);
      else if (ratioM && Number(ratioM[2]) > 0) frac = clamp(Number(ratioM[1]) / Number(ratioM[2]), 0.05, 1);
      else if (/^0(?:\\D|$)/u.test(item.text.trim())) frac = 0.08;

      const barY = ty + tileH - 16;
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      roundRectPath(ctx, tx + 14, barY, tileW - 28, 6, 3); ctx.fill();
      ctx.fillStyle = col;
      roundRectPath(ctx, tx + 14, barY, (tileW - 28) * frac * revealP, 6, 3); ctx.fill();
      ctx.restore();
    });
  }

  function drawTimelinePropBody(prop, px, py, pw, ph, headerH, footerH, t, sceneLocalT) {
    const rawItems = (prop.lines && prop.lines.length)
      ? prop.lines
      : (prop.steps || []).map((s, idx) => ({
          label: (s.id && !/^s\\d+$/i.test(s.id)) ? s.id : ('STEP ' + String(idx + 1).padStart(2, '0')),
          text: s.detail ? (s.label + ' · ' + s.detail) : (s.label || ''),
          tone: s.tone || 'info'
        }));
    const items = rawItems.slice(0, 7);
    if (!items.length) return;
    const areaX = px + 24;
    const areaY = py + headerH + 14;
    const areaW = pw - 44;
    const areaH = Math.max(110, ph - headerH - footerH - 20);
    const rowH = Math.min(52, areaH / Math.max(1, items.length));
    const spineX = areaX + 12;

    // Vertical luminous spine
    ctx.strokeStyle = hexToRgba(THEME.accent, 0.42);
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(spineX, areaY + 14);
    ctx.lineTo(spineX, areaY + (items.length - 1) * rowH + 18);
    ctx.stroke();

    // Moving scan bead down spine
    const beadY = lerp(areaY + 14, areaY + (items.length - 1) * rowH + 18, (t * 0.35) % 1);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(spineX, beadY, 3.5, 0, Math.PI * 2); ctx.fill();

    items.forEach((item, idx) => {
      const ry = areaY + idx * rowH;
      const col = toneToBorder(item.tone);
      const revealP = clamp((sceneLocalT - idx * 0.12) / 0.25, 0, 1);
      ctx.save();
      ctx.globalAlpha = 0.25 + 0.75 * revealP;
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(spineX, ry + 18, 6.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      roundRectPath(ctx, spineX + 20, ry + 2, areaW - 34, rowH - 10, 8); ctx.fill();
      ctx.strokeStyle = hexToRgba(col, 0.36); ctx.lineWidth = 1.2; ctx.stroke();
      if (item.label) {
        ctx.fillStyle = col;
        ctx.font = '800 12.5px "Consolas","Microsoft YaHei",sans-serif';
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(item.label, spineX + 32, ry + (rowH - 6) / 2, 130);
      }
      ctx.fillStyle = toneToColor(item.tone);
      ctx.font = '600 13.5px "Microsoft YaHei","Consolas",sans-serif';
      ctx.textAlign = item.label ? 'right' : 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(item.text, item.label ? areaX + areaW - 14 : spineX + 32, ry + (rowH - 6) / 2, areaW - (item.label ? 180 : 54));
      ctx.restore();
    });
  }

  function drawPropPanel(prop, x, y, w, maxH, stampAge, t, sceneLocalT = 99) {
    if (!prop) return;
    ctx.save();
    const kind = prop.kind || 'terminal';
    const borderCol = prop.status === 'danger' ? THEME.danger
      : prop.status === 'ok' ? THEME.success
      : prop.status === 'warn' ? THEME.warm
      : THEME.accent;

    const lines = (prop.lines || []).slice(0, 7);
    const isPhone = kind === 'chat-phone';
    const isDiagramKind = ['architecture', 'flowchart', 'diff', 'code-editor', 'metric-board', 'timeline'].includes(kind);
    const pw = isPhone ? Math.min(w, IS_PORTRAIT ? 340 : 320) : w;
    const px = isPhone ? x + (w - pw) / 2 : x;

    // Auto-size height tightly to content (diagrams use generous canvas height)
    const rowH = isPhone ? 50 : 42;
    const headerH = isPhone ? 52 : (prop.subtitle ? 64 : 46);
    const footerH = kind === 'approval-card'
      ? (prop.stamp ? 86 : 52)
      : (prop.stamp ? 56 : 20);
    const contentH = isDiagramKind
      ? Math.max(290, maxH * 0.92)
      : (headerH + Math.max(1, lines.length) * rowH + footerH + 14);
    const ph = Math.min(maxH, Math.max(175, contentH));
    const py = y + Math.max(0, (maxH - ph) * (isDiagramKind ? 0.15 : 0.28));

    // Subtle outer glow
    ctx.shadowColor = hexToRgba(borderCol, prop.status === 'danger' ? 0.34 : 0.20);
    ctx.shadowBlur = 24;

    // Base card fill
    const bgGrad = ctx.createLinearGradient(px, py, px, py + ph);
    bgGrad.addColorStop(0, kind === 'evidence-stamp' ? 'rgba(18,26,44,0.95)' : 'rgba(11,19,36,0.94)');
    bgGrad.addColorStop(1, 'rgba(5,10,20,0.97)');
    ctx.fillStyle = bgGrad;
    roundRectPath(ctx, px, py, pw, ph, isPhone ? 28 : 16);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = hexToRgba(borderCol, kind === 'alert' ? (0.65 + 0.3 * Math.abs(Math.sin(t * 6))) : 0.76);
    ctx.lineWidth = kind === 'alert' ? 2.4 : 1.8;
    ctx.stroke();

    // Kind-specific header chrome
    if (isPhone) {
      // Smartphone top speaker notch + status bar
      ctx.fillStyle = '#03060e';
      roundRectPath(ctx, px + pw / 2 - 42, py + 8, 84, 14, 7); ctx.fill();
      ctx.fillStyle = THEME.muted;
      ctx.font = '700 12px "Consolas","Microsoft YaHei",sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(prop.title || 'CHAT', px + 18, py + 36);
      ctx.textAlign = 'right';
      ctx.fillText('5G ●', px + pw - 18, py + 36);
    } else if (kind === 'alert') {
      // Hazard-striped alert banner header
      ctx.save();
      roundRectPath(ctx, px + 2, py + 2, pw - 4, 42, 14);
      ctx.clip();
      ctx.fillStyle = hexToRgba(THEME.danger, 0.22);
      ctx.fillRect(px, py, pw, 44);
      ctx.strokeStyle = hexToRgba(THEME.danger, 0.24);
      ctx.lineWidth = 8;
      for (let sx = -40; sx < pw + 40; sx += 24) {
        ctx.beginPath(); ctx.moveTo(px + sx, py + 44); ctx.lineTo(px + sx + 22, py); ctx.stroke();
      }
      ctx.restore();
      ctx.fillStyle = THEME.danger;
      ctx.font = '900 15px "Microsoft YaHei","Consolas",sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText('▲  ' + (prop.title || 'ALERT'), px + 18, py + 23);
    } else if (kind === 'approval-card' || kind === 'evidence-stamp') {
      ctx.fillStyle = hexToRgba(borderCol, 0.16);
      roundRectPath(ctx, px + 2, py + 2, pw - 4, 42, 14); ctx.fill();
      ctx.fillStyle = borderCol;
      ctx.font = '800 15px "Microsoft YaHei","Consolas",sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      const icon = kind === 'approval-card' ? '◆ ' : '✓ ';
      ctx.fillText(icon + (prop.title || 'APPROVAL'), px + 18, py + 23);
      ctx.fillStyle = hexToRgba(borderCol, 0.24);
      const pillTxt = prop.status === 'ok' ? 'VERIFIED' : prop.status === 'danger' ? 'DENIED' : 'LEASE';
      roundRectPath(ctx, px + pw - 96, py + 11, 80, 24, 99); ctx.fill();
      ctx.fillStyle = borderCol;
      ctx.font = '800 11px "Consolas",sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(pillTxt, px + pw - 56, py + 23);
    } else {
      // terminal / diff / metric-board
      ctx.fillStyle = hexToRgba(borderCol, 0.14);
      roundRectPath(ctx, px + 2, py + 2, pw - 4, 42, 14); ctx.fill();
      [THEME.danger, THEME.warm, THEME.success].forEach((c, i) => {
        ctx.fillStyle = hexToRgba(c, 0.85);
        ctx.beginPath(); ctx.arc(px + 20 + i * 16, py + 23, 4.5, 0, Math.PI * 2); ctx.fill();
      });
      ctx.fillStyle = borderCol;
      ctx.font = '700 15px "Consolas","Microsoft YaHei",sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      const prefix = kind === 'diff' ? 'DIFF · '
        : kind === 'code-editor' ? 'CODE · '
        : kind === 'architecture' ? 'ARCH · '
        : kind === 'flowchart' ? 'FLOW · '
        : kind === 'timeline' ? 'TRACE · '
        : kind === 'metric-board' ? 'KPI · '
        : '$ ';
      const hasLangBadge = Boolean(prop.language && (kind === 'code-editor' || kind === 'diff'));
      const maxTitleW = Math.max(80, pw - 70 - (hasLangBadge ? 98 : 20));
      let headerTitle = prefix + (prop.title || 'SYSTEM');
      while (headerTitle.length > 4 && ctx.measureText(headerTitle).width > maxTitleW) {
        headerTitle = headerTitle.slice(0, -2) + '…';
      }
      ctx.fillText(headerTitle, px + 70, py + 23, maxTitleW);
      if (hasLangBadge) {
        ctx.fillStyle = hexToRgba(borderCol, 0.22);
        roundRectPath(ctx, px + pw - 86, py + 12, 70, 22, 6); ctx.fill();
        ctx.fillStyle = borderCol;
        ctx.font = '800 11px "Consolas",sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(prop.language.toUpperCase(), px + pw - 51, py + 23);
      }
    }

    if (prop.subtitle && !isPhone) {
      ctx.fillStyle = THEME.muted;
      ctx.font = '500 12px "Microsoft YaHei",sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(prop.subtitle, px + 18, py + 54);
    }

    // Subtle animated scanline
    const scanY = py + headerH + ((t * 50) % Math.max(30, ph - headerH - 12));
    ctx.fillStyle = hexToRgba(borderCol, 0.06);
    ctx.fillRect(px + 6, scanY, pw - 12, 2.5);

    // Dispatch specialized rich visual renderers vs structured line renderer
    const padX = 16;
    if (kind === 'architecture') {
      drawArchitecturePropBody(prop, px, py, pw, ph, headerH, footerH, t, sceneLocalT);
    } else if (kind === 'flowchart') {
      drawFlowchartPropBody(prop, px, py, pw, ph, headerH, footerH, t, sceneLocalT);
    } else if (kind === 'diff' || kind === 'code-editor') {
      drawCodeDiffPropBody(prop, px, py, pw, ph, headerH, footerH, t, sceneLocalT);
    } else if (kind === 'metric-board') {
      drawMetricBoardPropBody(prop, px, py, pw, ph, headerH, footerH, t, sceneLocalT);
    } else if (kind === 'timeline') {
      drawTimelinePropBody(prop, px, py, pw, ph, headerH, footerH, t, sceneLocalT);
    } else {
      let cy = py + headerH + 14;
      const fontSize = Math.max(13, Math.min(16, Math.floor(pw / 28)));

      lines.forEach((line, idx) => {
        if (cy + rowH > py + ph - footerH + 14) return;
        const revealP = clamp((sceneLocalT - idx * 0.12) / 0.25, 0, 1);
        ctx.save();
        ctx.globalAlpha = 0.2 + 0.8 * revealP;
        const toneCol = toneToColor(line.tone);

        if (isPhone) {
          const isRight = idx % 2 === 1;
          const bw = pw - padX * 2 - 26;
          const bx = isRight ? px + padX + 26 : px + padX;
          ctx.fillStyle = isRight ? hexToRgba(THEME.accent, 0.22) : 'rgba(255,255,255,0.08)';
          roundRectPath(ctx, bx, cy - 12, bw, rowH - 8, 12); ctx.fill();
          ctx.fillStyle = toneCol;
          ctx.font = '600 ' + (fontSize - 1) + 'px "Microsoft YaHei",sans-serif';
          ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
          const txt = (line.label ? line.label + '：' : '') + line.text;
          ctx.fillText(txt, bx + 12, cy + (rowH - 28) / 2, bw - 22);
        } else {
          ctx.fillStyle = line.tone === 'danger' ? 'rgba(244,63,94,0.16)'
            : line.tone === 'ok' ? 'rgba(16,185,129,0.15)'
            : line.tone === 'warn' ? 'rgba(251,191,36,0.12)'
            : 'rgba(255,255,255,0.05)';
          roundRectPath(ctx, px + padX, cy - 12, pw - padX * 2, rowH - 8, 8);
          ctx.fill();

          if (line.label) {
            ctx.fillStyle = '#9db2d4';
            ctx.font = '600 ' + (fontSize - 1) + 'px "Microsoft YaHei",sans-serif';
            ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
            ctx.fillText(line.label, px + padX + 14, cy + (rowH - 28) / 2);

            ctx.fillStyle = toneCol;
            ctx.font = '700 ' + fontSize + 'px "Consolas","Microsoft YaHei",monospace';
            ctx.textAlign = 'right';
            const maxValW = pw - padX * 2 - 110;
            let txt = line.text;
            while (txt.length > 3 && ctx.measureText(txt).width > maxValW) txt = txt.slice(0, -2) + '…';
            ctx.fillText(txt, px + pw - padX - 12, cy + (rowH - 28) / 2);
          } else {
            ctx.fillStyle = toneCol;
            ctx.font = '600 ' + fontSize + 'px "Consolas","Microsoft YaHei",monospace';
            ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
            const maxLineW = pw - padX * 2 - 26;
            let txt = (kind === 'terminal' ? '> ' : '') + line.text;
            while (txt.length > 3 && ctx.measureText(txt).width > maxLineW) txt = txt.slice(0, -2) + '…';
            ctx.fillText(txt, px + padX + 14, cy + (rowH - 28) / 2);
            if (kind === 'terminal' && idx === lines.length - 1 && Math.floor(t * 2.5) % 2 === 0) {
              const tw = ctx.measureText(txt).width;
              ctx.fillStyle = borderCol;
              ctx.fillRect(px + padX + 18 + tw, cy - 4, 8, fontSize);
            }
          }
        }
        ctx.restore();
        cy += rowH;
      });
    }

    // Approval-card action footer bar
    if (kind === 'approval-card') {
      const fy = py + ph - 40;
      const halfW = (pw - padX * 2 - 10) / 2;
      ctx.fillStyle = prop.status === 'danger' ? hexToRgba(THEME.danger, 0.34) : 'rgba(255,255,255,0.06)';
      roundRectPath(ctx, px + padX, fy, halfW, 28, 7); ctx.fill();
      ctx.fillStyle = prop.status === 'danger' ? '#fda4af' : '#94a8c8';
      ctx.font = '700 12px "Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('驳回越界', px + padX + halfW / 2, fy + 14);

      ctx.fillStyle = prop.status === 'ok' ? hexToRgba(THEME.success, 0.34) : hexToRgba(THEME.accent, 0.18);
      roundRectPath(ctx, px + padX + halfW + 10, fy, halfW, 28, 7); ctx.fill();
      ctx.fillStyle = prop.status === 'ok' ? '#6ee7b7' : '#bae6fd';
      ctx.fillText(prop.status === 'ok' ? '✓ 已批准租约' : '批准一次性租约', px + padX + halfW + 10 + halfW / 2, fy + 14);
    }

    // Animated rubber stamp slam!
    if (prop.stamp) {
      const slamP = clamp(stampAge / 0.22, 0, 1);
      const stampScale = lerp(1.95, 1.0, easeOutCubic(slamP));
      ctx.save();
      ctx.translate(px + pw - 96, py + ph - (kind === 'approval-card' ? 66 : 34));
      ctx.rotate(-0.11);
      ctx.scale(stampScale, stampScale);
      ctx.globalAlpha = clamp(slamP * 1.4, 0.2, 0.96);
      ctx.strokeStyle = borderCol;
      ctx.lineWidth = 3;
      ctx.fillStyle = hexToRgba(borderCol, 0.18);
      ctx.font = '800 15px "Consolas","Microsoft YaHei",sans-serif';
      const sw = Math.max(118, ctx.measureText(prop.stamp).width + 26);
      roundRectPath(ctx, -sw / 2, -18, sw, 36, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = borderCol;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(prop.stamp, 0, 1);
      ctx.restore();
    }
    ctx.restore();
  }

  // ==================== FULL-FRAME TITLE / CHAPTER / END CARDS ====================
  function drawCinematicCard(card, localT, isEnd = false) {
    drawEnvironment(isEnd ? 'morning-office' : 'terminal-hud', isEnd ? 'hopeful' : 'dramatic', localT);
    // Dark cinema backdrop vignette
    ctx.fillStyle = 'rgba(4,7,16,0.68)';
    ctx.fillRect(0, 0, W, H);

    const p = easeOutCubic(clamp(localT / 0.45, 0, 1));
    ctx.save();
    ctx.globalAlpha = p;
    ctx.translate(W / 2, H / 2 + (1 - p) * 24);

    // Accent bar (warm amber flashback accent on Recap cards)
    const barCol = card.isRecap ? THEME.warm : THEME.accent;
    ctx.fillStyle = barCol;
    roundRectPath(ctx, -36, -112, 72, 4, 2);
    ctx.fill();

    // Kicker
    ctx.fillStyle = barCol;
    ctx.font = '800 ' + (IS_PORTRAIT ? 18 : 16) + 'px "Consolas","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(card.kicker || '', 0, -76);

    // Main title
    ctx.fillStyle = '#ffffff';
    const titleSize = IS_PORTRAIT ? 44 : 54;
    ctx.font = '900 ' + titleSize + 'px "Microsoft YaHei","PingFang SC",sans-serif';
    const tLines = wrapLines(ctx, card.title || '', W * 0.82, 2);
    tLines.forEach((line, idx) => {
      ctx.fillText(line, 0, -14 + idx * (titleSize + 12));
    });

    // Subtitle
    if (card.subtitle) {
      ctx.fillStyle = THEME.muted;
      ctx.font = '500 ' + (IS_PORTRAIT ? 22 : 23) + 'px "Microsoft YaHei",sans-serif';
      const subLines = wrapLines(ctx, card.subtitle, W * 0.78, 2);
      const subBaseY = tLines.length > 1 ? 82 : 54;
      subLines.forEach((line, idx) => {
        ctx.fillText(line, 0, subBaseY + idx * 32);
      });
    }

    if (isEnd && card.cliffhanger) {
      const pulse = 0.78 + 0.22 * Math.sin(localT * 5.2);
      ctx.save();
      ctx.globalAlpha = p * pulse;
      const pillY = tLines.length > 1 ? 128 : 108;
      ctx.fillStyle = hexToRgba(THEME.warm, 0.18);
      roundRectPath(ctx, -108, pillY - 14, 216, 28, 99); ctx.fill();
      ctx.strokeStyle = hexToRgba(THEME.warm, 0.85); ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = '#fde68a';
      ctx.font = '800 13px "Microsoft YaHei","Consolas",sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('▶  未完待续 · 下集悬念', 0, pillY);
      ctx.restore();
      ctx.fillStyle = '#fef3c7';
      ctx.font = '700 ' + (IS_PORTRAIT ? 20 : 21) + 'px "Microsoft YaHei",sans-serif';
      const cLines = wrapLines(ctx, card.cliffhanger, W * 0.76, 2);
      const cBaseY = (tLines.length > 1 ? 166 : 146);
      cLines.forEach((line, idx) => ctx.fillText(line, 0, cBaseY + idx * 30));
    } else if (isEnd && card.credits) {
      ctx.fillStyle = hexToRgba(THEME.accent, 0.85);
      ctx.font = '600 16px "Consolas","Microsoft YaHei",sans-serif';
      ctx.fillText(card.credits, 0, 148);
    }
    ctx.restore();
  }

  // ==================== BROADCAST SUBTITLES & SLATE HUD ====================
  function drawBroadcastHud(state, t) {
    const { scene, beat, beatLocalT } = state;
    // Cinema letterbox bars on 16:9
    if (!IS_PORTRAIT) {
      ctx.fillStyle = 'rgba(2,4,10,0.84)';
      ctx.fillRect(0, 0, W, 38);
      ctx.fillRect(0, H - 34, W, 34);
    }

    // Top-left Scene Slate / Timecode:
    // - In pure-human mode: show a sleek minimal cinema Time & Location Super ONLY during the first 2.4s of a scene (auto-fades out!)
    // - In character/hybrid/explainer mode: show the full broadcast ACT slate & timecode
    const topY = IS_PORTRAIT ? 52 : 56;
    if (DRAMA_MODE === 'pure-human') {
      const sceneLocalT = state.sceneLocalT ?? 99;
      if (sceneLocalT < 2.4 && (scene.timecode || scene.location || scene.title)) {
        const fadeIn = easeOutCubic(clamp(sceneLocalT / 0.30, 0, 1));
        const fadeOut = sceneLocalT > 1.85 ? 1 - clamp((sceneLocalT - 1.85) / 0.55, 0, 1) : 1;
        const superAlpha = fadeIn * fadeOut;
        if (superAlpha > 0.02) {
          ctx.save();
          ctx.globalAlpha = superAlpha;
          const parts = [scene.timecode, scene.location || scene.title].filter(Boolean);
          const label = parts.join('  ·  ');
          ctx.font = '700 14px "Consolas","Microsoft YaHei",sans-serif';
          const sw = Math.min(W - 48, ctx.measureText(label).width + 32);
          ctx.fillStyle = 'rgba(5,9,18,0.68)';
          roundRectPath(ctx, 24, topY, sw, 30, 8);
          ctx.fill();
          ctx.fillStyle = THEME.accent;
          ctx.fillRect(24, topY + 5, 3, 20);
          ctx.fillStyle = '#eef4ff';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, 38, topY + 15.5, sw - 22);
          ctx.restore();
        }
      }
    } else {
      ctx.save();
      const slateBg = 'rgba(6,11,22,0.72)';
      ctx.font = '700 14px "Consolas","Microsoft YaHei",sans-serif';
      const slateLabel = 'ACT ' + String(scene.index).padStart(2, '0') + '  ·  ' + scene.title + (scene.location ? '  |  ' + scene.location : '');
      const sw = Math.min(W - 48, ctx.measureText(slateLabel).width + 36);
      ctx.fillStyle = slateBg;
      roundRectPath(ctx, 24, topY, sw, 32, 99);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(THEME.accent, 0.45);
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = THEME.accent;
      ctx.beginPath();
      ctx.arc(40, topY + 16, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e8f0ff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(slateLabel, 54, topY + 17, sw - 40);

      // Top-right Timecode pill
      if (scene.timecode) {
        const tw = ctx.measureText(scene.timecode).width + 32;
        ctx.fillStyle = slateBg;
        roundRectPath(ctx, W - 24 - tw, topY, tw, 32, 99);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.15)';
        ctx.stroke();
        ctx.fillStyle = THEME.muted;
        ctx.textAlign = 'center';
        ctx.fillText(scene.timecode, W - 24 - tw / 2, topY + 17);
      }
      ctx.restore();
    }

    // Floating Dramatic Callout Badge (budget-capped in pure-human mode to <=3 peak beats)
    if (beat.callout) {
      const pop = easeOutCubic(clamp(beatLocalT / 0.28, 0, 1));
      ctx.save();
      ctx.globalAlpha = pop;
      const badgeY = topY + (DRAMA_MODE === 'pure-human' && (state.sceneLocalT ?? 99) >= 2.4 ? 0 : 44) + (1 - pop) * 14;
      ctx.font = '800 16px "Consolas","Microsoft YaHei",sans-serif';
      const bw = ctx.measureText(beat.callout).width + 34;
      ctx.fillStyle = hexToRgba(THEME.accent, 0.22);
      roundRectPath(ctx, 24, badgeY, bw, 34, 8);
      ctx.fill();
      ctx.strokeStyle = THEME.accent;
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(beat.callout, 41, badgeY + 18);
      ctx.restore();
    }

    // Kinetic Impact Text Slam (budget-capped in pure-human mode to <=2 peak climax beats)
    if (beat.impactText && beatLocalT < 1.35) {
      const inP = easeOutCubic(clamp(beatLocalT / 0.18, 0, 1));
      const outP = beatLocalT > 1.0 ? 1 - clamp((beatLocalT - 1.0) / 0.35, 0, 1) : 1;
      const slamScale = lerp(2.05, 1.0, inP);
      const impactCol = beat.emotion === 'angry' || beat.emotion === 'shocked' ? THEME.danger
        : beat.emotion === 'proud' || beat.emotion === 'relieved' ? THEME.success
        : THEME.warm;
      ctx.save();
      ctx.globalAlpha = inP * outP * 0.96;
      const propVisible = Boolean(state.prop && !['close-up', 'split-screen', 'kinetic-title'].includes(beat.shot));
      const impactX = propVisible && !IS_PORTRAIT ? W * 0.28 : W * 0.5;
      const minSafeImpactY = topY + 36 + (beat.callout ? 44 : 0) + 38;
      const impactY = Math.max(minSafeImpactY, IS_PORTRAIT ? H * 0.15 : H * 0.185);
      ctx.translate(impactX, impactY);
      ctx.rotate(-0.035);
      ctx.scale(slamScale, slamScale);
      ctx.font = '900 ' + (IS_PORTRAIT ? 40 : 44) + 'px "Microsoft YaHei","PingFang SC",sans-serif';
      const tw = ctx.measureText(beat.impactText).width;
      // Angled slash plate behind kinetic text
      ctx.fillStyle = 'rgba(4,8,18,0.88)';
      roundRectPath(ctx, -tw / 2 - 28, -32, tw + 56, 64, 12);
      ctx.fill();
      ctx.strokeStyle = impactCol;
      ctx.lineWidth = 2.8;
      ctx.stroke();
      ctx.shadowColor = hexToRgba(impactCol, 0.72);
      ctx.shadowBlur = 22;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(beat.impactText, 0, 2);
      ctx.restore();
    }

    // Kinetic-title renders the spoken line as the centerpiece card, so skip redundant bottom subtitle box
    if (beat.shot === 'kinetic-title') return;

    // Bottom Broadcast Subtitle Bar with Crisp Cinema Outline & Voice-Synced Highlight
    const speakerChar = CHAR_MAP[beat.speaker];
    const speakerName = speakerChar ? speakerChar.name : (beat.speaker === 'narrator' ? '旁白' : beat.speaker);
    const accentCol = speakerChar ? speakerChar.accentColor : THEME.accent;

    ctx.save();
    const maxSubW = IS_PORTRAIT ? W * 0.90 : W * 0.78;
    const subFontSize = IS_PORTRAIT ? 28 : 26;
    ctx.font = '800 ' + subFontSize + 'px "Microsoft YaHei","PingFang SC",sans-serif';
    const lines = wrapLines(ctx, beat.subtitle, maxSubW - 56, 2);
    const maxLineW = lines.reduce((m, l) => Math.max(m, ctx.measureText(l).width), 0);
    const subW = clamp(maxLineW + 76, IS_PORTRAIT ? W * 0.54 : W * 0.36, maxSubW);
    const lineH = subFontSize + 10;
    const boxH = lines.length * lineH + 24;
    const boxX = (W - subW) / 2;
    const boxY = (IS_PORTRAIT ? H - 146 : H - 48) - boxH;

    // Subtle cinema lower vignette behind subtitle for legibility
    const subVig = ctx.createLinearGradient(0, boxY - 32, 0, H);
    subVig.addColorStop(0, 'rgba(2,4,10,0)');
    subVig.addColorStop(1, 'rgba(2,4,10,0.58)');
    ctx.fillStyle = subVig;
    ctx.fillRect(0, boxY - 32, W, H - (boxY - 32));

    // Sleek compact frosted cinema subtitle plate
    const plateGrad = ctx.createLinearGradient(boxX, boxY, boxX, boxY + boxH);
    plateGrad.addColorStop(0, 'rgba(6,11,24,0.82)');
    plateGrad.addColorStop(1, 'rgba(3,6,14,0.92)');
    ctx.fillStyle = plateGrad;
    roundRectPath(ctx, boxX, boxY, subW, boxH, 14);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(accentCol, 0.56);
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Speaker pill sitting on top-left of subtitle bar
    ctx.font = '800 14px "Microsoft YaHei",sans-serif';
    const pillW = Math.max(66, ctx.measureText(speakerName).width + 26);
    ctx.fillStyle = accentCol;
    roundRectPath(ctx, boxX + 16, boxY - 14, pillW, 26, 99);
    ctx.fill();
    ctx.fillStyle = '#050814';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(speakerName, boxX + 16 + pillW / 2, boxY - 1);

    // Progressive voice-synced highlight + warm gold emphasis keyword rendering
    const emphasisTokens = [];
    if (Array.isArray(beat.emphasis)) {
      beat.emphasis.forEach(kw => { if (kw && typeof kw === 'string') emphasisTokens.push(kw); });
    }
    const autoQuoteRe = /[「“]([^」”]{1,16})[」”]|(\\d+(?:\\.\\d+)?%)/gu;
    let qm;
    while ((qm = autoQuoteRe.exec(String(beat.subtitle || ''))) !== null) {
      emphasisTokens.push(qm[0]);
    }
    const progress = clamp(beatLocalT / Math.max(0.2, beat.speechDurationSec), 0, 1);
    const totalChars = lines.reduce((acc, l) => acc + Array.from(l).length, 0);
    const spokenChars = Math.ceil(progress * totalChars);
    ctx.font = '800 ' + subFontSize + 'px "Microsoft YaHei","PingFang SC",sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    let seen = 0;
    lines.forEach((line, idx) => {
      const ly = boxY + 20 + idx * lineH + subFontSize * 0.36;
      const lw = ctx.measureText(line).width;
      const lx = boxX + (subW - lw) / 2;
      const chars = Array.from(line);
      const split = clamp(spokenChars - seen, 0, chars.length);
      seen += chars.length;

      // Mark emphasized character indices in this line
      const emphFlags = new Array(chars.length).fill(false);
      if (emphasisTokens.length > 0) {
        emphasisTokens.forEach(tok => {
          const tChars = Array.from(tok);
          if (!tChars.length) return;
          for (let i = 0; i <= chars.length - tChars.length; i++) {
            let ok = true;
            for (let j = 0; j < tChars.length; j++) {
              if (chars[i + j] !== tChars[j]) { ok = false; break; }
            }
            if (ok) {
              for (let j = 0; j < tChars.length; j++) emphFlags[i + j] = true;
            }
          }
        });
      }

      // Crisp dark outline pass
      ctx.strokeStyle = 'rgba(2,5,12,0.94)';
      ctx.lineWidth = 4.5;
      ctx.strokeText(line, lx, ly);

      // Render contiguous style runs (spoken normal, spoken emphasis gold, remaining)
      let curX = lx;
      let runStart = 0;
      const styleOf = (i) => {
        if (emphFlags[i]) return i < split ? '#fde047' : 'rgba(253,224,71,0.82)';
        return i < split ? '#ffffff' : 'rgba(226,238,255,0.80)';
      };
      while (runStart < chars.length) {
        const col = styleOf(runStart);
        let runEnd = runStart + 1;
        while (runEnd < chars.length && styleOf(runEnd) === col) runEnd += 1;
        const seg = chars.slice(runStart, runEnd).join('');
        ctx.fillStyle = col;
        ctx.fillText(seg, curX, ly);
        curX += ctx.measureText(seg).width;
        runStart = runEnd;
      }
    });
    ctx.restore();
  }

  // ==================== MAIN FRAME RENDERER & SMOOTH CROSS-DISSOLVE COMPOSITOR ====================
  let transCanvas = null;
  let transCtx = null;
  function getTransCanvas() {
    if (!transCanvas) {
      transCanvas = document.createElement('canvas');
      transCanvas.width = W;
      transCanvas.height = H;
      transCtx = transCanvas.getContext('2d', { alpha: false });
    }
    return { transCanvas, transCtx };
  }

  function drawCompactVoicePill(speakerChar, beat, mouthOpen, t) {
    const name = speakerChar ? speakerChar.name : (beat.speaker === 'narrator' ? '旁白' : beat.speaker);
    const accent = speakerChar ? speakerChar.accentColor : THEME.accent;
    ctx.save();
    const topY = IS_PORTRAIT ? 96 : 100;
    const pillW = 166;
    const pillH = 34;
    const px = W - 24 - pillW;
    ctx.fillStyle = 'rgba(6,11,22,0.82)';
    roundRectPath(ctx, px, topY, pillW, pillH, 99); ctx.fill();
    ctx.strokeStyle = hexToRgba(accent, 0.72);
    ctx.lineWidth = 1.4; ctx.stroke();
    ctx.fillStyle = accent;
    ctx.beginPath(); ctx.arc(px + 16, topY + pillH / 2, 4.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#eef6ff';
    ctx.font = '700 13px "Microsoft YaHei",sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(name, px + 28, topY + pillH / 2, 66);
    // 9 live audio spectrum bars
    for (let i = 0; i < 9; i++) {
      const h = 4 + (0.15 + mouthOpen * 0.85) * (6 + 10 * Math.abs(Math.sin(t * 14 + i * 0.85)));
      ctx.fillStyle = hexToRgba(accent, 0.85);
      roundRectPath(ctx, px + 102 + i * 6, topY + (pillH - h) / 2, 3.5, h, 2); ctx.fill();
    }
    ctx.restore();
  }

  function drawForegroundAtmosphere(scene, beat, t, camX, camY) {
    ctx.save();
    // Soft out-of-focus foreground bokeh orbs at 1.7x parallax for cinematic depth-of-field
    const colA = scene.mood === 'alert' ? THEME.danger : (scene.mood === 'hopeful' || scene.mood === 'triumph' ? THEME.warm : THEME.accent);
    for (let i = 0; i < 6; i++) {
      const bx = ((hash(i * 47 + 7) * W) + Math.sin(t * 0.4 + i) * 28 + camX * 1.7 + W) % W;
      const by = (i % 2 === 0 ? H * (0.06 + hash(i * 19) * 0.22) : H * (0.72 + hash(i * 23) * 0.22)) + camY * 1.5;
      const br = 26 + hash(i * 31) * 44;
      const bg = ctx.createRadialGradient(bx, by, 2, bx, by, br);
      bg.addColorStop(0, hexToRgba(i % 2 === 0 ? colA : THEME.secondary, 0.11));
      bg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = bg;
      ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill();
    }
    // Subtle diagonal volumetric cinema light beam on select dramatic settings
    if (['city-rooftop', 'executive-office', 'morning-office', 'rainy-alley', 'hospital-corridor'].includes(scene.setting)) {
      const beam = ctx.createLinearGradient(W * 0.08, 0, W * 0.56, H);
      beam.addColorStop(0, hexToRgba(colA, 0.09));
      beam.addColorStop(0.6, hexToRgba(colA, 0.02));
      beam.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = beam;
      ctx.beginPath();
      ctx.moveTo(W * 0.05, 0); ctx.lineTo(W * 0.34, 0);
      ctx.lineTo(W * 0.66, H); ctx.lineTo(W * 0.24, H);
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }

  function renderSceneBody(state, t) {
    const { scene, beat, prop, stampAge, beatLocalT, sceneLocalT } = state;
    const beatP = clamp(beatLocalT / Math.max(0.25, beat.durationSec), 0, 1);

    // Camera transform + zoom-in scene transition + dutch tilt + dramatic push
    let camScale = 1.0;
    let camX = 0;
    let camY = 0;
    let camRot = 0;
    if (beat.camera === 'push-in') camScale = lerp(1.0, 1.08, easeInOut(beatP));
    else if (beat.camera === 'dramatic-push') camScale = lerp(1.0, 1.15, easeOutCubic(clamp(beatP * 1.6, 0, 1)));
    else if (beat.camera === 'pull-out') camScale = lerp(1.09, 1.0, easeInOut(beatP));
    else if (beat.camera === 'pan-left') camX = lerp(26, -26, easeInOut(beatP));
    else if (beat.camera === 'pan-right') camX = lerp(-26, 26, easeInOut(beatP));
    else if (beat.camera === 'dutch-left') { camRot = -0.042; camScale = 1.06; }
    else if (beat.camera === 'dutch-right') { camRot = 0.042; camScale = 1.06; }
    else if (beat.camera === 'shake' && beatLocalT < 0.45) {
      const decay = 1 - beatLocalT / 0.45;
      camX = Math.sin(beatLocalT * 65) * 11 * decay;
      camY = Math.cos(beatLocalT * 54) * 7 * decay;
    }
    if (sceneLocalT < 0.32 && scene.transition === 'zoom-in') {
      camScale *= lerp(1.22, 1.0, easeOutCubic(sceneLocalT / 0.32));
    }
    if (stampAge < 0.25) {
      const d = 1 - stampAge / 0.25;
      camX += Math.sin(stampAge * 85) * 7 * d;
      camY += Math.cos(stampAge * 72) * 5 * d;
    }

    // 1. Smart speaker + addressee pairing (compute early so virtual multi-camera keyframes can track speakerSide!)
    const isNarrator = beat.speaker === 'narrator' || !CHAR_MAP[beat.speaker];
    const actualSpeakerChar = isNarrator ? null : CHAR_MAP[beat.speaker];
    const stageChar = actualSpeakerChar
      || (beat.target && CHAR_MAP[beat.target])
      || scene.beats.map(b => CHAR_MAP[b.speaker]).find(Boolean)
      || spec.characters[0]
      || null;
    const speakerChar = stageChar;
    let partnerChar = beat.target && CHAR_MAP[beat.target] ? CHAR_MAP[beat.target] : null;
    if (!partnerChar && speakerChar) {
      const beatIdx = scene.beats.indexOf(beat);
      for (let i = beatIdx - 1; i >= 0; i--) {
        const cid = scene.beats[i].speaker;
        if (cid !== speakerChar.id && CHAR_MAP[cid]) { partnerChar = CHAR_MAP[cid]; break; }
      }
      if (!partnerChar) {
        for (let i = beatIdx + 1; i < scene.beats.length; i++) {
          const cid = scene.beats[i].speaker;
          if (cid !== speakerChar.id && CHAR_MAP[cid]) { partnerChar = CHAR_MAP[cid]; break; }
        }
      }
      if (!partnerChar) partnerChar = spec.characters.find(c => c.id !== speakerChar.id) || null;
    }
    let primaryChar = speakerChar;
    let secondaryChar = partnerChar;
    if (primaryChar && secondaryChar) {
      const idxA = spec.characters.findIndex(c => c.id === primaryChar.id);
      const idxB = spec.characters.findIndex(c => c.id === secondaryChar.id);
      if (idxA > idxB) { [primaryChar, secondaryChar] = [secondaryChar, primaryChar]; }
    }
    const speakerSide = (speakerChar && primaryChar && speakerChar.id === primaryChar.id)
      ? -1
      : (speakerChar && secondaryChar && speakerChar.id === secondaryChar.id ? 1 : 0);

    // 2. Background Environment (AI/workspace keyframe backdrop with virtual multi-camera OR illustrated stage)
    const beatSpecificImg = loadedImages[beat.id] || null;
    const sceneLevelImg = !beatSpecificImg ? (loadedImages[scene.id] || null) : null;
    const keyframeImg = beatSpecificImg || sceneLevelImg;
    if (keyframeImg) {
      drawKeyframeBackdrop(keyframeImg, beat, scene, t, sceneLocalT, beatLocalT, {
        isSceneLevel: Boolean(sceneLevelImg),
        speakerSide
      });
    } else {
      drawEnvironment(scene.setting, scene.mood, t, camX, camY);
    }

    ctx.save();
    ctx.translate(W / 2 + camX, H / 2 + camY);
    if (camRot !== 0) ctx.rotate(camRot);
    ctx.scale(camScale, camScale);
    ctx.translate(-W / 2, -H / 2);

    const rawMouthOpen = sampleMouthOpen(beat, t);
    const charMouthOpen = isNarrator ? 0 : rawMouthOpen;
    const charSpeaking = !isNarrator;
    const listenerEmotion = beat.emotion === 'angry' || beat.emotion === 'shocked'
      ? 'anxious'
      : (beat.emotion === 'proud' || beat.emotion === 'relieved' ? 'relieved' : 'thinking');
    let shot = beat.shot;
    if (isNarrator && shot === 'picture-in-picture' && prop) {
      shot = 'full-stage';
    }
    const scaleBase = IS_PORTRAIT ? 1.08 : 1.04;
    const defaultShowPlate = DRAMA_MODE !== 'character' && DRAMA_MODE !== 'pure-human';
    const introSupers = [];
    const drawStagedChar = (ch, x, y, sc, opts, isActiveForBlocking = false) => {
      if (!ch) return;
      const mergedOpts = {
        showNameplate: defaultShowPlate,
        listeningToEmotion: opts.speaking ? null : beat.emotion,
        ...opts
      };
      let fx = x, fy = y, fsc = sc;
      if (isActiveForBlocking && beat.blocking && beat.blocking !== 'hold') {
        const blk = computeBlockingTransform(beat.blocking, beatP, mergedOpts.facing || 1, t);
        fx = x + blk.dx;
        fy = y + blk.dy;
        fsc = sc * blk.dScale;
        mergedOpts.facing = (mergedOpts.facing || 1) * blk.facingMult;
      }
      drawCharacter(ch, fx, fy, fsc, mergedOpts);
      if ((DRAMA_MODE === 'character' || DRAMA_MODE === 'pure-human') && !keyframeImg && !mergedOpts.silhouette && FIRST_APPEARANCE_BEAT[ch.id] === beat.id && beatLocalT < 2.2) {
        introSupers.push({ ch, fx, fy, fsc });
      }
    };
    const isCompactClue = (DRAMA_MODE === 'character' || DRAMA_MODE === 'pure-human')
      && Boolean(prop)
      && !['architecture', 'flowchart'].includes(prop.kind)
      && !(Array.isArray(prop.code) && prop.code.length > 4)
      && !(Array.isArray(prop.lines) && prop.lines.length > 4)
      && ['establishing', 'two-shot', 'medium', 'over-shoulder', 'close-up', 'extreme-close-up', 'low-angle'].includes(shot);
    const drawCompactCornerClue = (pObj) => {
      if (!pObj) return;
      const inP = easeOutCubic(clamp(beatLocalT / 0.24, 0, 1));
      const cw = IS_PORTRAIT ? Math.min(340, W * 0.84) : Math.min(316, W * 0.25);
      const ch = IS_PORTRAIT ? Math.min(180, H * 0.20) : Math.min(196, H * 0.28);
      const rightMargin = camScale > 1.02 ? 68 : 28;
      const cx = IS_PORTRAIT ? (W - cw) / 2 : (W - cw - rightMargin + (1 - inP) * 24);
      const cy = IS_PORTRAIT ? H * 0.13 : (camScale > 1.02 ? H * 0.14 : H * 0.12);
      const trimmed = { ...pObj, lines: Array.isArray(pObj.lines) ? pObj.lines.slice(0, 3) : pObj.lines };
      ctx.save();
      ctx.globalAlpha = inP;
      drawPropPanel(trimmed, cx, cy, cw, ch, stampAge, t, sceneLocalT);
      ctx.restore();
    };

    if (keyframeImg && shot !== 'kinetic-title' && shot !== 'full-stage' && shot !== 'prop-insert') {
      // Full-bleed live-action AI/workspace keyframe image owns the frame; float compact diegetic evidence card ONLY on active evidence beats
      if (prop) {
        drawCompactCornerClue(prop);
      }
    } else if (shot === 'full-stage') {
      // Full-canvas motion-graphic visual stage (zero cartoon avatar clutter!)
      ctx.fillStyle = 'rgba(3,7,16,0.52)';
      ctx.fillRect(0, 0, W, H);
      const heroProp = prop || {
        kind: 'metric-board',
        title: scene.title || spec.title,
        status: 'info',
        lines: [
          { label: beat.callout || 'SCENE', text: beat.subtitle, tone: 'info' },
          { label: 'ACT ' + String(scene.index).padStart(2, '0'), text: scene.location || spec.title, tone: 'ok' }
        ]
      };
      const pw = IS_PORTRAIT ? W * 0.90 : W * 0.84;
      const ph = IS_PORTRAIT ? H * 0.56 : H * 0.58;
      const px = (W - pw) / 2;
      const py = IS_PORTRAIT ? H * 0.16 : H * 0.155;
      drawPropPanel(heroProp, px, py, pw, ph, stampAge, t, sceneLocalT);
    } else if (shot === 'kinetic-title') {
      // Full-frame motion-graphics kinetic typography card
      ctx.fillStyle = 'rgba(3,6,15,0.68)';
      ctx.fillRect(0, 0, W, H);
      const pop = easeOutCubic(clamp(beatLocalT / 0.32, 0, 1));
      const accent = speakerChar ? speakerChar.accentColor : THEME.accent;
      ctx.save();
      ctx.globalAlpha = pop;
      ctx.translate(W / 2, H * 0.48 + (1 - pop) * 18);
      const headline = beat.impactText || beat.callout || scene.title;
      if (headline) {
        ctx.fillStyle = accent;
        roundRectPath(ctx, -46 * pop, -124, 92 * pop, 4, 2); ctx.fill();
        ctx.font = '900 ' + (IS_PORTRAIT ? 34 : 42) + 'px "Microsoft YaHei","PingFang SC",sans-serif';
        ctx.fillStyle = accent;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(headline, 0, -80, W * 0.84);
      }
      ctx.font = '900 ' + (IS_PORTRAIT ? 36 : 44) + 'px "Microsoft YaHei","PingFang SC",sans-serif';
      const qLines = wrapLines(ctx, beat.subtitle, W * 0.78, 3);
      ctx.shadowColor = hexToRgba(accent, 0.35);
      ctx.shadowBlur = 18;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      qLines.forEach((ql, qi) => ctx.fillText(ql, 0, -4 + qi * (IS_PORTRAIT ? 48 : 56)));
      ctx.shadowBlur = 0;
      const spkName = speakerChar ? speakerChar.name : (beat.speaker === 'narrator' ? '旁白' : beat.speaker);
      ctx.font = '700 15px "Consolas","Microsoft YaHei",sans-serif';
      ctx.fillStyle = THEME.muted;
      ctx.fillText('— ' + spkName, 0, qLines.length * 52 + 28);
      ctx.restore();
    } else if (shot === 'spotlight' && speakerChar) {
      // Deepened dramatic stage + volumetric overhead spotlight cone
      ctx.fillStyle = 'rgba(2,4,10,0.64)';
      ctx.fillRect(0, 0, W, H);
      const spotX = prop && !IS_PORTRAIT ? W * 0.28 : W * 0.5;
      const coneGrad = ctx.createLinearGradient(spotX, 0, spotX, H * 0.85);
      coneGrad.addColorStop(0, hexToRgba(speakerChar.accentColor || THEME.accent, 0.34));
      coneGrad.addColorStop(0.65, hexToRgba(speakerChar.accentColor || THEME.accent, 0.08));
      coneGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = coneGrad;
      ctx.beginPath();
      ctx.moveTo(spotX - 42, 0); ctx.lineTo(spotX + 42, 0);
      ctx.lineTo(spotX + 260, H); ctx.lineTo(spotX - 260, H);
      ctx.closePath(); ctx.fill();
      drawStagedChar(speakerChar, spotX, H * (IS_PORTRAIT ? 0.52 : 0.52), scaleBase * (prop && !IS_PORTRAIT ? 1.12 : 1.32), {
        facing: 1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false
      }, true);
      if (prop && !IS_PORTRAIT) {
        drawPropPanel(prop, W * 0.52, H * 0.16, W * 0.43, H * 0.55, stampAge, t, sceneLocalT);
      } else if (prop && IS_PORTRAIT) {
        drawPropPanel(prop, W * 0.07, H * 0.14, W * 0.86, H * 0.28, stampAge, t, sceneLocalT);
      }
    } else if (shot === 'picture-in-picture' && prop) {
      // Large hero visual + sleek glassmorphic corner PIP speaker card
      const pw = IS_PORTRAIT ? W * 0.88 : W * 0.65;
      const ph = IS_PORTRAIT ? H * 0.44 : H * 0.57;
      const px = IS_PORTRAIT ? (W - pw) / 2 : W * 0.05;
      const py = IS_PORTRAIT ? H * 0.15 : H * 0.16;
      drawPropPanel(prop, px, py, pw, ph, stampAge, t, sceneLocalT);
      if (speakerChar) {
        const pipW = IS_PORTRAIT ? 210 : 240;
        const pipH = IS_PORTRAIT ? 220 : 250;
        const pipX = IS_PORTRAIT ? W - pipW - 24 : W * 0.74;
        const pipY = IS_PORTRAIT ? H * 0.61 : H * 0.34;
        const accent = speakerChar.accentColor || THEME.accent;
        ctx.save();
        roundRectPath(ctx, pipX, pipY, pipW, pipH, 18);
        ctx.fillStyle = 'rgba(7,13,26,0.92)'; ctx.fill();
        ctx.save(); ctx.clip();
        const pipPortrait = loadedCharRefs[speakerChar.id] && !loadedCharRefAlpha[speakerChar.id] ? loadedCharRefs[speakerChar.id] : null;
        if (pipPortrait) {
          const ps = Math.max(pipW / (pipPortrait.naturalWidth || 1), pipH / (pipPortrait.naturalHeight || 1));
          const pwImg = (pipPortrait.naturalWidth || pipW) * ps;
          const phImg = (pipPortrait.naturalHeight || pipH) * ps;
          ctx.drawImage(pipPortrait, pipX + (pipW - pwImg) / 2, pipY + (pipH - phImg) / 2, pwImg, phImg);
        } else {
          drawCharacter(speakerChar, pipX + pipW / 2, pipY + pipH * 0.60, 0.72, {
            facing: -1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false, showNameplate: false
          });
        }
        ctx.restore();
        ctx.strokeStyle = hexToRgba(accent, 0.65 + charMouthOpen * 0.35);
        ctx.lineWidth = 2.4;
        roundRectPath(ctx, pipX, pipY, pipW, pipH, 18); ctx.stroke();
        ctx.fillStyle = 'rgba(4,8,18,0.86)';
        roundRectPath(ctx, pipX + 12, pipY + pipH - 32, pipW - 24, 24, 99); ctx.fill();
        ctx.fillStyle = '#f1f5ff';
        ctx.font = '700 13px "Microsoft YaHei",sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(speakerChar.name, pipX + pipW / 2, pipY + pipH - 20);
        ctx.restore();
      }
    } else if (shot === 'extreme-close-up' && speakerChar) {
      // Dramatic cinema horizontal eye/expression cutaway band
      ctx.fillStyle = 'rgba(2,4,10,0.86)';
      ctx.fillRect(0, 0, W, H);
      const bandY = H * 0.22;
      const bandH = H * 0.48;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, bandY, W, bandH);
      ctx.clip();
      drawEnvironment(scene.setting, scene.mood, t, camX * 1.4, camY * 1.4);
      ctx.fillStyle = 'rgba(2,5,14,0.34)';
      ctx.fillRect(0, bandY, W, bandH);
      // High-tension diagonal speed/energy lines
      ctx.strokeStyle = hexToRgba(speakerChar.accentColor || THEME.accent, 0.24);
      ctx.lineWidth = 2.0;
      for (let i = 0; i < 18; i++) {
        const sy = bandY + (i / 18) * bandH;
        const sx = ((hash(i * 37) * W) + t * 280) % W;
        ctx.beginPath(); ctx.moveTo(sx - 90, sy); ctx.lineTo(sx + 130, sy); ctx.stroke();
      }
      drawStagedChar(speakerChar, W * 0.5, bandY + bandH * 0.72, scaleBase * 2.15, {
        facing: 1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false, showNameplate: false
      }, true);
      ctx.restore();
      // Glowing widescreen cutaway frame borders
      ctx.fillStyle = hexToRgba(speakerChar.accentColor || THEME.accent, 0.82);
      ctx.fillRect(0, bandY - 2, W, 3);
      ctx.fillRect(0, bandY + bandH - 1, W, 3);
      if (isCompactClue) drawCompactCornerClue(prop);
    } else if (shot === 'low-angle' && speakerChar) {
      // Upward heroic / intimidating low-angle power shot
      const lowGrad = ctx.createLinearGradient(0, H * 0.4, 0, H);
      lowGrad.addColorStop(0, 'rgba(0,0,0,0)');
      lowGrad.addColorStop(1, 'rgba(2,4,12,0.55)');
      ctx.fillStyle = lowGrad;
      ctx.fillRect(0, 0, W, H);
      drawStagedChar(speakerChar, W * 0.5, H * (IS_PORTRAIT ? 0.52 : 0.57), scaleBase * 1.38, {
        facing: 1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false
      }, true);
      if (isCompactClue) drawCompactCornerClue(prop);
    } else if (shot === 'close-up' && speakerChar) {
      if (['angry', 'shocked', 'determined'].includes(beat.emotion)) {
        ctx.save();
        ctx.strokeStyle = hexToRgba(speakerChar.accentColor, 0.20);
        ctx.lineWidth = 2.2;
        for (let i = 0; i < 32; i++) {
          const ang = (i / 32) * Math.PI * 2 + Math.sin(t * 2.2) * 0.04;
          ctx.beginPath();
          ctx.moveTo(W / 2 + Math.cos(ang) * 180, H * 0.46 + Math.sin(ang) * 180);
          ctx.lineTo(W / 2 + Math.cos(ang) * W, H * 0.46 + Math.sin(ang) * H);
          ctx.stroke();
        }
        ctx.restore();
      }
      drawStagedChar(speakerChar, W * 0.5, H * (IS_PORTRAIT ? 0.45 : 0.50), scaleBase * 1.44, {
        facing: 1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false
      }, true);
      if (isCompactClue) drawCompactCornerClue(prop);
    } else if (shot === 'over-shoulder' && speakerChar && partnerChar) {
      if (IS_PORTRAIT) {
        drawStagedChar(speakerChar, W * 0.54, H * 0.46, scaleBase * 1.18, {
          facing: -1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false
        }, true);
        if (partnerChar.type !== 'ai') {
          drawCharacter(partnerChar, W * 0.14, H * 0.72, scaleBase * 1.55, {
            facing: 1, speaking: false, mouthOpen: 0, emotion: 'neutral', action: 'idle', t, silhouette: true, showNameplate: false
          });
        }
      } else if (isCompactClue) {
        drawStagedChar(speakerChar, W * 0.58, H * 0.52, scaleBase * 1.24, {
          facing: -1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false
        }, true);
        drawCompactCornerClue(prop);
        if (partnerChar.type !== 'ai') {
          drawCharacter(partnerChar, W * 0.14, H * 0.68, scaleBase * 1.66, {
            facing: 1, speaking: false, mouthOpen: 0, emotion: 'neutral', action: 'idle', t, silhouette: true, showNameplate: false
          });
        } else {
          drawCharacter(partnerChar, W * 0.18, H * 0.52, scaleBase * 0.88, {
            facing: 1, speaking: false, mouthOpen: 0, emotion: 'neutral', t, dimmed: true, showNameplate: false
          });
        }
      } else {
        drawStagedChar(speakerChar, prop ? W * 0.44 : W * 0.62, H * 0.52, scaleBase * 1.24, {
          facing: -1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false
        }, true);
        if (prop) drawPropPanel(prop, W * 0.61, H * 0.16, W * 0.35, H * 0.54, stampAge, t, sceneLocalT);
        if (partnerChar.type !== 'ai') {
          drawCharacter(partnerChar, W * 0.12, H * 0.68, scaleBase * 1.68, {
            facing: 1, speaking: false, mouthOpen: 0, emotion: 'neutral', action: 'idle', t, silhouette: true, showNameplate: false
          });
        } else {
          drawCharacter(partnerChar, W * 0.16, H * 0.52, scaleBase * 0.85, {
            facing: 1, speaking: false, mouthOpen: 0, emotion: 'neutral', t, dimmed: true, showNameplate: false
          });
        }
      }
    } else if (shot === 'prop-insert' && prop) {
      const pw = IS_PORTRAIT ? W * 0.88 : W * 0.58;
      const ph = IS_PORTRAIT ? H * 0.38 : H * 0.57;
      const px = IS_PORTRAIT ? (W - pw) / 2 : W * 0.36;
      const py = IS_PORTRAIT ? H * 0.16 : H * 0.16;
      drawPropPanel(prop, px, py, pw, ph, stampAge, t, sceneLocalT);
      if (speakerChar) {
        drawStagedChar(speakerChar, IS_PORTRAIT ? W * 0.5 : W * 0.18, IS_PORTRAIT ? H * 0.67 : H * 0.54, scaleBase * 0.94, {
          facing: 1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false
        }, true);
      }
    } else if (shot === 'split-screen' && primaryChar && secondaryChar) {
      const isLeftSpk = !isNarrator && beat.speaker === primaryChar.id;
      const isRightSpk = !isNarrator && beat.speaker === secondaryChar.id;
      if (IS_PORTRAIT) {
        drawStagedChar(primaryChar, W * 0.5, H * 0.30, 1.02, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? charMouthOpen : 0, emotion: isLeftSpk ? beat.emotion : listenerEmotion, action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk && !isNarrator }, isLeftSpk);
        drawStagedChar(secondaryChar, W * 0.5, H * 0.64, 1.02, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? charMouthOpen : 0, emotion: isRightSpk ? beat.emotion : listenerEmotion, action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk && !isNarrator }, isRightSpk);
        ctx.strokeStyle = THEME.accent;
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(0, H * 0.48); ctx.lineTo(W, H * 0.46); ctx.stroke();
      } else {
        drawStagedChar(primaryChar, W * 0.25, H * 0.52, 1.18, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? charMouthOpen : 0, emotion: isLeftSpk ? beat.emotion : listenerEmotion, action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk && !isNarrator }, isLeftSpk);
        drawStagedChar(secondaryChar, W * 0.75, H * 0.52, 1.18, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? charMouthOpen : 0, emotion: isRightSpk ? beat.emotion : listenerEmotion, action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk && !isNarrator }, isRightSpk);
        ctx.strokeStyle = THEME.accent;
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(W * 0.52, 38); ctx.lineTo(W * 0.48, H - 34); ctx.stroke();
      }
    } else if (shot === 'two-shot' && primaryChar && secondaryChar) {
      const isLeftSpk = !isNarrator && beat.speaker === primaryChar.id;
      const isRightSpk = !isNarrator && beat.speaker === secondaryChar.id;
      if (isCompactClue && !IS_PORTRAIT) {
        drawStagedChar(primaryChar, W * 0.30, H * 0.53, 1.06, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? charMouthOpen : 0, emotion: isLeftSpk ? beat.emotion : listenerEmotion, action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk && !isNarrator }, isLeftSpk);
        drawStagedChar(secondaryChar, W * 0.66, H * 0.53, 1.06, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? charMouthOpen : 0, emotion: isRightSpk ? beat.emotion : listenerEmotion, action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk && !isNarrator }, isRightSpk);
        drawCompactCornerClue(prop);
      } else if (prop && !IS_PORTRAIT) {
        drawStagedChar(primaryChar, W * 0.18, H * 0.54, 0.92, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? charMouthOpen : 0, emotion: isLeftSpk ? beat.emotion : listenerEmotion, action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk && !isNarrator }, isLeftSpk);
        drawStagedChar(secondaryChar, W * 0.42, H * 0.54, 0.92, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? charMouthOpen : 0, emotion: isRightSpk ? beat.emotion : listenerEmotion, action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk && !isNarrator }, isRightSpk);
        drawPropPanel(prop, W * 0.58, H * 0.16, W * 0.38, H * 0.55, stampAge, t, sceneLocalT);
      } else if (IS_PORTRAIT) {
        if (prop) drawPropPanel(prop, W * 0.07, H * 0.14, W * 0.86, H * 0.28, stampAge, t, sceneLocalT);
        const charY = prop ? H * 0.63 : H * 0.51;
        drawStagedChar(primaryChar, W * 0.28, charY, 0.90, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? charMouthOpen : 0, emotion: isLeftSpk ? beat.emotion : listenerEmotion, action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk && !isNarrator }, isLeftSpk);
        drawStagedChar(secondaryChar, W * 0.72, charY, 0.90, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? charMouthOpen : 0, emotion: isRightSpk ? beat.emotion : listenerEmotion, action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk && !isNarrator }, isRightSpk);
      } else {
        // Asymmetric cinema depth: active speaker steps slightly forward in key light, listener in midground shadow
        const leftScale = isLeftSpk ? 1.12 : (isRightSpk ? 0.98 : 1.08);
        const rightScale = isRightSpk ? 1.12 : (isLeftSpk ? 0.98 : 1.08);
        const leftY = isLeftSpk ? H * 0.52 : H * 0.545;
        const rightY = isRightSpk ? H * 0.52 : H * 0.545;
        drawStagedChar(primaryChar, W * 0.30, leftY, leftScale, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? charMouthOpen : 0, emotion: isLeftSpk ? beat.emotion : listenerEmotion, action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk && !isNarrator }, isLeftSpk);
        drawStagedChar(secondaryChar, W * 0.70, rightY, rightScale, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? charMouthOpen : 0, emotion: isRightSpk ? beat.emotion : listenerEmotion, action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk && !isNarrator }, isRightSpk);
      }
    } else if (shot === 'establishing') {
      const estScale = scaleBase * 0.88;
      if (primaryChar && secondaryChar && !IS_PORTRAIT) {
        const isLeftSpk = !isNarrator && beat.speaker === primaryChar.id;
        const isRightSpk = !isNarrator && beat.speaker === secondaryChar.id;
        if (isCompactClue) {
          drawStagedChar(primaryChar, W * 0.31, H * 0.56, estScale, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? charMouthOpen : 0, emotion: isLeftSpk ? beat.emotion : listenerEmotion, action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk && !isNarrator }, isLeftSpk);
          drawStagedChar(secondaryChar, W * 0.65, H * 0.56, estScale, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? charMouthOpen : 0, emotion: isRightSpk ? beat.emotion : listenerEmotion, action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk && !isNarrator }, isRightSpk);
          drawCompactCornerClue(prop);
        } else {
          drawStagedChar(primaryChar, prop ? W * 0.18 : W * 0.32, H * 0.56, estScale, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? charMouthOpen : 0, emotion: isLeftSpk ? beat.emotion : listenerEmotion, action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk && !isNarrator }, isLeftSpk);
          drawStagedChar(secondaryChar, prop ? W * 0.38 : W * 0.68, H * 0.56, estScale, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? charMouthOpen : 0, emotion: isRightSpk ? beat.emotion : listenerEmotion, action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk && !isNarrator }, isRightSpk);
          if (prop) drawPropPanel(prop, W * 0.56, H * 0.16, W * 0.39, H * 0.54, stampAge, t, sceneLocalT);
        }
      } else if (isCompactClue && !IS_PORTRAIT) {
        drawStagedChar(speakerChar, W * 0.44, H * 0.55, estScale * 1.12, { facing: 1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false }, true);
        drawCompactCornerClue(prop);
      } else if (prop && !IS_PORTRAIT) {
        drawStagedChar(speakerChar, W * 0.26, H * 0.55, estScale * 1.08, { facing: 1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false }, true);
        drawPropPanel(prop, W * 0.52, H * 0.16, W * 0.43, H * 0.54, stampAge, t, sceneLocalT);
      } else if (prop && IS_PORTRAIT) {
        drawPropPanel(prop, W * 0.07, H * 0.14, W * 0.86, H * 0.28, stampAge, t, sceneLocalT);
        drawStagedChar(speakerChar, W * 0.5, H * 0.64, estScale * 1.02, { facing: 1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false }, true);
      } else {
        drawStagedChar(speakerChar, W * 0.5, H * 0.55, estScale * 1.08, { facing: 1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false }, true);
      }
    } else {
      const showProp = Boolean(prop);
      if (isCompactClue && !IS_PORTRAIT) {
        drawStagedChar(speakerChar, W * 0.44, H * 0.52, scaleBase * 1.14, { facing: 1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false }, true);
        drawCompactCornerClue(prop);
      } else if (showProp && !IS_PORTRAIT) {
        drawStagedChar(speakerChar, W * 0.27, H * 0.53, scaleBase * 1.06, { facing: 1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false }, true);
        drawPropPanel(prop, W * 0.52, H * 0.16, W * 0.43, H * 0.55, stampAge, t, sceneLocalT);
      } else if (showProp && IS_PORTRAIT) {
        drawPropPanel(prop, W * 0.07, H * 0.14, W * 0.86, H * 0.30, stampAge, t, sceneLocalT);
        drawStagedChar(speakerChar, W * 0.5, H * 0.64, scaleBase * 0.98, { facing: 1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false }, true);
      } else {
        drawStagedChar(speakerChar, W * 0.5, H * 0.51, scaleBase * 1.14, { facing: 1, speaking: charSpeaking, mouthOpen: charMouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false }, true);
      }
    }

    // First-appearance cinema character intro lower-third cards (character mode)
    for (const sup of introSupers) {
      drawCharacterIntroSuper(sup.ch, sup.fx, sup.fy, sup.fsc, beatLocalT);
    }

    // Foreground depth-of-field parallax bokeh & volumetric rim light
    if (shot !== 'full-stage' && shot !== 'kinetic-title' && shot !== 'extreme-close-up') {
      drawForegroundAtmosphere(scene, beat, t, camX, camY);
    }

    ctx.restore();

    // Subtle atmospheric corner lens light-leak matched to scene mood
    const leakCol = scene.mood === 'alert' ? THEME.danger : scene.mood === 'hopeful' || scene.mood === 'triumph' ? THEME.warm : THEME.accent;
    const leak = ctx.createRadialGradient(W * 0.94, H * 0.08, 8, W * 0.94, H * 0.08, W * 0.34);
    leak.addColorStop(0, hexToRgba(leakCol, 0.12));
    leak.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = leak;
    ctx.fillRect(0, 0, W, H);

    // Compact live voice-waveform pill for full-stage mode (shows 旁白 for narrator beats!)
    if (shot === 'full-stage') {
      drawCompactVoicePill(actualSpeakerChar, beat, rawMouthOpen, t);
    }
  }

  function renderFrame(t) {
    const state = resolveSceneState(t);

    if (state.phase === 'recap' || state.phase === 'intro' || state.phase === 'end' || state.phase === 'chapter') {
      drawCinematicCard(state.card, state.localT, state.phase === 'end');
      return;
    }

    const { scene, beat, prevBeat, beatLocalT, sceneLocalT } = state;

    // Cross-dissolve compositing for scene dissolve OR intra-scene beat shot-change smoothing
    const wantSceneDissolve = scene.transition === 'dissolve' && scene.index > 1 && sceneLocalT < 0.45;
    const wantBeatDissolve = !wantSceneDissolve && prevBeat && prevBeat.shot !== beat.shot && beatLocalT < 0.22;

    if (wantSceneDissolve || wantBeatDissolve) {
      const prevT = wantSceneDissolve ? Math.max(0, scene.startSec - 0.02) : Math.max(0, beat.startSec - 0.01);
      const prevState = resolveSceneState(prevT);
      if (prevState.phase === 'scene') {
        renderSceneBody(prevState, prevT);
      } else {
        drawCinematicCard(prevState.card, prevState.localT, prevState.phase === 'end');
      }
      const { transCanvas: tc, transCtx: tctx } = getTransCanvas();
      tctx.drawImage(canvas, 0, 0);

      renderSceneBody(state, t);
      const blendP = wantSceneDissolve ? easeInOut(clamp(sceneLocalT / 0.45, 0, 1)) : easeOutCubic(clamp(beatLocalT / 0.22, 0, 1));
      ctx.save();
      ctx.globalAlpha = 1 - blendP;
      ctx.drawImage(tc, 0, 0);
      ctx.restore();
    } else {
      renderSceneBody(state, t);
    }

    // 3. Soft Cinematic Vignette (cached)
    ctx.drawImage(getVignetteCanvas(), 0, 0);

    // 4. Scene Transition Overlays (fade, flash, zoom-in, glowing wipe, iris, glitch-cut)
    if (sceneLocalT < 0.42 && scene.transition !== 'cut' && scene.transition !== 'dissolve') {
      const tp = clamp(sceneLocalT / (scene.transition === 'glitch-cut' ? 0.28 : 0.38), 0, 1);
      if (scene.transition === 'fade') {
        ctx.fillStyle = 'rgba(3,6,14,' + (1 - tp).toFixed(3) + ')';
        ctx.fillRect(0, 0, W, H);
      } else if (scene.transition === 'flash' || scene.transition === 'zoom-in') {
        ctx.fillStyle = 'rgba(255,255,255,' + ((1 - tp) * (scene.transition === 'zoom-in' ? 0.36 : 0.72)).toFixed(3) + ')';
        ctx.fillRect(0, 0, W, H);
      } else if (scene.transition === 'wipe') {
        const edgeX = W * easeInOut(tp);
        ctx.fillStyle = '#03060e';
        ctx.beginPath();
        ctx.moveTo(edgeX + 40, 0); ctx.lineTo(W, 0); ctx.lineTo(W, H); ctx.lineTo(edgeX - 40, H);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = hexToRgba(THEME.accent, 0.85 * (1 - tp * 0.4));
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(edgeX + 40, 0); ctx.lineTo(edgeX - 40, H); ctx.stroke();
      } else if (scene.transition === 'iris') {
        const maxR = Math.hypot(W / 2, H / 2) * 1.05;
        const r = maxR * easeOutCubic(tp);
        ctx.save();
        ctx.fillStyle = '#03060e';
        ctx.beginPath();
        ctx.rect(0, 0, W, H);
        ctx.arc(W / 2, H / 2, r, 0, Math.PI * 2, true);
        ctx.fill('evenodd');
        ctx.strokeStyle = hexToRgba(THEME.accent, 0.7 * (1 - tp));
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(W / 2, H / 2, r, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      } else if (scene.transition === 'glitch-cut' && tp < 1) {
        const intensity = 1 - tp;
        for (let s = 0; s < 6; s++) {
          const sy = Math.floor(hash(s * 17 + Math.floor(t * 30)) * H);
          const sh = 10 + Math.floor(hash(s * 31) * 28);
          ctx.fillStyle = s % 2 === 0 ? hexToRgba(THEME.accent, 0.24 * intensity) : hexToRgba(THEME.danger, 0.22 * intensity);
          ctx.fillRect(0, sy, W, sh);
        }
      }
    }

    // 5. Broadcast HUD + Subtitles + Impact Text
    drawBroadcastHud(state, t);
  }

  // ==================== PLAYBACK LOOP ====================
  let playing = false;
  let currentSec = 0;
  let playAnchorWall = 0;
  let playAnchorDrama = 0;
  let rafId = null;

  function syncUi() {
    const pct = timeline.totalDurationSec > 0 ? clamp((currentSec / timeline.totalDurationSec) * 100, 0, 100) : 0;
    barEl.style.width = pct.toFixed(2) + '%';
    timeEl.textContent = fmtTime(currentSec) + ' / ' + fmtTime(timeline.totalDurationSec);
    btnPlay.textContent = playing ? '❚❚ 暂停' : '▶ 播放';
    const pills = scenesNav.querySelectorAll('.scene-pill');
    timeline.scenes.forEach((sc, idx) => {
      pills[idx]?.classList.toggle('on', currentSec >= sc.startSec && currentSec < sc.endSec);
    });
  }

  function tick(now) {
    if (!playing) return;
    currentSec = playAnchorDrama + (now - playAnchorWall) / 1000;
    if (currentSec >= timeline.totalDurationSec) {
      currentSec = timeline.totalDurationSec;
      renderFrame(currentSec);
      pause();
      return;
    }
    renderFrame(currentSec);
    syncUi();
    rafId = requestAnimationFrame(tick);
  }

  async function play() {
    if (currentSec >= timeline.totalDurationSec - 0.05) currentSec = 0;
    overlayPlay.classList.add('hidden');
    await Promise.all([ensureAudio(), ensureImages()]);
    scheduleAllAudioFrom(currentSec);
    playing = true;
    playAnchorDrama = currentSec;
    playAnchorWall = performance.now();
    syncUi();
    rafId = requestAnimationFrame(tick);
  }

  function pause() {
    playing = false;
    stopScheduledAudio();
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
    syncUi();
  }

  async function seekTo(sec, autoPlay = false) {
    currentSec = clamp(sec, 0, timeline.totalDurationSec);
    renderFrame(currentSec);
    syncUi();
    if (playing || autoPlay) await play();
  }

  overlayPlay.onclick = () => play();
  btnPlay.onclick = () => (playing ? pause() : play());
  btnReplay.onclick = () => seekTo(0, true);
  btnMute.onclick = () => {
    muted = !muted;
    if (masterGain) masterGain.gain.value = muted ? 0 : 0.95;
    btnMute.textContent = muted ? '🔇' : '🔊';
  };
  btnSrt.onclick = () => {
    const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (spec.title || 'drama').replace(/[^\\w\\u4e00-\\u9fff-]+/g, '_') + '.srt';
    a.click();
  };
  trackEl.onclick = (e) => {
    const rect = trackEl.getBoundingClientRect();
    const ratio = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    seekTo(ratio * timeline.totalDurationSec, playing);
  };
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space') { e.preventDefault(); playing ? pause() : play(); }
  });

  // Initial poster frame (re-render once keyframe images decode)
  renderFrame(timeline.intro ? 0.5 : 0.4);
  syncUi();
  ensureImages().then(() => {
    if (!playing) renderFrame(currentSec || (timeline.intro ? 0.5 : 0.4));
  });

  // ==================== HEADLESS RENDER & VERIFY API ====================
  window.__dramaController = {
    ensureImages,
    getInfo: () => ({
      title: spec.title,
      visualStyle: VISUAL_STYLE,
      dramaMode: DRAMA_MODE,
      width: W,
      height: H,
      fps: spec.fps,
      durationSec: timeline.totalDurationSec,
      sceneCount: timeline.scenes.length,
      beatCount: timeline.beats.length,
      synthesizedVoiceCount: timeline.voiceSummary.synthesizedCount,
      keyframeImageCount: Object.keys(sceneImages || {}).length
    }),
    renderAt: (sec) => {
      currentSec = clamp(sec, 0, timeline.totalDurationSec);
      renderFrame(currentSec);
      syncUi();
      return currentSec;
    },
    auditVisualLayout: () => {
      const issues = [];
      let checkedBeats = 0;
      const topY = IS_PORTRAIT ? 52 : 56;
      for (const sc of timeline.scenes) {
        for (const beat of sc.beats) {
          checkedBeats += 1;
          const sampleT = Math.min(beat.endSec - 0.02, beat.startSec + Math.min(0.4, beat.speechDurationSec * 0.5));
          const state = resolveSceneState(sampleT);
          renderFrame(sampleT);
          // 1. Verify narrator isolation (never bind narrator to human character lip-sync)
          const isNarrator = beat.speaker === 'narrator' || !CHAR_MAP[beat.speaker];
          if (isNarrator && beat.shot === 'picture-in-picture' && state.prop) {
            issues.push({ beatId: beat.id, code: 'NARRATOR_PIP', message: 'Narrator beat uses picture-in-picture; should use full-stage.' });
          }
          // 2. Verify HUD & subtitle vertical clearance
          const subW = IS_PORTRAIT ? W * 0.90 : W * 0.78;
          const subFontSize = IS_PORTRAIT ? 28 : 26;
          ctx.font = '800 ' + subFontSize + 'px "Microsoft YaHei","PingFang SC",sans-serif';
          const subLines = wrapLines(ctx, beat.subtitle, subW - 44, 2);
          const subBoxH = subLines.length * (subFontSize + 10) + 24;
          const subBoxY = (IS_PORTRAIT ? H - 146 : H - 48) - subBoxH;
          const hudBottom = topY + 34 + (beat.callout ? 46 : 0);
          if (subBoxY <= hudBottom + 20) {
            issues.push({ beatId: beat.id, code: 'HUD_SUBTITLE_COLLISION', message: 'Top HUD overlaps subtitle box.' });
          }
          // 3. Verify architecture node card widths stay readable (>= 110px)
          if (state.prop && state.prop.kind === 'architecture' && Array.isArray(state.prop.nodes) && state.prop.nodes.length > 0) {
            const pw = beat.shot === 'full-stage'
              ? (IS_PORTRAIT ? W * 0.90 : W * 0.84)
              : (IS_PORTRAIT ? W * 0.86 : W * 0.43);
            const areaW = pw - 40;
            const layers = new Set(state.prop.nodes.map((n, idx) => (Number.isInteger(n.layer) ? n.layer : Math.floor(idx / 3))));
            const colCount = layers.size;
            const useTwoRow = colCount >= 4 && (areaW / colCount) < 158;
            const effectiveCols = useTwoRow ? Math.ceil(state.prop.nodes.length / 2) : colCount;
            const estNodeW = (areaW - Math.max(0, effectiveCols - 1) * 24) / Math.max(1, effectiveCols);
            if (estNodeW < 108) {
              issues.push({ beatId: beat.id, code: 'ARCH_NODE_TOO_NARROW', message: 'Architecture node width ' + Math.round(estNodeW) + 'px is too narrow.' });
            }
          }
        }
      }
      return {
        ok: issues.length === 0,
        checkedBeats,
        issues
      };
    },
    async encodeFastMp4({ videoBitsPerSecond = 3800000, audioBitsPerSecond = 128000, downloadFilename = null } = {}) {
      if (typeof VideoEncoder !== 'function' || typeof AudioEncoder !== 'function' || typeof OfflineAudioContext !== 'function') {
        throw new Error('WEBCODECS_UNSUPPORTED');
      }
      const targetFps = Math.max(24, Math.min(30, Number(spec.fps) || 30));
      let chosenVideoCodec = null;
      for (const vc of ['avc1.42001f', 'avc1.42E01E', 'avc1.64001f']) {
        try {
          const sup = await VideoEncoder.isConfigSupported({
            codec: vc,
            width: W,
            height: H,
            bitrate: videoBitsPerSecond,
            framerate: targetFps,
            avc: { format: 'avc' }
          });
          if (sup?.supported) { chosenVideoCodec = vc; break; }
        } catch {}
      }
      if (!chosenVideoCodec) throw new Error('WEBCODECS_VIDEO_UNSUPPORTED');
      const aSup = await AudioEncoder.isConfigSupported({
        codec: 'mp4a.40.2',
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: audioBitsPerSecond
      });
      if (!aSup?.supported) throw new Error('WEBCODECS_AUDIO_UNSUPPORTED');

      document.body.classList.add('render-mode');
      pause();
      await ensureImages();

      // 1. Render full stereo audio mix (voices + EQ + panning + BGM + auto-ducking + SFX) via OfflineAudioContext
      const sampleRate = 48000;
      const totalDuration = Math.max(0.2, timeline.totalDurationSec);
      const totalAudioFrames = Math.max(1024, Math.ceil((totalDuration + 0.05) * sampleRate));
      const offCtx = new OfflineAudioContext(2, totalAudioFrames, sampleRate);
      const comp = offCtx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.ratio.value = 3.5;
      const mGain = offCtx.createGain(); mGain.gain.value = 0.95;
      const vBus = offCtx.createGain(); vBus.gain.value = 1.05;
      const bBus = offCtx.createGain(); bBus.gain.value = 0.24;
      const sBus = offCtx.createGain(); sBus.gain.value = 0.45;
      vBus.connect(comp); bBus.connect(comp); sBus.connect(comp);
      connectCinemaReverb(offCtx, bBus, sBus, comp);
      comp.connect(mGain); mGain.connect(offCtx.destination);

      const offDecoded = new Map();
      const beatById = Object.fromEntries(timeline.beats.map(b => [b.id, b]));
      for (const [id, b64] of Object.entries(audioClips || {})) {
        try {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const decoded = await offCtx.decodeAudioData(bytes.buffer.slice(0));
          offDecoded.set(id, decoded);
          const targetBeat = beatById[id];
          if (targetBeat && decoded.length > 0) {
            const ch = decoded.getChannelData(0);
            const step = Math.max(1, Math.round(decoded.sampleRate * 0.05));
            const raw = [];
            let maxRms = 1e-4;
            for (let s = 0; s < ch.length; s += step) {
              const e = Math.min(ch.length, s + step);
              let sq = 0;
              for (let j = s; j < e; j++) sq += ch[j] * ch[j];
              const rms = Math.sqrt(sq / Math.max(1, e - s));
              if (rms > maxRms) maxRms = rms;
              raw.push(rms);
            }
            if (raw.length >= 2) {
              targetBeat.envelope = raw.map(v => Math.round(Math.pow(Math.min(1, v / (maxRms * 0.85)), 0.72) * 100));
            }
          }
        } catch {}
      }

      const prevAudio = { audioCtx, voiceBus, bgmBus, sfxBus, decodedBuffers, activeNodes };
      audioCtx = offCtx; voiceBus = vBus; bgmBus = bBus; sfxBus = sBus; decodedBuffers = offDecoded; activeNodes = [];
      try {
        scheduleAllAudioFrom(0, 0);
      } finally {
        audioCtx = prevAudio.audioCtx;
        voiceBus = prevAudio.voiceBus;
        bgmBus = prevAudio.bgmBus;
        sfxBus = prevAudio.sfxBus;
        decodedBuffers = prevAudio.decodedBuffers;
        activeNodes = prevAudio.activeNodes;
      }
      const renderedAudio = await offCtx.startRendering();

      // 2. Encode stereo PCM to AAC-LC via WebCodecs AudioEncoder
      const audioSamples = [];
      let audioDescription = null;
      let audioEncodeErr = null;
      const aEnc = new AudioEncoder({
        output: (chunk, meta) => {
          const buf = new Uint8Array(chunk.byteLength);
          chunk.copyTo(buf);
          audioSamples.push(buf);
          if (!audioDescription && meta?.decoderConfig?.description) {
            audioDescription = new Uint8Array(meta.decoderConfig.description);
          }
        },
        error: (err) => { audioEncodeErr = err; }
      });
      aEnc.configure({
        codec: 'mp4a.40.2',
        sampleRate,
        numberOfChannels: 2,
        bitrate: audioBitsPerSecond
      });
      const leftCh = renderedAudio.getChannelData(0);
      const rightCh = renderedAudio.numberOfChannels > 1 ? renderedAudio.getChannelData(1) : leftCh;
      const chunkFrames = 1024;
      for (let off = 0; off < renderedAudio.length; off += chunkFrames) {
        if (audioEncodeErr) throw audioEncodeErr;
        const n = Math.min(chunkFrames, renderedAudio.length - off);
        const planar = new Float32Array(n * 2);
        planar.set(leftCh.subarray(off, off + n), 0);
        planar.set(rightCh.subarray(off, off + n), n);
        const ad = new AudioData({
          format: 'f32-planar',
          sampleRate,
          numberOfFrames: n,
          numberOfChannels: 2,
          timestamp: Math.round((off / sampleRate) * 1e6),
          data: planar
        });
        aEnc.encode(ad);
        ad.close();
      }
      await aEnc.flush();
      aEnc.close();
      if (audioEncodeErr) throw audioEncodeErr;
      if (!audioSamples.length) throw new Error('WEBCODECS_EMPTY_AUDIO');

      // 3. Render & encode 30fps Canvas2D frames to H.264 (AVC) via WebCodecs VideoEncoder
      const videoSamples = [];
      let videoDescription = null;
      let videoEncodeErr = null;
      const vEnc = new VideoEncoder({
        output: (chunk, meta) => {
          const buf = new Uint8Array(chunk.byteLength);
          chunk.copyTo(buf);
          videoSamples.push({ data: buf, isKey: chunk.type === 'key' });
          if (!videoDescription && meta?.decoderConfig?.description) {
            videoDescription = new Uint8Array(meta.decoderConfig.description);
          }
        },
        error: (err) => { videoEncodeErr = err; }
      });
      vEnc.configure({
        codec: chosenVideoCodec,
        width: W,
        height: H,
        bitrate: videoBitsPerSecond,
        framerate: targetFps,
        avc: { format: 'avc' }
      });
      const totalFrames = Math.max(1, Math.round(totalDuration * targetFps));
      const frameDurUs = Math.round(1e6 / targetFps);
      for (let i = 0; i < totalFrames; i++) {
        if (videoEncodeErr) throw videoEncodeErr;
        const t = Math.min(totalDuration, i / targetFps);
        renderFrame(t);
        const vf = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / targetFps), duration: frameDurUs });
        vEnc.encode(vf, { keyFrame: i % targetFps === 0 });
        vf.close();
        if (vEnc.encodeQueueSize > 12) {
          await new Promise(r => setTimeout(r, 0));
        }
      }
      await vEnc.flush();
      vEnc.close();
      if (videoEncodeErr) throw videoEncodeErr;
      if (!videoSamples.length || !videoDescription) throw new Error('WEBCODECS_EMPTY_VIDEO');

      // 4. Fast-start ISO-BMFF MP4 muxer (ftyp + moov + mdat)
      const concatU8 = (arrs) => {
        const len = arrs.reduce((a, b) => a + b.length, 0);
        const out = new Uint8Array(len);
        let pos = 0;
        for (const a of arrs) { out.set(a, pos); pos += a.length; }
        return out;
      };
      const u32 = (v) => {
        const b = new Uint8Array(4);
        new DataView(b.buffer).setUint32(0, v >>> 0, false);
        return b;
      };
      const u16 = (v) => {
        const b = new Uint8Array(2);
        new DataView(b.buffer).setUint16(0, v & 0xffff, false);
        return b;
      };
      const ascii = (s) => {
        const b = new Uint8Array(s.length);
        for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
        return b;
      };
      const box = (type, ...parts) => {
        const body = concatU8(parts);
        return concatU8([u32(8 + body.length), ascii(type), body]);
      };
      const fullBox = (type, ver, flags, ...parts) => box(type, u32(((ver & 0xff) << 24) | (flags & 0xffffff)), ...parts);
      const unityMatrix = concatU8([u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000)]);

      const ftyp = box('ftyp', ascii('isom'), u32(512), ascii('isom'), ascii('iso2'), ascii('avc1'), ascii('mp41'));
      const totalVideoBytes = videoSamples.reduce((a, s) => a + s.data.length, 0);
      const totalAudioBytes = audioSamples.reduce((a, s) => a + s.length, 0);
      const videoTimescale = 90000;
      const videoDelta = Math.round(videoTimescale / targetFps);
      const movieDurMs = Math.round(totalDuration * 1000);
      const keyIndices = [];
      videoSamples.forEach((s, idx) => { if (s.isKey) keyIndices.push(idx + 1); });
      const asc = audioDescription && audioDescription.length >= 2 ? audioDescription : new Uint8Array([0x11, 0x90]);

      const buildMoov = (vOffset, aOffset) => {
        const mvhd = fullBox('mvhd', 0, 0,
          u32(0), u32(0), u32(1000), u32(movieDurMs),
          u32(0x00010000), u16(0x0100), new Uint8Array(10),
          unityMatrix, new Uint8Array(24), u32(3)
        );
        const dref = fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1));
        const dinf = box('dinf', dref);

        // Video track
        const vTkhd = fullBox('tkhd', 0, 3,
          u32(0), u32(0), u32(1), u32(0), u32(movieDurMs),
          new Uint8Array(8), u16(0), u16(0), u16(0), u16(0),
          unityMatrix, u32((W << 16) >>> 0), u32((H << 16) >>> 0)
        );
        const vMdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(videoTimescale), u32(videoSamples.length * videoDelta), u16(0x55c4), u16(0));
        const vHdlr = fullBox('hdlr', 0, 0, u32(0), ascii('vide'), new Uint8Array(12), ascii('VideoHandler\0'));
        const vmhd = fullBox('vmhd', 0, 1, new Uint8Array(8));
        const avcC = box('avcC', videoDescription);
        const avc1 = box('avc1',
          new Uint8Array(6), u16(1), new Uint8Array(16),
          u16(W), u16(H), u32(0x00480000), u32(0x00480000), u32(0), u16(1),
          new Uint8Array(32), u16(0x0018), u16(0xffff), avcC
        );
        const vStsd = fullBox('stsd', 0, 0, u32(1), avc1);
        const vStts = fullBox('stts', 0, 0, u32(1), u32(videoSamples.length), u32(videoDelta));
        const vStss = fullBox('stss', 0, 0, u32(keyIndices.length), ...keyIndices.map(u32));
        const vStsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(videoSamples.length), u32(1));
        const vStsz = fullBox('stsz', 0, 0, u32(0), u32(videoSamples.length), ...videoSamples.map(s => u32(s.data.length)));
        const vStco = fullBox('stco', 0, 0, u32(1), u32(vOffset));
        const vTrak = box('trak', vTkhd, box('mdia', vMdhd, vHdlr, box('minf', vmhd, dinf, box('stbl', vStsd, vStts, vStss, vStsc, vStsz, vStco))));

        // Audio track
        const aTkhd = fullBox('tkhd', 0, 3,
          u32(0), u32(0), u32(2), u32(0), u32(movieDurMs),
          new Uint8Array(8), u16(0), u16(0), u16(0x0100), u16(0),
          unityMatrix, u32(0), u32(0)
        );
        const aMdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(sampleRate), u32(audioSamples.length * 1024), u16(0x55c4), u16(0));
        const aHdlr = fullBox('hdlr', 0, 0, u32(0), ascii('soun'), new Uint8Array(12), ascii('SoundHandler\0'));
        const smhd = fullBox('smhd', 0, 0, new Uint8Array(4));
        const esdsPayload = concatU8([
          new Uint8Array([0x03, 23 + asc.length, 0x00, 0x02, 0x00]),
          new Uint8Array([0x04, 15 + asc.length, 0x40, 0x15, 0x00, 0x00, 0x00]),
          u32(audioBitsPerSecond), u32(audioBitsPerSecond),
          new Uint8Array([0x05, asc.length]), asc,
          new Uint8Array([0x06, 0x01, 0x02])
        ]);
        const esds = fullBox('esds', 0, 0, esdsPayload);
        const mp4a = box('mp4a',
          new Uint8Array(6), u16(1), new Uint8Array(8),
          u16(2), u16(16), u32(0), u32((sampleRate << 16) >>> 0), esds
        );
        const aStsd = fullBox('stsd', 0, 0, u32(1), mp4a);
        const aStts = fullBox('stts', 0, 0, u32(1), u32(audioSamples.length), u32(1024));
        const aStsc = fullBox('stsc', 0, 0, u32(1), u32(1), u32(audioSamples.length), u32(1));
        const aStsz = fullBox('stsz', 0, 0, u32(0), u32(audioSamples.length), ...audioSamples.map(s => u32(s.length)));
        const aStco = fullBox('stco', 0, 0, u32(1), u32(aOffset));
        const aTrak = box('trak', aTkhd, box('mdia', aMdhd, aHdlr, box('minf', smhd, dinf, box('stbl', aStsd, aStts, aStsc, aStsz, aStco))));

        return box('moov', mvhd, vTrak, aTrak);
      };

      const dummyMoov = buildMoov(0, 0);
      const mdatDataOffset = ftyp.length + dummyMoov.length + 8;
      const moov = buildMoov(mdatDataOffset, mdatDataOffset + totalVideoBytes);
      const mdatHeader = concatU8([u32(8 + totalVideoBytes + totalAudioBytes), ascii('mdat')]);
      const mp4Parts = [ftyp, moov, mdatHeader, ...videoSamples.map(s => s.data), ...audioSamples];
      const blob = new Blob(mp4Parts, { type: 'video/mp4' });
      const meta = {
        mime: 'video/mp4;codecs=' + chosenVideoCodec + ',mp4a.40.2',
        hasAudioTrack: true,
        bytes: blob.size,
        renderedFrames: totalFrames,
        effectiveFps: targetFps,
        durationSec: totalDuration,
        fastWebCodecs: true
      };
      if (downloadFilename) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = downloadFilename;
        document.body.appendChild(a);
        a.click();
        return meta;
      }
      const buf = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      const chunkSize = 0x8000;
      for (let i = 0; i < buf.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, buf.subarray(i, i + chunkSize));
      }
      return { ...meta, base64: btoa(binary) };
    },
    async recordVideo({ mimeTypes = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E', 'video/webm;codecs=vp9,opus'], videoBitsPerSecond = 3800000, audioBitsPerSecond = 128000, downloadFilename = null } = {}) {
      document.body.classList.add('render-mode');
      pause();
      await Promise.all([ensureAudio(true), ensureImages()]);

      let chosenMime = null;
      for (const m of mimeTypes) {
        if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) {
          chosenMime = m;
          break;
        }
      }
      if (!chosenMime) throw new Error('NO_SUPPORTED_VIDEO_MIME');

      const wantsAudio = chosenMime.includes('mp4a') || chosenMime.includes('opus');
      const vStream = canvas.captureStream(spec.fps || 30);
      const tracks = [...vStream.getVideoTracks()];
      if (wantsAudio && mediaDest) tracks.push(...mediaDest.stream.getAudioTracks());
      const combined = new MediaStream(tracks);

      const rec = new MediaRecorder(combined, {
        mimeType: chosenMime,
        videoBitsPerSecond,
        ...(wantsAudio ? { audioBitsPerSecond } : {})
      });
      const chunks = [];
      rec.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
      const stopped = new Promise(resolve => { rec.onstop = resolve; });

      // Start clock-locked playback & recording, paced strictly to targetFps
      const targetFps = Math.max(24, Math.min(30, Number(spec.fps) || 30));
      renderFrame(0);
      rec.start(250);
      const baseAudio = scheduleAllAudioFrom(0);
      const total = timeline.totalDurationSec;
      let renderedFrames = 1;
      let lastFrameSlot = 0;

      await new Promise(resolve => {
        const startPerf = performance.now();
        function step() {
          const elapsed = audioCtx ? Math.max(0, audioCtx.currentTime - baseAudio) : (performance.now() - startPerf) / 1000;
          const clamped = Math.min(total, elapsed);
          const slot = Math.floor(clamped * targetFps);
          if (slot > lastFrameSlot) {
            renderFrame(clamped);
            renderedFrames += 1;
            lastFrameSlot = slot;
          }
          if (elapsed < total + 0.12) {
            requestAnimationFrame(step);
          } else {
            if (clamped < total || lastFrameSlot < Math.floor(total * targetFps)) {
              renderFrame(total);
              renderedFrames += 1;
            }
            resolve();
          }
        }
        requestAnimationFrame(step);
      });

      rec.stop();
      await stopped;
      stopScheduledAudio();

      const blob = new Blob(chunks, { type: chosenMime });
      const meta = {
        mime: chosenMime,
        hasAudioTrack: wantsAudio,
        bytes: blob.size,
        renderedFrames,
        effectiveFps: Number((renderedFrames / Math.max(0.1, total)).toFixed(2)),
        durationSec: total
      };
      if (downloadFilename) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = downloadFilename;
        document.body.appendChild(a);
        a.click();
        return meta;
      }
      const buf = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      const chunkSize = 0x8000;
      for (let i = 0; i < buf.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, buf.subarray(i, i + chunkSize));
      }
      return { ...meta, base64: btoa(binary) };
    }
  };
})();
</script>
</body>
</html>`;
}
