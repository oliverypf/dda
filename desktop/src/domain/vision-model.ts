const KNOWN_TEXT_ONLY_MODEL_RE = /(?:^|[/:_-])(?:deepseek-(?:chat|reasoner|r1|v3|v4)(?:$|[-.])|o[13]-mini|qwen[0-9.]*-coder(?!.*vl)|codestral|embedding|rerank|whisper|tts)/iu;
const KNOWN_VISION_MODEL_RE = /(?:gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|chatgpt-4o|\bo[134](?:[-.]|$)|gemini|claude-(?:3|4|sonnet|opus|haiku)|qwen[0-9.]*-?(?:vl|omni)|qvq|pixtral|llava|glm-[0-9.]+v|kimi.*vl|doubao.*vision|step-1v|minicpm-v|internvl|mimo.*(?:vl|omni)|grok-2-vision|grok-4|llama-4|vision|multimodal|\bvl\b|\bvlm\b)/iu;

export const supportsVisionModelId = (
  modelId: string | undefined,
  provider?: string,
  protocol?: string
): boolean => {
  const normalizedProvider = String(provider ?? '').trim().toLowerCase();
  const normalizedProtocol = String(protocol ?? '').trim().toLowerCase();
  if (normalizedProvider === 'deepseek' || normalizedProtocol === 'deepseek-harness') {
    return false;
  }
  const raw = String(modelId ?? '').trim();
  const sep = raw.indexOf('::');
  const trimmed = sep > 0 && sep + 2 < raw.length ? raw.slice(sep + 2) : raw;
  if (!trimmed || KNOWN_TEXT_ONLY_MODEL_RE.test(trimmed)) {
    return false;
  }
  return KNOWN_VISION_MODEL_RE.test(trimmed);
};

export const visionModelHintText = (input: {
  mainModel?: string;
  visionModel?: string;
  provider?: string;
  protocol?: string;
  activeProviderId?: string;
  visionDisplayLabel?: string;
}): string => {
  const main = String(input.mainModel ?? '').trim();
  const vision = String(input.visionModel ?? '').trim();
  const mainSep = main.indexOf('::');
  const bareMain = mainSep > 0 && mainSep + 2 < main.length ? main.slice(mainSep + 2) : main;
  const mainSupports = supportsVisionModelId(main, input.provider, input.protocol);
  if (!vision) {
    if (main && !mainSupports) {
      return `当前默认主模型（${bareMain}）不支持视觉。可在此设置全局默认视觉模型：收到图片或视觉审查任务时将自动跨供应商/模型切换，完成后切回主模型。`;
    }
    return '全局生效，不与单个供应商绑定。留空则始终使用主模型；当主模型不支持视觉时，配置视觉模型可自动跨供应商/模型切换处理视觉任务并切回主模型。';
  }
  const visionSep = vision.indexOf('::');
  const visionProviderId = visionSep > 0 && visionSep + 2 < vision.length ? vision.slice(0, visionSep) : '';
  const bareVision = visionSep > 0 && visionSep + 2 < vision.length ? vision.slice(visionSep + 2) : vision;
  const displayLabel = input.visionDisplayLabel?.trim() || vision;
  const sameProvider = !visionProviderId || !input.activeProviderId || visionProviderId === input.activeProviderId;
  if (bareMain && sameProvider && bareVision.toLowerCase() === bareMain.toLowerCase()) {
    return '当前视觉模型与主模型一致，视觉任务将直接使用主模型。';
  }
  if (main && mainSupports) {
    return `当前默认主模型（${bareMain}）已支持视觉，默认优先使用主模型；若遇不支持图片的模型或请求被拒，将自动切换至 ${displayLabel} 并在完成后切回主模型。`;
  }
  return `全局生效，不与单个供应商绑定。主模型不支持视觉时将自动切换至 ${displayLabel} 执行视觉任务，完成后自动切回主模型。`;
};

export const formatVisionSwitchEventText = (payload: Record<string, unknown>): { title: string; body: string } => {
  const fromModel = typeof payload.fromModel === 'string' && payload.fromModel.trim() ? payload.fromModel.trim() : '主模型';
  const toModel = typeof payload.toModel === 'string' && payload.toModel.trim() ? payload.toModel.trim() : '视觉模型';
  const imageCount = typeof payload.imageCount === 'number' && Number.isInteger(payload.imageCount) && payload.imageCount > 0
    ? `（${payload.imageCount} 张图片）`
    : '';
  const reasonLabel = payload.reason === 'presentation-visual-review'
    ? '执行演示文稿视觉审查'
    : payload.reason === 'tool-visual-observation'
      ? '查看工具渲染截图'
      : '处理视觉输入';
  return {
    title: '切换视觉模型',
    body: `主模型 ${fromModel} 不支持视觉，已切换至 ${toModel} ${reasonLabel}${imageCount}`
  };
};

export const formatVisionRestoreEventText = (payload: Record<string, unknown>): { title: string; body: string; isError: boolean } => {
  const fromModel = typeof payload.fromModel === 'string' && payload.fromModel.trim() ? payload.fromModel.trim() : '视觉模型';
  const toModel = typeof payload.toModel === 'string' && payload.toModel.trim() ? payload.toModel.trim() : '主模型';
  const ok = payload.ok !== false;
  const errDetail = typeof payload.error === 'string' && payload.error.trim() ? `（${payload.error.trim()}）` : '';
  return {
    title: '切回主模型',
    body: ok
      ? `视觉任务完成，已从 ${fromModel} 切换回主模型 ${toModel}`
      : `视觉任务异常${errDetail}，已从 ${fromModel} 切换回主模型 ${toModel}`,
    isError: !ok
  };
};
