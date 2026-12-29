export const ACCESS_MODE_REQUIRE_APPROVAL: string = 'REQUIRE_APPROVAL';
export const ACCESS_MODE_FULL_ACCESS: string = 'FULL_ACCESS';

export interface AlwaysAllowRule {
  id: string;
  projectId: string;
  key: string;
  label: string;
  createdAtMs: number;
}

export interface TaskBudget {
  maxTokens?: number;
  maxToolRounds?: number;
  maxCost?: number;
}

export interface ExecutionRecord {
  id: string;
  kind: string; // 'intent' | 'approval' | 'lease'
  toolName: string;
  summary: string;
  status: string; // 'APPROVED' | 'DECLINED' | 'AUTO_ALLOWED' | 'COMPLETED' | 'FAILED' | 'REVOKED' | 'CANCELLED'
  reason: string;
  runId: string;
  projectId: string;
  createdAtMs: number;
  digest?: string;
}

export function toolRiskLevel(toolName: string): string {
  if (toolName === 'delete_file') {
    return 'HIGH';
  }
  return 'NORMAL';
}

export function canAlwaysAllowTool(toolName: string): boolean {
  return toolName !== 'delete_file';
}

export function toolActionLabel(toolName: string): string {
  switch (toolName) {
    case 'list_directory': return '浏览目录';
    case 'read_file': return '读取工作区文件';
    case 'create_file': return '创建文件';
    case 'edit_file': return '编辑文件';
    case 'delete_file': return '删除文件';
    case 'rename_file': return '重命名文件';
    case 'search_files': return '搜索文件内容';
    case 'find_files': return '查找工作区文件';
    case 'run_command': return '执行命令';
    case 'web_search': return '联网搜索';
    case 'web_fetch': return '抓取网页';
    case 'sync_repo': return '同步远端代码';
    case 'ocr_extract_text': return '离线 OCR 识图';
    case 'diagnose_task': return '诊断本地任务';
    case 'ask_user': return '向用户澄清';
    case 'schedule_list':
    case 'schedule.list': return '查看定时任务';
    case 'schedule_get':
    case 'schedule.get': return '读取定时任务详情';
    case 'schedule_create':
    case 'schedule.create': return '创建定时任务';
    case 'schedule_update':
    case 'schedule.update': return '更新定时任务';
    case 'schedule_delete':
    case 'schedule.delete': return '删除定时任务';
    case 'connector_list':
    case 'connector.list': return '查看连接器';
    case 'connector_call':
    case 'connector.call': return '调用外部连接器';
    case 'council_list':
    case 'council.list': return '查看专家团列表';
    case 'council_get':
    case 'council.get': return '读取专家团详情';
    case 'council_create':
    case 'council.create': return '创建专家团';
    case 'council_update':
    case 'council.update': return '更新专家团';
    case 'council_delete':
    case 'council.delete': return '删除专家团';
    case 'council_convene':
    case 'council.convene': return '召集专家团会诊';
    case 'council_read_transcript':
    case 'council.read_transcript': return '查阅专家团记录';
    case 'subagent_run_parallel':
    case 'subagent.run_parallel': return '并行子代理';
    case 'subagent_wait':
    case 'subagent.wait': return '等待子代理';
    case 'subagent_followup':
    case 'subagent.followup': return '追问子代理';
    case 'subagent_interrupt':
    case 'subagent.interrupt': return '中断子代理';
    case 'subagent_integrate':
    case 'subagent.integrate': return '合并子代理结果';
    case 'skill_list':
    case 'skill.list': return '查看技能列表';
    case 'skill_get':
    case 'skill.get': return '读取技能详情';
    case 'skill_create':
    case 'skill.create': return '创建技能';
    case 'skill_update':
    case 'skill.update': return '更新技能';
    case 'skill_delete':
    case 'skill.delete': return '删除技能';
    case 'memory_search':
    case 'memory.search': return '搜索记忆';
    case 'memory_list':
    case 'memory.list': return '查看记忆列表';
    case 'memory_get':
    case 'memory.get': return '读取知识条目';
    case 'memory_write':
    case 'memory.write': return '保存记忆';
    case 'memory_update':
    case 'memory.update': return '更新记忆';
    case 'memory_retract':
    case 'memory.retract': return '停用记忆';
    case 'read_many_files':
    case 'workspace.read_many': return '批量读取工作区文件';
    case 'focus_file':
    case 'workspace.focus': return '定位源码片段';
    case 'file_diff':
    case 'file.diff': return '查看文件差异';
    case 'repo_overview':
    case 'workspace.repo_overview': return '查看仓库结构概览';
    case 'workspace_impact':
    case 'workspace.impact': return '分析代码引用与影响面';
    case 'task_plan':
    case 'task.plan': return '更新开发计划';
    case 'inspect_binary':
    case 'workspace.inspect_binary': return '检查二进制文件';
    case 'kernel_exec':
    case 'kernel.exec': return '代码 cell';
    case 'browser_open':
    case 'browser.open': return '打开网页';
    case 'browser_interact':
    case 'browser.interact': return '交互操作网页';
    case 'presentation_plan_storyline':
    case 'presentation.plan_storyline': return '推演方案大纲';
    case 'presentation_build':
    case 'presentation.build': return '生成演示文稿';
    case 'presentation_patch':
    case 'presentation.patch': return '局部微调演示文稿';
    case 'presentation_inspect':
    case 'presentation.inspect': return '查看演示文稿细节';
    case 'presentation_inspect_sketch':
    case 'presentation.inspect_sketch': return '解析草图结构';
    case 'presentation_content_review':
    case 'presentation.content_review': return '内容红军评审演示文稿';
    case 'presentation_visual_review':
    case 'presentation.visual_review': return '视觉审校演示文稿';
    case 'diagram_build':
    case 'diagram.build': return '生成方案图';
    case 'diagram_patch':
    case 'diagram.patch': return '局部微调方案图';
    case 'diagram_inspect':
    case 'diagram.inspect': return '查看方案图结构';
    case 'diagram_visual_review':
    case 'diagram.visual_review': return '视觉审校方案图';
    case 'drama_inspect':
    case 'drama.inspect': return '查看短剧分镜结构';
    case 'drama_plan_script':
    case 'drama.plan_script': return '推演短剧分幕剧本';
    case 'drama_character_bible':
    case 'drama.character_bible': return '查阅短剧角色档案';
    case 'drama_build':
    case 'drama.build': return '生成短剧视频';
    case 'drama_patch':
    case 'drama.patch': return '局部微调短剧';
    case 'drama_script_review':
    case 'drama.script_review': return '主编审校短剧台词';
    case 'drama_visual_review':
    case 'drama.visual_review': return '视觉审校人物一致性';
    default: return toolName || '工具调用';
  }
}

export function describeExecutionRecord(record: ExecutionRecord): string {
  const kindLabel = record.kind === 'intent' ? '动作请求' : record.kind === 'lease' ? '一次性授权' : '审批请求';
  const statusLabel = record.status === 'APPROVED' ? '已批准' :
    record.status === 'AUTO_ALLOWED' ? '规则自动放行' :
    record.status === 'DECLINED' ? '已拒绝' :
    record.status === 'REVOKED' ? '已撤销' :
    record.status === 'CANCELLED' ? '已取消' :
    record.status === 'FAILED' ? '执行失败' : '已完成';
  return kindLabel + ' · ' + toolActionLabel(record.toolName) + ' · ' + statusLabel;
}
