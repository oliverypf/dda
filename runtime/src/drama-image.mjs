// Governed AI Storyboard Image Generator & Workspace Keyframe Resolver
// for dda's character-driven short-drama engine.
// Supports 2-stage Reference-Locked Storyboarding:
//   Stage A: Load workspace character reference portraits (character.referenceImagePath)
//            or generate deterministic lead-character portrait anchors (seed-locked).
//   Stage B: Generate per-scene keyframes conditioned on present characters' canonical
//            Visual DNA, locked seeds, and reference portrait images (via OpenAI /images/edits
//            or SiliconFlow/Seedream/DashScope JSON image/image_urls, with clean fallback).

import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

export const DRAMA_VISUAL_STYLES = Object.freeze([
  'cinematic-real',
  'anime-cinema',
  'urban-webtoon',
  'cyber-neon'
]);

export const DEFAULT_DRAMA_VISUAL_STYLE = 'cinematic-real';

export const VISUAL_STYLE_PROMPTS = Object.freeze({
  'cinematic-real': 'photorealistic live-action prestige cinema film still shot on ARRI Alexa 35mm anamorphic lens, charismatic photogenic East Asian lead actors with well-proportioned symmetrical facial features, natural skin micro-texture and expressive eyes, refined salon-styled hair strands and tailored contemporary wardrobe, flattering three-point cinema key and rim lighting, shallow depth of field bokeh, movie frame, NOT anime, NOT 2D cartoon, NOT vector illustration, NOT CGI render, zero text, zero UI panels, zero subtitles, zero watermarks',
  'anime-cinema': 'high-budget theatrical anime film keyframe, Makoto Shinkai and ufotable atmospheric lighting, attractive expressive anime lead characters with clean symmetrical facial features, luminous detailed eyes and flowing layered hair strands, volumetric light shafts, zero text overlay',
  'urban-webtoon': 'premium modern Korean and Chinese urban webtoon illustration, attractive fashionable lead characters, crisp expressive ink linework, refined facial proportions, contemporary tailored outfits, dramatic framing, polished cel shading, zero text overlay',
  'cyber-neon': 'neo-noir cyberpunk cinema frame, photogenic lead actors in sleek contemporary coats, teal and magenta rim lighting, reflective rain-slick surfaces, high-tension dramatic framing, zero text overlay'
});

export const DRAMA_NEGATIVE_PROMPT = 'ugly, deformed face, asymmetrical eyes, cross-eyed, distorted mouth, bad anatomy, bad proportions, disfigured, extra fingers, mutated hands, fused fingers, waxy plastic skin, blurry, lowres, text, subtitle, speech bubble, watermark, UI frame, split panel';

const SETTING_SCENE_PROMPTS = Object.freeze({
  'night-office': 'late-night modern glass office overlooking city lights, warm desk lamp and cool skyline glow',
  'morning-office': 'sunlit modern office at dawn, warm golden sunrise beams through tall windows',
  'meeting-room': 'sleek glass-walled corporate conference room, moody overhead architectural lighting',
  'executive-office': 'panoramic floor-to-ceiling executive office at dusk, dark walnut desk, dramatic cityscape',
  'coffee-shop': 'cozy urban cafe interior with warm hanging pendant lamps and soft window bokeh',
  'apartment-living': 'warm intimate modern apartment living room at night, floor lamp glow, sofa and bookshelf',
  'city-rooftop': 'twilight city rooftop terrace with neon skyline bokeh and evening breeze',
  'rainy-alley': 'rainy city street corner at night, neon reflections on wet pavement, moody cinema rain',
  'street-night': 'vibrant city street at night with soft bokeh streetlights and wet asphalt reflections',
  'hospital-corridor': 'quiet modern hospital corridor with cool overhead perspective lighting, tense atmosphere',
  'home-desk': 'late-night home study desk lit by a warm desk lamp beside a moonlit window',
  'server-room': 'dark high-tech data center corridor with subtle status lights and atmospheric haze',
  'control-center': 'sleek tactical operations room with subtle ambient blue lighting',
  'terminal-hud': 'minimalist dark cinema stage with subtle atmospheric light beams'
});

const IMAGE_ASSET_CACHE = new Map();
const MAX_IMAGE_ASSET_CACHE = 64;
const MAX_WORKSPACE_IMAGE_BYTES = 12 * 1024 * 1024;
const VALID_REF_MODES = new Set(['auto', 'openai-edits', 'reference-body', 'prompt-only']);

function getCachedImage(key) {
  const hit = IMAGE_ASSET_CACHE.get(key);
  if (!hit) return null;
  IMAGE_ASSET_CACHE.delete(key);
  IMAGE_ASSET_CACHE.set(key, hit);
  return hit;
}

function setCachedImage(key, value) {
  if (!key || !value) return;
  if (IMAGE_ASSET_CACHE.has(key)) IMAGE_ASSET_CACHE.delete(key);
  IMAGE_ASSET_CACHE.set(key, value);
  while (IMAGE_ASSET_CACHE.size > MAX_IMAGE_ASSET_CACHE) {
    const oldest = IMAGE_ASSET_CACHE.keys().next().value;
    IMAGE_ASSET_CACHE.delete(oldest);
  }
}

function dataUriToBytes(dataUri) {
  const m = /^data:([^;]+);base64,(.+)$/iu.exec(String(dataUri || ''));
  if (!m) return { mimeType: 'image/png', bytes: null };
  return { mimeType: m[1], bytes: Buffer.from(m[2], 'base64') };
}

const SUPPORTED_IMAGE_VENDOR_HOST_RE = /(?:siliconflow\.cn|volces\.com|volcengine\.com|aliyuncs\.com|dashscope|openai\.com)$/iu;

function inferVendorSecretEnvsForHost(host) {
  const h = String(host || '').toLowerCase();
  if (/siliconflow/iu.test(h)) return ['SILICONFLOW_API_KEY'];
  if (/(?:volces\.com|volcengine)/iu.test(h)) return ['ARK_API_KEY', 'VOLCENGINE_API_KEY'];
  if (/(?:aliyuncs\.com|dashscope)/iu.test(h)) return ['DASHSCOPE_API_KEY'];
  if (/openai\.com/iu.test(h)) return ['OPENAI_API_KEY'];
  return [];
}

/**
 * Resolve optional OpenAI-compatible text-to-image endpoint from environment or modelConfig.imageGeneration.
 * Supports SiliconFlow (Qwen-Image/FLUX/Kolors), Volcengine Doubao Seedream, Alibaba DashScope, and OpenAI gpt-image-1.
 */
export function resolveDramaImageTarget({
  imageMode = 'auto',
  imageConfig = null,
  fallbackModelConfig = null,
  resolveSecret,
  env = process.env
} = {}) {
  const mode = String(imageMode ?? 'auto').trim().toLowerCase();
  if (mode === 'illustrated' || mode === 'off' || mode === 'none') {
    return null;
  }

  const cfg = imageConfig && typeof imageConfig === 'object' ? imageConfig : null;
  if (cfg?.enabled === false && mode !== 'ai') {
    return null;
  }

  const readSecret = (envName) => {
    const clean = String(envName || '').trim();
    if (!clean) return '';
    const fromEnv = String(env?.[clean] || '').trim();
    if (fromEnv) return fromEnv;
    if (typeof resolveSecret === 'function') {
      try {
        return String(resolveSecret(clean) || '').trim();
      } catch {
        return '';
      }
    }
    return '';
  };

  const configuredEnvName = String(env?.DDA_IMAGE_API_KEY_ENV || cfg?.apiKeyEnv || '').trim();
  const explicitApiKey = String(
    env?.DDA_IMAGE_API_KEY
    || (configuredEnvName ? readSecret(configuredEnvName) : '')
    || ''
  ).trim();
  let explicitBaseUrl = String(env?.DDA_IMAGE_BASE_URL || cfg?.endpoint || cfg?.baseURL || '').trim();
  const explicitModel = String(env?.DDA_IMAGE_MODEL || cfg?.model || '').trim();
  const openaiKey = readSecret('OPENAI_API_KEY');

  // If imageMode === 'ai' or imageConfig.enabled === true and baseURL was omitted,
  // inherit main model provider baseURL only when it points to a known image-capable vendor host.
  let inheritedApiKeyEnv = '';
  if (!explicitBaseUrl && (mode === 'ai' || cfg?.enabled === true) && fallbackModelConfig && typeof fallbackModelConfig === 'object') {
    const fbBase = String(fallbackModelConfig.baseURL || fallbackModelConfig.endpoint || '').trim();
    if (fbBase) {
      try {
        const fbParsed = new URL(fbBase);
        if (SUPPORTED_IMAGE_VENDOR_HOST_RE.test(fbParsed.hostname)) {
          explicitBaseUrl = fbBase.replace(/\/chat\/completions$/iu, '');
          inheritedApiKeyEnv = String(fallbackModelConfig.apiKeyEnv || '').trim();
        }
      } catch {
        // Ignore malformed fallback URL
      }
    }
  }

  const wantsAi = mode === 'ai'
    || cfg?.enabled === true
    || Boolean(explicitApiKey && (explicitBaseUrl || explicitModel))
    || Boolean(explicitBaseUrl && openaiKey);
  if (!wantsAi) return null;

  const base = (explicitBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/u, '');
  let baseHost = 'api.openai.com';
  try {
    baseHost = new URL(base).hostname;
  } catch {
    return null;
  }

  let vendorFallbackKey = '';
  if (!explicitApiKey) {
    const candidateEnvs = [
      ...inferVendorSecretEnvsForHost(baseHost),
      ...(inheritedApiKeyEnv ? [inheritedApiKeyEnv] : [])
    ];
    if (fallbackModelConfig?.apiKeyEnv && fallbackModelConfig?.baseURL) {
      try {
        if (new URL(fallbackModelConfig.baseURL).hostname.toLowerCase() === baseHost.toLowerCase()) {
          candidateEnvs.push(String(fallbackModelConfig.apiKeyEnv).trim());
        }
      } catch {}
    }
    for (const envName of candidateEnvs) {
      const hit = readSecret(envName);
      if (hit) {
        vendorFallbackKey = hit;
        break;
      }
    }
  }

  const apiKey = explicitApiKey
    || vendorFallbackKey
    || (mode === 'ai' || explicitBaseUrl || cfg?.enabled === true ? openaiKey : '');
  if (!apiKey) return null;

  const fullUrl = base.endsWith('/images/generations') ? base : `${base}/images/generations`;
  const editsUrl = fullUrl.replace(/\/images\/generations$/iu, '/images/edits');
  const rawRefMode = String(env?.DDA_IMAGE_REF_MODE || cfg?.refMode || 'auto').trim().toLowerCase();
  const refMode = VALID_REF_MODES.has(rawRefMode) ? rawRefMode : 'auto';

  try {
    const parsed = new URL(fullUrl);
    const scheme = parsed.protocol === 'http:' ? 'http' : 'https';
    const port = parsed.port ? Number.parseInt(parsed.port, 10) : (scheme === 'http' ? 80 : 443);
    const host = parsed.hostname;
    const defaultModel = /siliconflow/iu.test(host)
      ? 'Kwai-Kolors/Kolors'
      : /(?:volces\.com|volcengine)/iu.test(host)
        ? 'doubao-seedream-3-0-t2i-250415'
        : /(?:aliyuncs\.com|dashscope)/iu.test(host)
          ? 'wanx2.1-t2i-turbo'
          : 'gpt-image-1';
    return {
      provider: 'openai-images',
      scheme,
      host,
      port,
      method: 'POST',
      path: `${parsed.pathname}${parsed.search}`,
      url: parsed.href,
      editsUrl,
      refMode,
      model: explicitModel || defaultModel,
      apiKey
    };
  } catch {
    return null;
  }
}

/**
 * Build an invariant, word-for-word Canonical Character Visual DNA string from
 * structured character fields + freeform appearance so every scene prompt locks
 * facial features, hair color/style, age, skin tone, wardrobe, and accessories.
 */
export function buildCanonicalCharacterDna(char, { pureHuman = true } = {}) {
  if (!char) return '';
  const ageTxt = char.ageGroup === 'young'
    ? 'early-20s'
    : (char.ageGroup === 'mature' ? 'late-30s distinguished mature' : 'late-20s');
  const treatAsHuman = pureHuman || char.type !== 'ai';
  const genderTxt = !treatAsHuman
    ? 'translucent holographic digital-human AI character'
    : (char.gender === 'female' ? `attractive ${ageTxt} East Asian actress` : `handsome ${ageTxt} East Asian actor`);
  const faceTxt = char.faceShape && char.faceShape !== 'oval' ? `${char.faceShape} jawline` : 'balanced symmetrical facial features';
  const skinTxt = char.skinTone && char.skinTone !== 'warm-ivory' ? `${char.skinTone} skin` : '';
  const hairColorTxt = char.hairColor && char.hairColor !== 'ink' ? `${char.hairColor}` : 'dark';
  const hairTxt = char.hairStyle && char.hairStyle !== 'ai-core' ? `${hairColorTxt} ${char.hairStyle} hair` : `${hairColorTxt} short styled hair`;
  const eyeTxt = char.eyeColor && char.eyeColor !== 'default' ? `${char.eyeColor} eyes` : 'expressive eyes';
  const safeOutfit = (treatAsHuman && char.outfit === 'hologram') ? 'modern dark blazer' : char.outfit;
  const outfitToneTxt = char.outfitColor ? `${char.outfitColor} ` : '';
  const outfitTxt = safeOutfit ? `wearing tailored ${outfitToneTxt}${safeOutfit}` : '';
  const glassesTxt = char.glasses ? 'wearing sleek glasses' : '';
  const accTxt = char.accessory && char.accessory !== 'none' ? `wearing ${char.accessory}` : '';
  const structured = [genderTxt, faceTxt, skinTxt, hairTxt, eyeTxt, outfitTxt, glassesTxt, accTxt].filter(Boolean).join(', ');
  if (char.appearance) {
    // Soften haggard literalisms so diffusion models preserve photogenic lead-actor facial appeal
    const polishedAppearance = String(char.appearance)
      .replace(/黑眼圈/gu, '微倦但清秀有神的眉眼')
      .trim();
    return `${char.name} [${polishedAppearance}; ${structured}]`;
  }
  return `${char.name} [${structured}]`;
}

/**
 * Build a clean 3/4 bust character reference portrait prompt for Stage A anchor generation.
 */
export function buildCharacterSheetPrompt(char, spec) {
  const styleKey = DRAMA_VISUAL_STYLES.includes(spec?.visualStyle) ? spec.visualStyle : DEFAULT_DRAMA_VISUAL_STYLE;
  const styleDesc = VISUAL_STYLE_PROMPTS[styleKey];
  const pureHuman = spec?.dramaMode !== 'explainer';
  const dna = buildCanonicalCharacterDna(char, { pureHuman });
  return [
    styleDesc,
    'character reference portrait sheet, clean 3/4 bust framing, facing slightly right, flattering cinema beauty key and soft hair rim lighting, plain dark gradient backdrop, photogenic well-proportioned symmetrical face for cross-scene identity consistency',
    `Subject: ${dna}`,
    'single character only, zero text, zero watermarks, zero split panels'
  ].join('. ').slice(0, 1000);
}

/**
 * Build a character-consistent, style-locked storyboard image prompt for a scene or specific turning-point beat.
 */
export function buildSceneImagePrompt(scene, spec, { focusBeat = null } = {}) {
  const styleKey = DRAMA_VISUAL_STYLES.includes(spec?.visualStyle) ? spec.visualStyle : DEFAULT_DRAMA_VISUAL_STYLE;
  const styleDesc = VISUAL_STYLE_PROMPTS[styleKey];
  const settingDesc = SETTING_SCENE_PROMPTS[scene?.setting] || SETTING_SCENE_PROMPTS['night-office'];
  const charMap = new Map((spec?.characters || []).map((c) => [c.id, c]));
  const pureHuman = spec?.dramaMode !== 'explainer';

  const presentIds = [];
  if (focusBeat) {
    if (focusBeat.speaker && focusBeat.speaker !== 'narrator' && charMap.has(focusBeat.speaker)) {
      presentIds.push(focusBeat.speaker);
    }
    if (focusBeat.target && charMap.has(focusBeat.target) && !presentIds.includes(focusBeat.target)) {
      presentIds.push(focusBeat.target);
    }
  }
  if (presentIds.length === 0) {
    for (const beat of scene?.beats || []) {
      if (beat.speaker && beat.speaker !== 'narrator' && charMap.has(beat.speaker) && !presentIds.includes(beat.speaker)) {
        presentIds.push(beat.speaker);
      }
      if (beat.target && charMap.has(beat.target) && !presentIds.includes(beat.target)) {
        presentIds.push(beat.target);
      }
      if (presentIds.length >= 2) break;
    }
  }
  if (presentIds.length === 0 && Array.isArray(spec?.characters) && spec.characters.length > 0) {
    presentIds.push(spec.characters[0].id);
  }

  const charDescs = presentIds.map((id) => buildCanonicalCharacterDna(charMap.get(id), { pureHuman })).filter(Boolean);

  const leadBeat = focusBeat || (scene?.beats || []).find((b) => b.emotion && b.emotion !== 'neutral') || scene?.beats?.[0];
  const shotLabel = focusBeat
    ? (['close-up', 'extreme-close-up', 'low-angle'].includes(focusBeat.shot) ? 'dramatic tight close-up reaction shot' : 'cinematic reverse-angle over-the-shoulder shot')
    : (leadBeat?.shot || 'two-shot');
  const actionCue = leadBeat
    ? `${leadBeat.emotion || 'dramatic'} expression, ${leadBeat.action || 'conversing'} gesture, ${shotLabel} framing`
    : 'cinematic medium two-shot framing';
  const moodCue = scene?.mood ? `${scene.mood} emotional lighting` : 'dramatic cinema lighting';
  const aspectCue = spec?.aspectRatio === '9:16' ? 'vertical 9:16 portrait cinema composition' : 'widescreen 16:9 cinema composition';

  const parts = [
    styleDesc,
    aspectCue,
    settingDesc,
    moodCue,
    charDescs.length ? `Characters (keep exact facial identity, hairstyle, and wardrobe consistent): ${charDescs.join(' facing ')}` : '',
    focusBeat
      ? `Beat moment: ${actionCue}`
      : (scene?.imagePrompt ? `Scene direction: ${scene.imagePrompt}` : `Action: ${scene?.title || ''}, ${actionCue}`),
    'clean live-action cinema composition with zero text, zero subtitles, zero UI panels, zero watermarks'
  ].filter(Boolean);

  return parts.join('. ').slice(0, 1200);
}

function imageMimeFromPath(filePath) {
  const ext = extname(String(filePath || '')).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return null;
}

async function runWithConcurrency(items, concurrency, worker) {
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

async function decodeImageResponse(res, { fetchImpl, signal }) {
  const payload = await res.json();
  // Support OpenAI `{ data: [...] }`, SiliconFlow `{ images: [...] }`, and DashScope/compatible `{ output: { results: [...] } }`
  const rawEntry = (Array.isArray(payload?.data) && payload.data[0])
    || (Array.isArray(payload?.images) && payload.images[0])
    || (Array.isArray(payload?.output?.results) && payload.output.results[0])
    || null;
  if (typeof rawEntry === 'string') {
    if (/^data:image\/[^;]+;base64,/iu.test(rawEntry)) {
      const parsed = dataUriToBytes(rawEntry);
      return { dataUri: rawEntry, bytes: parsed.bytes, mimeType: parsed.mimeType };
    }
    if (/^https?:\/\//iu.test(rawEntry)) {
      const imgRes = await fetchImpl(rawEntry, { signal });
      if (!imgRes.ok) throw new Error(`IMAGE_DOWNLOAD_HTTP_${imgRes.status}`);
      const contentType = String(imgRes.headers?.get?.('content-type') || 'image/png').split(';')[0].trim();
      const bytes = Buffer.from(await imgRes.arrayBuffer());
      return { dataUri: `data:${contentType};base64,${bytes.toString('base64')}`, bytes, mimeType: contentType };
    }
  }
  const entry = rawEntry && typeof rawEntry === 'object' ? rawEntry : null;
  const b64Raw = entry?.b64_json || entry?.base64 || '';
  if (b64Raw && typeof b64Raw === 'string') {
    const cleanB64 = b64Raw.replace(/^data:image\/[^;]+;base64,/iu, '');
    const bytes = Buffer.from(cleanB64, 'base64');
    return {
      dataUri: `data:image/png;base64,${cleanB64}`,
      bytes,
      mimeType: 'image/png'
    };
  }
  const urlVal = entry?.url || entry?.image_url || '';
  if (urlVal && typeof urlVal === 'string' && /^https?:\/\//iu.test(urlVal)) {
    const imgRes = await fetchImpl(urlVal, { signal });
    if (!imgRes.ok) throw new Error(`IMAGE_DOWNLOAD_HTTP_${imgRes.status}`);
    const contentType = String(imgRes.headers?.get?.('content-type') || 'image/png').split(';')[0].trim();
    const bytes = Buffer.from(await imgRes.arrayBuffer());
    return {
      dataUri: `data:${contentType};base64,${bytes.toString('base64')}`,
      bytes,
      mimeType: contentType
    };
  }
  throw new Error('IMAGE_GEN_EMPTY_RESPONSE');
}

async function readShortErrorDetail(res) {
  try {
    const txt = String(await res.text() || '').replace(/\s+/g, ' ').trim();
    if (!txt) return '';
    return txt.replace(/Bearer\s+\S+/giu, 'Bearer [REDACTED]').slice(0, 140);
  } catch {
    return '';
  }
}

async function generateOneImage(prompt, target, {
  aspectRatio = '16:9',
  seed,
  referenceImages = [],
  fetchImpl = globalThis.fetch,
  timeoutMs = 35000,
  signal
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('IMAGE_FETCH_UNAVAILABLE');
  const isSiliconFlow = /siliconflow/iu.test(target.host || '');
  const isDashScope = /(?:aliyuncs\.com|dashscope)/iu.test(target.host || '');
  const isGptImage = /^gpt-image/iu.test(target.model || '');
  const preferredSize = isGptImage
    ? (aspectRatio === '9:16' ? '1024x1536' : (aspectRatio === '1:1' ? '1024x1024' : '1536x1024'))
    : isSiliconFlow
      ? (aspectRatio === '9:16' ? '576x1024' : (aspectRatio === '1:1' ? '1024x1024' : '1024x576'))
      : (aspectRatio === '9:16' ? '768x1344' : (aspectRatio === '1:1' ? '1024x1024' : '1280x720'));
  const validRefs = Array.isArray(referenceImages) ? referenceImages.filter((r) => r?.dataUri) : [];
  const wantsRefs = validRefs.length > 0 && target.refMode !== 'prompt-only';
  const useOpenAiEdits = wantsRefs && (
    target.refMode === 'openai-edits'
    || (target.refMode === 'auto' && /(?:^|\.)openai\.com$/iu.test(target.host) && isGptImage)
  );

  const fetchWithTimeout = async (url, init) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error('IMAGE_GEN_TIMEOUT')), timeoutMs);
    const onOuterAbort = () => ctrl.abort(signal.reason);
    if (signal) signal.addEventListener('abort', onOuterAbort, { once: true });
    try {
      return await fetchImpl(url, { ...init, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
  };

  // Path 1: OpenAI multipart /images/edits with character reference portrait(s)
  if (useOpenAiEdits && target.editsUrl && typeof FormData === 'function' && typeof Blob === 'function') {
    try {
      const form = new FormData();
      form.append('model', target.model);
      form.append('prompt', prompt);
      form.append('size', aspectRatio === '9:16' ? '1024x1536' : (aspectRatio === '1:1' ? '1024x1024' : '1536x1024'));
      for (let i = 0; i < Math.min(2, validRefs.length); i += 1) {
        const ref = validRefs[i];
        const refBytes = ref.bytes || dataUriToBytes(ref.dataUri).bytes;
        if (!refBytes) continue;
        const mime = ref.mimeType || 'image/png';
        form.append('image', new Blob([refBytes], { type: mime }), `${ref.id || `ref${i}`}.png`);
      }
      const editRes = await fetchWithTimeout(target.editsUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${target.apiKey}` },
        body: form
      });
      if (editRes.ok) {
        const decoded = await decodeImageResponse(editRes, { fetchImpl, signal });
        return { ...decoded, referenceConditioned: true };
      }
      // On 400/404/405/415/422 fall back cleanly to /images/generations
      if (![400, 404, 405, 415, 422].includes(editRes.status)) {
        const detail = await readShortErrorDetail(editRes);
        throw new Error(`IMAGE_EDIT_HTTP_${editRes.status}${detail ? `:${detail}` : ''}`);
      }
    } catch (err) {
      if (/^IMAGE_EDIT_HTTP_/u.test(err?.message || '')) throw err;
    }
  }

  const attemptJson = async (size, { withRefs = false, withSeed = false, withResponseFormat = true, withNegativePrompt = false } = {}) => {
    const body = {
      model: target.model,
      prompt,
      ...(withNegativePrompt && (isSiliconFlow || isDashScope) ? { negative_prompt: DRAMA_NEGATIVE_PROMPT } : {}),
      ...(isSiliconFlow ? { image_size: size, batch_size: 1 } : { n: 1, size }),
      ...(withResponseFormat && !isSiliconFlow && !isGptImage ? { response_format: 'b64_json' } : {}),
      ...(withSeed && Number.isInteger(seed) && seed > 0 ? { seed } : {}),
      ...(withRefs && validRefs.length > 0 ? {
        image: validRefs[0].dataUri,
        image_urls: validRefs.slice(0, 3).map((r) => r.dataUri)
      } : {})
    };
    return fetchWithTimeout(target.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${target.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
  };

  // Path 2: JSON /images/generations with adaptive fallback ladder across SiliconFlow / Seedream / DashScope / OpenAI
  let usedRefs = wantsRefs && !useOpenAiEdits;
  let res = await attemptJson(preferredSize, {
    withRefs: usedRefs,
    withSeed: Boolean(seed),
    withResponseFormat: true,
    withNegativePrompt: isSiliconFlow || isDashScope
  });
  if (res.status === 400 || res.status === 422) {
    usedRefs = false;
    res = await attemptJson(preferredSize, { withRefs: false, withSeed: false, withResponseFormat: false, withNegativePrompt: false });
  }
  if ((res.status === 400 || res.status === 422) && preferredSize !== '1024x1024') {
    res = await attemptJson('1024x1024', { withRefs: false, withSeed: false, withResponseFormat: false, withNegativePrompt: false });
  }
  if (!res.ok) {
    const detail = await readShortErrorDetail(res);
    throw new Error(`IMAGE_GEN_HTTP_${res.status}${detail ? `:${detail}` : ''}`);
  }
  const decoded = await decodeImageResponse(res, { fetchImpl, signal });
  return { ...decoded, referenceConditioned: usedRefs };
}

async function readWorkspaceImageHelper(resolveWorkspaceImage, relPath) {
  if (!relPath || typeof resolveWorkspaceImage !== 'function') return null;
  const mime = imageMimeFromPath(relPath);
  if (!mime) return null;
  const resolved = await resolveWorkspaceImage(relPath);
  if (!resolved) return null;
  let buf = null;
  let resolvedMime = mime;
  if (typeof resolved === 'string') {
    buf = await readFile(resolved);
  } else if (resolved && (Buffer.isBuffer(resolved.bytes) || resolved.bytes instanceof Uint8Array)) {
    buf = Buffer.from(resolved.bytes);
    if (typeof resolved.mimeType === 'string' && resolved.mimeType.startsWith('image/')) {
      resolvedMime = resolved.mimeType;
    }
  }
  if (!buf || buf.byteLength === 0 || buf.byteLength > MAX_WORKSPACE_IMAGE_BYTES) return null;
  return {
    bytes: buf,
    mimeType: resolvedMime,
    dataUri: `data:${resolvedMime};base64,${buf.toString('base64')}`
  };
}

/**
 * Resolve per-scene / per-beat visual keyframes AND character reference portraits
 * from workspace assets and/or an optional governed OpenAI-compatible image provider.
 */
export async function resolveDramaVisualAssets(spec, {
  imageMode = 'auto',
  imageConfig = null,
  fallbackModelConfig = null,
  resolveSecret,
  generateCharacterSheets = 'auto',
  regenerateSceneIds = [],
  networkAuthorized = undefined,
  resolveWorkspaceImage,
  fetchImpl = globalThis.fetch,
  timeoutMs = 35000,
  signal,
  env = process.env
} = {}) {
  const scenes = Array.isArray(spec?.scenes) ? spec.scenes : [];
  const characters = Array.isArray(spec?.characters) ? spec.characters : [];
  const imagesByKey = {};
  const characterRefs = {};
  const refObjectsByCharId = new Map();
  const generatedCharacterRefFiles = [];
  let workspaceCount = 0;
  let workspaceRefCount = 0;
  let characterSheetCount = 0;
  let aiCount = 0;
  let referenceConditionedCount = 0;
  let fallbackFrom;
  let fallbackReason;

  // 1. Load explicit governed workspace scene/beat imagePath + character.referenceImagePath
  if (typeof resolveWorkspaceImage === 'function') {
    for (const ch of characters) {
      if (!ch?.referenceImagePath) continue;
      const loaded = await readWorkspaceImageHelper(resolveWorkspaceImage, ch.referenceImagePath);
      if (loaded) {
        characterRefs[ch.id] = loaded.dataUri;
        refObjectsByCharId.set(ch.id, { id: ch.id, ...loaded, source: 'workspace' });
        workspaceRefCount += 1;
      }
    }
    for (const sc of scenes) {
      if (sc.imagePath) {
        const loaded = await readWorkspaceImageHelper(resolveWorkspaceImage, sc.imagePath);
        if (loaded) {
          imagesByKey[sc.id] = loaded.dataUri;
          workspaceCount += 1;
        }
      }
      for (const b of sc.beats || []) {
        if (b.imagePath) {
          const loaded = await readWorkspaceImageHelper(resolveWorkspaceImage, b.imagePath);
          if (loaded) {
            imagesByKey[b.id] = loaded.dataUri;
            workspaceCount += 1;
          }
        }
      }
    }
  }

  // 2. Optional governed AI image pipeline (Stage A Character Anchors -> Stage B Reference-Locked Scenes + Multi-Angle Beats)
  const target = resolveDramaImageTarget({ imageMode, imageConfig, fallbackModelConfig, resolveSecret, env });
  const scenesNeedingAi = scenes.filter((sc) => !imagesByKey[sc.id]);
  const regenSet = new Set((Array.isArray(regenerateSceneIds) ? regenerateSceneIds : []).map((v) => String(v)));

  if (target && scenesNeedingAi.length > 0) {
    if (networkAuthorized === false) {
      fallbackFrom = target.provider;
      fallbackReason = 'NETWORK_NOT_AUTHORIZED';
    } else {
      const useCache = fetchImpl === globalThis.fetch;
      let lastError = null;

      // Stage A: Generate deterministic portrait anchors for recurring lead characters lacking a workspace ref
      const wantSheets = generateCharacterSheets === true
        || generateCharacterSheets === 'on'
        || (generateCharacterSheets === 'auto' && scenes.length >= 2);
      if (wantSheets && target.refMode !== 'prompt-only') {
        const appearanceCounts = new Map();
        for (const sc of scenes) {
          const inScene = new Set();
          for (const b of sc.beats || []) {
            if (b.speaker && b.speaker !== 'narrator') inScene.add(b.speaker);
            if (b.target) inScene.add(b.target);
          }
          for (const id of inScene) appearanceCounts.set(id, (appearanceCounts.get(id) || 0) + 1);
        }
        const leadChars = characters
          .filter((ch) => !refObjectsByCharId.has(ch.id) && (appearanceCounts.get(ch.id) || 0) >= 2)
          .slice(0, 3);

        await runWithConcurrency(leadChars, 2, async (ch) => {
          if (signal?.aborted) return;
          const sheetPrompt = buildCharacterSheetPrompt(ch, spec);
          const sheetCacheKey = `sheet|${target.url}|${target.model}|${ch.seed || 0}|${sheetPrompt}`;
          const cached = useCache ? getCachedImage(sheetCacheKey) : null;
          if (cached) {
            const parsed = dataUriToBytes(cached);
            characterRefs[ch.id] = cached;
            refObjectsByCharId.set(ch.id, { id: ch.id, dataUri: cached, bytes: parsed.bytes, mimeType: parsed.mimeType, source: 'ai-generated' });
            characterSheetCount += 1;
            return;
          }
          try {
            const res = await generateOneImage(sheetPrompt, target, {
              aspectRatio: '1:1',
              seed: ch.seed,
              fetchImpl,
              timeoutMs,
              signal
            });
            if (useCache) setCachedImage(sheetCacheKey, res.dataUri);
            characterRefs[ch.id] = res.dataUri;
            refObjectsByCharId.set(ch.id, { id: ch.id, ...res, source: 'ai-generated' });
            generatedCharacterRefFiles.push({ charId: ch.id, bytes: res.bytes, mimeType: res.mimeType });
            characterSheetCount += 1;
          } catch (err) {
            lastError = err;
          }
        });
      }

      // Stage B: Generate reference-locked & seed-locked scene keyframes + turning-point reverse-angle beat keyframes
      const charMap = new Map(characters.map((c) => [c.id, c]));
      const stageBJobs = [];
      for (const sc of scenesNeedingAi) {
        stageBJobs.push({ key: sc.id, scene: sc, focusBeat: null });
      }
      // Add turning-point reverse-angle / close-up beat keyframes for scenes with >=3 beats (capped at 10 total keyframes)
      const maxTotalKeyframes = 10;
      for (const sc of scenesNeedingAi) {
        if (stageBJobs.length >= maxTotalKeyframes) break;
        const beats = Array.isArray(sc.beats) ? sc.beats : [];
        if (beats.length < 3) continue;
        const turnBeat = beats.slice(2).find((b) =>
          !imagesByKey[b.id]
          && b.speaker !== 'narrator'
          && (['angry', 'shocked', 'determined', 'relieved'].includes(b.emotion) || ['close-up', 'extreme-close-up', 'low-angle', 'over-shoulder'].includes(b.shot))
        ) || (!imagesByKey[beats[2].id] ? beats[2] : null);
        if (turnBeat) {
          stageBJobs.push({ key: turnBeat.id, scene: sc, focusBeat: turnBeat });
        }
      }

      await runWithConcurrency(stageBJobs, 2, async ({ key, scene: sc, focusBeat }) => {
        if (signal?.aborted) return;
        const presentRefs = [];
        let leadChar = null;
        const refBeats = focusBeat ? [focusBeat, ...(sc.beats || [])] : (sc.beats || []);
        for (const b of refBeats) {
          for (const cid of [b.speaker, b.target]) {
            if (!cid || cid === 'narrator') continue;
            if (!leadChar && charMap.has(cid)) leadChar = charMap.get(cid);
            if (refObjectsByCharId.has(cid) && !presentRefs.some((r) => r.id === cid)) {
              presentRefs.push(refObjectsByCharId.get(cid));
            }
          }
          if (presentRefs.length >= 2) break;
        }
        const isRegen = regenSet.has(String(sc.index)) || regenSet.has(String(sc.id));
        const baseSeed = Number.isInteger(leadChar?.seed) ? leadChar.seed : 100007;
        const beatSalt = focusBeat ? 19 : 0;
        const sceneSeed = baseSeed + (sc.index || 1) * 37 + beatSalt + (isRegen ? ((Date.now() % 8999) + 101) : 0);
        const prompt = buildSceneImagePrompt(sc, spec, { focusBeat });
        const refSig = presentRefs.map((r) => r.id).join(',');
        const cacheKey = `${target.url}|${target.model}|${spec.aspectRatio}|${refSig}|${sceneSeed}|${prompt}`;
        const cached = useCache && !isRegen ? getCachedImage(cacheKey) : null;
        if (cached) {
          imagesByKey[key] = cached;
          aiCount += 1;
          if (presentRefs.length > 0) referenceConditionedCount += 1;
          return;
        }
        try {
          const res = await generateOneImage(prompt, target, {
            aspectRatio: spec.aspectRatio,
            seed: sceneSeed,
            referenceImages: presentRefs,
            fetchImpl,
            timeoutMs,
            signal
          });
          if (useCache) setCachedImage(cacheKey, res.dataUri);
          imagesByKey[key] = res.dataUri;
          aiCount += 1;
          if (res.referenceConditioned) referenceConditionedCount += 1;
        } catch (err) {
          lastError = err;
        }
      });

      if (aiCount === 0 && lastError) {
        fallbackFrom = target.provider;
        fallbackReason = lastError instanceof Error ? lastError.message : String(lastError);
      }
    }
  }

  const engine = aiCount > 0
    ? (workspaceCount > 0 ? 'ai-images+workspace-images' : 'ai-images')
    : (workspaceCount > 0 ? 'workspace-images' : 'illustrated');

  return {
    engine,
    visualStyle: spec?.visualStyle || DEFAULT_DRAMA_VISUAL_STYLE,
    imagesByKey,
    characterRefs,
    generatedCharacterRefFiles,
    generatedCount: aiCount,
    workspaceImageCount: workspaceCount,
    characterSheetCount,
    workspaceRefCount,
    referenceConditionedCount,
    seedLocked: aiCount > 0 || characterSheetCount > 0,
    totalScenes: scenes.length,
    ...(fallbackFrom ? { fallbackFrom } : {}),
    ...(fallbackReason ? { fallbackReason } : {})
  };
}
