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
  'home-desk'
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

      return {
        id: `s${sIdx + 1}b${bIdx + 1}`,
        speaker: speakerId,
        text,
        subtitle: clampText(b?.subtitle || text, 160),
        emotion: pickEnum(b?.emotion, DRAMA_EMOTIONS, 'neutral'),
        shot: pickEnum(b?.shot, DRAMA_SHOTS, defaultShot),
        camera: pickEnum(b?.camera, DRAMA_CAMERAS, bIdx === 0 ? 'push-in' : 'static'),
        sfx: pickEnum(b?.sfx, DRAMA_SFX, 'none'),
        callout: clampText(b?.callout || b?.badge || '', 36),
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
  const uniqueSettings = new Set();
  const activeSpeakers = new Set();
  let longLines = 0;
  let propCount = 0;
  let sfxCount = 0;

  for (const scene of spec.scenes) {
    uniqueSettings.add(scene.setting);
    if (scene.prop) propCount += 1;
    for (const beat of scene.beats) {
      uniqueShots.add(beat.shot);
      uniqueEmotions.add(beat.emotion);
      activeSpeakers.add(beat.speaker);
      if (beat.sfx && beat.sfx !== 'none') sfxCount += 1;
      if (beat.text.length > 38) longLines += 1;
    }
  }

  if (spec.scenes.length < 2) warnings.push('Short drama has only 1 scene; 3-6 acts create stronger narrative arc and pacing.');
  if (uniqueShots.size < 2 && totalBeats >= 4) warnings.push(`Low shot variety (${uniqueShots.size} shot type); mix establishing, two-shot, close-up, split-screen, and prop-insert.`);
  if (uniqueEmotions.size < 2 && totalBeats >= 4) warnings.push('Characters keep a single emotion throughout; vary expressions across conflict and resolution.');
  if (longLines > 0) warnings.push(`${longLines} dialogue line(s) exceed 38 characters; keep spoken short-drama lines punchy (8-28 chars).`);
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
        text: beat.text,
        subtitle: beat.subtitle,
        emotion: beat.emotion,
        shot: beat.shot,
        camera: beat.camera,
        sfx: beat.sfx,
        callout: beat.callout,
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
        const ng = audioCtx.createGain();
        ng.gain.value = ni === 0 ? 0.45 : 0.22;
        osc.connect(ng);
        ng.connect(filter);
        osc.start(when);
        osc.stop(when + dur + 0.05);
        activeNodes.push(osc, ng);
      });

      // Subtle rhythmic pulse for tense/alert/tech
      if (mood === 'tense' || mood === 'alert' || mood === 'tech') {
        for (let p = 0; p < 4; p++) {
          const pt = when + p * 0.6;
          if (pt >= baseAudioTime + (total - fromSec)) break;
          const pulse = audioCtx.createOscillator();
          pulse.type = 'sine';
          pulse.frequency.setValueAtTime(notes[0] * 0.5, pt);
          const pg = audioCtx.createGain();
          pg.gain.setValueAtTime(0.001, pt);
          pg.gain.linearRampToValueAtTime(0.26, pt + 0.03);
          pg.gain.exponentialRampToValueAtTime(0.001, pt + 0.25);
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
          bp.frequency.value = 2400;
          bp.gain.value = 4;
          src.connect(bp);
          tail = bp;
          activeNodes.push(bp);
        } else if (beat.eq === 'cinema' || beat.eq === 'deep') {
          const low = audioCtx.createBiquadFilter();
          low.type = 'lowshelf';
          low.frequency.value = 220;
          low.gain.value = 3.5;
          src.connect(low);
          tail = low;
          activeNodes.push(low);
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

  // ==================== CINEMATIC BACKGROUNDS (CACHED STATIC LAYERS + LIVE FX) ====================
  const bgLayerCache = new Map();
  let vignetteCanvas = null;

  function getVignetteCanvas() {
    if (vignetteCanvas) return vignetteCanvas;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    const vig = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.34, W / 2, H / 2, Math.max(W, H) * 0.72);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(2,4,10,0.46)');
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

    const grad = g.createLinearGradient(0, 0, W * 0.4, H);
    if (setting === 'morning-office') {
      grad.addColorStop(0, '#18243d');
      grad.addColorStop(0.55, '#3b2940');
      grad.addColorStop(1, '#543227');
    } else if (setting === 'server-room') {
      grad.addColorStop(0, '#050812');
      grad.addColorStop(0.6, mood === 'alert' ? '#240912' : '#091628');
      grad.addColorStop(1, '#050810');
    } else if (setting === 'street-night') {
      grad.addColorStop(0, '#070618');
      grad.addColorStop(0.5, '#191038');
      grad.addColorStop(1, '#091529');
    } else if (setting === 'home-desk') {
      grad.addColorStop(0, '#120e12');
      grad.addColorStop(0.6, '#241a14');
      grad.addColorStop(1, '#0f0c10');
    } else {
      grad.addColorStop(0, THEME.bg0);
      grad.addColorStop(0.58, THEME.bg1);
      grad.addColorStop(1, THEME.bg2);
    }
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);

    const glowColor = mood === 'alert' ? THEME.danger : mood === 'hopeful' || mood === 'triumph' ? THEME.warm : THEME.accent;
    const rg = g.createRadialGradient(W * 0.25, H * 0.22, 10, W * 0.25, H * 0.22, Math.max(W, H) * 0.65);
    rg.addColorStop(0, hexToRgba(glowColor, 0.22));
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, W, H);

    const rg2 = g.createRadialGradient(W * 0.82, H * 0.78, 10, W * 0.82, H * 0.78, Math.max(W, H) * 0.55);
    rg2.addColorStop(0, hexToRgba(THEME.secondary, 0.16));
    rg2.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg2;
    g.fillRect(0, 0, W, H);

    if (setting === 'night-office' || setting === 'meeting-room') {
      for (let i = 0; i < 14; i++) {
        const bw = W * (0.04 + hash(i * 3) * 0.06);
        const bh = H * (0.22 + hash(i * 7) * 0.42);
        const bx = (i / 14) * W;
        g.fillStyle = 'rgba(255,255,255,0.035)';
        g.fillRect(bx, H * 0.72 - bh, bw, bh);
        g.fillStyle = i % 3 === 0 ? hexToRgba(THEME.warm, 0.16) : hexToRgba(THEME.accent, 0.14);
        for (let wy = 12; wy < bh - 20; wy += 20) {
          for (let wx = 8; wx < bw - 12; wx += 14) {
            if (hash(i * 97 + wy + wx) > 0.58) g.fillRect(bx + wx, H * 0.72 - bh + wy, 6, 8);
          }
        }
      }
      g.strokeStyle = 'rgba(255,255,255,0.07)';
      g.lineWidth = 3;
      for (let m = 1; m <= 4; m++) {
        g.beginPath();
        g.moveTo((W / 5) * m, 0);
        g.lineTo((W / 5) * m, H * 0.78);
        g.stroke();
      }
    } else if (setting === 'server-room') {
      for (let i = 0; i < 7; i++) {
        const rx = W * 0.05 + i * (W * 0.135);
        const rw = W * 0.105;
        g.fillStyle = 'rgba(8,14,26,0.72)';
        g.fillRect(rx, H * 0.08, rw, H * 0.75);
        g.strokeStyle = 'rgba(255,255,255,0.07)';
        g.strokeRect(rx, H * 0.08, rw, H * 0.75);
        g.fillStyle = 'rgba(148,163,184,0.12)';
        for (let row = 0; row < 12; row++) {
          g.fillRect(rx + 26, H * 0.12 + row * (H * 0.055), rw - 38, 4);
        }
      }
    } else if (setting === 'morning-office') {
      for (let i = 0; i < 5; i++) {
        const bx = W * (0.08 + i * 0.2);
        const beamGrad = g.createLinearGradient(bx, 0, bx + W * 0.25, H);
        beamGrad.addColorStop(0, 'rgba(253,224,71,0.15)');
        beamGrad.addColorStop(0.6, 'rgba(251,146,60,0.06)');
        beamGrad.addColorStop(1, 'rgba(251,146,60,0)');
        g.fillStyle = beamGrad;
        g.beginPath();
        g.moveTo(bx, 0);
        g.lineTo(bx + W * 0.11, 0);
        g.lineTo(bx + W * 0.34, H);
        g.lineTo(bx + W * 0.18, H);
        g.closePath();
        g.fill();
      }
    } else if (setting === 'home-desk') {
      const cone = g.createRadialGradient(W * 0.8, H * 0.18, 12, W * 0.72, H * 0.55, W * 0.55);
      cone.addColorStop(0, 'rgba(251,191,36,0.22)');
      cone.addColorStop(1, 'rgba(251,191,36,0)');
      g.fillStyle = cone;
      g.fillRect(0, 0, W, H);
    }

    bgLayerCache.set(key, c);
    return c;
  }

  function drawEnvironment(setting, mood, t) {
    ctx.drawImage(getCachedBgLayer(setting, mood), 0, 0);

    if (setting === 'night-office') {
      ctx.save();
      ctx.strokeStyle = 'rgba(180,220,255,0.13)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let r = 0; r < 28; r++) {
        const rx = ((hash(r * 13) * W) + t * 28) % W;
        const ry = ((hash(r * 29) * H) + t * (260 + hash(r) * 160)) % H;
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx - 5, ry + 26);
      }
      ctx.stroke();
      ctx.restore();
    } else if (setting === 'server-room') {
      ctx.save();
      for (let i = 0; i < 7; i++) {
        const rx = W * 0.05 + i * (W * 0.135);
        for (let row = 0; row < 12; row++) {
          const blink = Math.sin(t * (3 + (i + row) % 4) + row * 1.7 + i) > 0.1;
          const isRed = mood === 'alert' && (row + i) % 3 === 0;
          ctx.fillStyle = isRed ? (blink ? '#ff3b5c' : '#551220') : (blink ? '#34d399' : '#13322a');
          ctx.fillRect(rx + 12, H * 0.12 + row * (H * 0.055), 8, 5);
        }
      }
      if (mood === 'alert') {
        const pulse = 0.06 + 0.08 * Math.abs(Math.sin(t * 4.5));
        ctx.fillStyle = 'rgba(239,68,68,' + pulse.toFixed(3) + ')';
        ctx.fillRect(0, 0, W, H);
      }
      ctx.restore();
    } else if (setting === 'terminal-hud') {
      ctx.save();
      ctx.strokeStyle = hexToRgba(THEME.accent, 0.12);
      ctx.lineWidth = 1;
      const horizon = H * 0.62;
      ctx.beginPath();
      for (let i = -7; i <= 7; i++) {
        ctx.moveTo(W * 0.5 + i * 40, horizon);
        ctx.lineTo(W * 0.5 + i * 240, H);
      }
      for (let r = 0; r < 6; r++) {
        const y = horizon + Math.pow((r + ((t * 0.4) % 1)) / 6, 1.8) * (H - horizon);
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
      }
      ctx.stroke();
      ctx.restore();
    } else if (setting === 'street-night') {
      ctx.save();
      for (let i = 0; i < 12; i++) {
        const bx = hash(i * 19) * W;
        const by = H * (0.15 + hash(i * 37) * 0.55);
        const br = 18 + hash(i * 53) * 40;
        const col = i % 3 === 0 ? THEME.accent : i % 3 === 1 ? THEME.secondary : THEME.warm;
        ctx.fillStyle = hexToRgba(col, 0.10 + 0.04 * Math.sin(t * 2 + i));
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Floating dust / cinema atmosphere motes (batched)
    ctx.fillStyle = 'rgba(255,255,255,0.13)';
    for (let i = 0; i < 16; i++) {
      const px = ((hash(i * 11) * W) + Math.sin(t * 0.5 + i) * 24 + W) % W;
      const py = ((hash(i * 23) * H) - t * (10 + hash(i) * 14) + H * 10) % H;
      const pr = 1.4 + hash(i * 5) * 2.0;
      ctx.fillRect(px, py, pr, pr);
    }
  }

  // ==================== ILLUSTRATED CHARACTER RIGS ====================
  function drawAiAvatar(char, cx, cy, scale, { speaking, mouthOpen, emotion, t, dimmed }) {
    ctx.save();
    ctx.translate(cx, cy + Math.sin(t * 2.4) * 7 * scale);
    ctx.globalAlpha = dimmed ? 0.48 : 1;

    const col = emotion === 'angry' || emotion === 'shocked' ? THEME.danger
      : emotion === 'anxious' ? THEME.warm
      : char.accentColor || THEME.success;

    // Outer aura
    const aura = ctx.createRadialGradient(0, 0, 12 * scale, 0, 0, 145 * scale);
    aura.addColorStop(0, hexToRgba(col, speaking ? 0.36 : 0.2));
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(0, 0, 145 * scale, 0, Math.PI * 2);
    ctx.fill();

    // Rotating orbital rings
    [1, -1.4, 0.65].forEach((spd, idx) => {
      ctx.save();
      ctx.rotate(t * spd + idx * 1.1);
      ctx.strokeStyle = hexToRgba(col, idx === 0 ? 0.72 : 0.36);
      ctx.lineWidth = (idx === 0 ? 3.2 : 1.8) * scale;
      ctx.setLineDash(idx === 1 ? [18 * scale, 10 * scale] : [42 * scale, 14 * scale]);
      ctx.beginPath();
      ctx.arc(0, 0, (66 + idx * 20) * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    });

    // Audio-reactive radial equalizer bars
    const bars = 28;
    for (let i = 0; i < bars; i++) {
      const ang = (i / bars) * Math.PI * 2 + t * 0.4;
      const amp = speaking
        ? (0.25 + mouthOpen * 0.85) * (0.55 + 0.45 * Math.abs(Math.sin(t * 14 + i * 0.9)))
        : 0.12 + 0.06 * Math.sin(t * 3 + i);
      const r0 = 54 * scale;
      const r1 = r0 + (8 + amp * 34) * scale;
      ctx.strokeStyle = hexToRgba(col, 0.82);
      ctx.lineWidth = 3.2 * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(Math.cos(ang) * r0, Math.sin(ang) * r0);
      ctx.lineTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
      ctx.stroke();
    }

    // Core dark glass disc + diamond emblem
    ctx.fillStyle = '#07131e';
    ctx.beginPath();
    ctx.arc(0, 0, 48 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = col;
    ctx.lineWidth = 2.5 * scale;
    ctx.stroke();

    const pulse = 1 + (speaking ? mouthOpen * 0.16 : 0.04 * Math.sin(t * 3));
    ctx.save();
    ctx.scale(pulse, pulse);
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(0, -24 * scale);
    ctx.lineTo(22 * scale, 0);
    ctx.lineTo(0, 24 * scale);
    ctx.lineTo(-22 * scale, 0);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#eafff8';
    ctx.beginPath();
    ctx.arc(0, 0, 6 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Nameplate
    ctx.fillStyle = hexToRgba('#060c18', 0.85);
    roundRectPath(ctx, -64 * scale, 118 * scale, 128 * scale, 30 * scale, 15 * scale);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(col, 0.7);
    ctx.lineWidth = 1.5 * scale;
    ctx.stroke();
    ctx.fillStyle = '#eef7ff';
    ctx.font = '700 ' + Math.round(15 * scale) + 'px "Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(char.name, 0, 133 * scale);
    ctx.restore();
  }

  function drawHumanCharacter(char, cx, cy, scale, { facing = 1, speaking = false, mouthOpen = 0, emotion = 'neutral', t = 0, dimmed = false }) {
    ctx.save();
    const breath = Math.sin(t * 2.2 + cx * 0.01) * 3.5 * scale;
    const talkBob = speaking ? Math.sin(t * 11) * mouthOpen * 3.5 * scale : 0;
    ctx.translate(cx, cy + breath - talkBob);
    ctx.globalAlpha = dimmed ? 0.52 : 1;

    const accent = char.accentColor || THEME.accent;
    const skin = char.gender === 'female' ? '#f8dfd2' : '#f0cfb9';
    const skinShadow = char.gender === 'female' ? '#e3baa7' : '#d5aa90';
    const hairCol = char.gender === 'female' ? '#1f1c2e' : '#181e2c';
    const outfitColors = {
      hoodie: '#1f2b44',
      suit: '#151c2b',
      shirt: '#253552',
      lab: '#dbe5f4',
      casual: '#262b3d'
    };
    const bodyCol = outfitColors[char.outfit] || '#1e293b';

    // Rim-light halo behind character
    const halo = ctx.createRadialGradient(0, -30 * scale, 20 * scale, 0, -20 * scale, 175 * scale);
    halo.addColorStop(0, hexToRgba(accent, speaking ? 0.30 : 0.14));
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, -20 * scale, 175 * scale, 0, Math.PI * 2);
    ctx.fill();

    // Back hair (for long/bob/ponytail)
    ctx.fillStyle = hairCol;
    if (char.hairStyle === 'long') {
      roundRectPath(ctx, -68 * scale, -110 * scale, 136 * scale, 195 * scale, 48 * scale);
      ctx.fill();
    } else if (char.hairStyle === 'bob') {
      roundRectPath(ctx, -64 * scale, -108 * scale, 128 * scale, 130 * scale, 44 * scale);
      ctx.fill();
    } else if (char.hairStyle === 'ponytail') {
      ctx.beginPath();
      ctx.ellipse(-facing * 58 * scale, -34 * scale, 24 * scale, 58 * scale, facing * 0.25, 0, Math.PI * 2);
      ctx.fill();
    }

    // Shoulders & Torso
    ctx.fillStyle = bodyCol;
    ctx.beginPath();
    ctx.moveTo(-104 * scale, 175 * scale);
    ctx.quadraticCurveTo(-96 * scale, 52 * scale, -30 * scale, 36 * scale);
    ctx.lineTo(30 * scale, 36 * scale);
    ctx.quadraticCurveTo(96 * scale, 52 * scale, 104 * scale, 175 * scale);
    ctx.closePath();
    ctx.fill();

    // Rim highlight on shoulder edge
    ctx.strokeStyle = hexToRgba(accent, speaking ? 0.72 : 0.3);
    ctx.lineWidth = 3 * scale;
    ctx.beginPath();
    ctx.moveTo(-98 * scale, 165 * scale);
    ctx.quadraticCurveTo(-92 * scale, 54 * scale, -30 * scale, 38 * scale);
    ctx.stroke();

    // Outfit collar detail
    if (char.outfit === 'suit') {
      ctx.fillStyle = '#e8eef8';
      ctx.beginPath();
      ctx.moveTo(-22 * scale, 36 * scale);
      ctx.lineTo(0, 95 * scale);
      ctx.lineTo(22 * scale, 36 * scale);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(-6 * scale, 44 * scale);
      ctx.lineTo(6 * scale, 44 * scale);
      ctx.lineTo(9 * scale, 118 * scale);
      ctx.lineTo(0, 128 * scale);
      ctx.lineTo(-9 * scale, 118 * scale);
      ctx.closePath();
      ctx.fill();
    } else if (char.outfit === 'hoodie') {
      ctx.strokeStyle = hexToRgba(accent, 0.7);
      ctx.lineWidth = 2.6 * scale;
      ctx.beginPath();
      ctx.moveTo(-14 * scale, 56 * scale); ctx.lineTo(-14 * scale, 106 * scale);
      ctx.moveTo(14 * scale, 56 * scale); ctx.lineTo(14 * scale, 106 * scale);
      ctx.stroke();
    } else {
      ctx.fillStyle = hexToRgba(accent, 0.28);
      ctx.beginPath();
      ctx.moveTo(-26 * scale, 36 * scale);
      ctx.lineTo(0, 74 * scale);
      ctx.lineTo(26 * scale, 36 * scale);
      ctx.closePath();
      ctx.fill();
    }

    // Neck
    ctx.fillStyle = skinShadow;
    roundRectPath(ctx, -18 * scale, 12 * scale, 36 * scale, 36 * scale, 12 * scale);
    ctx.fill();

    // Head shape
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.ellipse(0, -46 * scale, 52 * scale, 62 * scale, 0, 0, Math.PI * 2);
    ctx.fill();

    // Ears
    ctx.fillStyle = skinShadow;
    ctx.beginPath();
    ctx.ellipse(-51 * scale, -40 * scale, 7 * scale, 12 * scale, 0, 0, Math.PI * 2);
    ctx.ellipse(51 * scale, -40 * scale, 7 * scale, 12 * scale, 0, 0, Math.PI * 2);
    ctx.fill();

    // Soft cheek shading
    ctx.fillStyle = emotion === 'anxious' || emotion === 'angry' ? 'rgba(244,63,94,0.18)' : 'rgba(244,114,182,0.10)';
    ctx.beginPath();
    ctx.ellipse(-26 * scale, -26 * scale, 12 * scale, 6 * scale, 0, 0, Math.PI * 2);
    ctx.ellipse(26 * scale, -26 * scale, 12 * scale, 6 * scale, 0, 0, Math.PI * 2);
    ctx.fill();

    // Eyes with natural blink & emotion shape
    const blinkCycle = (t + (char.id.charCodeAt(0) % 5) * 0.7) % 3.8;
    const blinking = blinkCycle > 3.66;
    const eyeY = -48 * scale;
    const eyeShiftX = facing * 4 * scale;
    const eyeOpenY = blinking ? 1.5 * scale : (emotion === 'shocked' ? 11.5 * scale : emotion === 'smirk' || emotion === 'relieved' ? 6.5 * scale : 9 * scale);

    [-21, 21].forEach((exBase) => {
      const ex = exBase * scale + eyeShiftX;
      if (blinking || emotion === 'relieved') {
        ctx.strokeStyle = '#191d2b';
        ctx.lineWidth = 3.2 * scale;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(ex, eyeY + 2 * scale, 9 * scale, Math.PI * 1.15, Math.PI * 1.85);
        ctx.stroke();
      } else {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.ellipse(ex, eyeY, 10.5 * scale, eyeOpenY, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#161d2f';
        const pupilR = emotion === 'shocked' ? 4.4 * scale : 6.2 * scale;
        ctx.beginPath();
        ctx.arc(ex + facing * 1.8 * scale, eyeY, pupilR, 0, Math.PI * 2);
        ctx.fill();
        // Catchlight
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(ex + facing * 1.8 * scale - 2.2 * scale, eyeY - 2.5 * scale, 2.2 * scale, 0, Math.PI * 2);
        ctx.fill();
      }
    });

    // Eyebrows driven by emotion
    ctx.strokeStyle = hairCol;
    ctx.lineWidth = 3.6 * scale;
    ctx.lineCap = 'round';
    [-1, 1].forEach((side) => {
      const bx = side * 21 * scale + eyeShiftX;
      const by = -66 * scale;
      let yInner = by;
      let yOuter = by;
      if (emotion === 'angry' || emotion === 'determined') { yInner += 6 * scale; yOuter -= 4 * scale; }
      else if (emotion === 'anxious') { yInner -= 6 * scale; yOuter += 4 * scale; }
      else if (emotion === 'shocked') { yInner -= 8 * scale; yOuter -= 7 * scale; }
      else if (emotion === 'thinking' && side === 1) { yInner -= 6 * scale; yOuter -= 3 * scale; }
      else if (emotion === 'smirk' && side === 1) { yInner -= 3 * scale; yOuter -= 6 * scale; }
      ctx.beginPath();
      ctx.moveTo(bx - side * 12 * scale, yOuter);
      ctx.lineTo(bx + side * 11 * scale, yInner);
      ctx.stroke();
    });

    // Glasses (optional)
    if (char.glasses) {
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 2.4 * scale;
      roundRectPath(ctx, -37 * scale + eyeShiftX, eyeY - 12 * scale, 31 * scale, 23 * scale, 6 * scale);
      ctx.stroke();
      roundRectPath(ctx, 6 * scale + eyeShiftX, eyeY - 12 * scale, 31 * scale, 23 * scale, 6 * scale);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-6 * scale + eyeShiftX, eyeY - 1 * scale);
      ctx.lineTo(6 * scale + eyeShiftX, eyeY - 1 * scale);
      ctx.stroke();
    }

    // Subtle nose
    ctx.strokeStyle = skinShadow;
    ctx.lineWidth = 2.2 * scale;
    ctx.beginPath();
    ctx.moveTo(eyeShiftX, -38 * scale);
    ctx.lineTo(eyeShiftX + facing * 3 * scale, -28 * scale);
    ctx.stroke();

    // Audio-RMS Lip-Sync Mouth!
    const mouthY = -12 * scale;
    const mx = eyeShiftX;
    if (speaking && mouthOpen > 0.08) {
      const openH = (3 + mouthOpen * 13) * scale;
      const openW = (9 + mouthOpen * 7) * scale;
      ctx.fillStyle = '#5a1e2b';
      ctx.beginPath();
      ctx.ellipse(mx, mouthY + 2 * scale, openW, openH, 0, 0, Math.PI * 2);
      ctx.fill();
      if (mouthOpen > 0.35) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(mx - openW * 0.55, mouthY - openH * 0.65, openW * 1.1, 3.2 * scale);
      }
      ctx.strokeStyle = '#8f3946';
      ctx.lineWidth = 2 * scale;
      ctx.stroke();
    } else {
      ctx.strokeStyle = '#7d3440';
      ctx.lineWidth = 3 * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      if (emotion === 'relieved' || emotion === 'proud' || emotion === 'smirk') {
        ctx.moveTo(mx - 12 * scale, mouthY);
        ctx.quadraticCurveTo(mx, mouthY + 9 * scale, mx + 14 * scale, mouthY - 2 * scale);
      } else if (emotion === 'angry' || emotion === 'anxious') {
        ctx.moveTo(mx - 12 * scale, mouthY + 4 * scale);
        ctx.quadraticCurveTo(mx, mouthY - 5 * scale, mx + 12 * scale, mouthY + 4 * scale);
      } else if (emotion === 'shocked') {
        ctx.fillStyle = '#5a1e2b';
        ctx.ellipse(mx, mouthY + 2 * scale, 7 * scale, 9 * scale, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.moveTo(mx - 11 * scale, mouthY + 1 * scale);
        ctx.lineTo(mx + 11 * scale, mouthY + 1 * scale);
      }
      ctx.stroke();
    }

    // Sweat drop on anxious
    if (emotion === 'anxious') {
      ctx.fillStyle = '#7dd3fc';
      ctx.beginPath();
      ctx.moveTo(42 * scale, -72 * scale);
      ctx.quadraticCurveTo(48 * scale, -60 * scale, 42 * scale, -56 * scale);
      ctx.quadraticCurveTo(36 * scale, -60 * scale, 42 * scale, -72 * scale);
      ctx.fill();
    }

    // Front hair / bangs
    ctx.fillStyle = hairCol;
    ctx.beginPath();
    ctx.arc(0, -64 * scale, 56 * scale, Math.PI * 0.96, Math.PI * 2.04);
    ctx.lineTo(54 * scale, -56 * scale);
    ctx.quadraticCurveTo(22 * scale, -84 * scale, -4 * scale, -68 * scale);
    ctx.quadraticCurveTo(-28 * scale, -80 * scale, -54 * scale, -54 * scale);
    ctx.closePath();
    ctx.fill();

    // Hair highlight streak
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.lineWidth = 4 * scale;
    ctx.beginPath();
    ctx.arc(-8 * scale, -72 * scale, 36 * scale, Math.PI * 1.15, Math.PI * 1.65);
    ctx.stroke();

    // Character badge nameplate
    ctx.fillStyle = hexToRgba('#060c18', 0.86);
    roundRectPath(ctx, -64 * scale, 128 * scale, 128 * scale, 30 * scale, 15 * scale);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(accent, speaking ? 0.95 : 0.4);
    ctx.lineWidth = (speaking ? 2.2 : 1.3) * scale;
    ctx.stroke();
    ctx.fillStyle = '#f1f5ff';
    ctx.font = '700 ' + Math.round(15 * scale) + 'px "Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(char.name, 0, 143 * scale);

    ctx.restore();
  }

  function drawCharacter(char, cx, cy, scale, opts) {
    if (!char) return;
    if (char.type === 'ai') drawAiAvatar(char, cx, cy, scale, opts);
    else drawHumanCharacter(char, cx, cy, scale, opts);
  }

  // ==================== DIEGETIC PROP PANEL ====================
  function drawPropPanel(prop, x, y, w, h, stampAge, t) {
    if (!prop) return;
    ctx.save();
    const borderCol = prop.status === 'danger' ? THEME.danger
      : prop.status === 'ok' ? THEME.success
      : prop.status === 'warn' ? THEME.warm
      : THEME.accent;

    // Frosted dark glass card
    const bgGrad = ctx.createLinearGradient(x, y, x, y + h);
    bgGrad.addColorStop(0, 'rgba(13,22,40,0.92)');
    bgGrad.addColorStop(1, 'rgba(7,12,24,0.95)');
    ctx.fillStyle = bgGrad;
    roundRectPath(ctx, x, y, w, h, 16);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(borderCol, 0.72);
    ctx.lineWidth = 2;
    ctx.stroke();

    // Top bar chrome
    ctx.fillStyle = hexToRgba(borderCol, 0.14);
    roundRectPath(ctx, x + 2, y + 2, w - 4, 42, 14);
    ctx.fill();

    // Traffic lights / indicator
    [THEME.danger, THEME.warm, THEME.success].forEach((c, i) => {
      ctx.fillStyle = hexToRgba(c, 0.85);
      ctx.beginPath();
      ctx.arc(x + 20 + i * 16, y + 23, 4.5, 0, Math.PI * 2);
      ctx.fill();
    });

    ctx.fillStyle = borderCol;
    ctx.font = '700 15px "Microsoft YaHei","Consolas",sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(prop.title || 'SYSTEM', x + 72, y + 23);

    // Subtle animated scanline
    const scanY = y + 46 + ((t * 55) % Math.max(40, h - 56));
    ctx.fillStyle = hexToRgba(borderCol, 0.07);
    ctx.fillRect(x + 6, scanY, w - 12, 3);

    // Lines
    const padX = 20;
    let cy = y + 66;
    const rowH = Math.min(44, Math.max(30, (h - 90) / Math.max(1, prop.lines.length)));
    const fontSize = Math.max(13, Math.min(17, Math.floor(w / 28)));

    for (const line of prop.lines.slice(0, 7)) {
      if (cy + rowH > y + h - 14) break;
      const toneCol = line.tone === 'danger' ? '#fda4af'
        : line.tone === 'ok' ? '#6ee7b7'
        : line.tone === 'warn' ? '#fde68a'
        : line.tone === 'info' ? '#7dd3fc'
        : line.tone === 'dim' ? '#7f91b0'
        : '#e2ecff';

      ctx.fillStyle = line.tone === 'danger' ? 'rgba(244,63,94,0.14)'
        : line.tone === 'ok' ? 'rgba(16,185,129,0.13)'
        : 'rgba(255,255,255,0.04)';
      roundRectPath(ctx, x + padX, cy - 12, w - padX * 2, rowH - 6, 8);
      ctx.fill();

      if (line.label) {
        ctx.fillStyle = '#8fa4c7';
        ctx.font = '600 ' + (fontSize - 1) + 'px "Microsoft YaHei",sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(line.label, x + padX + 12, cy + (rowH - 22) / 2);

        ctx.fillStyle = toneCol;
        ctx.font = '700 ' + fontSize + 'px "Consolas","Microsoft YaHei",monospace';
        ctx.textAlign = 'right';
        const maxValW = w - padX * 2 - 110;
        let txt = line.text;
        while (txt.length > 3 && ctx.measureText(txt).width > maxValW) txt = txt.slice(0, -2) + '…';
        ctx.fillText(txt, x + w - padX - 12, cy + (rowH - 22) / 2);
      } else {
        ctx.fillStyle = toneCol;
        ctx.font = '600 ' + fontSize + 'px "Consolas","Microsoft YaHei",monospace';
        ctx.textAlign = 'left';
        const maxLineW = w - padX * 2 - 24;
        let txt = line.text;
        while (txt.length > 3 && ctx.measureText(txt).width > maxLineW) txt = txt.slice(0, -2) + '…';
        ctx.fillText(txt, x + padX + 12, cy + (rowH - 22) / 2);
      }
      cy += rowH;
    }

    // Animated rubber stamp slam!
    if (prop.stamp) {
      const slamP = clamp(stampAge / 0.22, 0, 1);
      const stampScale = lerp(1.9, 1.0, easeOutCubic(slamP));
      ctx.save();
      ctx.translate(x + w - 96, y + h - 42);
      ctx.rotate(-0.11);
      ctx.scale(stampScale, stampScale);
      ctx.globalAlpha = clamp(slamP * 1.4, 0.2, 0.96);
      ctx.strokeStyle = borderCol;
      ctx.lineWidth = 3;
      ctx.fillStyle = hexToRgba(borderCol, 0.16);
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

    // Bottom Broadcast Subtitle Bar with Voice-Synced Highlight
    const speakerChar = CHAR_MAP[beat.speaker];
    const speakerName = speakerChar ? speakerChar.name : (beat.speaker === 'narrator' ? '旁白' : beat.speaker);
    const accentCol = speakerChar ? speakerChar.accentColor : THEME.accent;

    ctx.save();
    const subW = IS_PORTRAIT ? W * 0.90 : W * 0.80;
    const subFontSize = IS_PORTRAIT ? 28 : 25;
    ctx.font = '700 ' + subFontSize + 'px "Microsoft YaHei","PingFang SC",sans-serif';
    const lines = wrapLines(ctx, beat.subtitle, subW - 44, 2);
    const lineH = subFontSize + 10;
    const boxH = lines.length * lineH + 26;
    const boxX = (W - subW) / 2;
    const boxY = (IS_PORTRAIT ? H - 150 : H - 52) - boxH;

    // Frosted subtitle plate
    ctx.fillStyle = 'rgba(4,8,18,0.82)';
    roundRectPath(ctx, boxX, boxY, subW, boxH, 14);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(accentCol, 0.55);
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Speaker pill sitting on top-left of subtitle bar
    ctx.font = '800 15px "Microsoft YaHei",sans-serif';
    const pillW = Math.max(66, ctx.measureText(speakerName).width + 26);
    ctx.fillStyle = accentCol;
    roundRectPath(ctx, boxX + 16, boxY - 15, pillW, 28, 99);
    ctx.fill();
    ctx.fillStyle = '#050814';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(speakerName, boxX + 16 + pillW / 2, boxY - 1);

    // Progressive voice-synced highlight across subtitle characters
    const progress = clamp(beatLocalT / Math.max(0.2, beat.speechDurationSec), 0, 1);
    const totalChars = lines.reduce((acc, l) => acc + Array.from(l).length, 0);
    const spokenChars = Math.ceil(progress * totalChars);
    ctx.font = '700 ' + subFontSize + 'px "Microsoft YaHei","PingFang SC",sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    let seen = 0;
    lines.forEach((line, idx) => {
      const ly = boxY + 22 + idx * lineH + subFontSize * 0.35;
      const lw = ctx.measureText(line).width;
      const lx = boxX + (subW - lw) / 2;
      const chars = Array.from(line);
      const split = clamp(spokenChars - seen, 0, chars.length);
      seen += chars.length;
      const spokenPart = chars.slice(0, split).join('');
      const remainPart = chars.slice(split).join('');
      ctx.fillStyle = '#ffffff';
      ctx.fillText(spokenPart, lx, ly);
      if (remainPart) {
        ctx.fillStyle = 'rgba(205,220,245,0.52)';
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

    // Camera transform
    let camScale = 1.0;
    let camX = 0;
    let camY = 0;
    if (beat.camera === 'push-in') camScale = lerp(1.0, 1.09, easeInOut(beatP));
    else if (beat.camera === 'pull-out') camScale = lerp(1.10, 1.0, easeInOut(beatP));
    else if (beat.camera === 'pan-left') camX = lerp(24, -24, easeInOut(beatP));
    else if (beat.camera === 'pan-right') camX = lerp(-24, 24, easeInOut(beatP));
    else if (beat.camera === 'shake' && beatLocalT < 0.45) {
      const decay = 1 - beatLocalT / 0.45;
      camX = Math.sin(beatLocalT * 65) * 10 * decay;
      camY = Math.cos(beatLocalT * 54) * 7 * decay;
    }
    if (stampAge < 0.25) {
      const d = 1 - stampAge / 0.25;
      camX += Math.sin(stampAge * 85) * 7 * d;
      camY += Math.cos(stampAge * 72) * 5 * d;
    }

    ctx.save();
    ctx.translate(W / 2 + camX, H / 2 + camY);
    ctx.scale(camScale, camScale);
    ctx.translate(-W / 2, -H / 2);

    // 1. Background Environment
    drawEnvironment(scene.setting, scene.mood, t);

    // 2. Active speakers & characters in scene
    const speakerChar = CHAR_MAP[beat.speaker] || spec.characters[0];
    const sceneCharIds = [...new Set(scene.beats.map(b => b.speaker).filter(id => CHAR_MAP[id]))];
    const primaryChar = CHAR_MAP[sceneCharIds[0]] || spec.characters[0];
    const secondaryChar = CHAR_MAP[sceneCharIds[1]] || spec.characters.find(c => c.id !== primaryChar?.id) || null;
    const mouthOpen = sampleMouthOpen(beat, t);

    const shot = beat.shot;
    const scaleBase = IS_PORTRAIT ? 1.12 : 1.08;

    if (shot === 'close-up' && speakerChar) {
      // Dramatic close-up with kinetic speed lines on strong emotions
      if (['angry', 'shocked', 'determined'].includes(beat.emotion)) {
        ctx.save();
        ctx.strokeStyle = hexToRgba(speakerChar.accentColor, 0.16);
        ctx.lineWidth = 2;
        for (let i = 0; i < 28; i++) {
          const ang = (i / 28) * Math.PI * 2 + Math.sin(t * 2) * 0.04;
          ctx.beginPath();
          ctx.moveTo(W / 2 + Math.cos(ang) * 190, H * 0.46 + Math.sin(ang) * 190);
          ctx.lineTo(W / 2 + Math.cos(ang) * W, H * 0.46 + Math.sin(ang) * H);
          ctx.stroke();
        }
        ctx.restore();
      }
      drawCharacter(speakerChar, W * 0.5, H * (IS_PORTRAIT ? 0.46 : 0.52), scaleBase * 1.48, {
        facing: 1,
        speaking: true,
        mouthOpen,
        emotion: beat.emotion,
        t,
        dimmed: false
      });
    } else if (shot === 'prop-insert' && prop) {
      // Hero Prop center + speaker PIP corner
      const pw = IS_PORTRAIT ? W * 0.88 : W * 0.56;
      const ph = IS_PORTRAIT ? H * 0.36 : H * 0.56;
      const px = IS_PORTRAIT ? (W - pw) / 2 : W * 0.37;
      const py = IS_PORTRAIT ? H * 0.16 : H * 0.16;
      drawPropPanel(prop, px, py, pw, ph, stampAge, t);
      if (speakerChar) {
        drawCharacter(speakerChar, IS_PORTRAIT ? W * 0.5 : W * 0.19, IS_PORTRAIT ? H * 0.68 : H * 0.56, scaleBase * 0.96, {
          facing: 1,
          speaking: true,
          mouthOpen,
          emotion: beat.emotion,
          t,
          dimmed: false
        });
      }
    } else if (shot === 'split-screen' && primaryChar && secondaryChar) {
      // Dynamic split-screen confrontation!
      const isLeftSpk = beat.speaker === primaryChar.id;
      const isRightSpk = beat.speaker === secondaryChar.id;
      if (IS_PORTRAIT) {
        drawCharacter(primaryChar, W * 0.5, H * 0.30, 1.05, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? mouthOpen : 0, emotion: isLeftSpk ? beat.emotion : 'neutral', t, dimmed: !isLeftSpk });
        drawCharacter(secondaryChar, W * 0.5, H * 0.66, 1.05, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? mouthOpen : 0, emotion: isRightSpk ? beat.emotion : 'neutral', t, dimmed: !isRightSpk });
        ctx.strokeStyle = THEME.accent;
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(0, H * 0.48); ctx.lineTo(W, H * 0.46); ctx.stroke();
      } else {
        drawCharacter(primaryChar, W * 0.25, H * 0.52, 1.22, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? mouthOpen : 0, emotion: isLeftSpk ? beat.emotion : 'neutral', t, dimmed: !isLeftSpk });
        drawCharacter(secondaryChar, W * 0.75, H * 0.52, 1.22, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? mouthOpen : 0, emotion: isRightSpk ? beat.emotion : 'neutral', t, dimmed: !isRightSpk });
        ctx.strokeStyle = THEME.accent;
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(W * 0.52, 38); ctx.lineTo(W * 0.48, H - 34); ctx.stroke();
      }
    } else if (shot === 'two-shot' && primaryChar && secondaryChar) {
      const isLeftSpk = beat.speaker === primaryChar.id;
      const isRightSpk = beat.speaker === secondaryChar.id;
      if (prop && !IS_PORTRAIT) {
        drawCharacter(primaryChar, W * 0.19, H * 0.55, 0.96, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? mouthOpen : 0, emotion: isLeftSpk ? beat.emotion : 'neutral', t, dimmed: !isLeftSpk });
        drawCharacter(secondaryChar, W * 0.44, H * 0.55, 0.96, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? mouthOpen : 0, emotion: isRightSpk ? beat.emotion : 'neutral', t, dimmed: !isRightSpk });
        drawPropPanel(prop, W * 0.60, H * 0.16, W * 0.36, H * 0.55, stampAge, t);
      } else if (IS_PORTRAIT) {
        if (prop) drawPropPanel(prop, W * 0.07, H * 0.14, W * 0.86, H * 0.28, stampAge, t);
        const charY = prop ? H * 0.64 : H * 0.52;
        drawCharacter(primaryChar, W * 0.28, charY, 0.92, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? mouthOpen : 0, emotion: isLeftSpk ? beat.emotion : 'neutral', t, dimmed: !isLeftSpk });
        drawCharacter(secondaryChar, W * 0.72, charY, 0.92, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? mouthOpen : 0, emotion: isRightSpk ? beat.emotion : 'neutral', t, dimmed: !isRightSpk });
      } else {
        drawCharacter(primaryChar, W * 0.30, H * 0.54, 1.12, { facing: 1, speaking: isLeftSpk, mouthOpen: isLeftSpk ? mouthOpen : 0, emotion: isLeftSpk ? beat.emotion : 'neutral', t, dimmed: !isLeftSpk });
        drawCharacter(secondaryChar, W * 0.70, H * 0.54, 1.12, { facing: -1, speaking: isRightSpk, mouthOpen: isRightSpk ? mouthOpen : 0, emotion: isRightSpk ? beat.emotion : 'neutral', t, dimmed: !isRightSpk });
      }
    } else {
      // establishing / medium / over-shoulder
      const showProp = Boolean(prop);
      if (showProp && !IS_PORTRAIT) {
        drawCharacter(speakerChar, W * 0.28, H * 0.54, scaleBase * 1.06, { facing: 1, speaking: beat.speaker !== 'narrator', mouthOpen, emotion: beat.emotion, t, dimmed: false });
        drawPropPanel(prop, W * 0.52, H * 0.16, W * 0.43, H * 0.55, stampAge, t);
      } else if (showProp && IS_PORTRAIT) {
        drawPropPanel(prop, W * 0.07, H * 0.14, W * 0.86, H * 0.30, stampAge, t);
        drawCharacter(speakerChar, W * 0.5, H * 0.65, scaleBase * 1.0, { facing: 1, speaking: beat.speaker !== 'narrator', mouthOpen, emotion: beat.emotion, t, dimmed: false });
      } else {
        drawCharacter(speakerChar, W * 0.5, H * 0.52, scaleBase * 1.16, { facing: 1, speaking: beat.speaker !== 'narrator', mouthOpen, emotion: beat.emotion, t, dimmed: false });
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
      } else if (scene.transition === 'flash') {
        ctx.fillStyle = 'rgba(255,255,255,' + ((1 - tp) * 0.72).toFixed(3) + ')';
        ctx.fillRect(0, 0, W, H);
      } else if (scene.transition === 'wipe') {
        ctx.fillStyle = '#03060e';
        ctx.fillRect(W * tp, 0, W * (1 - tp), H);
      }
    }

    // 5. Broadcast HUD + Subtitles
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

      // Start clock-locked playback & recording
      renderFrame(0);
      rec.start(250);
      const baseAudio = scheduleAllAudioFrom(0);
      const total = timeline.totalDurationSec;
      let renderedFrames = 0;

      await new Promise(resolve => {
        const startPerf = performance.now();
        function step() {
          const elapsed = audioCtx ? Math.max(0, audioCtx.currentTime - baseAudio) : (performance.now() - startPerf) / 1000;
          const clamped = Math.min(total, elapsed);
          renderFrame(clamped);
          renderedFrames += 1;
          if (elapsed < total + 0.12) {
            requestAnimationFrame(step);
          } else {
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
