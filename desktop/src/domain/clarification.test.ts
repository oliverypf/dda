import { describe, expect, it } from 'vitest';
import {
  clarificationCardHtml,
  clarificationFailureText,
  clarificationFromPayload,
  clarificationReply,
  clarificationRunEnded,
  isUnsafeClarificationOption
} from './clarification';

const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;');

describe('clarification requests', () => {
  it('keeps a concrete question and its choices', () => {
    const request = clarificationFromPayload({
      requestId: 'clarify-1',
      question: ' hy 4 指哪一个？ ',
      options: [
        { optionId: 'option-1', label: '混元 4.0 API' },
        { optionId: 'option-2', label: '云实例规格' },
        { optionId: 'nope', label: '丢掉' }
      ]
    });
    expect(request).toEqual({
      requestId: 'clarify-1',
      question: 'hy 4 指哪一个？',
      options: [
        { optionId: 'option-1', label: '混元 4.0 API' },
        { optionId: 'option-2', label: '云实例规格' }
      ]
    });
  });

  it('rejects a question that has no id', () => {
    expect(clarificationFromPayload({ question: '哪一个？' })).toBeUndefined();
    expect(clarificationFromPayload({ requestId: 'clarify-1', question: '   ' })).toBeUndefined();
  });

  it('uses the clicked choice and rejects an unknown one', () => {
    const request = {
      options: [{ optionId: 'option-1', label: '混元 4.0 API' }]
    };
    expect(clarificationReply(request, { optionId: 'option-1', text: '其他' })).toEqual({
      ok: true,
      answer: '混元 4.0 API',
      selectedOptionId: 'option-1'
    });
    expect(clarificationReply(request, { optionId: 'option-9' }).ok).toBe(false);
  });

  it('accepts a typed answer and refuses an empty one', () => {
    expect(clarificationReply({ options: [] }, { text: ' 按 API 调用计费 ' })).toEqual({
      ok: true,
      answer: '按 API 调用计费'
    });
    expect(clarificationReply({ options: [] }, { text: '   ' })).toMatchObject({ ok: false });
    expect(clarificationReply({ options: [] }, { text: '字'.repeat(4001) })).toMatchObject({ ok: false });
  });

  it('renders the question as text, not as markup', () => {
    const html = clarificationCardHtml({
      requestId: 'clarify-1',
      question: '<script>alert(1)</script>',
      options: [{ optionId: 'option-1', label: 'A & B' }]
    }, escapeHtml);
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('data-option-id="option-1"');
    expect(html).toContain('A &amp; B');
    expect(html).toContain('不会批准任何操作');

    const syncedHtml = clarificationCardHtml({
      requestId: 'clarify-2',
      question: '要继续吗？',
      options: [{ optionId: 'option-1', label: '继续' }],
      remoteSyncCode: 'A3F9'
    }, escapeHtml);
    expect(syncedHtml).toContain('已同步至微信 #A3F9');
  });

  it('names the failure when nobody answered', () => {
    expect(clarificationFailureText('CLARIFICATION_EXPIRED')).toContain('没有替你猜');
    expect(clarificationFailureText('CLARIFICATION_OPTIONS_UNSAFE')).toContain('敏感信息');
    expect(clarificationFailureText('OTHER')).toBeUndefined();
  });

  it('drops unsafe secret-committing quick-select options while keeping safe exclusions', () => {
    const question = '提交范围请定一个：要提交哪一份？';
    expect(isUnsafeClarificationOption('提交工作区全部内容，含产物与 Cookies 拷贝', question)).toBe(true);
    expect(isUnsafeClarificationOption('提交工作区全部源码变更，排除 Cookies/调试 json 并补 .gitignore', question)).toBe(false);
    const request = clarificationFromPayload({
      requestId: 'clarify-safe-1',
      question,
      options: [
        { optionId: 'option-1', label: '提交工作区全部源码变更，排除 Cookies/调试 json 并补 .gitignore' },
        { optionId: 'option-2', label: '提交工作区全部内容，含产物与 Cookies 拷贝' },
        { optionId: 'option-3', label: '先都别提交' }
      ]
    });
    expect(request?.options).toEqual([
      { optionId: 'option-1', label: '提交工作区全部源码变更，排除 Cookies/调试 json 并补 .gitignore' },
      { optionId: 'option-3', label: '先都别提交' }
    ]);
  });

  it('closes the question once the run can no longer continue', () => {
    expect(clarificationRunEnded('EXECUTING_READ')).toBe(false);
    expect(clarificationRunEnded(undefined)).toBe(false);
    expect(clarificationRunEnded('CANCELLED')).toBe(true);
    expect(clarificationRunEnded('FAILED')).toBe(true);
    expect(clarificationRunEnded('SUCCEEDED')).toBe(true);
    expect(clarificationRunEnded('QUARANTINED')).toBe(true);
  });

  it('preserves 1800-char blueprint unpacking questions without truncation', () => {
    const longQuestion = `大纲确认：${'节'.repeat(1790)}`;
    const parsed = clarificationFromPayload({
      requestId: 'clarify-long-1',
      question: longQuestion,
      options: [{ optionId: 'option-1', label: '(推荐) 按此大纲继续' }]
    });
    expect(parsed?.question.length).toBe(longQuestion.length);
  });
});
