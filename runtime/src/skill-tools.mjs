// Governed skill.* agent tools and host `dda skill` command handler.
// Skills are persisted as standard SKILL.md files inside DDA's governed skills
// directory (<dataDir>/skills/<id>/SKILL.md) and automatically surface as
// advisory role workflows in resolveRoleWorkflows().

import { readFile } from 'node:fs/promises';
import { CAPABILITIES, SAFETY_ERROR_CODES, SafetyError } from './runtime-safety-monitor.mjs';
import {
  architectureGroundingPluginManifest,
  devecoCliPluginManifest,
  diagramPluginManifest,
  experienceLearningPluginManifest,
  expertCouncilPluginManifest,
  presentationPluginManifest,
  problemAnalysisPluginManifest,
  scheduledTasksPluginManifest,
  shortDramaPluginManifest,
  skillAuthoringPluginManifest,
  softwareEngineeringPluginManifest,
  strategicPlanningPluginManifest,
  taskDiagnosticsPluginManifest
} from './role-workflows.mjs';
import {
  MAX_SKILL_DESCRIPTION_CHARS,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_INSTRUCTIONS_CHARS,
  MAX_SKILL_MATCH_TERM_CHARS,
  MAX_SKILL_MATCHES,
  MAX_SKILL_NAME_CHARS,
  SKILL_ROLES,
  SkillStoreError,
  USER_SKILLS_PLUGIN_ID,
  createUserSkill,
  deleteUserSkill,
  formatSkillMarkdown,
  getUserSkill,
  importUserSkillFromMarkdown,
  listUserSkills,
  normalizeSkillRecord,
  updateUserSkill,
  validateSkillId
} from './skill-store.mjs';
import { arg, argValue, currentArgs, hasFlag } from './host/cli-args-and-commands.mjs';
import { resolveStoreFile } from './platform/paths.mjs';
import { discoverWorkspaceSkills } from './project-context.mjs';

const BUILTIN_SKILL_MANIFEST_FACTORIES = [
  presentationPluginManifest,
  diagramPluginManifest,
  shortDramaPluginManifest,
  architectureGroundingPluginManifest,
  problemAnalysisPluginManifest,
  softwareEngineeringPluginManifest,
  strategicPlanningPluginManifest,
  skillAuthoringPluginManifest,
  expertCouncilPluginManifest,
  devecoCliPluginManifest,
  taskDiagnosticsPluginManifest,
  scheduledTasksPluginManifest,
  experienceLearningPluginManifest
];

const BUILTIN_SKILL_METADATA = Object.freeze({
  'presentation-authoring': {
    name: 'PowerPoint 演示文稿构建',
    description: '使用原生 presentation.build/patch 制作带版式与视觉校验的专业 PPTX 演示文稿。'
  },
  'diagram-authoring': {
    name: '方案图与拓扑架构绘制',
    description: '使用原生 diagram.build/patch 生成纯矢量 SVG、交互式 HTML 与高清 PNG 方案图/拓扑图/架构图/流程图/时序图。'
  },
  'huawei-presentation-style': {
    name: '华为高管胶片风格规范',
    description: '遵循 70/20/8 视觉克制、结论先行与防空洞排版的华为汇报 PPT 规范。'
  },
  'architecture-grounding': {
    name: '实时代码架构核对',
    description: '基于当前仓库真实源码与 Git 记录做架构总览与文档漂移审查。'
  },
  'problem-analysis': {
    name: '系统性问题分析与根因排查',
    description: '跨路由配置、提示词/工作流、工具/状态机与门禁/验证层做并行取证、调用链追踪与多假设证伪，输出精确到 file:line 的根因结论与协同修复建议。'
  },
  'software-engineering': {
    name: '多文件软件工程与重构工作流',
    description: '跨模块检索符号与调用方、使用 task.plan 维护步骤清单、执行无占位符局部补丁与语法自检，并通过测试/类型检查与 git_diff 收敛。'
  },
  'short-drama-authoring': {
    name: '微短剧视频编导制作',
    description: '使用内置 drama.build 编译带配音、字幕与运镜的短剧视频与交互母版。'
  },
  'strategic-planning': {
    name: 'SP/BP 年度战略与技术规划',
    description: '按五段式高管规划骨架编写含目标架构、路线图、Non-Goals 与投入产出的规划方案。'
  },
  'annual-review-planning': {
    name: '项目年度总结与明年规划',
    description: '基于项目文件与全年 Git 记录盘点今年已闭环交付与未完成结转项，并结合行业趋势输出明年规划。'
  },
  'skill-authoring': {
    name: 'DDA 技能创建与管理',
    description: '使用受控 skill.* 工具创建、更新、检索和删除标准 SKILL.md 可复用技能。'
  },
  'expert-council': {
    name: '专家团多视角会诊与评审',
    description: '使用内置 council.convene 召集多专家并行独立提案、定向交叉质疑并由主席输出结构化裁决包。'
  },
  'deveco-cli': {
    name: '鸿蒙 DevEco CLI 开发工具链',
    description: '使用 devecocli 完成 HarmonyOS 工程脚手架、编译打包、离线文档检索、真机/模拟器管理、运行部署与日志排查。'
  },
  'task-diagnostics': {
    name: '任务问题定位子Agent',
    description: '使用只读受控 diagnostics.* 工具与问题定位子Agent采集本机脱敏轨迹、进程日志与宿主日志，输出可直接转发给开发者修复的根因定位报告与系统性 RSI（递归自我改进）演进建议。'
  },
  'scheduled-tasks': {
    name: '定时任务调度与管理',
    description: '使用受控 schedule.* 工具创建、查询、更新、启停和删除持久化定时任务（支持每天、每周、间隔、单次及 5 段 Cron），到期由桌面端或守护进程在独立会话自动执行。'
  },
  'experience-learning': {
    name: '经验总结与记忆沉淀 (/learn)',
    description: '通过 /learn 或经验复盘指令，按因果四要素提炼已核验经验并去重归档到可复用 SKILL.md 或受控长期记忆（memory.*）。'
  }
});

export const defaultSkillsDir = () => resolveStoreFile('skills');

export function listBuiltinSkills() {
  const result = [];
  for (const factory of BUILTIN_SKILL_MANIFEST_FACTORIES) {
    const manifest = factory();
    for (const contribution of manifest.contributions ?? []) {
      if (contribution?.type !== 'skill' || !contribution?.workflow) continue;
      const meta = BUILTIN_SKILL_METADATA[contribution.id];
      result.push({
        id: contribution.id,
        ref: `${manifest.id}:${contribution.id}`,
        name: meta?.name ?? contribution.id,
        description: meta?.description ?? manifest.name ?? contribution.id,
        source: 'builtin',
        enabled: true,
        matches: [...(contribution.workflow.matches ?? [])],
        roles: [...(contribution.workflow.roles ?? SKILL_ROLES)],
        instructions: contribution.workflow.instructions
      });
    }
  }
  result.sort((left, right) => left.id.localeCompare(right.id));
  return result;
}

const toSkillSummary = (skill) => ({
  id: skill.id,
  ref: skill.ref,
  name: skill.name,
  description: skill.description,
  source: skill.source,
  enabled: skill.enabled !== false,
  matches: [...(skill.matches ?? [])],
  roles: [...(skill.roles ?? SKILL_ROLES)],
  ...(skill.path ? { path: skill.path } : {}),
  ...(skill.contentDigest ? { contentDigest: skill.contentDigest } : {}),
  ...(Number.isFinite(skill.bytes) ? { bytes: skill.bytes } : {}),
  ...(Number.isFinite(skill.updatedAtMs) ? { updatedAtMs: skill.updatedAtMs } : {})
});

const toSkillDetail = (skill, markdown) => ({
  ...toSkillSummary(skill),
  instructions: skill.instructions,
  ...(markdown ? { markdown } : {})
});

const findBuiltinSkill = (query) => {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return undefined;
  return listBuiltinSkills().find((item) => item.id.toLowerCase() === needle || item.ref.toLowerCase() === needle);
};

const stripUserPrefix = (rawId) => {
  const value = String(rawId ?? '').trim();
  if (value.toLowerCase().startsWith(`${USER_SKILLS_PLUGIN_ID}:`)) {
    return value.slice(USER_SKILLS_PLUGIN_ID.length + 1);
  }
  return value;
};

const WORKSPACE_SKILLS_PLUGIN_ID = 'workspace-skills';

const stripWorkspacePrefix = (rawId) => {
  const value = String(rawId ?? '').trim();
  if (value.toLowerCase().startsWith(`${WORKSPACE_SKILLS_PLUGIN_ID}:`)) {
    return { stripped: value.slice(WORKSPACE_SKILLS_PLUGIN_ID.length + 1), explicitWorkspace: true };
  }
  return { stripped: value, explicitWorkspace: false };
};

const skillListInputSchema = {
  type: 'object',
  properties: {
    source: { type: 'string', enum: ['all', 'user', 'workspace', 'builtin'] },
    includeDisabled: { type: 'boolean' }
  },
  additionalProperties: false
};

const skillGetInputSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 2, maxLength: 160 }
  },
  required: ['id'],
  additionalProperties: false
};

const skillCreateInputSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 2, maxLength: 64, pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$' },
    name: { type: 'string', minLength: 1, maxLength: MAX_SKILL_NAME_CHARS },
    description: { type: 'string', minLength: 1, maxLength: MAX_SKILL_DESCRIPTION_CHARS },
    instructions: { type: 'string', minLength: 1, maxLength: MAX_SKILL_INSTRUCTIONS_CHARS },
    matches: {
      type: 'array',
      maxItems: MAX_SKILL_MATCHES,
      items: { type: 'string', minLength: 2, maxLength: MAX_SKILL_MATCH_TERM_CHARS }
    },
    roles: {
      type: 'array',
      minItems: 1,
      maxItems: SKILL_ROLES.length,
      items: { type: 'string', enum: [...SKILL_ROLES] }
    },
    enabled: { type: 'boolean' },
    overwrite: { type: 'boolean' }
  },
  required: ['name', 'description', 'instructions'],
  additionalProperties: false
};

const skillUpdateInputSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 2, maxLength: 160 },
    name: { type: 'string', minLength: 1, maxLength: MAX_SKILL_NAME_CHARS },
    description: { type: 'string', minLength: 1, maxLength: MAX_SKILL_DESCRIPTION_CHARS },
    instructions: { type: 'string', minLength: 1, maxLength: MAX_SKILL_INSTRUCTIONS_CHARS },
    matches: {
      type: 'array',
      maxItems: MAX_SKILL_MATCHES,
      items: { type: 'string', minLength: 2, maxLength: MAX_SKILL_MATCH_TERM_CHARS }
    },
    roles: {
      type: 'array',
      minItems: 1,
      maxItems: SKILL_ROLES.length,
      items: { type: 'string', enum: [...SKILL_ROLES] }
    },
    enabled: { type: 'boolean' }
  },
  required: ['id'],
  additionalProperties: false
};

const skillDeleteInputSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 2, maxLength: 160 }
  },
  required: ['id'],
  additionalProperties: false
};

async function withSkillWriteLease({
  leaseProvider,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed,
  leaseRequest,
  context,
  execute
}) {
  const getLease = typeof leaseProvider === 'function' ? leaseProvider : () => undefined;
  let lease;
  let effectStarted = false;
  try {
    lease = await getLease({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, context });
    if (typeof leaseProvider === 'function' && !lease) {
      throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED);
    }
    await onLeaseStarted?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, context });
    effectStarted = true;
    const result = await execute(lease);
    await onLeaseConsumed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, result, context });
    return result;
  } catch (error) {
    if (effectStarted) {
      await onLeaseFailed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, error, context });
    }
    throw error;
  }
}

export function registerSkillTools(registry, {
  skillsDir = defaultSkillsDir(),
  getWorkspaceRoot,
  isRunTaintedByUntrustedWeb,
  isRunTainted,
  leaseProvider,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed
} = {}) {
  const available = typeof leaseProvider?.canLease === 'function'
    ? leaseProvider.canLease(CAPABILITIES.WRITE_FILE)
    : true;
  const checkTainted = () => isRunTaintedByUntrustedWeb?.() === true || isRunTainted?.() === true;
  const assertNotTainted = () => {
    if (checkTainted()) {
      throw new SkillStoreError(
        'SKILL_UNTRUSTED_WEB_TAINT',
        'Refusing to modify persistent user skills after observing untrusted external/web content in this run.'
      );
    }
  };

  registry.register({
    name: 'skill.list',
    description: 'List available DDA skills (user-created SKILL.md skills in DDA\'s governed skill library, workspace .agents/skills SKILL.md skills, and built-in workflow skills).',
    inputSchema: skillListInputSchema,
    readOnly: true,
    metadata: { actionClass: 'READ_ONLY', available: true },
    handler: async (input = {}) => {
      const source = input.source ?? 'all';
      const includeDisabled = input.includeDisabled !== false;
      const userSkills = (source === 'builtin' || source === 'workspace')
        ? []
        : (await listUserSkills(skillsDir, { includeDisabled })).map(toSkillSummary);
      const workspaceRoot = typeof getWorkspaceRoot === 'function' ? getWorkspaceRoot() : undefined;
      const workspaceSkills = (source === 'user' || source === 'builtin' || !workspaceRoot)
        ? []
        : ((await discoverWorkspaceSkills(workspaceRoot))?.skills ?? [])
            .filter((item) => includeDisabled || item.enabled !== false)
            .map(toSkillSummary);
      const builtinSkills = (source === 'user' || source === 'workspace')
        ? []
        : listBuiltinSkills().map(toSkillSummary);
      const combined = [...userSkills, ...workspaceSkills, ...builtinSkills];
      return {
        ok: true,
        skills: combined,
        counts: {
          total: combined.length,
          user: userSkills.length,
          workspace: workspaceSkills.length,
          builtin: builtinSkills.length,
          enabled: combined.filter((item) => item.enabled !== false).length
        }
      };
    }
  });

  registry.register({
    name: 'skill.get',
    description: 'Read the full specification, trigger matches, and instructions of a user-created, workspace (.agents/skills), or built-in DDA skill by id or ref.',
    inputSchema: skillGetInputSchema,
    readOnly: true,
    metadata: { actionClass: 'READ_ONLY', available: true },
    handler: async (input) => {
      const rawId = String(input?.id ?? '').trim();
      const workspaceInfo = stripWorkspacePrefix(rawId);
      const workspaceRoot = typeof getWorkspaceRoot === 'function' ? getWorkspaceRoot() : undefined;
      if (workspaceInfo.explicitWorkspace && workspaceRoot) {
        const wsSkills = (await discoverWorkspaceSkills(workspaceRoot))?.skills ?? [];
        const wsHit = wsSkills.find((item) => item.id.toLowerCase() === workspaceInfo.stripped.toLowerCase() || item.ref.toLowerCase() === rawId.toLowerCase());
        if (wsHit) {
          return {
            ok: true,
            skill: toSkillDetail(wsHit, formatSkillMarkdown(wsHit))
          };
        }
      }
      const userCandidate = stripUserPrefix(rawId);
      let userSkill;
      try {
        userSkill = await getUserSkill(skillsDir, userCandidate);
      } catch (error) {
        if (!(error instanceof SkillStoreError && error.code === 'SKILL_ID_INVALID')) throw error;
      }
      if (userSkill) {
        return {
          ok: true,
          skill: toSkillDetail(userSkill, formatSkillMarkdown(userSkill))
        };
      }
      if (workspaceRoot) {
        const wsSkills = (await discoverWorkspaceSkills(workspaceRoot))?.skills ?? [];
        const wsHit = wsSkills.find((item) => item.id.toLowerCase() === rawId.toLowerCase() || item.ref.toLowerCase() === rawId.toLowerCase());
        if (wsHit) {
          return {
            ok: true,
            skill: toSkillDetail(wsHit, formatSkillMarkdown(wsHit))
          };
        }
      }
      const builtin = findBuiltinSkill(rawId);
      if (builtin) {
        return {
          ok: true,
          skill: toSkillDetail(builtin)
        };
      }
      throw new SkillStoreError('SKILL_NOT_FOUND', `skill "${rawId}" not found`);
    }
  });

  registry.register({
    name: 'skill.create',
    description: [
      'Create a reusable DDA skill saved as a standard SKILL.md file in DDA\'s governed skill library (<dataDir>/skills/<id>/SKILL.md).',
      'Once created and enabled, future tasks automatically activate the skill when the user prompt matches its trigger phrases (`matches`) or explicitly mentions `$<id>` / `/<id>`.',
      'Always call skill.list first to avoid duplicates; set overwrite=true only when intentionally replacing an existing user skill.'
    ].join(' '),
    inputSchema: skillCreateInputSchema,
    readOnly: false,
    metadata: {
      actionClass: 'SIDE_EFFECT',
      capability: CAPABILITIES.WRITE_FILE,
      available
    },
    handler: async (input, context) => {
      const normalized = normalizeSkillRecord(input);
      const overwrite = input?.overwrite === true;
      const existing = await getUserSkill(skillsDir, normalized.id);
      if (existing && !overwrite) {
        throw new SkillStoreError(
          'SKILL_ALREADY_EXISTS',
          `skill "${normalized.id}" already exists; use skill.update or pass overwrite=true`
        );
      }
      const previewMarkdown = formatSkillMarkdown(normalized);
      const leaseRequest = {
        path: `skills/${normalized.id}/SKILL.md`,
        action: 'skill.create',
        skillId: normalized.id,
        name: normalized.name,
        overwrite,
        bytes: Buffer.byteLength(previewMarkdown, 'utf8')
      };
      return withSkillWriteLease({
        leaseProvider,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async (lease) => {
          assertNotTainted();
          const { skill, markdown, overwritten } = await createUserSkill(skillsDir, normalized, { overwrite });
          return {
            ok: true,
            action: 'create_skill',
            overwritten,
            path: skill.path,
            contentDigest: skill.contentDigest,
            bytesWritten: skill.bytes,
            skill: toSkillDetail(skill, markdown),
            lease: lease?.id ?? null,
            state: 'OBSERVED'
          };
        }
      });
    }
  });

  registry.register({
    name: 'skill.update',
    description: 'Update an existing user-created DDA skill (name, description, instructions, trigger matches, roles, or enabled state) in place.',
    inputSchema: skillUpdateInputSchema,
    readOnly: false,
    metadata: {
      actionClass: 'SIDE_EFFECT',
      capability: CAPABILITIES.WRITE_FILE,
      available
    },
    handler: async (input, context) => {
      const validId = validateSkillId(stripUserPrefix(input?.id));
      const existing = await getUserSkill(skillsDir, validId);
      if (!existing) {
        throw new SkillStoreError('SKILL_NOT_FOUND', `user skill "${validId}" not found`);
      }
      const preview = normalizeSkillRecord({
        id: validId,
        name: input.name !== undefined ? input.name : existing.name,
        description: input.description !== undefined ? input.description : existing.description,
        instructions: input.instructions !== undefined ? input.instructions : existing.instructions,
        matches: input.matches !== undefined ? input.matches : existing.matches,
        roles: input.roles !== undefined ? input.roles : existing.roles,
        enabled: input.enabled !== undefined ? input.enabled : existing.enabled
      });
      const previewMarkdown = formatSkillMarkdown(preview);
      const leaseRequest = {
        path: `skills/${validId}/SKILL.md`,
        action: 'skill.update',
        skillId: validId,
        name: preview.name,
        bytes: Buffer.byteLength(previewMarkdown, 'utf8')
      };
      return withSkillWriteLease({
        leaseProvider,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async (lease) => {
          assertNotTainted();
          const { skill, markdown } = await updateUserSkill(skillsDir, validId, input);
          return {
            ok: true,
            action: 'update_skill',
            path: skill.path,
            contentDigest: skill.contentDigest,
            bytesWritten: skill.bytes,
            skill: toSkillDetail(skill, markdown),
            lease: lease?.id ?? null,
            state: 'OBSERVED'
          };
        }
      });
    }
  });

  registry.register({
    name: 'skill.delete',
    description: 'Delete a user-created DDA skill by id from DDA\'s governed skill library (built-in skills cannot be deleted).',
    inputSchema: skillDeleteInputSchema,
    readOnly: false,
    metadata: {
      actionClass: 'SIDE_EFFECT',
      capability: CAPABILITIES.WRITE_FILE,
      available
    },
    handler: async (input, context) => {
      const validId = validateSkillId(stripUserPrefix(input?.id));
      const existing = await getUserSkill(skillsDir, validId);
      if (!existing) {
        throw new SkillStoreError('SKILL_NOT_FOUND', `user skill "${validId}" not found`);
      }
      const leaseRequest = {
        path: `skills/${validId}/SKILL.md`,
        action: 'skill.delete',
        skillId: validId,
        name: existing.name
      };
      return withSkillWriteLease({
        leaseProvider,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async (lease) => {
          assertNotTainted();
          const removed = await deleteUserSkill(skillsDir, validId);
          return {
            ok: true,
            action: 'delete_skill',
            deleted: true,
            id: removed.skill.id,
            path: removed.skill.path,
            skill: toSkillSummary(removed.skill),
            lease: lease?.id ?? null,
            state: 'OBSERVED'
          };
        }
      });
    }
  });
}

const parseListArg = (raw) => {
  if (raw === undefined) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new SkillStoreError('SKILL_ARGUMENT_INVALID', 'JSON array argument is malformed');
    }
    if (!Array.isArray(parsed)) throw new SkillStoreError('SKILL_ARGUMENT_INVALID', 'expected JSON array');
    return parsed;
  }
  return trimmed.split(/[,，\n]+/u).map((item) => item.trim()).filter(Boolean);
};

const parseBoolArg = (raw) => {
  if (raw === undefined) return undefined;
  const lower = String(raw).trim().toLowerCase();
  if (['true', '1', 'yes'].includes(lower)) return true;
  if (['false', '0', 'no'].includes(lower)) return false;
  throw new SkillStoreError('SKILL_ARGUMENT_INVALID', `invalid boolean value "${raw}"`);
};

const resolveSkillOperation = () => {
  const explicit = argValue('--operation');
  if (explicit) return explicit.trim().toLowerCase();
  const firstPositional = currentArgs().find((token) => !token.startsWith('--'));
  return (firstPositional ?? 'list').trim().toLowerCase();
};

export async function runSkillCommand() {
  const skillsDir = arg('--skills-dir', process.env.DDA_SKILLS_DIR ?? defaultSkillsDir());
  const operation = resolveSkillOperation();

  if (operation === 'list') {
    const source = (argValue('--source') ?? 'all').trim().toLowerCase();
    if (!['all', 'user', 'builtin'].includes(source)) {
      throw new SkillStoreError('SKILL_SOURCE_INVALID', 'source must be all, user, or builtin');
    }
    const includeDisabled = parseBoolArg(argValue('--include-disabled')) ?? true;
    const userSkills = source === 'builtin'
      ? []
      : (await listUserSkills(skillsDir, { includeDisabled })).map((item) => toSkillDetail(item, formatSkillMarkdown(item)));
    const builtinSkills = source === 'user'
      ? []
      : listBuiltinSkills().map((item) => toSkillDetail(item));
    const skills = [...userSkills, ...builtinSkills];
    return {
      ok: true,
      skillsDir,
      skills,
      counts: {
        total: skills.length,
        user: userSkills.length,
        builtin: builtinSkills.length,
        enabled: skills.filter((item) => item.enabled !== false).length
      }
    };
  }

  if (operation === 'get') {
    const rawId = argValue('--skill-id') ?? argValue('--id');
    if (!rawId) throw new SkillStoreError('SKILL_ID_REQUIRED', 'missing --skill-id');
    const userCandidate = stripUserPrefix(rawId);
    let userSkill;
    try {
      userSkill = await getUserSkill(skillsDir, userCandidate);
    } catch (error) {
      if (!(error instanceof SkillStoreError && error.code === 'SKILL_ID_INVALID')) throw error;
    }
    if (userSkill) {
      return {
        ok: true,
        skill: toSkillDetail(userSkill, formatSkillMarkdown(userSkill))
      };
    }
    const builtin = findBuiltinSkill(rawId);
    if (builtin) {
      return {
        ok: true,
        skill: toSkillDetail(builtin)
      };
    }
    throw new SkillStoreError('SKILL_NOT_FOUND', `skill "${rawId}" not found`);
  }

  if (operation === 'create') {
    const instructionsFile = argValue('--instructions-file');
    const instructions = instructionsFile
      ? await readFile(instructionsFile, 'utf8')
      : argValue('--instructions');
    const overwrite = hasFlag('--overwrite') || parseBoolArg(argValue('--overwrite')) === true;
    const enabled = hasFlag('--disabled') ? false : parseBoolArg(argValue('--enabled'));
    const { skill, markdown, overwritten } = await createUserSkill(skillsDir, {
      id: argValue('--skill-id') ?? argValue('--id'),
      name: argValue('--name'),
      description: argValue('--description'),
      instructions,
      matches: parseListArg(argValue('--matches')),
      roles: parseListArg(argValue('--roles')),
      ...(enabled !== undefined ? { enabled } : {})
    }, { overwrite });
    return {
      ok: true,
      overwritten,
      skill: toSkillDetail(skill, markdown)
    };
  }

  if (operation === 'update') {
    const rawId = argValue('--skill-id') ?? argValue('--id');
    if (!rawId) throw new SkillStoreError('SKILL_ID_REQUIRED', 'missing --skill-id');
    const instructionsFile = argValue('--instructions-file');
    const instructions = instructionsFile
      ? await readFile(instructionsFile, 'utf8')
      : argValue('--instructions');
    const enabled = hasFlag('--disabled') ? false : parseBoolArg(argValue('--enabled'));
    const patch = {
      ...(argValue('--name') !== undefined ? { name: argValue('--name') } : {}),
      ...(argValue('--description') !== undefined ? { description: argValue('--description') } : {}),
      ...(instructions !== undefined ? { instructions } : {}),
      ...(argValue('--matches') !== undefined ? { matches: parseListArg(argValue('--matches')) } : {}),
      ...(argValue('--roles') !== undefined ? { roles: parseListArg(argValue('--roles')) } : {}),
      ...(enabled !== undefined ? { enabled } : {})
    };
    const { skill, markdown } = await updateUserSkill(skillsDir, stripUserPrefix(rawId), patch);
    return {
      ok: true,
      skill: toSkillDetail(skill, markdown)
    };
  }

  if (operation === 'delete') {
    const rawId = argValue('--skill-id') ?? argValue('--id');
    if (!rawId) throw new SkillStoreError('SKILL_ID_REQUIRED', 'missing --skill-id');
    const removed = await deleteUserSkill(skillsDir, stripUserPrefix(rawId));
    return {
      ok: true,
      deleted: true,
      skill: toSkillSummary(removed.skill)
    };
  }

  if (operation === 'import') {
    const filePath = argValue('--file');
    const rawMarkdown = filePath ? await readFile(filePath, 'utf8') : argValue('--markdown');
    if (typeof rawMarkdown !== 'string' || !rawMarkdown.trim()) {
      throw new SkillStoreError('SKILL_MARKDOWN_REQUIRED', 'provide --file PATH or --markdown TEXT');
    }
    if (Buffer.byteLength(rawMarkdown, 'utf8') > MAX_SKILL_FILE_BYTES) {
      throw new SkillStoreError('SKILL_TOO_LARGE', `SKILL.md exceeds ${MAX_SKILL_FILE_BYTES} bytes`);
    }
    const overwrite = hasFlag('--overwrite') || parseBoolArg(argValue('--overwrite')) === true;
    const { skill, markdown, overwritten } = await importUserSkillFromMarkdown(skillsDir, {
      markdown: rawMarkdown,
      id: argValue('--skill-id') ?? argValue('--id'),
      overwrite
    });
    return {
      ok: true,
      overwritten,
      skill: toSkillDetail(skill, markdown)
    };
  }

  throw new SkillStoreError('SKILL_OPERATION_UNSUPPORTED', `unsupported skill operation "${operation}"`);
}
