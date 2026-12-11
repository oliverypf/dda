import { ModelUsage } from '../models/CodexTypes';
import { InputTokenDetails, MAX_TOOL_CALLS_PER_ROUND, ModelEventStream, ModelMessage, ModelToolCall, reportedUsage } from './ChatCompletionStream';

interface OutputPart {
  type: string;
  text?: string;
  refusal?: string;
}

interface OutputItem {
  type: string;
  id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  content?: OutputPart[];
}

interface ProviderResponse {
  status?: string;
  output?: OutputItem[];
  error?: Object;
  usage?: ResponseUsage;
}

interface ResponseUsage {
  input_tokens?: number;
  output_tokens?: number;
  input_tokens_details?: InputTokenDetails;
}

interface ResponseFrame extends ProviderResponse {
  object?: string;
  type?: string;
  output_index?: number;
  item_id?: string;
  item?: OutputItem;
  arguments?: string;
  delta?: string;
  response?: ProviderResponse;
}

export class ResponsesStream extends ModelEventStream {
  private readonly onText: (text: string) => void;
  private readonly onThinking?: (text: string) => void;
  private readonly onToolCallDelta?: () => void;
  private text: string = '';
  private completed: boolean = false;
  private usage?: ModelUsage;
  private items: Map<number, OutputItem> = new Map();
  private itemsById: Map<string, OutputItem> = new Map();
  private nextSyntheticIndex: number = 10000;

  constructor(onText: (text: string) => void, onThinking?: (text: string) => void, onToolCallDelta?: () => void) {
    super();
    this.onText = onText;
    this.onThinking = onThinking;
    this.onToolCallDelta = onToolCallDelta;
  }

  private mergeItem(existing: OutputItem | undefined, incoming: OutputItem): OutputItem {
    if (!existing) { return incoming; }
    if (incoming.type === 'function_call' && (!incoming.arguments || !incoming.arguments.length) &&
      existing.arguments && existing.arguments.length > 0) {
      incoming.arguments = existing.arguments;
    }
    return incoming;
  }

  protected frame(payload: string, eventName: string): void {
    const frame = JSON.parse(payload) as ResponseFrame;
    const type = eventName || frame.type || '';
    if (frame.error || type === 'error' || type === 'response.failed' || type === 'response.incomplete') {
      throw new Error('模型服务未能完成本次响应。');
    }
    if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta' ||
      type === 'response.reasoning.delta') {
      if (typeof frame.delta === 'string' && this.onThinking) {
        this.onThinking(frame.delta);
      }
    } else if (type === 'response.output_text.delta' || type === 'response.refusal.delta') {
      if (typeof frame.delta === 'string') {
        this.text += frame.delta;
        this.onText(frame.delta);
      }
    } else if (type === 'response.output_item.added' || type === 'response.output_item.done') {
      if (frame.item) {
        const idx = frame.output_index !== undefined ? frame.output_index : this.nextSyntheticIndex++;
        const existing = this.items.get(idx) ?? (frame.item.id ? this.itemsById.get(frame.item.id) : undefined);
        const merged = this.mergeItem(existing, frame.item);
        this.items.set(idx, merged);
        if (merged.id) { this.itemsById.set(merged.id, merged); }
        if (merged.call_id) { this.itemsById.set(merged.call_id, merged); }
        if (merged.type === 'function_call' && this.onToolCallDelta) { this.onToolCallDelta(); }
      }
    } else if (type === 'response.function_call_arguments.delta' || type === 'response.function_call_arguments.done') {
      const item = (frame.output_index !== undefined ? this.items.get(frame.output_index) : undefined) ??
        (frame.item_id ? this.itemsById.get(frame.item_id) : undefined);
      if (item?.type === 'function_call') {
        if (this.onToolCallDelta) { this.onToolCallDelta(); }
        if (type.endsWith('.done')) {
          if (typeof frame.arguments === 'string' && frame.arguments.length > 0) {
            item.arguments = frame.arguments;
          }
        } else {
          item.arguments = (item.arguments ?? '') + (frame.delta ?? '');
        }
      }
    } else if (type === 'response.completed' || type === 'response.done' || frame.object === 'response') {
      const final = frame.response ?? frame;
      if (final.error || (final.status && final.status !== 'completed')) {
        throw new Error('模型响应尚未完成。');
      }
      if (final.output?.length) {
        const previousById = new Map<string, OutputItem>(this.itemsById);
        this.items.clear();
        this.itemsById.clear();
        for (let n = 0; n < final.output.length; n++) {
          const outItem = final.output[n];
          const prev = (outItem.id ? previousById.get(outItem.id) : undefined) ??
            (outItem.call_id ? previousById.get(outItem.call_id) : undefined);
          const merged = this.mergeItem(prev, outItem);
          this.items.set(n, merged);
          if (merged.id) { this.itemsById.set(merged.id, merged); }
          if (merged.call_id) { this.itemsById.set(merged.call_id, merged); }
        }
      }
      const cached = final.usage?.input_tokens_details?.cached_tokens;
      this.usage = reportedUsage(final.usage?.input_tokens, final.usage?.output_tokens, cached, cached !== undefined);
      this.completed = true;
    }
  }

  finish(): ModelMessage {
    this.finishInput();
    if (!this.completed) { throw new Error('模型响应提前中断，请重试。'); }
    const calls: ModelToolCall[] = [];
    const items: Object[] = [];
    const ids = new Set<string>();
    let completeText = '';
    const indices: number[] = Array.from(this.items.keys()).sort((a: number, b: number) => a - b);
    for (const index of indices) {
      const item = this.items.get(index);
      if (!item) { continue; }
      if (item.type === 'function_call') {
        if (!item.call_id || !item.name || ids.has(item.call_id) || calls.length >= MAX_TOOL_CALLS_PER_ROUND) {
          throw new Error('模型返回了无效的工具调用。');
        }
        ids.add(item.call_id);
        calls.push({
          id: item.call_id,
          type: 'function',
          function: { name: item.name, arguments: item.arguments || '{}' }
        });
      } else if (item.type === 'message') {
        for (const part of item.content ?? []) {
          if (part.type === 'output_text') { completeText += part.text ?? ''; }
          if (part.type === 'refusal') { completeText += part.refusal ?? ''; }
        }
      } else if (item.type !== 'reasoning') {
        continue;
      }
      items.push(item);
    }
    if (completeText.startsWith(this.text) && completeText.length > this.text.length) {
      this.onText(completeText.substring(this.text.length));
      this.text = completeText;
    }
    if (!calls.length && !this.text.trim()) { throw new Error('模型没有返回可显示的回答。'); }
    return { role: 'assistant', content: this.text, tool_calls: calls, responseItems: items, usage: this.usage };
  }
}
