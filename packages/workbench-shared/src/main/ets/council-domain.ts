export interface CouncilExpertSpec {
  id: string;
  name: string;
  role: string;
  lens: string;
}

export interface CouncilDefinition {
  id: string;
  name: string;
  description: string;
  source: string; // 'builtin' | 'user'
  enabled: boolean;
  matches: string[];
  rounds: number; // 1 | 2
  experts: CouncilExpertSpec[];
  updatedAtMs?: number;
}

export interface CouncilProposalRecord {
  expertId: string;
  expertName: string;
  role: string;
  content: string;
}

export interface CouncilCritiqueRecord {
  expertId: string;
  expertName: string;
  content: string;
}

export interface CouncilTranscriptRecord {
  id: string;
  councilId: string;
  councilName: string;
  topic: string;
  rounds: number;
  outcome: string; // 'CONSENSUS' | 'RECOMMEND_WITH_CAVEATS' | 'SPLIT_NEEDS_VERIFICATION'
  proposals: CouncilProposalRecord[];
  critiques: CouncilCritiqueRecord[];
  verdict: string;
  createdAtMs: number;
}

export interface CouncilValidationResult {
  ok: boolean;
  error?: string;
}

export const BUILTIN_COUNCIL_PRESETS: CouncilDefinition[] = [
  {
    id: 'architecture',
    name: '架构评审专家团',
    description: '从系统架构、安全风控与工程交付三个独立视角评审方案设计、边界划分与演进取舍。',
    source: 'builtin',
    enabled: true,
    matches: ['架构评审', '方案评审', 'architecture review'],
    rounds: 2,
    experts: [
      {
        id: 'architect',
        name: '系统架构师',
        role: 'System Architect',
        lens: 'Evaluate system boundaries, modularity, data flow, scalability, backward compatibility, and maintainability.'
      },
      {
        id: 'security',
        name: '安全与风控专家',
        role: 'Security & Risk Critic',
        lens: 'Evaluate threat model, least-privilege boundaries, fail-closed invariants, injection surfaces, and blast radius.'
      },
      {
        id: 'pragmatist',
        name: '工程交付专家',
        role: 'Pragmatic Delivery Engineer',
        lens: 'Evaluate implementation complexity, migration cost, operational reliability, testability, and simpler incremental paths.'
      }
    ]
  },
  {
    id: 'security',
    name: '安全红蓝评审团',
    description: '由红队攻击、蓝队防御与体验运维三方独立审视安全方案、攻击面与落地摩擦。',
    source: 'builtin',
    enabled: true,
    matches: ['安全评审', '红蓝对抗', 'security review'],
    rounds: 2,
    experts: [
      {
        id: 'red_team',
        name: '红队攻击专家',
        role: 'Red Team Adversary',
        lens: 'Identify concrete bypass paths, privilege escalation, TOCTOU races, prompt injection, and unguarded failure modes.'
      },
      {
        id: 'blue_team',
        name: '安全架构师',
        role: 'Defensive Architect',
        lens: 'Design defense-in-depth controls, deterministic policy gates, isolation boundaries, and incident containment.'
      },
      {
        id: 'ux_ops',
        name: '体验与运维专家',
        role: 'UX & Operations Reviewer',
        lens: 'Evaluate false-positive risk, approval fatigue, latency impact, rollout feasibility, and degraded-mode recovery.'
      }
    ]
  },
  {
    id: 'product',
    name: '产品体验评审团',
    description: '围绕用户价值、交互可用性与技术成本三个维度权衡产品设计与功能优先级。',
    source: 'builtin',
    enabled: true,
    matches: ['产品评审', '交互评审', 'product review'],
    rounds: 2,
    experts: [
      {
        id: 'pm',
        name: '产品策略专家',
        role: 'Product Strategist',
        lens: 'Evaluate core user value, problem framing, scope prioritization, measurable success criteria, and trade-offs.'
      },
      {
        id: 'ux',
        name: '交互体验专家',
        role: 'UX Designer',
        lens: 'Evaluate clarity, cognitive load, error recovery, accessibility, mobile/PC ergonomics, and feedback timeliness.'
      },
      {
        id: 'eng',
        name: '研发可行性专家',
        role: 'Engineering Lead',
        lens: 'Evaluate platform constraints, maintenance overhead, data consistency, and MVP phasing.'
      }
    ]
  },
  {
    id: 'code-review',
    name: '代码与补丁评审团',
    description: '从正确性与边界、安全与契约兼容、可维护性与测试覆盖三个维度独立审查代码。',
    source: 'builtin',
    enabled: true,
    matches: ['代码评审', '补丁审查', 'code review'],
    rounds: 2,
    experts: [
      {
        id: 'correctness',
        name: '正确性与边界专家',
        role: 'Correctness & Edge-Case Reviewer',
        lens: 'Inspect state transitions, error handling, null/empty/boundary cases, concurrency, and regression risks.'
      },
      {
        id: 'contract',
        name: '安全与契约专家',
        role: 'Security & Contract Reviewer',
        lens: 'Inspect authorization, input validation, secret leakage, backward compatibility, and public API contracts.'
      },
      {
        id: 'maintainability',
        name: '可维护性与测试专家',
        role: 'Maintainability & Test Reviewer',
        lens: 'Inspect readability, minimal diff surface, ArkTS/TS static typing hygiene, and focused test coverage.'
      }
    ]
  }
];

export function validateCouncilDraft(council: CouncilDefinition): CouncilValidationResult {
  const id = (council.id ?? '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,47}$/.test(id)) {
    return { ok: false, error: '专家团标识须为 2-48 位小写字母、数字、下划线或连字符。' };
  }
  if (!council.name || !council.name.trim()) {
    return { ok: false, error: '请填写专家团名称。' };
  }
  if (!council.experts || council.experts.length < 2 || council.experts.length > 5) {
    return { ok: false, error: '专家成员数量须在 2 到 5 位之间。' };
  }
  for (let i = 0; i < council.experts.length; i += 1) {
    const expert = council.experts[i];
    if (!expert.name.trim() || !expert.lens.trim()) {
      return { ok: false, error: '每位专家都必须填写名称和评审视角。' };
    }
  }
  if (council.rounds !== 1 && council.rounds !== 2) {
    return { ok: false, error: '审议轮数须为 1 或 2。' };
  }
  return { ok: true };
}

export function matchTriggeredCouncil(prompt: string, councils: CouncilDefinition[]): CouncilDefinition | undefined {
  const text = (prompt ?? '').trim();
  if (!text) { return undefined; }
  const lower = text.toLowerCase();
  // Explicit $<id> invocation takes priority.
  for (let i = 0; i < councils.length; i += 1) {
    const council = councils[i];
    if (!council.enabled) { continue; }
    const token = '$' + council.id.toLowerCase();
    const pos = lower.indexOf(token);
    if (pos >= 0) {
      const nextCh = pos + token.length < lower.length ? lower.charAt(pos + token.length) : ' ';
      if (!/[a-z0-9_-]/i.test(nextCh)) {
        return council;
      }
    }
  }
  // Phrase match trigger for user-defined or explicitly matched councils.
  for (let i = 0; i < councils.length; i += 1) {
    const council = councils[i];
    if (!council.enabled || !council.matches || council.matches.length === 0) { continue; }
    for (let m = 0; m < council.matches.length; m += 1) {
      const phrase = council.matches[m].trim().toLowerCase();
      if (phrase.length >= 2 && lower.indexOf(phrase) >= 0) {
        return council;
      }
    }
  }
  return undefined;
}
