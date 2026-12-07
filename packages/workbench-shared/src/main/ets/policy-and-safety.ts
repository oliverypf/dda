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
  if (toolName === 'delete_file' || toolName === 'run_command' || toolName === 'edit_file' ||
    toolName === 'create_file' || toolName === 'rename_file' || toolName === 'sync_repo') {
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
    case 'ask_user': return '向用户澄清';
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
