const DIRECT_PACKAGE_MANAGERS = new Set([
  'winget', 'choco', 'scoop', 'apt', 'apt-get', 'brew', 'dnf', 'yum', 'zypper',
  'pip', 'pip3', 'pipx', 'uv', 'npm', 'pnpm', 'yarn', 'bun', 'gem', 'cargo', 'go', 'dotnet', 'conda', 'mamba'
]);
const SHELL_WRAPPERS = new Set(['powershell', 'pwsh', 'cmd', 'bash', 'sh']);
const DRY_RUN_FLAG_RE = /(?:^|[\s"'`])(?:--(?:help|dry-run|simulate|what-if|download-only)|-whatif|-h|\/\?)(?=$|[\s"'`])/iu;
const SHELL_PACKAGE_MANAGER_INSTALL_RE = /\b(?:winget|choco|scoop|apt(?:-get)?|brew|dnf|yum|zypper|pip3?|pipx|uv(?:\s+(?:tool|pip))?|npm|pnpm|yarn(?:\s+global)?|bun|gem|cargo|go|dotnet\s+tool|conda|mamba)(?:\.exe)?\s+(?:install|add)\b|\bmsiexec(?:\.exe)?\b[^\r\n]*\s\/i\b/iu;
const SHELL_SCRIPT_INSTALL_RE = /\b(?:irm|invoke-restmethod|invoke-webrequest|iwr|curl(?:\.exe)?|wget(?:\.exe)?)\b[^\r\n]*install[^\r\n]*\|\s*(?:iex|invoke-expression|sh|bash|pwsh|powershell)\b|(?:^|[\\/\s"'`&])install\.(?:ps1|sh|cmd|bat)\b|\binstall-skill\b/iu;
const SHELL_BINARY_COPY_RE = /\b(?:copy-item|move-item|expand-archive|extracttodirectory|cp|mv|install)\b/iu;
const SHELL_INSTALL_TARGET_RE = /(?:\.local[\\/]bin\b|program files|appdata[\\/](?:local|roaming)[\\/]|\/usr\/local\/bin\b|\/opt\/|bin[\\/][^\\/\s"'`]+\.exe\b)/iu;

const isShellInstallCommand = (cmd, args, namedPackage) => {
  if (!SHELL_WRAPPERS.has(cmd)) return false;
  const script = args.join(' ');
  if (!script.trim() || DRY_RUN_FLAG_RE.test(script)) return false;
  if (namedPackage && !script.toLowerCase().includes(namedPackage)) return false;
  if (SHELL_PACKAGE_MANAGER_INSTALL_RE.test(script)) return true;
  if (SHELL_SCRIPT_INSTALL_RE.test(script)) return true;
  return SHELL_BINARY_COPY_RE.test(script) && SHELL_INSTALL_TARGET_RE.test(script);
};

// Only tool receipts from this run can establish that an installation occurred.
export function installationEvidenceGap(goal, actions, { required } = {}) {
  if (required === false) return undefined;
  const instruction = String(goal ?? '').trim();
  const requestsInstall = /^(?:(?:请|麻烦|帮我|帮忙|给我|直接|现在|需要|重新|在(?:这台|本)[^，。]{0,12})\s*)*安装\s*\S/iu.test(instruction)
    || /^(?:please\s+)?(?:install|reinstall)\s+\S/iu.test(instruction)
    || /(?:需要|帮我|请|给我)安装[^。！？\n]*(?:软件|查看器|客户端|应用|浏览器)/u.test(instruction);
  if (required !== true && (!requestsInstall || /(?:[?？]$|安装(?:说明|教程|指南|方法|步骤|失败|报错|了吗)|不要安装|无需安装|不用安装|是否安装|需要安装吗|怎么|如何|how (?:can|do|to)|instructions|guide)/iu.test(instruction))) return undefined;
  const namedPackage = /(?:安装\s*|\binstall\s+)([a-z0-9][a-z0-9._+-]*)[。!！]?$/iu.exec(instruction)?.[1]?.toLowerCase();
  const installed = actions.some(action => {
    if (action.state !== 'SUCCEEDED' || action.invocationAttempted === false || action.name !== 'shell.execute') return false;
    const cmd = String(action.command ?? '').split(/[\\/]/u).at(-1).replace(/\.exe$/iu, '').toLowerCase();
    const args = Array.isArray(action.args) ? action.args.map(String) : [];
    if (args.some(arg => /^(?:--(?:help|dry-run|simulate|what-if|download-only)|-h|\/\?)$/iu.test(arg))) return false;
    if (['apt', 'apt-get'].includes(cmd) && args.includes('-s')) return false;
    if (args.at(-1) === '--version') return false;
    if (isShellInstallCommand(cmd, args, namedPackage)) return true;
    if (namedPackage && !args.some(arg => arg.toLowerCase().includes(namedPackage))) return false;
    return (DIRECT_PACKAGE_MANAGERS.has(cmd) && (args.includes('install') || (['yarn', 'bun'].includes(cmd) && args.includes('add'))))
      || (cmd === 'msiexec' && args.some(arg => /^\/i$/iu.test(arg)));
  });
  return installed ? undefined : 'No successful software installation was observed.';
}

const VISUAL_NON_READONLY_ACTION_RE = /(?:修改|改动|编辑|重构|修复|修一下|实现|新增|增加|添加|删除|移除|写入|创建|生成|制作|导出|保存|编译|构建|打包|运行|执行|测试|安装|卸载|部署|提交|推送|拉取|搜索|检索|联网|读取[^\n。！？?]{0,12}(?:文件|代码|源码|日志)|查看[^\n。！？?]{0,12}(?:代码|源码|日志|仓库|目录)|仓库|项目代码|\b(?:edit|modify|patch|fix|implement|refactor|create|write|delete|remove|generate|export|save|build|compile|run|execute|test|install|uninstall|deploy|commit|push|pull|search|fetch|browse|read\s+(?:the\s+)?(?:file|code|source|log)|check\s+(?:the\s+)?(?:repo|codebase|file|log))\b)/iu;
const VISUAL_REFERENCE_RE = /(?:(?:这|该|那)?(?:张|幅|份|个)?(?:图片|截图|照片|画面|界面)|图里|图中|图上|\b(?:this|the|attached)\s+(?:image|screenshot|picture|photo|screen)\b)/iu;
const VISUAL_INSPECTION_QUERY_RE = /(?:有什么|是什么|写了什么|显示|内容|说明|解释|分析|描述|看看|看一下|识别|提取|列出|总结|翻译|对比|哪里|怎么回事|报错|设置项|选项|[?？]|\b(?:what|which|where|describe|explain|analy[sz]e|summarize|list|read|extract|transcribe|translate|show|say|contain|tell\s+me)\b)/iu;

export function directResponseSatisfied(prompt, answer, images, actions) {
  if (actions.length || !answer?.trim()) return false;
  const trimmedPrompt = String(prompt ?? '').trim();
  const trimmedAnswer = answer.trim();
  const exact = /^(?:please\s+)?(?:reply|respond|answer|say)(?:\s+(?:only|exactly|with))*\s+["“]?([^"”\n]{1,120})["”]?$/iu.exec(trimmedPrompt)
    ?? /^(?:请)?(?:只|仅)?(?:回复|回答|输出)[：:\s]*[“"]?([^”"\n]{1,120})[”"]?$/u.exec(trimmedPrompt);
  if (exact && trimmedAnswer === exact[1].trim()) return true;
  if (!images.length || /(?:无法|不能|未能)(?:查看|读取|看到|分析)(?:这张|该|所附)?(?:图|截图)|\b(?:can(?:not|'t)|unable to) (?:see|view|access|analy[sz]e) (?:the |this )?(?:image|screenshot)/iu.test(answer)) return false;
  if (/^(?:(?:图片|截图)?已(?:收到|识别)(?:粘贴|所附)?(?:的)?(?:图片|截图)?|(?:image|screenshot) (?:received|ok)|(?:ok|好的))[。.!！\s]*$/iu.test(trimmedAnswer)) return false;
  if (/^(?:请结合所附图片分析并处理。|(?:请)?(?:分析|描述|解释)(?:一下)?这(?:张|幅)(?:截图|图片|照片)[。！]?)$/u.test(trimmedPrompt)) return true;
  return VISUAL_REFERENCE_RE.test(trimmedPrompt)
    && VISUAL_INSPECTION_QUERY_RE.test(trimmedPrompt)
    && !VISUAL_NON_READONLY_ACTION_RE.test(trimmedPrompt);
}
