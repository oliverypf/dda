import { describe, expect, it } from 'vitest';
import {
  createDesktopWechatRemoteCoordinator,
  formatWechatApprovalPrompt,
  formatWechatClarificationPrompt
} from './wechat-remote-auth';
import type { ApprovalReadModel } from './models';

const baseApproval = (overrides: Partial<ApprovalReadModel> = {}): ApprovalReadModel => ({
  requestId: 'approval-req-1',
  capability: 'network.request',
  requestDigest: 'sha256:digest-1',
  state: 'REQUESTED',
  createdAtMs: 1_000,
  connectorId: 'wechat',
  connectorType: 'wechat',
  connectorTool: 'send_message',
  method: 'POST',
  host: 'ilinkai.weixin.qq.com',
  path: '/ilink/bot/sendmessage',
  codePreview: '连接器：wechat\n工具：send_message\n参数摘要：hello',
  reasonCodes: ['CONNECTOR_SIDE_EFFECT_APPROVAL_REQUIRED'],
  ...overrides
});

describe('desktop wechat remote auth coordinator', () => {
  it('syncs clarification options and answers by digit or free text', () => {
    const coord = createDesktopWechatRemoteCoordinator({ now: () => 10_000 });
    const entry = coord.registerClarification(
      {
        requestId: 'clarify-001',
        question: '微信连接器目前只能发文本，要不要改发要点？',
        options: [
          { optionId: 'option-1', label: '用文字方式发要点（推荐）' },
          { optionId: 'option-2', label: '先不发微信，我自己打开文件' }
        ]
      },
      {
        sessionId: 'sess-1',
        runId: 'run-1',
        targetUserId: 'owner@im.wechat',
        taskTitle: '手抄报版式'
      }
    );

    const text = formatWechatClarificationPrompt(entry.prompt);
    expect(text).toContain(`#${entry.prompt.shortCode}`);
    expect(text).toContain('1. 用文字方式发要点（推荐）');
    expect(text).toContain('不会批准任何操作');

    // Out-of-range digit is rejected gracefully.
    const invalid = coord.handleInbound('owner@im.wechat', '9');
    expect(invalid.decision.consumed).toBe(true);
    expect(invalid.decision.action).toBe('INVALID_OPTION');

    // Other user cannot answer owner's prompt.
    const stranger = coord.handleInbound('other@im.wechat', '1');
    expect(stranger.decision.consumed).toBe(false);

    // Owner picks option 1.
    const picked = coord.handleInbound('owner@im.wechat', '1');
    expect(picked.decision.consumed).toBe(true);
    expect(picked.decision.action).toBe('CLARIFY');
    expect(picked.decision.selectedOptionId).toBe('option-1');
    expect(picked.decision.answer).toBe('用文字方式发要点（推荐）');
    expect(picked.entry?.sessionId).toBe('sess-1');
  });

  it('enforces danger second confirmation, preview truncation block, and stale short-code guard', () => {
    let clock = 10_000;
    const coord = createDesktopWechatRemoteCoordinator({ now: () => clock });

    // 1. Ordinary connector approval can be approved directly.
    const normal = coord.registerApproval(baseApproval({ requestId: 'req-normal' }), {
      sessionId: 'sess-a',
      runId: 'run-a',
      targetUserId: 'owner@im.wechat',
      taskTitle: '发微信通知',
      toolLabel: 'connector.wechat.send_message'
    });
    const normalText = formatWechatApprovalPrompt(normal.prompt);
    expect(normalText).toContain(`#${normal.prompt.shortCode}`);
    expect(normalText).toContain('批准');

    // Casual text while waiting approval does NOT trigger approval or start a new run.
    const casual = coord.handleInbound('owner@im.wechat', '怎么样了');
    expect(casual.decision.consumed).toBe(true);
    expect(casual.decision.action).toBe('PROMPT_WAIT_APPROVAL');

    const ok = coord.handleInbound('owner@im.wechat', '批准');
    expect(ok.decision.action).toBe('APPROVE');
    expect(ok.decision.approved).toBe(true);
    expect(ok.entry?.prompt.requestDigest).toBe('sha256:digest-1');
    coord.resolveRequest('req-normal');

    // Stale short-code reply after resolution is intercepted cleanly.
    const stale = coord.handleInbound('owner@im.wechat', `#${normal.prompt.shortCode} 批准`);
    expect(stale.decision.consumed).toBe(true);
    expect(stale.decision.action).toBe('STALE_OR_NONE');

    // 2. Danger approval requires explicit confirmation with short code.
    const danger = coord.registerApproval(
      baseApproval({
        requestId: 'req-danger',
        connectorId: undefined,
        capability: 'shell.execute',
        command: 'rm -rf tmp',
        commandPreview: JSON.stringify({ command: 'rm', args: ['-rf', 'tmp'], cwd: '.' }),
        reviewKind: 'DANGER',
        reasonCodes: ['DANGEROUS_RECURSIVE_DELETE']
      }),
      {
        sessionId: 'sess-b',
        runId: 'run-b',
        targetUserId: 'owner@im.wechat',
        taskTitle: '清理缓存',
        toolLabel: 'shell.execute'
      }
    );
    const needConfirm = coord.handleInbound('owner@im.wechat', '批准');
    expect(needConfirm.decision.action).toBe('NEED_DANGER_CONFIRM');
    expect(needConfirm.decision.approved).toBe(false);

    const confirmed = coord.handleInbound('owner@im.wechat', `确认批准 ${danger.prompt.shortCode}`);
    expect(confirmed.decision.action).toBe('APPROVE');
    expect(confirmed.decision.approved).toBe(true);
    coord.resolveRequest('req-danger');

    // 3. Truncated preview blocks approval on WeChat just like desktop.
    const truncated = coord.registerApproval(
      baseApproval({
        requestId: 'req-trunc',
        connectorId: undefined,
        host: undefined,
        method: undefined,
        capability: 'file.write',
        path: 'big.txt',
        filePreview: 'truncated...',
        filePreviewTruncated: true,
        reasonCodes: ['HOST_SAFETY_REVIEW_REQUIRED']
      }),
      {
        sessionId: 'sess-c',
        runId: 'run-c',
        targetUserId: 'owner@im.wechat',
        taskTitle: '写入大文件',
        toolLabel: 'file.write'
      }
    );
    expect(truncated.prompt.reviewBlockedReason).toBeTruthy();
    const blocked = coord.handleInbound('owner@im.wechat', '批准');
    expect(blocked.decision.action).toBe('BLOCKED_PREVIEW');
    expect(blocked.decision.approved).toBe(false);

    const denied = coord.handleInbound('owner@im.wechat', '拒绝');
    expect(denied.decision.action).toBe('DENY');
    expect(denied.decision.approved).toBe(false);
    clock += 1000;
  });

  it('disambiguates multiple pending requests with #CODE and supports /pending listing', () => {
    const coord = createDesktopWechatRemoteCoordinator({ now: () => 5_000 });
    const a = coord.registerApproval(baseApproval({ requestId: 'req-m1' }), {
      sessionId: 's1', runId: 'r1', targetUserId: 'owner@im.wechat', taskTitle: '任务A', toolLabel: 'send'
    });
    const b = coord.registerApproval(baseApproval({ requestId: 'req-m2' }), {
      sessionId: 's2', runId: 'r2', targetUserId: 'owner@im.wechat', taskTitle: '任务B', toolLabel: 'send'
    });

    const listRes = coord.handleInbound('owner@im.wechat', '/pending');
    expect(listRes.decision.action).toBe('LIST_PENDING');
    expect(listRes.decision.feedbackText).toContain(a.prompt.shortCode);
    expect(listRes.decision.feedbackText).toContain(b.prompt.shortCode);

    const ambig = coord.handleInbound('owner@im.wechat', '批准');
    expect(ambig.decision.action).toBe('AMBIGUOUS_MULTIPLE');

    const targeted = coord.handleInbound('owner@im.wechat', `#${b.prompt.shortCode} 批准`);
    expect(targeted.decision.action).toBe('APPROVE');
    expect(targeted.decision.requestId).toBe('req-m2');
  });
});
