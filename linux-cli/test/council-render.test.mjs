import test from 'node:test';
import assert from 'node:assert/strict';
import { humanEventLine } from '../src/render.mjs';
import { classifyStatefulEvent } from '../src/event-classification.mjs';

test('humanEventLine formats Expert Council lifecycle events clearly and classifyStatefulEvent accepts them', () => {
  const started = {
    type: 'runtime_event',
    kind: 'council.started',
    runId: 'run-c1',
    payload: {
      councilId: 'council-1-ab',
      preset: 'architecture',
      presetLabel: '架构评审专家团',
      topic: '评审插件化架构边界',
      experts: [
        { id: 'architect', name: '系统架构师', role: 'System Architect' },
        { id: 'security', name: '安全与风控专家', role: 'Security & Risk Critic' },
        { id: 'pragmatist', name: '工程交付专家', role: 'Pragmatic Delivery Engineer' }
      ]
    }
  };
  const phase = {
    type: 'runtime_event',
    kind: 'council.phase',
    runId: 'run-c1',
    payload: {
      councilId: 'council-1-ab',
      phase: 'CRITIQUE',
      round: 2,
      roundsPlanned: 2
    }
  };
  const completed = {
    type: 'runtime_event',
    kind: 'council.completed',
    runId: 'run-c1',
    payload: {
      councilId: 'council-1-ab',
      outcome: 'RECOMMEND_WITH_CAVEATS',
      confidence: 'HIGH',
      succeededCount: 3,
      expertCount: 3,
      verdictPreview: '采用核心最小接口 + 严格边界校验。'
    }
  };

  assert.match(humanEventLine(started), /专家团启动.*架构评审专家团.*3 位专家.*评审插件化架构边界/u);
  assert.match(humanEventLine(phase), /专家团阶段.*交叉质疑 \(2\/2\)/u);
  assert.match(humanEventLine(completed), /专家团裁决.*RECOMMEND_WITH_CAVEATS \(HIGH\).*3\/3 成功.*采用核心最小接口/u);

  for (const event of [started, phase, completed]) {
    assert.deepEqual(classifyStatefulEvent(event), { unsupported: false });
  }
});
