import { normalizeContextModelId, parseQualifiedModelRef } from './model-context-limits.mjs';
import { resolveModelReasoningEffort } from './model-config.mjs';

export const VISION_CAPABILITY_RE = /^(?:vision|multimodal|image|vlm)$/iu;
export const KNOWN_TEXT_ONLY_MODEL_RE = /(?:^|[/:_-])(?:deepseek-(?:chat|reasoner|r1|v3|v4)(?:$|[-.])|o[13]-mini|qwen[0-9.]*-coder(?!.*vl)|codestral|embedding|rerank|whisper|tts)/iu;
export const KNOWN_VISION_MODEL_RE = /(?:gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|chatgpt-4o|\bo[134](?:[-.]|$)|gemini|claude-(?:3|4|sonnet|opus|haiku)|qwen[0-9.]*-?(?:vl|omni)|qvq|pixtral|llava|glm-[0-9.]+v|kimi.*vl|doubao.*vision|step-1v|minicpm-v|internvl|mimo.*(?:vl|omni)|grok-2-vision|grok-4|llama-4|vision|multimodal|\bvl\b|\bvlm\b)/iu;

const VISION_UNSUPPORTED_ERROR_RE = /(?:image_url|input_image|multimodal|vision|image\s+inputs?|images?\s+(?:are|is)\s+not\s+supported|does\s+not\s+support\s+(?:image|images|vision|multimodal)|unsupported\s+(?:content|message|part)\s+type.*image|cannot\s+(?:process|read|accept)\s+image|only\s+supports?\s+text|unknown\s+variant\s+`?image_url`?|不支持多模态|不支持视觉|不支持图片|不支持图像|非多模态|仅支持(?:纯)?文本|不接受(?:图片|图像)|无法(?:处理|识别|读取)(?:图片|图像)|模型不支持.*(?:多模态|视觉|图片|图像)|\bMODEL_REQUEST_REJECTED:406\b|\bHTTP\s*406\b)/iu;

const runtimeUnsupportedVisionModels = new Set();

const visionCacheKey = (providerOrEntry) => {
  if (!providerOrEntry || typeof providerOrEntry !== 'object') return '';
  const model = normalizeContextModelId(providerOrEntry.model ?? providerOrEntry.modelId ?? '');
  if (!model) return '';
  const provider = String(providerOrEntry.provider ?? '').trim().toLowerCase();
  const route = String(providerOrEntry.endpoint ?? providerOrEntry.baseURL ?? '').trim().toLowerCase();
  return `${provider}::${route}::${model}`;
};

export function markModelVisionUnsupported(providerOrEntry) {
  const key = visionCacheKey(providerOrEntry);
  if (key) runtimeUnsupportedVisionModels.add(key);
}

export function isModelMarkedVisionUnsupported(providerOrEntry) {
  const key = visionCacheKey(providerOrEntry);
  return Boolean(key && runtimeUnsupportedVisionModels.has(key));
}

const SKETCH_OR_DIAGRAM_PROMPT_RE = /(?:草图|手绘|白板|线框|示意图|画图|架构图|拓扑图|流程图|时序图|\bpptx?\b|幻灯片|胶片|元素|图形|\bsketch\b|\bwhiteboard\b|\bwireframe\b|\bdiagram\b|\bflowchart\b|\btopology\b|\bslides?\b|\bpowerpoint\b)/iu;

const SKETCH_VISION_ANALYSIS_ADDENDUM = [
  '',
  'SKETCH-TO-NATIVE-PPT SPATIAL BLUEPRINT (required because this request involves a sketch/diagram/PPT):',
  '- Recommend the best native editable PPT layout (NEVER recommend rasterized <svg> when native PPT elements are needed):',
  '  * `freeform` (preferred for custom 2D sketches: hub-and-spoke, central core + satellites, cycle/ring, nested dashed zones, mixed cylinders/clouds/diamonds/chevrons/ellipses/block arrows/braces/annotations).',
  '  * `architecture`, `topology`, `flowchart`, or `sequence` ONLY when the sketch strictly matches those structured grids.',
  '- Map the image onto a normalized `1000 × 560` canvas (origin top-left) and list:',
  '  1. Every outer container/boundary/zone (`shape: "container"`, `borderStyle: "dashed"|"solid"`, `[x, y, w, h]`, exact title, enclosed child IDs).',
  '  2. Every shape/node (`id`, closest native `shape` primitive: `roundRect|rect|pill|ellipse|diamond|cylinder|cloud|hexagon|octagon|pentagon|parallelogram|trapezoid|triangle|chevron|homePlate|rightArrow|leftArrow|upArrow|downArrow|leftRightArrow|upDownArrow|circularArrow|document|cube|funnel|donut|callout|leftBrace|rightBrace|text`, `[x, y, w, h]`, verbatim `label`/`detail`/`bullets`, approximate fill/stroke hex colors or tone).',
  '  3. Every connector/arrow (`from -> to`, `fromPort`, `toPort` in `top|bottom|left|right`, `routing: "orthogonal"|"straight"`, direction `one-way|bidirectional|none`, `style: "solid"|"dashed"`, verbatim arrow label).'
].join('\n');

const VISION_ANALYSIS_SYSTEM_PROMPT = [
  'You are a high-precision visual inspection specialist assisting a primary coding/reasoning model that cannot directly view images.',
  'Inspect every attached image thoroughly in the context of the user request and reply in the same language as the user request.',
  'Extract and organize ALL relevant concrete visual facts verbatim:',
  '1. Product / app / page title, version, navigation items, active tab/section, and overall layout structure.',
  '2. Every visible heading, label, field name, dropdown/select value, button text, badge, hint, error message, code snippet, stack trace, file path, or numeric value.',
  '3. Spatial hierarchy, relationships, diagrams, arrows, states, or visual defects when relevant.',
  'CRITICAL: Report ONLY what is directly visible in the images. Do not invent unseen code, workspace files, or speculative fixes. Keep the output concise, structured, and immediately actionable for the primary model.'
].join('\n');

const TOOL_VISUAL_ANALYSIS_SYSTEM_PROMPT = [
  'You are a high-precision visual reviewer inspecting rendered screenshots produced by a tool call for a primary model that cannot directly view images.',
  'Inspect every attached screenshot carefully against the captions and task goal, noting layout, text legibility, clipping/overflow, alignment, diagram/connector accuracy, contrast, and concrete actionable findings.',
  'Report ONLY what is directly visible in the screenshots in a concise, structured format.'
].join('\n');

export const parseVisionEnvOverride = (env = process.env) => {
  const raw = String(env?.DDA_VISION_REVIEW ?? '').trim().toLowerCase();
  if (['off', '0', 'false', 'disabled'].includes(raw)) return 'off';
  if (['force', '1', 'true', 'on', 'enabled'].includes(raw)) return 'force';
  return 'auto';
};

export function supportsVisionModel(providerOrEntry, { env = process.env, modelConfig } = {}) {
  const mode = parseVisionEnvOverride(env);
  if (mode === 'off') return false;
  if (!providerOrEntry || typeof providerOrEntry !== 'object') return false;
  if (isModelMarkedVisionUnsupported(providerOrEntry)) return false;
  if (providerOrEntry.supportsImages === true) return true;
  const provider = String(providerOrEntry.provider ?? '').trim().toLowerCase();
  const protocol = String(providerOrEntry.protocol ?? '').trim().toLowerCase();
  const model = String(providerOrEntry.model ?? providerOrEntry.modelId ?? '').trim();
  if (provider === 'deepseek' || protocol === 'deepseek-harness') return false;
  const capabilities = Array.isArray(providerOrEntry.capabilities) ? providerOrEntry.capabilities : [];
  if (capabilities.some((cap) => VISION_CAPABILITY_RE.test(String(cap ?? '').trim()))) return true;
  if (modelConfig && typeof modelConfig.visionModel === 'string' && modelConfig.visionModel.trim() && model) {
    const configuredRef = parseQualifiedModelRef(modelConfig.visionModel);
    if (normalizeContextModelId(configuredRef.modelId) === normalizeContextModelId(model)) {
      if (!configuredRef.providerId) return true;
      const entryRef = parseQualifiedModelRef(providerOrEntry.modelId ?? '');
      if (entryRef.providerId) {
        if (entryRef.providerId === configuredRef.providerId) return true;
      } else if (Array.isArray(modelConfig.providers)) {
        const targetProvider = modelConfig.providers.find((entry) => entry && entry.id === configuredRef.providerId);
        if (targetProvider) {
          const targetKind = String(targetProvider.provider ?? '').trim().toLowerCase();
          const targetRoute = String(targetProvider.endpoint ?? targetProvider.baseURL ?? '').trim().replace(/\/+$/u, '').toLowerCase();
          const candidateRoute = String(providerOrEntry.endpoint ?? providerOrEntry.baseURL ?? '').trim().replace(/\/+$/u, '').toLowerCase();
          if (targetKind === provider && (!targetRoute || !candidateRoute || targetRoute === candidateRoute)) {
            return true;
          }
        }
      }
    }
  }
  if (mode === 'force') return Boolean(model || provider);
  if (!model || KNOWN_TEXT_ONLY_MODEL_RE.test(model)) return false;
  return KNOWN_VISION_MODEL_RE.test(model);
}

export function describeVisionError(error, { maxChars = 240 } = {}) {
  if (!error) return 'unknown vision error';
  const parts = [];
  const rawMessage = typeof error?.message === 'string' ? error.message.trim() : String(error).trim();
  if (rawMessage) parts.push(rawMessage);
  const cause = typeof error?.transportCause === 'string' ? error.transportCause.trim() : '';
  if (cause && !rawMessage.includes(cause)) parts.push(cause);
  if (Number.isInteger(Number(error?.httpStatus)) && Number(error.httpStatus) > 0) {
    const codeStr = String(error.httpStatus);
    if (!parts.some((p) => p.includes(codeStr))) parts.push(`HTTP ${codeStr}`);
  }
  const combined = parts.join(' · ') || 'vision error';
  return combined.length > maxChars ? `${combined.slice(0, Math.max(24, maxChars - 1))}…` : combined;
}

export function isVisionUnsupportedError(error) {
  if (!error) return false;
  if (Number(error?.httpStatus) === 406) return true;
  const parts = [
    error?.message,
    error?.transportCause,
    error?.failure?.message,
    error?.failure?.code,
    error?.cause?.message
  ].filter((part) => typeof part === 'string' && part.trim());
  if (parts.length === 0) return false;
  const combined = parts.join(' ');
  return VISION_UNSUPPORTED_ERROR_RE.test(combined);
}

const resolveBoundModelId = (binding) => {
  if (typeof binding === 'string' && binding.trim()) return binding.trim();
  if (binding && typeof binding === 'object' && typeof binding.modelId === 'string' && binding.modelId.trim()) {
    return binding.modelId.trim();
  }
  return '';
};

const isDeepSeekHarnessRoute = (entry) => {
  const provider = String(entry?.provider ?? '').trim().toLowerCase();
  const protocol = String(entry?.protocol ?? '').trim().toLowerCase();
  return provider === 'deepseek' || protocol === 'deepseek-harness';
};

const isSameModelRoute = (entry, activeProvider, modelConfig) => {
  if (!entry || !activeProvider) return false;
  const entryModel = normalizeContextModelId(entry.model ?? entry.modelId ?? '');
  const activeModel = normalizeContextModelId(activeProvider.model ?? modelConfig?.model ?? '');
  if (!entryModel || !activeModel || entryModel !== activeModel) return false;
  const entryProvider = String(entry.provider ?? modelConfig?.provider ?? '').trim().toLowerCase();
  const activeProviderName = String(activeProvider.provider ?? modelConfig?.provider ?? '').trim().toLowerCase();
  if (entryProvider && activeProviderName && entryProvider !== activeProviderName) return false;
  const entryUrl = String(entry.endpoint ?? entry.baseURL ?? '').trim();
  const activeUrl = String(activeProvider.endpoint ?? activeProvider.baseURL ?? modelConfig?.endpoint ?? modelConfig?.baseURL ?? '').trim();
  if (entryUrl && activeUrl && entryUrl !== activeUrl) return false;
  return true;
};

const defaultProtocolForVisionProvider = (provider) => {
  if (provider === 'deepseek') return 'deepseek-harness';
  if (provider === 'anthropic') return 'anthropic-messages';
  if (provider === 'openai-chat' || provider === 'compatible') return 'chat-completions';
  return 'responses';
};

const defaultApiKeyEnvForVisionProvider = (entry) => {
  if (entry?.apiKeyEnv) return entry.apiKeyEnv;
  if (entry?.provider === 'deepseek') return 'DEEPSEEK_API_KEY';
  if (entry?.provider === 'anthropic') return 'ANTHROPIC_API_KEY';
  if (entry?.provider === 'openai' || entry?.provider === 'openai-responses') return 'OPENAI_API_KEY';
  return undefined;
};

const entryFromProviderRecord = (providerEntry, rawModelId, entryModelId, modelConfig) => {
  if (!providerEntry || isDeepSeekHarnessRoute(providerEntry)) return undefined;
  const effortMatch = resolveModelReasoningEffort({
    modelId: entryModelId,
    efforts: modelConfig?.modelReasoningEfforts
  });
  const apiKeyEnv = defaultApiKeyEnvForVisionProvider(providerEntry);
  return {
    modelId: entryModelId,
    provider: providerEntry.provider,
    protocol: providerEntry.protocol ?? defaultProtocolForVisionProvider(providerEntry.provider),
    model: rawModelId,
    ...(providerEntry.baseURL ? { baseURL: providerEntry.baseURL } : {}),
    ...(providerEntry.endpoint ? { endpoint: providerEntry.endpoint } : {}),
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(providerEntry.headers ? { headers: providerEntry.headers } : {}),
    ...(providerEntry.sessionHeader ? { sessionHeader: providerEntry.sessionHeader } : {}),
    ...(effortMatch.source === 'configured' ? { reasoningEffort: effortMatch.effort } : {}),
    capabilities: ['vision'],
    state: 'ACTIVE'
  };
};

const routeMatchesNormalized = (a, b) => {
  const urlA = String(a?.endpoint ?? a?.baseURL ?? '').trim().replace(/\/+$/u, '').toLowerCase();
  const urlB = String(b?.endpoint ?? b?.baseURL ?? '').trim().replace(/\/+$/u, '').toLowerCase();
  const provA = String(a?.provider ?? '').trim().toLowerCase();
  const provB = String(b?.provider ?? '').trim().toLowerCase();
  if (provA && provB && provA !== provB) return false;
  if (urlA && urlB && urlA !== urlB) return false;
  return Boolean(provA && provB);
};

const matchVendorFamilyProvider = (bareModelId, enabledProviders, modelConfig) => {
  const normalized = normalizeContextModelId(bareModelId);
  if (!normalized || !Array.isArray(enabledProviders) || enabledProviders.length === 0) return undefined;
  const isAnthropicModel = /^claude-/iu.test(normalized);
  const isGeminiModel = /^gemini/iu.test(normalized);
  const isOpenAiModel = /^(?:gpt-|chatgpt-4o|o[134](?:[-.]|$))/iu.test(normalized);
  const isMatch = (entry) => {
    const id = String(entry?.id ?? '').trim().toLowerCase();
    const prov = String(entry?.provider ?? '').trim().toLowerCase();
    const route = String(entry?.endpoint ?? entry?.baseURL ?? '').trim().toLowerCase();
    if (isAnthropicModel) return prov === 'anthropic';
    if (isGeminiModel) return id.includes('gemini') || route.includes('generativelanguage.googleapis.com');
    if (isOpenAiModel) return id === 'openai' || route.includes('api.openai.com');
    return false;
  };
  if (!isAnthropicModel && !isGeminiModel && !isOpenAiModel) return undefined;
  if (modelConfig && !isDeepSeekHarnessRoute(modelConfig) && isMatch({
    id: modelConfig.activeProviderId,
    provider: modelConfig.provider,
    endpoint: modelConfig.endpoint,
    baseURL: modelConfig.baseURL
  })) {
    return undefined;
  }
  return enabledProviders.find((entry) => isMatch(entry));
};

const buildVisionEntryFromModelId = (visionModelId, modelConfig, models) => {
  const id = typeof visionModelId === 'string' ? visionModelId.trim() : '';
  if (!id) return undefined;
  const ref = parseQualifiedModelRef(id);
  const providers = Array.isArray(modelConfig?.providers) ? modelConfig.providers : [];
  const enabledNonDeepSeekProviders = providers.filter(
    (entry) => entry && entry.enabled !== false && !isDeepSeekHarnessRoute(entry)
  );

  // Qualified reference (`providerId::modelId`) must never leak to a different provider.
  if (ref.providerId) {
    const matchedQualified = models.find(
      (m) => !isDeepSeekHarnessRoute(m) && (m.modelId === id || m.id === id)
    );
    if (matchedQualified) {
      return {
        ...matchedQualified,
        capabilities: [...new Set([...(Array.isArray(matchedQualified.capabilities) ? matchedQualified.capabilities : []), 'vision'])]
      };
    }
    const providerEntry = enabledNonDeepSeekProviders.find((entry) => entry.id === ref.providerId);
    if (providerEntry) {
      return entryFromProviderRecord(providerEntry, ref.modelId, id, modelConfig);
    }
    return undefined;
  }

  // Bare model ID: check synthesized/explicit catalog entries first (preferring active route if tied).
  const candidateMatches = models.filter(
    (m) => !isDeepSeekHarnessRoute(m) && (m.modelId === id || m.id === id || m.model === id)
  );
  if (candidateMatches.length > 0) {
    const matched = candidateMatches.find((m) => modelConfig && !isDeepSeekHarnessRoute(modelConfig) && routeMatchesNormalized(m, modelConfig))
      ?? candidateMatches[0];
    return {
      ...matched,
      capabilities: [...new Set([...(Array.isArray(matched.capabilities) ? matched.capabilities : []), 'vision'])]
    };
  }

  if (enabledNonDeepSeekProviders.length > 0) {
    const exactDefaultMatch = enabledNonDeepSeekProviders.find((entry) => entry.model === id);
    if (exactDefaultMatch) {
      return entryFromProviderRecord(exactDefaultMatch, id, `${exactDefaultMatch.id}::${id}`, modelConfig);
    }
    const vendorMatch = matchVendorFamilyProvider(id, enabledNonDeepSeekProviders, modelConfig);
    if (vendorMatch) {
      return entryFromProviderRecord(vendorMatch, id, `${vendorMatch.id}::${id}`, modelConfig);
    }
    if (isDeepSeekHarnessRoute(modelConfig)) {
      const fallbackProvider = enabledNonDeepSeekProviders[0];
      return entryFromProviderRecord(fallbackProvider, id, `${fallbackProvider.id}::${id}`, modelConfig);
    }
  }

  if (!modelConfig || typeof modelConfig !== 'object' || isDeepSeekHarnessRoute(modelConfig)) return undefined;
  const effortMatch = resolveModelReasoningEffort({
    modelId: id,
    efforts: modelConfig.modelReasoningEfforts
  });
  return {
    modelId: id,
    provider: modelConfig.provider,
    protocol: modelConfig.protocol,
    model: ref.modelId || id,
    ...(modelConfig.baseURL ? { baseURL: modelConfig.baseURL } : {}),
    ...(modelConfig.endpoint ? { endpoint: modelConfig.endpoint } : {}),
    ...(modelConfig.apiKeyEnv ? { apiKeyEnv: modelConfig.apiKeyEnv } : {}),
    ...(modelConfig.headers ? { headers: modelConfig.headers } : {}),
    ...(modelConfig.sessionHeader ? { sessionHeader: modelConfig.sessionHeader } : {}),
    ...(effortMatch.source === 'configured' ? { reasoningEffort: effortMatch.effort } : {}),
    capabilities: ['vision'],
    state: 'ACTIVE'
  };
};

/**
 * Select the vision model for a visual task following the priority rule:
 *   1. If the active (main) model already supports vision (and `ignoreActive` is false),
 *      keep using the active model without switching.
 *   2. Otherwise switch to the explicitly configured `modelConfig.visionModel`.
 *   3. Otherwise fall back to `roleBindings.vision` / `roleBindings.visualReviewer`.
 *   4. Otherwise fall back to any vision-capable entry in `modelConfig.models`.
 */
export function selectVisionModelEntry(modelConfig, activeProvider, { env = process.env, ignoreActive = false } = {}) {
  if (parseVisionEnvOverride(env) === 'off') {
    return { available: false, reason: 'DDA_VISION_REVIEW is disabled.' };
  }
  const models = (Array.isArray(modelConfig?.models) ? modelConfig.models : [])
    .filter((entry) => entry && typeof entry === 'object' && !['DISABLED', 'QUARANTINED'].includes(entry.state));
  const bindings = modelConfig?.roleBindings && typeof modelConfig.roleBindings === 'object'
    ? modelConfig.roleBindings
    : {};
  const byId = (id) => (id ? models.find((m) => m.modelId === id || m.id === id || m.model === id) : undefined);

  if (!ignoreActive && activeProvider && typeof activeProvider.stream === 'function') {
    const activeCatalogEntry = byId(activeProvider.model);
    const activeEndpoint = activeProvider.endpoint ?? modelConfig?.endpoint;
    const activeBaseURL = activeProvider.baseURL ?? modelConfig?.baseURL;
    const activeCandidate = {
      provider: activeProvider.provider ?? modelConfig?.provider,
      protocol: activeProvider.protocol ?? modelConfig?.protocol,
      model: activeProvider.model ?? modelConfig?.model,
      ...(activeEndpoint ? { endpoint: activeEndpoint } : {}),
      ...(activeBaseURL ? { baseURL: activeBaseURL } : {}),
      supportsImages: activeProvider.supportsImages,
      ...(activeCatalogEntry?.capabilities ? { capabilities: activeCatalogEntry.capabilities } : {})
    };
    if (supportsVisionModel(activeCandidate, { env, modelConfig })) {
      return {
        available: true,
        source: 'active-provider',
        useActive: true,
        model: activeCandidate.model || 'active-model'
      };
    }
  }

  let rejectedConfiguredVision = '';
  const configuredVisionId = typeof modelConfig?.visionModel === 'string' ? modelConfig.visionModel.trim() : '';
  if (configuredVisionId) {
    const entry = buildVisionEntryFromModelId(configuredVisionId, modelConfig, models);
    if (entry) {
      if (isModelMarkedVisionUnsupported(entry)) {
        rejectedConfiguredVision = entry.model || configuredVisionId;
      } else {
        if (!ignoreActive && isSameModelRoute(entry, activeProvider, modelConfig)) {
          return {
            available: true,
            source: 'active-provider',
            useActive: true,
            model: entry.model
          };
        }
        if (!isSameModelRoute(entry, activeProvider, modelConfig)) {
          return { available: true, source: 'vision-model', entry, model: entry.model };
        }
      }
    }
  }

  const explicitVisionId = resolveBoundModelId(bindings.vision) || resolveBoundModelId(bindings.visualReviewer);
  if (explicitVisionId) {
    const bound = buildVisionEntryFromModelId(explicitVisionId, modelConfig, models);
    if (bound && !isModelMarkedVisionUnsupported(bound) && !isSameModelRoute(bound, activeProvider, modelConfig)) {
      return { available: true, source: 'role-binding', entry: bound, model: bound.model };
    }
  }

  const catalogVision = models.find((entry) => supportsVisionModel(entry, { env }) && !isSameModelRoute(entry, activeProvider, modelConfig));
  if (catalogVision) {
    return { available: true, source: 'model-catalog', entry: catalogVision, model: catalogVision.model };
  }

  const activeName = activeProvider?.model || modelConfig?.model || 'current model';
  if (rejectedConfiguredVision) {
    return {
      available: false,
      visionUnsupported: true,
      reason: `Configured vision model "${rejectedConfiguredVision}" rejected image inputs (HTTP 406 / multimodal unsupported) and no alternative vision-capable model is available.`
    };
  }
  return {
    available: false,
    reason: `Active model "${activeName}" is text-only and no vision-capable model is configured; configure visionModel or roleBindings.vision to enable automatic vision switching.`
  };
}

export function messagesHaveImageBlocks(messages) {
  if (!Array.isArray(messages)) return false;
  return messages.some((msg) => Array.isArray(msg?.content)
    && msg.content.some((block) => block?.type === 'input-image' && typeof block.dataUrl === 'string' && block.dataUrl.startsWith('data:image/')));
}

export function extractImageBlocksFromMessages(messages) {
  if (!Array.isArray(messages)) return [];
  const collected = [];
  for (const msg of messages) {
    if (!Array.isArray(msg?.content)) continue;
    for (const block of msg.content) {
      if (block?.type === 'input-image' && typeof block.dataUrl === 'string' && block.dataUrl.startsWith('data:image/')) {
        collected.push(block);
      }
    }
  }
  return collected;
}

/**
 * Strip raw `input-image` blocks from messages so a text-only primary model
 * never receives unsupported `image_url`/`input_image` content, and attach the
 * vision model's textual observation to the last user message that held images.
 */
export function replaceImageBlocksWithObservation(messages, observationText) {
  if (!Array.isArray(messages)) return 0;
  let lastImageMsgIndex = -1;
  let removedCount = 0;
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!Array.isArray(msg?.content)) continue;
    const hasImg = msg.content.some((block) => block?.type === 'input-image');
    if (hasImg) lastImageMsgIndex = i;
  }
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!Array.isArray(msg?.content)) continue;
    const nonImages = msg.content.filter((block) => block?.type !== 'input-image');
    const removed = msg.content.length - nonImages.length;
    if (removed === 0) continue;
    removedCount += removed;
    const nextContent = [...nonImages];
    if (i === lastImageMsgIndex && typeof observationText === 'string' && observationText.trim()) {
      nextContent.push({ type: 'text', text: observationText.trim() });
    } else if (nextContent.length === 0) {
      nextContent.push({ type: 'text', text: '[Image attachment processed by vision model.]' });
    }
    messages[i] = { ...msg, content: nextContent };
  }
  return removedCount;
}

export function formatVisionObservationBlock({ visionModel, imageBlocks = [], analysisText = '', kind = 'user-images' } = {}) {
  const names = imageBlocks
    .map((block, index) => (typeof block?.name === 'string' && block.name.trim() ? block.name.trim() : `image-${index + 1}`))
    .join(', ');
  const header = kind === 'tool-visual-observation'
    ? `HOST_TOOL_VISUAL_OBSERVATION (visionModel=${visionModel || 'vision-model'}, imageCount=${imageBlocks.length}):\nThe primary model does not natively support image inputs, so the configured vision model inspected the rendered tool screenshot(s) and produced the following visual report:`
    : `HOST_VISION_MODEL_OBSERVATION (visionModel=${visionModel || 'vision-model'}, imageCount=${imageBlocks.length}${names ? `, files=${names}` : ''}):\nThe primary model does not natively support image inputs, so the configured vision model inspected the attached image(s) and extracted the following visual details. Use this verified visual observation directly to answer and execute the user request:`;
  return `${header}\n\n${String(analysisText ?? '').trim()}`;
}

/**
 * Execute a bounded, tools-free visual understanding request on `visionProvider`.
 */
export async function runVisionAnalysisTask({
  visionProvider,
  imageBlocks = [],
  prompt = '',
  captionLines = [],
  kind = 'user-images',
  signal,
  maxTokens = 2048
} = {}) {
  if (!visionProvider || typeof visionProvider.stream !== 'function') {
    throw new Error('VISION_MODEL_UNAVAILABLE');
  }
  if (!Array.isArray(imageBlocks) || imageBlocks.length === 0) {
    return { text: '', reasoningChars: 0, model: visionProvider.model, provider: visionProvider.provider };
  }
  const wantsSketchBlueprint = kind === 'sketch-blueprint'
    || (kind === 'user-images' && SKETCH_OR_DIAGRAM_PROMPT_RE.test(String(prompt ?? '')));
  const system = kind === 'tool-visual-observation'
    ? TOOL_VISUAL_ANALYSIS_SYSTEM_PROMPT
    : (wantsSketchBlueprint
      ? `${VISION_ANALYSIS_SYSTEM_PROMPT}\n${SKETCH_VISION_ANALYSIS_ADDENDUM}`
      : VISION_ANALYSIS_SYSTEM_PROMPT);
  const userTextParts = [];
  if (typeof prompt === 'string' && prompt.trim()) {
    userTextParts.push(`User request / goal:\n${prompt.trim().slice(0, 4000)}`);
  }
  if (Array.isArray(captionLines) && captionLines.length > 0) {
    userTextParts.push(`Image captions:\n${captionLines.map((line, idx) => `${idx + 1}. ${line}`).join('\n')}`);
  }
  const fileNames = imageBlocks
    .map((block, idx) => (typeof block?.name === 'string' && block.name.trim() ? block.name.trim() : `image-${idx + 1}`));
  userTextParts.push(`Attached images (${imageBlocks.length}): ${fileNames.join(', ')}.`);
  userTextParts.push('Analyze the attached image(s) accurately and return the structured visual details needed to complete the request.');

  const visionMessages = [
    {
      role: 'user',
      content: [
        { type: 'text', text: userTextParts.join('\n\n') },
        ...imageBlocks
      ]
    }
  ];

  let rawText = '';
  let reasoningChars = 0;
  let failure;
  try {
    for await (const chunk of visionProvider.stream({
      system,
      messages: visionMessages,
      signal,
      cacheRole: 'vision',
      transportBudget: { remaining: 3 },
      maxTokens
    })) {
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
        rawText += chunk.text;
      } else if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') {
        reasoningChars += chunk.text.length;
      } else if (chunk?.type === 'finish' && chunk.reason?.kind === 'error') {
        failure = chunk.reason.failure ?? { code: 'VISION_STREAM_ERROR', message: '' };
      }
    }
  } catch (error) {
    if (isVisionUnsupportedError(error)) {
      markModelVisionUnsupported(visionProvider);
      const cause = describeVisionError(error, { maxChars: 180 });
      const wrapped = new Error(
        `VISION_MODEL_UNSUPPORTED:${visionProvider.model || 'vision'} — 视觉模型「${visionProvider.model || 'vision'}」也不支持多模态/图片输入（${cause || 'HTTP 406'}），请在「设置 → 模型配置」中更换支持视觉的模型。`
      );
      wrapped.code = 'VISION_MODEL_UNSUPPORTED';
      wrapped.httpStatus = error?.httpStatus;
      wrapped.transportPhase = error?.transportPhase;
      wrapped.transportCause = error?.transportCause;
      wrapped.cause = error;
      throw wrapped;
    }
    throw error;
  }
  if (failure) {
    const detail = [failure.code, failure.message].filter(Boolean).join(': ');
    throw new Error(`VISION_MODEL_FAILED:${visionProvider.model || 'vision'}${detail ? `:${detail}` : ''}`);
  }
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error(`VISION_MODEL_EMPTY_RESPONSE:${visionProvider.model || 'vision'}`);
  }
  return {
    text: trimmed,
    reasoningChars,
    model: visionProvider.model,
    provider: visionProvider.provider
  };
}
