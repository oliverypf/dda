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
  'control-center'
]);
export const DRAMA_MOODS = Object.freeze(['tense', 'alert', 'calm', 'dramatic', 'hopeful', 'triumph', 'comedy']);
export const DRAMA_SHOTS = Object.freeze([
  'establishing',
  'two-shot',
  'medium',
  'close-up',
  'over-shoulder',
  'split-screen',
  'prop-insert'
]);
export const DRAMA_CAMERAS = Object.freeze(['static', 'push-in', 'pull-out', 'pan-left', 'pan-right', 'shake']);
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
  'celebrate'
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
  'ding'
]);
export const DRAMA_TRANSITIONS = Object.freeze(['cut', 'fade', 'wipe', 'flash', 'zoom-in']);
export const DRAMA_PROP_KINDS = Object.freeze([
  'none',
  'terminal',
  'alert',
  'diff',
  'approval-card',
  'chat-phone',
  'metric-board',
  'evidence-stamp'
]);
export const DRAMA_HAIR_STYLES = Object.freeze(['short', 'side-part', 'bob', 'ponytail', 'long', 'ai-core']);
export const DRAMA_OUTFITS = Object.freeze(['hoodie', 'suit', 'shirt', 'lab', 'casual', 'hologram']);

export const DEFAULT_DRAMA_THEME = 'cyber-noir';
export const DEFAULT_DRAMA_ASPECT = '16:9';
export const MAX_DRAMA_SCENES = 12;
export const MAX_DRAMA_BEATS_PER_SCENE = 12;
export const MAX_DRAMA_CHARACTERS = 6;

const CHARACTER_COLORS = ['#fbbf24', '#a78bfa', '#34d399', '#38bdf8', '#fb7185', '#fb923c'];

function clampText(value, maxLen, fallback = '') {
  const s = String(value ?? '').replace(/\r\n?/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return fallback;
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function pickEnum(value, allowed, fallback) {
  const s = String(value ?? '').trim().toLowerCase();
  return allowed.includes(s) ? s : fallback;
}

function normalizeProp(rawProp) {
  if (!rawProp || typeof rawProp !== 'object') return null;
  const kind = pickEnum(rawProp.kind || rawProp.type, DRAMA_PROP_KINDS, 'terminal');
  if (kind === 'none') return null;
  const rawLines = Array.isArray(rawProp.lines) ? rawProp.lines : (Array.isArray(rawProp.items) ? rawProp.items : []);
  const lines = rawLines
    .slice(0, 8)
    .map((line) => {
      if (typeof line === 'string') return { label: '', text: clampText(line, 110), tone: 'neutral' };
      return {
        label: clampText(line?.label || line?.key || '', 32),
        text: clampText(line?.text || line?.value || line?.detail || '', 110),
        tone: pickEnum(line?.tone || line?.status, ['neutral', 'ok', 'danger', 'warn', 'info', 'dim'], 'neutral')
      };
    })
    .filter((l) => l.text || l.label);
  return {
    kind,
    title: clampText(rawProp.title || rawProp.heading || 'SYSTEM', 48),
    subtitle: clampText(rawProp.subtitle || '', 64),
    status: pickEnum(rawProp.status || rawProp.tone, ['info', 'ok', 'danger', 'warn'], 'info'),
    stamp: clampText(rawProp.stamp || '', 32),
    lines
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

  // Normalize characters
  const rawChars = Array.isArray(rawSpec.characters) ? rawSpec.characters.slice(0, MAX_DRAMA_CHARACTERS) : [];
  const characters = [];
  const charMap = new Map();

  rawChars.forEach((c, idx) => {
    const id = clampText(c?.id || `char${idx + 1}`, 32).toLowerCase().replace(/[^a-z0-9_-]/g, '') || `char${idx + 1}`;
    if (charMap.has(id)) return;
    const type = c?.type === 'ai' || c?.gender === 'ai' ? 'ai' : 'human';
    const gender = type === 'ai' ? 'ai' : pickEnum(c?.gender, ['male', 'female'], idx % 2 === 0 ? 'male' : 'female');
    const preset = resolveVoicePreset(c?.voice, { gender, type, role: c?.role });
    const defaultHair = type === 'ai' ? 'ai-core' : (gender === 'female' ? (idx % 2 === 0 ? 'bob' : 'ponytail') : (idx % 2 === 0 ? 'short' : 'side-part'));
    const defaultOutfit = type === 'ai' ? 'hologram' : (idx === 0 ? 'hoodie' : 'shirt');
    const charObj = {
      id,
      name: clampText(c?.name || id, 24),
      role: clampText(c?.role || '', 40),
      type,
      gender,
      voice: preset.id,
      voicePreset: preset,
      accentColor: /^#[0-9a-f]{6}$/i.test(String(c?.accentColor || '')) ? String(c.accentColor) : CHARACTER_COLORS[idx % CHARACTER_COLORS.length],
      hairStyle: pickEnum(c?.hairStyle, DRAMA_HAIR_STYLES, defaultHair),
      outfit: pickEnum(c?.outfit, DRAMA_OUTFITS, defaultOutfit),
      glasses: Boolean(c?.glasses)
    };
    characters.push(charObj);
    charMap.set(id, charObj);
  });

  // Always allow 'narrator' even if not declared
  const narratorPreset = resolveVoicePreset('narrator', { gender: 'male', type: 'human', role: 'narrator' });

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
      const defaultShot = bIdx === 0 ? 'establishing' : (sceneProp && b?.focusProp ? 'prop-insert' : (characters.length >= 2 ? 'two-shot' : 'medium'));
      const propUpdate = b?.propUpdate && typeof b.propUpdate === 'object' ? {
        ...(b.propUpdate.title ? { title: clampText(b.propUpdate.title, 48) } : {}),
        ...(b.propUpdate.status ? { status: pickEnum(b.propUpdate.status, ['info', 'ok', 'danger', 'warn'], 'info') } : {}),
        ...(b.propUpdate.stamp !== undefined ? { stamp: clampText(b.propUpdate.stamp, 32) } : {}),
        ...(Array.isArray(b.propUpdate.appendLines) ? {
          appendLines: b.propUpdate.appendLines.slice(0, 4).map((l) => typeof l === 'string'
            ? { label: '', text: clampText(l, 110), tone: 'neutral' }
            : {
                label: clampText(l?.label || '', 32),
                text: clampText(l?.text || l?.value || '', 110),
                tone: pickEnum(l?.tone || l?.status, ['neutral', 'ok', 'danger', 'warn', 'info', 'dim'], 'neutral')
              })
        } : {})
      } : null;

      const emotion = pickEnum(b?.emotion, DRAMA_EMOTIONS, 'neutral');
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
      const rawTarget = clampText(b?.target || b?.to || '', 32).toLowerCase();
      const targetId = rawTarget && rawTarget !== speakerId && charMap.has(rawTarget) ? rawTarget : '';

      return {
        id: `s${sIdx + 1}b${bIdx + 1}`,
        speaker: speakerId,
        target: targetId,
        text,
        subtitle: clampText(b?.subtitle || text, 160),
        emotion,
        action: pickEnum(b?.action || b?.pose, DRAMA_ACTIONS, inferredAction),
        shot: pickEnum(b?.shot, DRAMA_SHOTS, defaultShot),
        camera: pickEnum(b?.camera, DRAMA_CAMERAS, bIdx === 0 ? 'push-in' : 'static'),
        sfx: pickEnum(b?.sfx, DRAMA_SFX, 'none'),
        callout: clampText(b?.callout || b?.badge || '', 36),
        impactText: clampText(b?.impactText || b?.impact || '', 24),
        focusProp: Boolean(b?.focusProp),
        propUpdate,
        pauseAfterSec: Math.max(0.15, Math.min(2.5, Number(b?.pauseAfterSec ?? 0.38) || 0.38)),
        voicePreset: speakerId === 'narrator' ? narratorPreset : charMap.get(speakerId).voicePreset
      };
    });

    const chapterCard = rawScene.chapterCard && typeof rawScene.chapterCard === 'object' ? {
      kicker: clampText(rawScene.chapterCard.kicker || `第 ${sIdx + 1} 幕`, 28),
      title: clampText(rawScene.chapterCard.title || rawScene.title || '', 44),
      subtitle: clampText(rawScene.chapterCard.subtitle || '', 64),
      durationSec: Math.max(1.4, Math.min(3.5, Number(rawScene.chapterCard.durationSec ?? 2.1) || 2.1))
    } : null;

    return {
      id: clampText(rawScene.id || `scene-${sIdx + 1}`, 32),
      index: sIdx + 1,
      title: clampText(rawScene.title || `第 ${sIdx + 1} 幕`, 48),
      location: clampText(rawScene.location || '', 48),
      timecode: clampText(rawScene.timecode || rawScene.clock || '', 24),
      setting: pickEnum(rawScene.setting, DRAMA_SETTINGS, sIdx === rawScenes.length - 1 ? 'morning-office' : 'night-office'),
      mood: sceneMood,
      bgm: pickEnum(rawScene.bgm, [...DRAMA_MOODS, 'cinematic', 'tech', 'emotional', 'none'], sceneMood),
      transition: pickEnum(rawScene.transition, DRAMA_TRANSITIONS, sIdx === 0 ? 'fade' : 'cut'),
      prop: sceneProp,
      chapterCard,
      beats
    };
  });

  const introCard = rawSpec.introCard === false ? null : {
    kicker: clampText(rawSpec.introCard?.kicker || 'DDA MICRO DRAMA', 36),
    title: clampText(rawSpec.introCard?.title || title, 56),
    subtitle: clampText(rawSpec.introCard?.subtitle || rawSpec.subtitle || '', 72),
    durationSec: Math.max(1.2, Math.min(3.2, Number(rawSpec.introCard?.durationSec ?? 2.0) || 2.0))
  };

  const endCard = rawSpec.endCard === false ? null : {
    kicker: clampText(rawSpec.endCard?.kicker || 'THE END', 36),
    title: clampText(rawSpec.endCard?.title || rawSpec.tagline || title, 56),
    subtitle: clampText(rawSpec.endCard?.subtitle || rawSpec.subtitle || '', 72),
    credits: clampText(rawSpec.endCard?.credits || 'Powered by dda Short-Drama Engine', 72),
    durationSec: Math.max(1.8, Math.min(4.0, Number(rawSpec.endCard?.durationSec ?? 2.6) || 2.6))
  };

  return {
    title,
    subtitle: clampText(rawSpec.subtitle || '', 96),
    tagline: clampText(rawSpec.tagline || '', 72),
    aspectRatio: aspect.id,
    width: aspect.width,
    height: aspect.height,
    fps,
    themeId,
    theme,
    bgmMood,
    characters,
    scenes,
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
      if ((scene.prop.lines?.length || 0) + appended < 2) sparseProps += 1;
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
export async function compileDrama(rawSpec, { voiceMode = 'auto', ttsTimeoutMs = 45000, signal } = {}) {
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

  const voiceResult = await synthesizeDramaVoices(flatVoiceRequests, {
    voiceMode,
    timeoutMs: ttsTimeoutMs,
    signal
  });

  let cursor = 0;
  const intro = spec.introCard ? {
    ...spec.introCard,
    startSec: cursor,
    endSec: Number((cursor + spec.introCard.durationSec).toFixed(3))
  } : null;
  if (intro) cursor = intro.endSec;

  const timedScenes = [];
  const flatBeats = [];
  const audioClips = {};

  for (const scene of spec.scenes) {
    const sceneStart = cursor;
    // Brief scene establishing lead-in (0.35s)
    cursor = Number((cursor + 0.35).toFixed(3));
    const sceneBeats = [];

    for (const beat of scene.beats) {
      const voice = voiceResult.byId.get(beat.id);
      const speechDur = voice?.durationSec || estimateSpeechDurationSec(beat.text, beat.voicePreset?.rate);
      const beatStart = cursor;
      const speechEnd = Number((beatStart + speechDur).toFixed(3));
      const beatEnd = Number((speechEnd + beat.pauseAfterSec).toFixed(3));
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
        shot: beat.shot,
        camera: beat.camera,
        sfx: beat.sfx,
        callout: beat.callout,
        impactText: beat.impactText,
        focusProp: beat.focusProp,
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
    startSec: cursor,
    endSec: Number((cursor + spec.endCard.durationSec).toFixed(3))
  } : null;
  if (endCard) cursor = endCard.endSec;

  const totalDurationSec = Number(cursor.toFixed(3));
  const timeline = {
    totalDurationSec,
    intro,
    endCard,
    scenes: timedScenes,
    beats: flatBeats,
    voiceSummary: {
      engine: voiceResult.engine,
      synthesizedCount: voiceResult.synthesizedCount,
      totalLines: voiceResult.totalLines,
      availableVoices: voiceResult.availableVoices.map((v) => v.name),
      ...(voiceResult.note ? { note: voiceResult.note } : {})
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
  const { spec, timeline, audioClips, srt } = DATA;
  const W = spec.width;
  const H = spec.height;
  const IS_PORTRAIT = W < H;
  const THEME = spec.theme;
  const CHAR_MAP = Object.fromEntries(spec.characters.map(c => [c.id, c]));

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
  const decodedBuffers = new Map();
  let audioReady = false;
  let muted = false;
  let activeNodes = [];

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
      comp.connect(masterGain);
      masterGain.connect(audioCtx.destination);
      mediaDest = audioCtx.createMediaStreamDestination();
      masterGain.connect(mediaDest);
    }
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    if (!audioReady) {
      for (const [id, b64] of Object.entries(audioClips || {})) {
        try {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const decoded = await audioCtx.decodeAudioData(bytes.buffer.slice(0));
          decodedBuffers.set(id, decoded);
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
    }
  }

  function scheduleBgm(fromSec, baseAudioTime) {
    if (!audioCtx || spec.bgmMood === 'none') return;
    const total = timeline.totalDurationSec;
    // Chord progressions by mood (Hz)
    const MOOD_CHORDS = {
      tense: [[110, 130.81, 164.81], [98, 123.47, 146.83]],
      alert: [[110, 130.81, 155.56], [103.83, 123.47, 155.56]],
      dramatic: [[110, 164.81, 220], [130.81, 196, 261.63], [146.83, 220, 293.66], [123.47, 185, 246.94]],
      cinematic: [[130.81, 196, 246.94], [110, 164.81, 220], [146.83, 220, 261.63], [98, 146.83, 196]],
      tech: [[130.81, 196, 293.66], [146.83, 220, 329.63]],
      calm: [[130.81, 164.81, 196, 246.94], [110, 130.81, 164.81, 196]],
      hopeful: [[130.81, 164.81, 196, 246.94], [146.83, 185, 220, 277.18], [164.81, 196, 246.94, 329.63], [174.61, 220, 261.63, 329.63]],
      triumph: [[130.81, 196, 261.63, 329.63], [174.61, 220, 261.63, 349.23], [196, 246.94, 293.66, 392]],
      comedy: [[261.63, 329.63, 392], [293.66, 349.23, 440], [246.94, 293.66, 392]]
    };

    // Schedule gentle 2-second atmospheric pads across the drama
    const stepSec = 2.4;
    let barIdx = 0;
    for (let t = Math.floor(fromSec / stepSec) * stepSec; t < total; t += stepSec) {
      const startOffset = Math.max(0, t - fromSec);
      const dur = Math.min(stepSec + 0.3, total - Math.max(fromSec, t));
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
      filter.frequency.value = (mood === 'tense' || mood === 'alert') ? 520 : 880;
      const padGain = audioCtx.createGain();
      padGain.gain.setValueAtTime(0.001, when);
      padGain.gain.linearRampToValueAtTime(0.22, when + 0.45);
      padGain.gain.setValueAtTime(0.20, when + Math.max(0.5, dur - 0.55));
      padGain.gain.exponentialRampToValueAtTime(0.001, when + dur);
      filter.connect(padGain);
      padGain.connect(bgmBus);
      activeNodes.push(filter, padGain);

      notes.forEach((freq, ni) => {
        const osc = audioCtx.createOscillator();
        osc.type = (mood === 'tense' || mood === 'alert') ? 'sawtooth' : (ni === 0 ? 'sine' : 'triangle');
        osc.frequency.setValueAtTime(freq, when);
        osc.detune.setValueAtTime(ni % 2 === 0 ? -5 : 6, when);
        const ng = audioCtx.createGain();
        ng.gain.value = ni === 0 ? 0.44 : 0.20;
        osc.connect(ng);
        ng.connect(filter);
        osc.start(when);
        osc.stop(when + dur + 0.05);
        activeNodes.push(osc, ng);
      });

      // Melodic arpeggio / pluck motif for musical richness
      const arpSteps = (mood === 'tense' || mood === 'alert') ? 6 : 4;
      const arpInterval = stepSec / arpSteps;
      for (let a = 0; a < arpSteps; a++) {
        const at = when + a * arpInterval;
        if (at >= baseAudioTime + (total - fromSec)) break;
        const noteFreq = notes[(a + barIdx) % notes.length] * (mood === 'comedy' || mood === 'hopeful' || mood === 'triumph' ? 2 : 1);
        const arp = audioCtx.createOscillator();
        arp.type = (mood === 'tense' || mood === 'alert') ? 'triangle' : 'sine';
        arp.frequency.setValueAtTime(noteFreq, at);
        const ag = audioCtx.createGain();
        ag.gain.setValueAtTime(0.001, at);
        ag.gain.linearRampToValueAtTime(0.14, at + 0.015);
        ag.gain.exponentialRampToValueAtTime(0.001, at + Math.min(0.45, arpInterval * 0.9));
        arp.connect(ag); ag.connect(bgmBus);
        arp.start(at); arp.stop(at + Math.min(0.5, arpInterval));
        activeNodes.push(arp, ag);
      }

      // Subtle rhythmic sub-pulse for tense/alert/tech/dramatic
      if (mood === 'tense' || mood === 'alert' || mood === 'tech' || mood === 'dramatic') {
        for (let p = 0; p < 4; p++) {
          const pt = when + p * 0.6;
          if (pt >= baseAudioTime + (total - fromSec)) break;
          const pulse = audioCtx.createOscillator();
          pulse.type = 'sine';
          pulse.frequency.setValueAtTime(notes[0] * 0.5, pt);
          const pg = audioCtx.createGain();
          pg.gain.setValueAtTime(0.001, pt);
          pg.gain.linearRampToValueAtTime(0.24, pt + 0.025);
          pg.gain.exponentialRampToValueAtTime(0.001, pt + 0.24);
          pulse.connect(pg); pg.connect(bgmBus);
          pulse.start(pt); pulse.stop(pt + 0.28);
          activeNodes.push(pulse, pg);
        }
      }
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

  function scheduleAllAudioFrom(fromSec) {
    stopScheduledAudio();
    if (!audioCtx) return;
    const base = audioCtx.currentTime + 0.03;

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
    for (const b of sc.beats) {
      if (t >= b.startSec) activeBeat = b;
    }
    // Merge prop updates up to current time
    let effectiveProp = sc.prop ? { ...sc.prop, lines: [...(sc.prop.lines || [])] } : null;
    let stampAge = 99;
    if (effectiveProp) {
      for (const b of sc.beats) {
        if (t >= b.startSec && b.propUpdate) {
          if (b.propUpdate.title) effectiveProp.title = b.propUpdate.title;
          if (b.propUpdate.status) effectiveProp.status = b.propUpdate.status;
          if (b.propUpdate.stamp !== undefined) {
            effectiveProp.stamp = b.propUpdate.stamp;
            stampAge = Math.min(stampAge, t - b.startSec);
          }
          if (b.propUpdate.appendLines) {
            effectiveProp.lines.push(...b.propUpdate.appendLines);
          }
        }
      }
    }
    return {
      phase: 'scene',
      scene: sc,
      beat: activeBeat,
      prop: effectiveProp,
      stampAge,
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
    } else if (setting === 'street-night') {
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

  function drawHumanCharacter(char, cx, cy, scale, {
    facing = 1,
    speaking = false,
    mouthOpen = 0,
    emotion = 'neutral',
    action = 'idle',
    t = 0,
    dimmed = false,
    silhouette = false,
    showNameplate = true
  }) {
    ctx.save();
    const breath = Math.sin(t * 2.1 + cx * 0.01) * 3.0 * scale;
    const talkBob = speaking ? Math.sin(t * 10.5) * mouthOpen * 3.0 * scale : 0;
    const recoilX = action === 'shocked-recoil' ? -facing * 12 * scale : (action === 'pointing' || emotion === 'angry' ? facing * 8 * scale : 0);
    const tilt = action === 'thinking' ? -facing * 0.045 : (action === 'shocked-recoil' ? -facing * 0.05 : (speaking ? Math.sin(t * 4.2) * 0.018 : 0));
    ctx.translate(cx + recoilX, cy + breath - talkBob);
    ctx.rotate(tilt);
    ctx.globalAlpha = silhouette ? 0.82 : (dimmed ? 0.52 : 1);

    const accent = char.accentColor || THEME.accent;
    const isFem = char.gender === 'female';
    const skinLight = silhouette ? '#101624' : (isFem ? '#fde7dc' : '#f6d7c3');
    const skinMid = silhouette ? '#0b101b' : (isFem ? '#f2cbb8' : '#e4b89c');
    const skinShadow = silhouette ? '#080c15' : (isFem ? '#d9a48d' : '#c69376');
    const hairDark = silhouette ? '#070b14' : (isFem ? '#191628' : '#141a28');
    const hairMid = silhouette ? '#0b101d' : (isFem ? '#2b2442' : '#242e44');
    const outfitPalettes = {
      hoodie: ['#243454', '#162138'],
      suit: ['#1b2336', '#0f1422'],
      shirt: ['#2d4064', '#1b2944'],
      lab: ['#eef4fc', '#cbd6e8'],
      casual: ['#2e344b', '#1b1f30']
    };
    const [bodyTop, bodyBot] = silhouette ? ['#0b101c', '#050811'] : (outfitPalettes[char.outfit] || ['#243047', '#131b2c']);

    // Soft rim-light halo behind character
    if (!silhouette) {
      const halo = ctx.createRadialGradient(0, -28 * scale, 18 * scale, 0, -18 * scale, 178 * scale);
      halo.addColorStop(0, hexToRgba(accent, speaking ? 0.34 : 0.14));
      halo.addColorStop(0.6, hexToRgba(accent, speaking ? 0.08 : 0.03));
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, -18 * scale, 178 * scale, 0, Math.PI * 2);
      ctx.fill();
    }

    // Back hair layer with gentle sway
    const hairSway = Math.sin(t * 2.2) * 3 * scale;
    const hairGrad = ctx.createLinearGradient(-40 * scale, -112 * scale, 40 * scale, 70 * scale);
    hairGrad.addColorStop(0, hairMid);
    hairGrad.addColorStop(1, hairDark);
    ctx.fillStyle = hairGrad;
    if (char.hairStyle === 'long') {
      ctx.beginPath();
      ctx.moveTo(-62 * scale, -96 * scale);
      ctx.quadraticCurveTo(-78 * scale + hairSway, -6 * scale, -66 * scale + hairSway, 92 * scale);
      ctx.lineTo(66 * scale + hairSway, 92 * scale);
      ctx.quadraticCurveTo(78 * scale + hairSway, -6 * scale, 62 * scale, -96 * scale);
      ctx.closePath();
      ctx.fill();
    } else if (char.hairStyle === 'bob') {
      ctx.beginPath();
      ctx.moveTo(-58 * scale, -96 * scale);
      ctx.quadraticCurveTo(-72 * scale, -24 * scale, -54 * scale + hairSway * 0.5, 22 * scale);
      ctx.lineTo(54 * scale + hairSway * 0.5, 22 * scale);
      ctx.quadraticCurveTo(72 * scale, -24 * scale, 58 * scale, -96 * scale);
      ctx.closePath();
      ctx.fill();
    } else if (char.hairStyle === 'ponytail') {
      ctx.beginPath();
      ctx.moveTo(-facing * 36 * scale, -68 * scale);
      ctx.quadraticCurveTo(-facing * 86 * scale + hairSway, -54 * scale, -facing * 72 * scale + hairSway * 1.4, 24 * scale);
      ctx.quadraticCurveTo(-facing * 44 * scale, 2 * scale, -facing * 42 * scale, -34 * scale);
      ctx.closePath();
      ctx.fill();
      // Hair tie accent
      if (!silhouette) {
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.ellipse(-facing * 44 * scale, -58 * scale, 7 * scale, 10 * scale, facing * 0.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Shoulders & Torso with cel-shaded gradient
    const torsoGrad = ctx.createLinearGradient(-90 * scale, 34 * scale, 90 * scale, 180 * scale);
    torsoGrad.addColorStop(0, bodyTop);
    torsoGrad.addColorStop(1, bodyBot);
    ctx.fillStyle = torsoGrad;
    ctx.beginPath();
    ctx.moveTo(-108 * scale, 185 * scale);
    ctx.bezierCurveTo(-102 * scale, 84 * scale, -84 * scale, 48 * scale, -26 * scale, 36 * scale);
    ctx.lineTo(26 * scale, 36 * scale);
    ctx.bezierCurveTo(84 * scale, 48 * scale, 102 * scale, 84 * scale, 108 * scale, 185 * scale);
    ctx.closePath();
    ctx.fill();

    // Subtle fabric fold shadow on far side
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.beginPath();
    ctx.moveTo(facing * 24 * scale, 38 * scale);
    ctx.bezierCurveTo(facing * 82 * scale, 50 * scale, facing * 100 * scale, 86 * scale, facing * 106 * scale, 185 * scale);
    ctx.lineTo(facing * 56 * scale, 185 * scale);
    ctx.quadraticCurveTo(facing * 52 * scale, 96 * scale, facing * 24 * scale, 38 * scale);
    ctx.closePath();
    ctx.fill();

    // Crisp rim highlight on lit shoulder
    if (!silhouette) {
      ctx.strokeStyle = hexToRgba(accent, speaking ? 0.85 : 0.36);
      ctx.lineWidth = 3.2 * scale;
      ctx.beginPath();
      ctx.moveTo(-facing * 101 * scale, 170 * scale);
      ctx.bezierCurveTo(-facing * 95 * scale, 86 * scale, -facing * 78 * scale, 50 * scale, -facing * 26 * scale, 38 * scale);
      ctx.stroke();
    }

    // Detailed outfit collars & lapels
    if (!silhouette) {
      if (char.outfit === 'suit') {
        ctx.fillStyle = '#eef4fc';
        ctx.beginPath();
        ctx.moveTo(-22 * scale, 36 * scale); ctx.lineTo(0, 96 * scale); ctx.lineTo(22 * scale, 36 * scale);
        ctx.closePath(); ctx.fill();
        // Tailored jacket lapels
        ctx.fillStyle = '#25314a';
        ctx.beginPath();
        ctx.moveTo(-26 * scale, 36 * scale); ctx.lineTo(-42 * scale, 74 * scale); ctx.lineTo(-4 * scale, 104 * scale); ctx.lineTo(-14 * scale, 46 * scale);
        ctx.closePath(); ctx.fill();
        ctx.beginPath();
        ctx.moveTo(26 * scale, 36 * scale); ctx.lineTo(42 * scale, 74 * scale); ctx.lineTo(4 * scale, 104 * scale); ctx.lineTo(14 * scale, 46 * scale);
        ctx.closePath(); ctx.fill();
        // Tie
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.moveTo(-5.5 * scale, 44 * scale); ctx.lineTo(5.5 * scale, 44 * scale);
        ctx.lineTo(8.5 * scale, 118 * scale); ctx.lineTo(0, 128 * scale); ctx.lineTo(-8.5 * scale, 118 * scale);
        ctx.closePath(); ctx.fill();
      } else if (char.outfit === 'hoodie') {
        // Layered hood collar
        ctx.fillStyle = '#1b2842';
        ctx.beginPath();
        ctx.ellipse(0, 42 * scale, 42 * scale, 18 * scale, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(accent, 0.72);
        ctx.lineWidth = 2.6 * scale;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-14 * scale, 52 * scale); ctx.lineTo(-16 * scale, 104 * scale);
        ctx.moveTo(14 * scale, 52 * scale); ctx.lineTo(16 * scale, 104 * scale);
        ctx.stroke();
      } else if (char.outfit === 'shirt') {
        // Crisp open collar + lanyard badge
        ctx.fillStyle = '#e2ecff';
        ctx.beginPath();
        ctx.moveTo(-28 * scale, 36 * scale); ctx.lineTo(-10 * scale, 62 * scale); ctx.lineTo(0, 48 * scale);
        ctx.lineTo(10 * scale, 62 * scale); ctx.lineTo(28 * scale, 36 * scale);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = hexToRgba(accent, 0.65); ctx.lineWidth = 2 * scale;
        ctx.beginPath(); ctx.moveTo(-12 * scale, 56 * scale); ctx.lineTo(0, 96 * scale); ctx.lineTo(12 * scale, 56 * scale); ctx.stroke();
        ctx.fillStyle = hexToRgba(accent, 0.25);
        roundRectPath(ctx, -10 * scale, 96 * scale, 20 * scale, 24 * scale, 4 * scale); ctx.fill();
        ctx.strokeStyle = hexToRgba(accent, 0.8); ctx.lineWidth = 1.4 * scale; ctx.stroke();
      } else {
        ctx.fillStyle = hexToRgba(accent, 0.28);
        ctx.beginPath();
        ctx.moveTo(-26 * scale, 36 * scale); ctx.lineTo(0, 74 * scale); ctx.lineTo(26 * scale, 36 * scale);
        ctx.closePath(); ctx.fill();
      }
    }

    // Neck + under-chin cast shadow
    ctx.fillStyle = skinMid;
    roundRectPath(ctx, -16 * scale, 8 * scale, 32 * scale, 36 * scale, 11 * scale);
    ctx.fill();
    ctx.fillStyle = skinShadow;
    ctx.beginPath();
    ctx.ellipse(0, 14 * scale, 17 * scale, 11 * scale, 0, 0, Math.PI);
    ctx.fill();

    // Anatomical head & jawline contour with soft directional skin gradient
    const headGrad = ctx.createRadialGradient(-facing * 18 * scale, -66 * scale, 8 * scale, 0, -42 * scale, 72 * scale);
    headGrad.addColorStop(0, skinLight);
    headGrad.addColorStop(0.68, skinMid);
    headGrad.addColorStop(1, skinShadow);
    ctx.fillStyle = headGrad;
    ctx.beginPath();
    ctx.moveTo(0, -106 * scale);
    ctx.bezierCurveTo(46 * scale, -106 * scale, 53 * scale, -68 * scale, 48 * scale, -32 * scale);
    ctx.bezierCurveTo(43 * scale, -6 * scale, 20 * scale, 14 * scale, 0, 15 * scale);
    ctx.bezierCurveTo(-20 * scale, 14 * scale, -43 * scale, -6 * scale, -48 * scale, -32 * scale);
    ctx.bezierCurveTo(-53 * scale, -68 * scale, -46 * scale, -106 * scale, 0, -106 * scale);
    ctx.closePath();
    ctx.fill();

    // Ears
    ctx.fillStyle = skinShadow;
    ctx.beginPath();
    ctx.ellipse(-49 * scale, -40 * scale, 6.5 * scale, 11.5 * scale, -0.1, 0, Math.PI * 2);
    ctx.ellipse(49 * scale, -40 * scale, 6.5 * scale, 11.5 * scale, 0.1, 0, Math.PI * 2);
    ctx.fill();

    if (!silhouette) {
      // Soft cheek tint
      ctx.fillStyle = emotion === 'anxious' || emotion === 'angry' ? 'rgba(244,63,94,0.22)' : 'rgba(244,114,182,0.12)';
      ctx.beginPath();
      ctx.ellipse(-25 * scale, -24 * scale, 12 * scale, 5.5 * scale, 0, 0, Math.PI * 2);
      ctx.ellipse(25 * scale, -24 * scale, 12 * scale, 5.5 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      // Expressive Anime/Cel-Shaded Eyes
      const blinkCycle = (t + (char.id.charCodeAt(0) % 5) * 0.7) % 3.7;
      const blinking = blinkCycle > 3.56;
      const eyeY = -46 * scale;
      const eyeShiftX = facing * 4.5 * scale;
      const eyeOpenY = blinking ? 1.5 * scale : (emotion === 'shocked' ? 11.5 * scale : emotion === 'smirk' || emotion === 'determined' ? 7.2 * scale : 9.4 * scale);

      [-20, 20].forEach((exBase) => {
        const ex = exBase * scale + eyeShiftX;
        if (blinking || emotion === 'relieved') {
          ctx.strokeStyle = '#181c2c';
          ctx.lineWidth = 3.2 * scale;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.arc(ex, eyeY + 3 * scale, 9.5 * scale, Math.PI * 1.12, Math.PI * 1.88);
          ctx.stroke();
        } else {
          // Sclera
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.ellipse(ex, eyeY, 11 * scale, eyeOpenY, 0, 0, Math.PI * 2);
          ctx.fill();
          // Gradient Iris
          const px = ex + facing * 1.8 * scale;
          const pupilR = emotion === 'shocked' ? 4.4 * scale : 6.6 * scale;
          const irisGrad = ctx.createRadialGradient(px, eyeY + 2 * scale, 1 * scale, px, eyeY, pupilR);
          irisGrad.addColorStop(0, hexToRgba(accent, 0.92));
          irisGrad.addColorStop(0.65, '#1d2740');
          irisGrad.addColorStop(1, '#0d1322');
          ctx.fillStyle = irisGrad;
          ctx.beginPath();
          ctx.arc(px, eyeY, pupilR, 0, Math.PI * 2);
          ctx.fill();
          // Dark pupil center
          ctx.fillStyle = '#090d18';
          ctx.beginPath();
          ctx.arc(px, eyeY, pupilR * 0.45, 0, Math.PI * 2);
          ctx.fill();
          // Double catchlight
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(px - 2.4 * scale, eyeY - 2.6 * scale, 2.3 * scale, 0, Math.PI * 2);
          ctx.arc(px + 2.2 * scale, eyeY + 2.2 * scale, 1.1 * scale, 0, Math.PI * 2);
          ctx.fill();
          // Upper lash / eyelid contour
          ctx.strokeStyle = '#141826';
          ctx.lineWidth = (isFem ? 3.4 : 2.6) * scale;
          ctx.lineCap = 'round';
          ctx.beginPath();
          if (emotion === 'angry' || emotion === 'determined') {
            ctx.moveTo(ex - 11.5 * scale, eyeY - eyeOpenY * 0.55);
            ctx.lineTo(ex + 11.5 * scale, eyeY - eyeOpenY * 0.35);
          } else {
            ctx.ellipse(ex, eyeY, 11.5 * scale, eyeOpenY, 0, Math.PI * 1.08, Math.PI * 1.92);
          }
          ctx.stroke();
        }
      });

      // Eyebrows driven by emotion
      ctx.strokeStyle = hairDark;
      ctx.lineWidth = (isFem ? 3.0 : 3.8) * scale;
      ctx.lineCap = 'round';
      [-1, 1].forEach((side) => {
        const bx = side * 20 * scale + eyeShiftX;
        const by = -65 * scale;
        let yInner = by, yOuter = by;
        if (emotion === 'angry' || emotion === 'determined') { yInner += 6.5 * scale; yOuter -= 4.5 * scale; }
        else if (emotion === 'anxious') { yInner -= 6 * scale; yOuter += 4.5 * scale; }
        else if (emotion === 'shocked') { yInner -= 8.5 * scale; yOuter -= 7.5 * scale; }
        else if (emotion === 'thinking' && side === 1) { yInner -= 6 * scale; yOuter -= 3 * scale; }
        else if (emotion === 'smirk' && side === 1) { yInner -= 3 * scale; yOuter -= 6 * scale; }
        ctx.beginPath();
        ctx.moveTo(bx - side * 12 * scale, yOuter);
        ctx.lineTo(bx + side * 11 * scale, yInner);
        ctx.stroke();
      });

      // Glasses (sleek semi-rimless with subtle lens reflection)
      if (char.glasses) {
        ctx.fillStyle = 'rgba(186,230,253,0.08)';
        roundRectPath(ctx, -36 * scale + eyeShiftX, eyeY - 12 * scale, 30 * scale, 22 * scale, 6 * scale); ctx.fill();
        roundRectPath(ctx, 6 * scale + eyeShiftX, eyeY - 12 * scale, 30 * scale, 22 * scale, 6 * scale); ctx.fill();
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 2.2 * scale;
        roundRectPath(ctx, -36 * scale + eyeShiftX, eyeY - 12 * scale, 30 * scale, 22 * scale, 6 * scale); ctx.stroke();
        roundRectPath(ctx, 6 * scale + eyeShiftX, eyeY - 12 * scale, 30 * scale, 22 * scale, 6 * scale); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-6 * scale + eyeShiftX, eyeY - 2 * scale); ctx.lineTo(6 * scale + eyeShiftX, eyeY - 2 * scale); ctx.stroke();
      }

      // Subtle nose shadow
      ctx.strokeStyle = skinShadow;
      ctx.lineWidth = 2.0 * scale;
      ctx.beginPath();
      ctx.moveTo(eyeShiftX, -37 * scale);
      ctx.lineTo(eyeShiftX + facing * 3.2 * scale, -27 * scale);
      ctx.lineTo(eyeShiftX - facing * 1.2 * scale, -25.5 * scale);
      ctx.stroke();

      // Audio-RMS Lip-Sync Mouth
      const mouthY = -10 * scale;
      const mx = eyeShiftX;
      if (speaking && mouthOpen > 0.08) {
        const openH = (2.8 + mouthOpen * 12.5) * scale;
        const openW = (8.5 + mouthOpen * 6.5) * scale;
        ctx.fillStyle = '#5a1b2a';
        ctx.beginPath();
        ctx.ellipse(mx, mouthY + 2 * scale, openW, openH, 0, 0, Math.PI * 2);
        ctx.fill();
        // Tongue tint
        ctx.fillStyle = '#c4586a';
        ctx.beginPath();
        ctx.ellipse(mx, mouthY + openH * 0.48 + 2 * scale, openW * 0.65, openH * 0.35, 0, 0, Math.PI);
        ctx.fill();
        if (mouthOpen > 0.30) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(mx - openW * 0.56, mouthY - openH * 0.64, openW * 1.12, 3.0 * scale);
        }
        ctx.strokeStyle = '#993e4e';
        ctx.lineWidth = 1.8 * scale;
        ctx.stroke();
      } else {
        ctx.strokeStyle = '#823645';
        ctx.lineWidth = 2.8 * scale;
        ctx.lineCap = 'round';
        ctx.beginPath();
        if (emotion === 'relieved' || emotion === 'proud' || emotion === 'smirk') {
          ctx.moveTo(mx - 11 * scale, mouthY);
          ctx.quadraticCurveTo(mx, mouthY + 8.5 * scale, mx + 13 * scale, mouthY - 2.5 * scale);
        } else if (emotion === 'angry' || emotion === 'anxious') {
          ctx.moveTo(mx - 11 * scale, mouthY + 4 * scale);
          ctx.quadraticCurveTo(mx, mouthY - 4.5 * scale, mx + 11 * scale, mouthY + 4 * scale);
        } else if (emotion === 'shocked') {
          ctx.fillStyle = '#5a1b2a';
          ctx.ellipse(mx, mouthY + 2 * scale, 6.5 * scale, 8.5 * scale, 0, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.moveTo(mx - 10 * scale, mouthY + 1 * scale);
          ctx.quadraticCurveTo(mx, mouthY + 2.5 * scale, mx + 10 * scale, mouthY + 1 * scale);
        }
        ctx.stroke();
      }

      // Sweat drop on anxious / comic shock lines on shocked-recoil
      if (emotion === 'anxious') {
        ctx.fillStyle = '#7dd3fc';
        ctx.beginPath();
        ctx.moveTo(40 * scale, -74 * scale);
        ctx.quadraticCurveTo(46 * scale, -62 * scale, 40 * scale, -58 * scale);
        ctx.quadraticCurveTo(34 * scale, -62 * scale, 40 * scale, -74 * scale);
        ctx.fill();
      } else if (emotion === 'shocked' || action === 'shocked-recoil') {
        ctx.strokeStyle = hexToRgba(THEME.warm, 0.82);
        ctx.lineWidth = 2.8 * scale;
        ctx.lineCap = 'round';
        [-58, -42, 42, 58].forEach((sx, idx) => {
          const sy = idx % 2 === 0 ? -98 : -112;
          ctx.beginPath();
          ctx.moveTo(sx * scale, sy * scale);
          ctx.lineTo(sx * 1.18 * scale, (sy - 16) * scale);
          ctx.stroke();
        });
      }
    }

    // Sculpted Front Hair / Bangs + glossy highlight arc
    ctx.fillStyle = hairGrad;
    ctx.beginPath();
    ctx.arc(0, -64 * scale, 54 * scale, Math.PI * 0.94, Math.PI * 2.06);
    ctx.lineTo(52 * scale, -44 * scale);
    ctx.quadraticCurveTo(34 * scale, -78 * scale, 14 * scale, -62 * scale);
    ctx.quadraticCurveTo(0, -86 * scale, -18 * scale, -60 * scale);
    ctx.quadraticCurveTo(-36 * scale, -78 * scale, -52 * scale, -44 * scale);
    ctx.closePath();
    ctx.fill();

    if (!silhouette) {
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 4.2 * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(-8 * scale, -72 * scale, 35 * scale, Math.PI * 1.16, Math.PI * 1.62);
      ctx.stroke();
    }

    // Expressive Acting Arms & Hand Poses (driven by beat.action!)
    if (!silhouette) {
      ctx.save();
      const handWave = speaking ? Math.sin(t * 7.5) * 4 * scale : Math.sin(t * 2.2) * 1.5 * scale;
      if (action === 'pointing' || action === 'present') {
        const px = facing * (action === 'pointing' ? 88 : 78) * scale;
        const py = (action === 'pointing' ? 56 : 74) * scale + handWave;
        ctx.strokeStyle = bodyTop;
        ctx.lineWidth = 22 * scale;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(facing * 52 * scale, 96 * scale);
        ctx.quadraticCurveTo(facing * 70 * scale, 82 * scale, px - facing * 10 * scale, py + 6 * scale);
        ctx.stroke();
        ctx.fillStyle = skinLight;
        ctx.beginPath(); ctx.arc(px, py, 11 * scale, 0, Math.PI * 2); ctx.fill();
        if (action === 'pointing') {
          ctx.strokeStyle = skinLight; ctx.lineWidth = 6 * scale;
          ctx.beginPath(); ctx.moveTo(px, py - 2 * scale); ctx.lineTo(px + facing * 18 * scale, py - 8 * scale); ctx.stroke();
        }
      } else if (action === 'thinking') {
        ctx.strokeStyle = bodyTop; ctx.lineWidth = 20 * scale; ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(facing * 46 * scale, 108 * scale);
        ctx.quadraticCurveTo(facing * 40 * scale, 52 * scale, facing * 12 * scale, 12 * scale);
        ctx.stroke();
        ctx.fillStyle = skinLight;
        ctx.beginPath(); ctx.arc(facing * 10 * scale, 10 * scale, 10 * scale, 0, Math.PI * 2); ctx.fill();
      } else if (action === 'arms-crossed') {
        ctx.strokeStyle = bodyTop; ctx.lineWidth = 22 * scale; ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-64 * scale, 108 * scale); ctx.lineTo(44 * scale, 100 * scale);
        ctx.moveTo(64 * scale, 116 * scale); ctx.lineTo(-42 * scale, 112 * scale);
        ctx.stroke();
        ctx.strokeStyle = hexToRgba(accent, 0.35); ctx.lineWidth = 2 * scale;
        ctx.beginPath(); ctx.moveTo(-44 * scale, 102 * scale); ctx.lineTo(44 * scale, 100 * scale); ctx.stroke();
      } else if (action === 'phone') {
        ctx.strokeStyle = bodyTop; ctx.lineWidth = 20 * scale; ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(facing * 56 * scale, 108 * scale);
        ctx.quadraticCurveTo(facing * 64 * scale, 64 * scale, facing * 42 * scale, 22 * scale);
        ctx.stroke();
        ctx.fillStyle = '#0f172a';
        roundRectPath(ctx, facing * 32 * scale, -10 * scale, 20 * scale, 36 * scale, 4 * scale); ctx.fill();
        ctx.strokeStyle = THEME.accent; ctx.lineWidth = 1.6 * scale; ctx.stroke();
        ctx.fillStyle = skinLight;
        ctx.beginPath(); ctx.arc(facing * 42 * scale, 16 * scale, 9 * scale, 0, Math.PI * 2); ctx.fill();
      } else if (action === 'typing') {
        const tap = Math.sin(t * 22) * 3 * scale;
        ctx.fillStyle = 'rgba(15,23,42,0.88)';
        roundRectPath(ctx, -56 * scale, 96 * scale, 112 * scale, 22 * scale, 6 * scale); ctx.fill();
        ctx.strokeStyle = hexToRgba(THEME.accent, 0.7); ctx.lineWidth = 1.6 * scale; ctx.stroke();
        ctx.fillStyle = skinLight;
        ctx.beginPath(); ctx.arc(-22 * scale, 96 * scale + tap, 9 * scale, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(22 * scale, 96 * scale - tap, 9 * scale, 0, Math.PI * 2); ctx.fill();
      } else if (action === 'shocked-recoil') {
        [-1, 1].forEach((side) => {
          ctx.strokeStyle = bodyTop; ctx.lineWidth = 19 * scale; ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(side * 66 * scale, 104 * scale);
          ctx.lineTo(side * 76 * scale, 42 * scale);
          ctx.stroke();
          ctx.fillStyle = skinLight;
          ctx.beginPath(); ctx.arc(side * 76 * scale, 34 * scale, 10.5 * scale, 0, Math.PI * 2); ctx.fill();
        });
      } else if (action === 'celebrate') {
        ctx.strokeStyle = bodyTop; ctx.lineWidth = 20 * scale; ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(facing * 58 * scale, 96 * scale);
        ctx.lineTo(facing * 76 * scale, 12 * scale + handWave);
        ctx.stroke();
        ctx.fillStyle = skinLight;
        ctx.beginPath(); ctx.arc(facing * 76 * scale, 6 * scale + handWave, 11 * scale, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();

      // Safe compact nameplate (never collides with subtitle bar!)
      if (showNameplate) {
        const ny = Math.min(116 * scale, (IS_PORTRAIT ? H - 255 : H - 148) - (cy + breath) - 22);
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

  function drawCharacter(char, cx, cy, scale, opts) {
    if (!char) return;
    if (char.type === 'ai') drawAiAvatar(char, cx, cy, scale, opts);
    else drawHumanCharacter(char, cx, cy, scale, opts);
  }

  // ==================== DISTINCT, AUTO-SIZED DIEGETIC PROP RENDERERS ====================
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
    const pw = isPhone ? Math.min(w, IS_PORTRAIT ? 340 : 320) : w;
    const px = isPhone ? x + (w - pw) / 2 : x;

    // Auto-size height tightly to content so there is zero empty black void!
    const rowH = isPhone ? 50 : 42;
    const headerH = isPhone ? 52 : (prop.subtitle ? 64 : 46);
    const footerH = kind === 'approval-card'
      ? (prop.stamp ? 86 : 52)
      : (prop.stamp ? 56 : 20);
    const contentH = headerH + Math.max(1, lines.length) * rowH + footerH + 14;
    const ph = Math.min(maxH, Math.max(175, contentH));
    const py = y + Math.max(0, (maxH - ph) * 0.28);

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
      const prefix = kind === 'diff' ? 'DIFF · ' : kind === 'metric-board' ? 'KPI · ' : '$ ';
      ctx.fillText(prefix + (prop.title || 'SYSTEM'), px + 70, py + 23);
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

    // Content lines with progressive entrance reveal
    const padX = 16;
    let cy = py + headerH + 14;
    const fontSize = Math.max(13, Math.min(16, Math.floor(pw / 28)));

    lines.forEach((line, idx) => {
      if (cy + rowH > py + ph - footerH + 14) return;
      const revealP = clamp((sceneLocalT - idx * 0.12) / 0.25, 0, 1);
      ctx.save();
      ctx.globalAlpha = 0.2 + 0.8 * revealP;

      const toneCol = line.tone === 'danger' ? '#fda4af'
        : line.tone === 'ok' ? '#6ee7b7'
        : line.tone === 'warn' ? '#fde68a'
        : line.tone === 'info' ? '#7dd3fc'
        : line.tone === 'dim' ? '#8b9db8'
        : '#e2ecff';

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

        // Left accent gutter for diff / metric-board
        if (kind === 'diff' || kind === 'metric-board') {
          ctx.fillStyle = toneCol;
          roundRectPath(ctx, px + padX, cy - 12, 4, rowH - 8, 2); ctx.fill();
        }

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

    // Accent bar
    ctx.fillStyle = THEME.accent;
    roundRectPath(ctx, -36, -112, 72, 4, 2);
    ctx.fill();

    // Kicker
    ctx.fillStyle = THEME.accent;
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

    if (isEnd && card.credits) {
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

    // Top-left Scene Slate
    ctx.save();
    const topY = IS_PORTRAIT ? 52 : 56;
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

    // Floating Dramatic Callout Badge (e.g. "READ_ONLY", "FAIL CLOSED")
    if (beat.callout) {
      const pop = easeOutCubic(clamp(beatLocalT / 0.28, 0, 1));
      ctx.save();
      ctx.globalAlpha = pop;
      const badgeY = topY + 46 + (1 - pop) * 14;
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
    ctx.restore();

    // Kinetic Impact Text Slam (dramatic climax typography in upper safe band!)
    if (beat.impactText && beatLocalT < 1.35) {
      const inP = easeOutCubic(clamp(beatLocalT / 0.18, 0, 1));
      const outP = beatLocalT > 1.0 ? 1 - clamp((beatLocalT - 1.0) / 0.35, 0, 1) : 1;
      const slamScale = lerp(2.05, 1.0, inP);
      const impactCol = beat.emotion === 'angry' || beat.emotion === 'shocked' ? THEME.danger
        : beat.emotion === 'proud' || beat.emotion === 'relieved' ? THEME.success
        : THEME.warm;
      ctx.save();
      ctx.globalAlpha = inP * outP * 0.96;
      const impactX = state.prop && !IS_PORTRAIT ? W * 0.30 : W * 0.5;
      const impactY = IS_PORTRAIT ? H * 0.13 : H * 0.145;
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

    // Bottom Broadcast Subtitle Bar with Crisp Cinema Outline & Voice-Synced Highlight
    const speakerChar = CHAR_MAP[beat.speaker];
    const speakerName = speakerChar ? speakerChar.name : (beat.speaker === 'narrator' ? '旁白' : beat.speaker);
    const accentCol = speakerChar ? speakerChar.accentColor : THEME.accent;

    ctx.save();
    const subW = IS_PORTRAIT ? W * 0.90 : W * 0.78;
    const subFontSize = IS_PORTRAIT ? 28 : 26;
    ctx.font = '800 ' + subFontSize + 'px "Microsoft YaHei","PingFang SC",sans-serif';
    const lines = wrapLines(ctx, beat.subtitle, subW - 44, 2);
    const lineH = subFontSize + 10;
    const boxH = lines.length * lineH + 24;
    const boxX = (W - subW) / 2;
    const boxY = (IS_PORTRAIT ? H - 146 : H - 48) - boxH;

    // Frosted cinema subtitle plate
    const plateGrad = ctx.createLinearGradient(boxX, boxY, boxX, boxY + boxH);
    plateGrad.addColorStop(0, 'rgba(6,11,24,0.88)');
    plateGrad.addColorStop(1, 'rgba(3,6,14,0.94)');
    ctx.fillStyle = plateGrad;
    roundRectPath(ctx, boxX, boxY, subW, boxH, 14);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(accentCol, 0.62);
    ctx.lineWidth = 1.6;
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

    // Progressive voice-synced highlight across subtitle characters (crisp & readable)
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
      const spokenPart = chars.slice(0, split).join('');
      const remainPart = chars.slice(split).join('');
      // Crisp dark outline for cinema legibility
      ctx.strokeStyle = 'rgba(2,5,12,0.92)';
      ctx.lineWidth = 4;
      ctx.strokeText(line, lx, ly);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(spokenPart, lx, ly);
      if (remainPart) {
        ctx.fillStyle = 'rgba(226,238,255,0.82)';
        ctx.fillText(remainPart, lx + ctx.measureText(spokenPart).width, ly);
      }
    });
    ctx.restore();
  }

  // ==================== MAIN FRAME RENDERER ====================
  function renderFrame(t) {
    const state = resolveSceneState(t);

    if (state.phase === 'intro' || state.phase === 'end' || state.phase === 'chapter') {
      drawCinematicCard(state.card, state.localT, state.phase === 'end');
      return;
    }

    const { scene, beat, prop, stampAge, beatLocalT, sceneLocalT } = state;
    const beatP = clamp(beatLocalT / Math.max(0.25, beat.durationSec), 0, 1);

    // Camera transform + zoom-in scene transition
    let camScale = 1.0;
    let camX = 0;
    let camY = 0;
    if (beat.camera === 'push-in') camScale = lerp(1.0, 1.08, easeInOut(beatP));
    else if (beat.camera === 'pull-out') camScale = lerp(1.09, 1.0, easeInOut(beatP));
    else if (beat.camera === 'pan-left') camX = lerp(26, -26, easeInOut(beatP));
    else if (beat.camera === 'pan-right') camX = lerp(-26, 26, easeInOut(beatP));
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

    // 1. Background Environment with parallax offset
    drawEnvironment(scene.setting, scene.mood, t, camX, camY);

    ctx.save();
    ctx.translate(W / 2 + camX, H / 2 + camY);
    ctx.scale(camScale, camScale);
    ctx.translate(-W / 2, -H / 2);

    // 2. Smart speaker + addressee pairing (fixes 3-character scenes!)
    const speakerChar = CHAR_MAP[beat.speaker] || spec.characters[0];
    const sceneCharIds = [...new Set(scene.beats.map(b => b.speaker).filter(id => CHAR_MAP[id]))];
    let partnerChar = beat.target && CHAR_MAP[beat.target] ? CHAR_MAP[beat.target] : null;
    if (!partnerChar && speakerChar) {
      // Pick the most recent OTHER speaker in this scene, or next speaker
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
    // Keep consistent left/right screen geography between a pair
    let primaryChar = speakerChar;
    let secondaryChar = partnerChar;
    if (primaryChar && secondaryChar) {
      const idxA = spec.characters.findIndex(c => c.id === primaryChar.id);
      const idxB = spec.characters.findIndex(c => c.id === secondaryChar.id);
      if (idxA > idxB) { [primaryChar, secondaryChar] = [secondaryChar, primaryChar]; }
    }

    const mouthOpen = sampleMouthOpen(beat, t);
    const shot = beat.shot;
    const scaleBase = IS_PORTRAIT ? 1.08 : 1.04;

    if (shot === 'close-up' && speakerChar) {
      // Dramatic close-up with kinetic speed lines on strong emotions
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
      drawCharacter(speakerChar, W * 0.5, H * (IS_PORTRAIT ? 0.45 : 0.50), scaleBase * 1.44, {
        facing: 1,
        speaking: true,
        mouthOpen,
        emotion: beat.emotion,
        action: beat.action,
        t,
        dimmed: false
      });
    } else if (shot === 'over-shoulder' && speakerChar && partnerChar) {
      // True Over-The-Shoulder cinema framing: foreground dark listener shoulder + sharp speaker!
      if (IS_PORTRAIT) {
        drawCharacter(speakerChar, W * 0.54, H * 0.46, scaleBase * 1.18, {
          facing: -1, speaking: true, mouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false
        });
        if (partnerChar.type !== 'ai') {
          drawCharacter(partnerChar, W * 0.14, H * 0.72, scaleBase * 1.55, {
            facing: 1, speaking: false, mouthOpen: 0, emotion: 'neutral', action: 'idle', t, silhouette: true, showNameplate: false
          });
        }
      } else {
        drawCharacter(speakerChar, prop ? W * 0.44 : W * 0.62, H * 0.52, scaleBase * 1.24, {
          facing: -1, speaking: true, mouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false
        });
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
      // Hero Prop center + speaker PIP corner
      const pw = IS_PORTRAIT ? W * 0.88 : W * 0.56;
      const ph = IS_PORTRAIT ? H * 0.38 : H * 0.56;
      const px = IS_PORTRAIT ? (W - pw) / 2 : W * 0.37;
      const py = IS_PORTRAIT ? H * 0.16 : H * 0.16;
      drawPropPanel(prop, px, py, pw, ph, stampAge, t, sceneLocalT);
      if (speakerChar) {
        drawCharacter(speakerChar, IS_PORTRAIT ? W * 0.5 : W * 0.19, IS_PORTRAIT ? H * 0.67 : H * 0.54, scaleBase * 0.94, {
          facing: 1, speaking: true, mouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false
        });
      }
    } else if (shot === 'split-screen' && primaryChar && secondaryChar) {
      // Dynamic split-screen confrontation!
      const isLeftSpk = beat.speaker === primaryChar.id;
      const isRightSpk = beat.speaker === secondaryChar.id;
      if (IS_PORTRAIT) {
        drawCharacter(primaryChar, W * 0.5, H * 0.30, 1.02, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? mouthOpen : 0, emotion: isLeftSpk ? beat.emotion : 'neutral', action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk });
        drawCharacter(secondaryChar, W * 0.5, H * 0.64, 1.02, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? mouthOpen : 0, emotion: isRightSpk ? beat.emotion : 'neutral', action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk });
        ctx.strokeStyle = THEME.accent;
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(0, H * 0.48); ctx.lineTo(W, H * 0.46); ctx.stroke();
      } else {
        drawCharacter(primaryChar, W * 0.25, H * 0.52, 1.18, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? mouthOpen : 0, emotion: isLeftSpk ? beat.emotion : 'neutral', action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk });
        drawCharacter(secondaryChar, W * 0.75, H * 0.52, 1.18, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? mouthOpen : 0, emotion: isRightSpk ? beat.emotion : 'neutral', action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk });
        ctx.strokeStyle = THEME.accent;
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(W * 0.52, 38); ctx.lineTo(W * 0.48, H - 34); ctx.stroke();
      }
    } else if (shot === 'two-shot' && primaryChar && secondaryChar) {
      const isLeftSpk = beat.speaker === primaryChar.id;
      const isRightSpk = beat.speaker === secondaryChar.id;
      if (prop && !IS_PORTRAIT) {
        drawCharacter(primaryChar, W * 0.18, H * 0.54, 0.92, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? mouthOpen : 0, emotion: isLeftSpk ? beat.emotion : 'neutral', action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk });
        drawCharacter(secondaryChar, W * 0.42, H * 0.54, 0.92, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? mouthOpen : 0, emotion: isRightSpk ? beat.emotion : 'neutral', action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk });
        drawPropPanel(prop, W * 0.58, H * 0.16, W * 0.38, H * 0.55, stampAge, t, sceneLocalT);
      } else if (IS_PORTRAIT) {
        if (prop) drawPropPanel(prop, W * 0.07, H * 0.14, W * 0.86, H * 0.28, stampAge, t, sceneLocalT);
        const charY = prop ? H * 0.63 : H * 0.51;
        drawCharacter(primaryChar, W * 0.28, charY, 0.90, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? mouthOpen : 0, emotion: isLeftSpk ? beat.emotion : 'neutral', action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk });
        drawCharacter(secondaryChar, W * 0.72, charY, 0.90, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? mouthOpen : 0, emotion: isRightSpk ? beat.emotion : 'neutral', action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk });
      } else {
        drawCharacter(primaryChar, W * 0.30, H * 0.53, 1.08, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? mouthOpen : 0, emotion: isLeftSpk ? beat.emotion : 'neutral', action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk });
        drawCharacter(secondaryChar, W * 0.70, H * 0.53, 1.08, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? mouthOpen : 0, emotion: isRightSpk ? beat.emotion : 'neutral', action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk });
      }
    } else if (shot === 'establishing') {
      // Wide cinematic establishing framing showing full environment + characters in space
      const estScale = scaleBase * 0.84;
      if (primaryChar && secondaryChar && !IS_PORTRAIT) {
        const isLeftSpk = beat.speaker === primaryChar.id;
        const isRightSpk = beat.speaker === secondaryChar.id;
        drawCharacter(primaryChar, prop ? W * 0.18 : W * 0.32, H * 0.56, estScale, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? mouthOpen : 0, emotion: isLeftSpk ? beat.emotion : 'neutral', action: isLeftSpk ? beat.action : 'idle', t, dimmed: !isLeftSpk && beat.speaker !== 'narrator' });
        drawCharacter(secondaryChar, prop ? W * 0.38 : W * 0.68, H * 0.56, estScale, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? mouthOpen : 0, emotion: isRightSpk ? beat.emotion : 'neutral', action: isRightSpk ? beat.action : 'idle', t, dimmed: !isRightSpk && beat.speaker !== 'narrator' });
        if (prop) drawPropPanel(prop, W * 0.56, H * 0.16, W * 0.39, H * 0.54, stampAge, t, sceneLocalT);
      } else if (prop && !IS_PORTRAIT) {
        drawCharacter(speakerChar, W * 0.26, H * 0.55, estScale * 1.08, { facing: 1, speaking: beat.speaker !== 'narrator', mouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false });
        drawPropPanel(prop, W * 0.52, H * 0.16, W * 0.43, H * 0.54, stampAge, t, sceneLocalT);
      } else if (prop && IS_PORTRAIT) {
        drawPropPanel(prop, W * 0.07, H * 0.14, W * 0.86, H * 0.28, stampAge, t, sceneLocalT);
        drawCharacter(speakerChar, W * 0.5, H * 0.64, estScale * 1.02, { facing: 1, speaking: beat.speaker !== 'narrator', mouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false });
      } else {
        drawCharacter(speakerChar, W * 0.5, H * 0.55, estScale * 1.08, { facing: 1, speaking: beat.speaker !== 'narrator', mouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false });
      }
    } else {
      // medium
      const showProp = Boolean(prop);
      if (showProp && !IS_PORTRAIT) {
        drawCharacter(speakerChar, W * 0.27, H * 0.53, scaleBase * 1.06, { facing: 1, speaking: beat.speaker !== 'narrator', mouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false });
        drawPropPanel(prop, W * 0.52, H * 0.16, W * 0.43, H * 0.55, stampAge, t, sceneLocalT);
      } else if (showProp && IS_PORTRAIT) {
        drawPropPanel(prop, W * 0.07, H * 0.14, W * 0.86, H * 0.30, stampAge, t, sceneLocalT);
        drawCharacter(speakerChar, W * 0.5, H * 0.64, scaleBase * 0.98, { facing: 1, speaking: beat.speaker !== 'narrator', mouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false });
      } else {
        drawCharacter(speakerChar, W * 0.5, H * 0.51, scaleBase * 1.14, { facing: 1, speaking: beat.speaker !== 'narrator', mouthOpen, emotion: beat.emotion, action: beat.action, t, dimmed: false });
      }
    }

    ctx.restore();

    // 3. Soft Cinematic Vignette (cached)
    ctx.drawImage(getVignetteCanvas(), 0, 0);

    // 4. Scene Transition Overlay (first 0.35s of scene)
    if (sceneLocalT < 0.35 && scene.transition !== 'cut') {
      const tp = clamp(sceneLocalT / 0.35, 0, 1);
      if (scene.transition === 'fade') {
        ctx.fillStyle = 'rgba(3,6,14,' + (1 - tp).toFixed(3) + ')';
        ctx.fillRect(0, 0, W, H);
      } else if (scene.transition === 'flash' || scene.transition === 'zoom-in') {
        ctx.fillStyle = 'rgba(255,255,255,' + ((1 - tp) * (scene.transition === 'zoom-in' ? 0.36 : 0.72)).toFixed(3) + ')';
        ctx.fillRect(0, 0, W, H);
      } else if (scene.transition === 'wipe') {
        ctx.fillStyle = '#03060e';
        ctx.fillRect(W * tp, 0, W * (1 - tp), H);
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
    await ensureAudio();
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

  // Initial poster frame
  renderFrame(timeline.intro ? 0.5 : 0.4);
  syncUi();

  // ==================== HEADLESS RENDER & VERIFY API ====================
  window.__dramaController = {
    getInfo: () => ({
      title: spec.title,
      width: W,
      height: H,
      fps: spec.fps,
      durationSec: timeline.totalDurationSec,
      sceneCount: timeline.scenes.length,
      beatCount: timeline.beats.length,
      synthesizedVoiceCount: timeline.voiceSummary.synthesizedCount
    }),
    renderAt: (sec) => {
      currentSec = clamp(sec, 0, timeline.totalDurationSec);
      renderFrame(currentSec);
      syncUi();
      return currentSec;
    },
    async recordVideo({ mimeTypes = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E', 'video/webm;codecs=vp9,opus'], videoBitsPerSecond = 3800000, audioBitsPerSecond = 128000, downloadFilename = null } = {}) {
      document.body.classList.add('render-mode');
      pause();
      await ensureAudio(true);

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
