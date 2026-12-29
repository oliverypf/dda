import { ModelUsage } from '../models/CodexTypes';
import { MAX_TOOL_CALLS_PER_ROUND, ModelEventStream, ModelMessage, ModelToolCall, reportedUsage } from './ChatCompletionStream';

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface AnthropicContentBlock {
  type?: string;
  id?: string;
  name?: string;
  text?: string;
  thinking?: string;
  input?: Object;
}

interface AnthropicDelta {
  type?: string;
  text?: string;
  thinking?: string;
  partial_json?: string;
  stop_reason?: string;
}

interface AnthropicMessageHeader {
  usage?: AnthropicUsage;
}

interface AnthropicErrorBody {
  type?: string;
  message?: string;
}

interface AnthropicFrame {
  type?: string;
  index?: number;
  content_block?: AnthropicContentBlock;
  delta?: AnthropicDelta;
  message?: AnthropicMessageHeader;
  usage?: AnthropicUsage;
  error?: AnthropicErrorBody;
}

interface ActiveAnthropicBlock {
  kind: string;
  id: string;
  name: string;
  json: string;
}

export class AnthropicStream extends ModelEventStream {
  private text: string = '';
  private reasoning: string = '';
  private stopReason: string = '';
  private calls: ModelToolCall[] = [];
  private blocks: Map<number, ActiveAnthropicBlock> = new Map<number, ActiveAnthropicBlock>();
  private inputTokens: number | undefined = undefined;
  private outputTokens: number | undefined = undefined;
  private cacheReadTokens: number | undefined = undefined;
  private cacheCreateTokens: number | undefined = undefined;
  private readonly onText: (value: string) => void;
  private readonly onThinking?: (value: string) => void;
  private readonly onToolCallDelta?: () => void;

  constructor(onText: (value: string) => void, onThinking?: (value: string) => void, onToolCallDelta?: () => void) {
    super();
    this.onText = onText;
    this.onThinking = onThinking;
    this.onToolCallDelta = onToolCallDelta;
  }

  private mergeUsage(usage?: AnthropicUsage): void {
    if (!usage) { return; }
    if (typeof usage.input_tokens === 'number' && Number.isSafeInteger(usage.input_tokens) && usage.input_tokens >= 0) {
      this.inputTokens = usage.input_tokens;
    }
    if (typeof usage.output_tokens === 'number' && Number.isSafeInteger(usage.output_tokens) && usage.output_tokens >= 0) {
      this.outputTokens = usage.output_tokens;
    }
    if (typeof usage.cache_read_input_tokens === 'number' && Number.isSafeInteger(usage.cache_read_input_tokens) && usage.cache_read_input_tokens >= 0) {
      this.cacheReadTokens = usage.cache_read_input_tokens;
    }
    if (typeof usage.cache_creation_input_tokens === 'number' && Number.isSafeInteger(usage.cache_creation_input_tokens) && usage.cache_creation_input_tokens >= 0) {
      this.cacheCreateTokens = usage.cache_creation_input_tokens;
    }
  }

  private finalizeToolBlock(block: ActiveAnthropicBlock): void {
    if (this.calls.length >= MAX_TOOL_CALLS_PER_ROUND) {
      throw new Error('模型返回的工具调用数量超过限制。');
    }
    const rawArgs = block.json.trim() ? block.json : '{}';
    this.calls.push({
      id: block.id,
      type: 'function',
      function: {
        name: block.name,
        arguments: rawArgs
      }
    });
  }

  private buildUsage(): ModelUsage | undefined {
    if (this.inputTokens === undefined && this.outputTokens === undefined) { return undefined; }
    const totalInput = (this.inputTokens ?? 0) + (this.cacheReadTokens ?? 0) + (this.cacheCreateTokens ?? 0);
    const cacheReported = this.cacheReadTokens !== undefined || this.cacheCreateTokens !== undefined;
    return reportedUsage(totalInput, this.outputTokens ?? 0, this.cacheReadTokens, cacheReported);
  }

  protected frame(payload: string, eventName: string): void {
    const trimmed = payload.trim();
    if (!trimmed) { return; }
    const data = JSON.parse(trimmed) as AnthropicFrame;
    if (!data || data.error) {
      const msg = data?.error?.message ? '：' + data.error.message : '';
      throw new Error('模型服务返回了错误' + msg);
    }
    const eventType = data.type ?? eventName;
    if (eventType === 'message_start') {
      this.mergeUsage(data.message?.usage);
      return;
    }
    if (eventType === 'content_block_start') {
      const index = typeof data.index === 'number' ? data.index : this.blocks.size;
      const block = data.content_block;
      if (block?.type === 'tool_use') {
        const seeded = block.input ? JSON.stringify(block.input) : '';
        this.blocks.set(index, {
          kind: 'tool_use',
          id: block.id ?? ('call-' + index),
          name: block.name ?? '',
          json: seeded === '{}' ? '' : seeded
        });
        if (this.onToolCallDelta) { this.onToolCallDelta(); }
      } else {
        this.blocks.set(index, { kind: block?.type ?? 'text', id: '', name: '', json: '' });
      }
      return;
    }
    if (eventType === 'content_block_delta') {
      const index = typeof data.index === 'number' ? data.index : 0;
      const delta = data.delta;
      if (!delta) { return; }
      if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text.length > 0) {
        this.text += delta.text;
        this.onText(delta.text);
        return;
      }
      if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking.length > 0) {
        this.reasoning += delta.thinking;
        if (this.onThinking) { this.onThinking(delta.thinking); }
        return;
      }
      if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const active = this.blocks.get(index);
        if (active && active.kind === 'tool_use') {
          active.json += delta.partial_json;
          if (this.onToolCallDelta) { this.onToolCallDelta(); }
        }
      }
      return;
    }
    if (eventType === 'content_block_stop') {
      const index = typeof data.index === 'number' ? data.index : -1;
      const active = this.blocks.get(index);
      if (active && active.kind === 'tool_use') {
        this.blocks.delete(index);
        this.finalizeToolBlock(active);
      }
      return;
    }
    if (eventType === 'message_delta') {
      this.mergeUsage(data.usage);
      if (typeof data.delta?.stop_reason === 'string' && data.delta.stop_reason) {
        this.stopReason = data.delta.stop_reason;
      }
      return;
    }
    if (eventType === 'message_stop') {
      this.done = true;
    }
  }

  finish(): ModelMessage {
    this.finishInput();
    this.blocks.forEach((active: ActiveAnthropicBlock) => {
      if (active.kind === 'tool_use') {
        this.finalizeToolBlock(active);
      }
    });
    this.blocks.clear();
    if (!this.done && !this.stopReason) {
      throw new Error('模型响应提前中断，请重试。');
    }
    if (this.stopReason === 'max_tokens') {
      throw new Error('模型输出达到长度限制，请缩小任务后重试。');
    }
    const usage = this.buildUsage();
    if (this.calls.length > 0) {
      for (const call of this.calls) {
        if (!call.id || !call.function.name) {
          throw new Error('模型返回了不完整的工具调用。');
        }
        if (!call.function.arguments.trim()) {
          call.function.arguments = '{}';
        }
      }
      return {
        role: 'assistant',
        content: this.text,
        reasoning_content: this.reasoning || undefined,
        tool_calls: this.calls,
        usage: usage
      };
    }
    if (!this.text.trim()) {
      throw new Error('模型没有返回可显示的回答。');
    }
    return {
      role: 'assistant',
      content: this.text,
      reasoning_content: this.reasoning || undefined,
      usage: usage
    };
  }
}
