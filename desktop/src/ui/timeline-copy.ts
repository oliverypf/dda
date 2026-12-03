export type TimelineCopyState = 'copied' | 'error';

export type TimelineCopyIcon = 'copy' | 'check' | 'circle-alert';

export interface CopyableTimelineItem {
  itemId: string;
  kind: string;
  body: string;
}

export interface TimelineCopyControllerOptions {
  copyText?: (text: string) => Promise<void>;
  renderIcons: (root: ParentNode) => void;
  resetDelayMs?: number;
}

const DEFAULT_RESET_DELAY_MS = 1500;

export const defaultTimelineCopyLabel = (kind: string): string =>
  kind === 'USER' ? '复制用户输入' : '复制模型回复';

export const copyTimelineText = async (text: string): Promise<void> => {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall back to execCommand when Clipboard API rejects in WebView contexts.
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.append(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  textarea.remove();
  if (!copied) throw new Error('当前环境不允许访问剪贴板');
};

const iconForState = (state: TimelineCopyState | undefined): TimelineCopyIcon => {
  if (state === 'copied') return 'check';
  if (state === 'error') return 'circle-alert';
  return 'copy';
};

const labelForState = (state: TimelineCopyState | undefined, defaultLabel: string): string => {
  if (state === 'copied') return '已复制';
  if (state === 'error') return '复制失败';
  return defaultLabel;
};

const statusTextForState = (state: TimelineCopyState | undefined): string => {
  if (state === 'copied') return '已复制';
  if (state === 'error') return '复制失败';
  return '复制';
};

const setButtonIcon = (
  button: HTMLButtonElement,
  iconName: TimelineCopyIcon,
  renderIcons: (root: ParentNode) => void
): void => {
  const icon = document.createElement('i');
  icon.setAttribute('data-lucide', iconName);
  icon.setAttribute('aria-hidden', 'true');
  const existing = button.querySelector('svg, [data-lucide]');
  if (existing) existing.replaceWith(icon);
  else button.prepend(icon);
  renderIcons(button);
};

const applyButtonState = (
  button: HTMLButtonElement,
  state: TimelineCopyState | undefined,
  defaultLabel: string,
  renderIcons: (root: ParentNode) => void
): void => {
  if (!button.isConnected) return;
  const label = labelForState(state, defaultLabel);
  if (state) button.dataset.copyState = state;
  else delete button.dataset.copyState;
  button.title = label;
  button.setAttribute('aria-label', label);
  const status = button.querySelector<HTMLElement>('.sr-only');
  if (status) status.textContent = statusTextForState(state);
  setButtonIcon(button, iconForState(state), renderIcons);
};

const matchingButtonsForItem = (itemId: string, fallbackButton?: HTMLButtonElement): HTMLButtonElement[] => {
  const buttons = new Set<HTMLButtonElement>();
  if (fallbackButton?.isConnected) buttons.add(fallbackButton);
  document.querySelectorAll<HTMLButtonElement>('button[data-action="copy-timeline-item"]').forEach((candidate) => {
    if (candidate.dataset.itemId === itemId) buttons.add(candidate);
  });
  return [...buttons];
};

export interface TimelineCopyController {
  stateFor: (itemId: string) => TimelineCopyState | undefined;
  buttonHtml: (item: Pick<CopyableTimelineItem, 'itemId' | 'kind'>, escapeHtml: (value: string) => string) => string;
  copyItem: (item: CopyableTimelineItem | undefined, button: HTMLButtonElement) => Promise<void>;
  dispose: () => void;
}

export const createTimelineCopyController = (options: TimelineCopyControllerOptions): TimelineCopyController => {
  const copyText = options.copyText ?? copyTimelineText;
  const resetDelayMs = options.resetDelayMs ?? DEFAULT_RESET_DELAY_MS;
  const active = new Map<string, { state?: TimelineCopyState; timer?: number; seq: number }>();

  const stateFor = (itemId: string): TimelineCopyState | undefined => active.get(itemId)?.state;

  const buttonHtml = (
    item: Pick<CopyableTimelineItem, 'itemId' | 'kind'>,
    escapeHtml: (value: string) => string
  ): string => {
    const state = stateFor(item.itemId);
    const defaultLabel = defaultTimelineCopyLabel(item.kind);
    const label = labelForState(state, defaultLabel);
    const statusText = statusTextForState(state);
    const stateAttr = state ? ` data-copy-state="${state}"` : '';
    return `<button class="icon-button small timeline-copy-button" type="button" data-action="copy-timeline-item" data-item-id="${escapeHtml(item.itemId)}"${stateAttr} aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"><i data-lucide="${iconForState(state)}" aria-hidden="true"></i><span class="sr-only">${escapeHtml(statusText)}</span></button>`;
  };

  const copyItem = async (item: CopyableTimelineItem | undefined, button: HTMLButtonElement): Promise<void> => {
    if (!item?.body.trim()) return;
    const itemId = item.itemId;
    const defaultLabel = defaultTimelineCopyLabel(item.kind);
    const previous = active.get(itemId);
    if (previous?.timer !== undefined) window.clearTimeout(previous.timer);
    const seq = (previous?.seq ?? 0) + 1;
    active.set(itemId, { state: previous?.state, seq });
    button.setAttribute('aria-busy', 'true');

    let nextState: TimelineCopyState;
    try {
      await copyText(item.body);
      nextState = 'copied';
    } catch {
      nextState = 'error';
    }

    if (button.isConnected) button.removeAttribute('aria-busy');
    if (active.get(itemId)?.seq !== seq) return;

    for (const target of matchingButtonsForItem(itemId, button)) {
      applyButtonState(target, nextState, defaultLabel, options.renderIcons);
    }

    const timer = window.setTimeout(() => {
      if (active.get(itemId)?.seq !== seq) return;
      active.delete(itemId);
      for (const target of matchingButtonsForItem(itemId, button)) {
        applyButtonState(target, undefined, defaultLabel, options.renderIcons);
      }
    }, resetDelayMs);
    active.set(itemId, { state: nextState, timer, seq });
  };

  const dispose = (): void => {
    for (const entry of active.values()) {
      if (entry.timer !== undefined) window.clearTimeout(entry.timer);
    }
    active.clear();
  };

  return { stateFor, buttonHtml, copyItem, dispose };
};
