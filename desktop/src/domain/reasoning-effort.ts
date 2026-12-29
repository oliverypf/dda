export type ReasoningEffort = 'auto' | 'off' | 'low' | 'medium' | 'high' | 'max';

export interface ReasoningEffortOption {
  id: ReasoningEffort;
  label: string;
  shortLabel: string;
  description: string;
}

export const REASONING_EFFORT_OPTIONS: readonly ReasoningEffortOption[] = [
  { id: 'auto', label: '自动（默认）', shortLabel: '自动', description: '按任务复杂度自动调节思考强度' },
  { id: 'off', label: '关闭思考', shortLabel: '关闭', description: '不启用深度思考，响应最快' },
  { id: 'low', label: '低', shortLabel: '低', description: '轻量思考，兼顾速度与准确度' },
  { id: 'medium', label: '中', shortLabel: '中', description: '均衡思考，适合常规开发与分析' },
  { id: 'high', label: '高', shortLabel: '高', description: '深度思考，适合复杂架构与排错' },
  { id: 'max', label: '极高', shortLabel: '极高', description: '最大思考预算，适合最难推理任务' }
];

export const TASK_COMPOSER_REASONING_STORAGE_KEY = 'hmcodex.taskComposerReasoning';

const VALID_EFFORTS = new Set<ReasoningEffort>(['auto', 'off', 'low', 'medium', 'high', 'max']);

export const normalizeReasoningEffort = (value: unknown): ReasoningEffort | undefined => {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === 'none') return 'off';
  return VALID_EFFORTS.has(normalized as ReasoningEffort) ? (normalized as ReasoningEffort) : undefined;
};

export const normalizeReasoningModelId = (modelId: string | undefined): string => {
  const text = String(modelId ?? '').trim().toLowerCase();
  if (!text) return '';
  const sep = text.indexOf('::');
  const bare = sep > 0 && sep + 2 < text.length ? text.slice(sep + 2) : text;
  const slash = bare.lastIndexOf('/');
  return slash >= 0 ? bare.slice(slash + 1) : bare;
};

export const resolveModelReasoningEffort = (input: {
  modelId?: string;
  efforts?: Record<string, ReasoningEffort | string>;
  defaultEffort?: ReasoningEffort | string;
  defaultModelId?: string;
}): { effort: ReasoningEffort; source: 'configured' | 'default' } => {
  const efforts = input.efforts;
  const modelId = input.modelId?.trim() ?? '';
  if (efforts && typeof efforts === 'object' && !Array.isArray(efforts) && modelId) {
    const direct = normalizeReasoningEffort(efforts[modelId]);
    if (direct) return { effort: direct, source: 'configured' };
    const wanted = normalizeReasoningModelId(modelId);
    if (wanted) {
      for (const [key, value] of Object.entries(efforts)) {
        if (normalizeReasoningModelId(key) !== wanted) continue;
        const parsed = normalizeReasoningEffort(value);
        if (parsed) return { effort: parsed, source: 'configured' };
      }
    }
  }
  const hasPerModelEntries = Boolean(efforts && Object.keys(efforts).length > 0);
  const matchesDefaultModel = !modelId
    || !input.defaultModelId?.trim()
    || normalizeReasoningModelId(modelId) === normalizeReasoningModelId(input.defaultModelId);
  const fallback = (!hasPerModelEntries || matchesDefaultModel)
    ? normalizeReasoningEffort(input.defaultEffort)
    : undefined;
  return { effort: fallback ?? 'auto', source: 'default' };
};

export const reasoningEffortOption = (value: ReasoningEffort | string | undefined): ReasoningEffortOption => {
  const normalized = normalizeReasoningEffort(value) ?? 'auto';
  return REASONING_EFFORT_OPTIONS.find((item) => item.id === normalized) ?? REASONING_EFFORT_OPTIONS[0];
};

export const reasoningEffortLabel = (value: ReasoningEffort | string | undefined): string =>
  reasoningEffortOption(value).label;

export const reasoningEffortShortLabel = (value: ReasoningEffort | string | undefined): string =>
  reasoningEffortOption(value).shortLabel;

const boundedKey = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed && trimmed.length <= 420 ? trimmed : '';
};

export const taskComposerReasoningStorageKey = (threadId: string | undefined, modelId: string | undefined): string => {
  const tid = threadId?.trim() ?? '';
  if (!tid) return '';
  const mid = normalizeReasoningModelId(modelId);
  return mid ? `${tid}::${mid}` : tid;
};

/** Thread (or thread::model) key → composer reasoning effort. Invalid entries are dropped. */
export const readTaskComposerReasoningEfforts = (raw: string | null | undefined): Record<string, ReasoningEffort> => {
  if (!raw) return {};
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return {}; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const next: Record<string, ReasoningEffort> = {};
  for (const [key, value] of Object.entries(parsed)) {
    const entryKey = boundedKey(key);
    const effort = normalizeReasoningEffort(value);
    if (entryKey && effort) next[entryKey] = effort;
  }
  return next;
};

/**
 * Reasoning effort shown for the active model on screen.
 * Precedence:
 * 1. Explicit session choice for this model
 * 2. Remembered per-(thread, model) choice
 * 3. Saved per-model reasoning effort from Settings (`modelReasoningEfforts[modelId]`)
 * 4. Global default from Settings (when on the default model or before per-model map exists), else 'auto'.
 */
export const resolveTaskComposerReasoningEffort = (input: {
  modelId?: string;
  sessionEffort?: ReasoningEffort | string;
  sessionEffortsByModel?: Record<string, ReasoningEffort | string>;
  sessionThreadId?: string;
  historyThreadId?: string;
  rememberedEffort?: ReasoningEffort | string;
  modelReasoningEfforts?: Record<string, ReasoningEffort | string>;
  defaultEffort?: ReasoningEffort | string;
  defaultModelId?: string;
}): ReasoningEffort => {
  const modelKey = normalizeReasoningModelId(input.modelId);
  const fromSessionMap = modelKey && input.sessionEffortsByModel
    ? normalizeReasoningEffort(input.sessionEffortsByModel[modelKey] ?? input.sessionEffortsByModel[input.modelId?.trim() ?? ''])
    : undefined;
  const sessionEffort = fromSessionMap ?? (!modelKey ? normalizeReasoningEffort(input.sessionEffort) : undefined);
  const sessionThreadId = input.sessionThreadId?.trim() ?? '';
  const historyThreadId = input.historyThreadId?.trim() ?? '';
  const remembered = normalizeReasoningEffort(input.rememberedEffort);
  const modelSaved = resolveModelReasoningEffort({
    modelId: input.modelId,
    efforts: input.modelReasoningEfforts,
    defaultEffort: input.defaultEffort,
    defaultModelId: input.defaultModelId
  }).effort;
  if (historyThreadId && sessionThreadId !== historyThreadId) return remembered ?? modelSaved;
  return sessionEffort ?? remembered ?? modelSaved;
};
