export const INTERRUPTED_CONTINUATION_MARKER: string = '[HOST_INTERRUPTED_TASK_CONTINUATION]';

export interface ContinuationMessageInput {
  role: string;
  text: string;
  title?: string;
  status?: string;
  toolName?: string;
}

export interface ContinuationReceiptInput {
  tool: string;
  target: string;
  result: string;
}

export interface HarmonyContinuationInput {
  messages: ContinuationMessageInput[];
  userFollowUp: string;
  previousModel?: string;
  currentModel?: string;
  interruptionReason?: string;
  receipts?: ContinuationReceiptInput[];
  planText?: string;
  partialAssistantText?: string;
}

const STRICT_RESUME_PROMPTS: string[] = [
  '继续', '继续做', '继续执行', '继续完成', '接着', '接着做', '接着来',
  '按上面继续', '继续上面的任务', '继续刚才的任务', '恢复', '恢复执行',
  'continue', 'resume', 'go on', 'keep going', 'proceed'
];

const RETRY_RESUME_PROMPTS: string[] = [
  '重试', '再试一次', '重新试一次', '再试', '重新尝试',
  'retry', 'try again'
];

function normalizeControlText(text: string): string {
  return (text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[。！!？?.,，\s]+$/g, '')
    .replace(/\s+/g, ' ');
}

export function isStrictResumeControlPrompt(text: string): boolean {
  const normalized = normalizeControlText(text);
  if (!normalized) {
    return false;
  }
  for (let i = 0; i < STRICT_RESUME_PROMPTS.length; i += 1) {
    if (normalized === STRICT_RESUME_PROMPTS[i]) {
      return true;
    }
  }
  return false;
}

export function isContinuationControlPrompt(text: string): boolean {
  if (isStrictResumeControlPrompt(text)) {
    return true;
  }
  const normalized = normalizeControlText(text);
  if (!normalized) {
    return false;
  }
  for (let i = 0; i < RETRY_RESUME_PROMPTS.length; i += 1) {
    if (normalized === RETRY_RESUME_PROMPTS[i]) {
      return true;
    }
  }
  return false;
}

function truncateLine(text: string, maxChars: number): string {
  const single = (text ?? '').replace(/\s+/g, ' ').trim();
  if (single.length <= maxChars) {
    return single;
  }
  return single.slice(0, Math.max(0, maxChars - 1)) + '…';
}

export function buildHarmonyInterruptedContinuationPrompt(input: HarmonyContinuationInput): string {
  const messages = input.messages ?? [];
  let originalGoal = '';
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.role === 'user' && !isContinuationControlPrompt(msg.text)) {
      originalGoal = msg.text;
      break;
    }
  }
  if (!originalGoal && messages.length > 0) {
    for (let i = 0; i < messages.length; i += 1) {
      if (messages[i].role === 'user' && messages[i].text.trim().length > 0) {
        originalGoal = messages[i].text;
        break;
      }
    }
  }

  const completedSteps: string[] = [];
  const failedSteps: string[] = [];
  const activeSteps: string[] = [];
  let latestAssistantTail = (input.partialAssistantText ?? '').trim();

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.role === 'tool') {
      const label = (msg.toolName || msg.title || 'tool').trim();
      const summary = truncateLine(msg.text || msg.title || '', 160);
      const status = (msg.status ?? '').toLowerCase();
      if (status === 'error' || status === 'failed' || status === 'denied') {
        failedSteps.push('- [' + label + '] ' + summary);
      } else if (status === 'running' || status === 'pending') {
        activeSteps.push('- [' + label + '] ' + summary);
      } else {
        completedSteps.push('- [' + label + '] ' + summary);
      }
    } else if (msg.role === 'assistant' && msg.text.trim().length > 0 && !latestAssistantTail) {
      latestAssistantTail = msg.text.trim();
    }
  }

  if (input.receipts && input.receipts.length > 0) {
    for (let i = 0; i < input.receipts.length; i += 1) {
      const r = input.receipts[i];
      completedSteps.push('- [' + r.tool + '] ' + truncateLine(r.target + ': ' + r.result, 160));
    }
  }

  const sections: string[] = [];
  sections.push(INTERRUPTED_CONTINUATION_MARKER);
  sections.push('Continue the previously interrupted task from the current workspace state without repeating completed work.');

  if (originalGoal) {
    sections.push('Original Goal:\n' + truncateLine(originalGoal, 600));
  }
  if (input.previousModel && input.currentModel && input.previousModel !== input.currentModel) {
    sections.push('Model Switched: ' + input.previousModel + ' -> ' + input.currentModel);
  }
  if (input.interruptionReason && input.interruptionReason.trim().length > 0) {
    sections.push('Interruption Reason: ' + truncateLine(input.interruptionReason, 240));
  }
  if (input.planText && input.planText.trim().length > 0) {
    sections.push('Previous Plan:\n' + truncateLine(input.planText, 600));
  }
  if (completedSteps.length > 0) {
    sections.push('Completed Steps (already applied; verify instead of redoing):\n' + completedSteps.slice(-10).join('\n'));
  }
  if (failedSteps.length > 0) {
    sections.push('Failed Attempts (DO NOT repeat the exact same failing call/arguments):\n' + failedSteps.slice(-8).join('\n'));
  }
  if (activeSteps.length > 0) {
    sections.push('Interrupted In-Flight Tools (state uncertain; check before re-running):\n' + activeSteps.slice(-5).join('\n'));
  }
  if (latestAssistantTail) {
    const tail = latestAssistantTail.length > 500
      ? '…' + latestAssistantTail.slice(latestAssistantTail.length - 500)
      : latestAssistantTail;
    sections.push('Partial Previous Assistant Output:\n' + tail);
  }
  if (input.userFollowUp && input.userFollowUp.trim().length > 0) {
    sections.push('Current User Instruction:\n' + truncateLine(input.userFollowUp, 400));
  }

  const combined = sections.join('\n\n');
  return combined.length > 5000 ? combined.slice(0, 4999) + '…' : combined;
}
