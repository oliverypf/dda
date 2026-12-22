const MAX_LINE_BUFFER_CHARS = 4096;

/**
 * Split streamed UTF-8 chunks into bounded lines and forward each trimmed
 * non-empty line to `onLine`. Callback exceptions are swallowed so progress
 * observation can never interfere with process execution.
 */
export function createOutputLineForwarder(onLine) {
  if (typeof onLine !== 'function') {
    return { push() {}, flush() {} };
  }
  let buffer = '';
  const emit = (rawLine) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    try {
      onLine(trimmed);
    } catch {
      // Non-fatal: progress observer must not disrupt command execution.
    }
  };
  return {
    push(chunk) {
      if (chunk === undefined || chunk === null) return;
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      if (!text) return;
      buffer += text;
      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex >= 0) {
        emit(buffer.slice(0, newlineIndex));
        buffer = buffer.slice(newlineIndex + 1);
        newlineIndex = buffer.indexOf('\n');
      }
      if (buffer.length > MAX_LINE_BUFFER_CHARS) {
        emit(buffer);
        buffer = '';
      }
    },
    flush() {
      if (!buffer) return;
      const remaining = buffer;
      buffer = '';
      emit(remaining);
    }
  };
}

const formatWaitSeconds = (waitedMs) => {
  if (!Number.isFinite(waitedMs) || waitedMs < 500) return '';
  const seconds = Math.max(1, Math.round(waitedMs / 1000));
  return `${seconds}s`;
};

/**
 * Recognize structured `DDA_BUILD_STAGE` lines and key Tauri/Cargo/NSIS
 * milestones from build stdout/stderr, returning a concise user-facing
 * progress descriptor or `undefined` for ordinary log lines.
 */
export function parseBuildStageProgressLine(line) {
  if (typeof line !== 'string') return undefined;
  const trimmed = line.trim();
  if (!trimmed) return undefined;

  const stageMatch = /^DDA_BUILD_STAGE\s+(\{.*\})$/u.exec(trimmed);
  if (stageMatch) {
    let data;
    try {
      data = JSON.parse(stageMatch[1]);
    } catch {
      return undefined;
    }
    if (!data || typeof data !== 'object') return undefined;
    const stage = typeof data.stage === 'string' ? data.stage : '';
    const status = typeof data.status === 'string' ? data.status : '';
    if (!stage || !status) return undefined;

    if (stage === 'build_lock' && status === 'waiting') {
      const holderPid = Number.isInteger(data.holderPid) && data.holderPid > 0 ? data.holderPid : undefined;
      return {
        stage: 'build_lock.waiting',
        label: holderPid
          ? `等待另一构建任务释放锁 (PID ${holderPid})…`
          : '等待另一构建任务释放锁…',
        ...(holderPid ? { holderPid } : {})
      };
    }
    if (stage === 'build_lock' && status === 'acquired') {
      const waitedMs = Number.isFinite(data.waitedMs) ? Math.max(0, Math.round(data.waitedMs)) : undefined;
      const waitLabel = formatWaitSeconds(waitedMs);
      return {
        stage: 'build_lock.acquired',
        label: waitLabel ? `已获取构建锁（排队 ${waitLabel}），开始构建…` : '已获取构建锁，开始构建…',
        ...(waitedMs !== undefined ? { waitedMs } : {})
      };
    }
    if (stage === 'prereq' && status === 'started') {
      return { stage: 'prereq', label: '正在检查构建前置依赖…' };
    }
    if (stage === 'target_prep' && status === 'started') {
      return { stage: 'target_prep', label: '正在准备构建目标文件…' };
    }
    if (stage === 'version_bump' && status === 'completed') {
      const next = typeof data.next === 'string' && data.next.trim() ? data.next.trim() : '';
      return {
        stage: 'version_bump',
        label: next ? `已更新安装包版本至 v${next}` : '已更新安装包版本号'
      };
    }
    if (stage === 'frontend_build' && status === 'started') {
      return { stage: 'frontend_build', label: '正在构建前端资源 (tsc / vite)…' };
    }
    if (stage === 'tauri_build' && status === 'started') {
      const hasBundles = Array.isArray(data.bundles) && data.bundles.length > 0;
      return {
        stage: 'tauri_build',
        label: hasBundles ? '正在编译桌面程序并打包安装包…' : '正在编译桌面程序…'
      };
    }
    if (stage === 'tauri_bundle' && status === 'started') {
      return { stage: 'tauri_bundle', label: '源码未变动，正在直接打包安装包…' };
    }
    if (stage === 'stage_only' && status === 'started') {
      return { stage: 'stage_only', label: '源码未变动，正在复用已有可执行文件…' };
    }
    if (stage === 'sync_outputs' && status === 'started') {
      return { stage: 'sync_outputs', label: '正在同步构建产物到工作区…' };
    }
    if (stage === 'stage_desktop' && status === 'started') {
      return { stage: 'stage_desktop', label: '正在整理本地运行目录…' };
    }
    return undefined;
  }

  if (/\bRunning\s+beforeBuildCommand\b/u.test(trimmed)) {
    return { stage: 'frontend_build', label: '正在构建前端资源 (tsc / vite)…' };
  }
  if (/^\s*Compiling\s+dda[-_]desktop(?:_lib)?\b/u.test(trimmed)) {
    return { stage: 'cargo_compile', label: '正在编译 Rust 桌面主程序…' };
  }
  if (/^\s*Finished\s+`?(?:release|dev)`?\s+profile\b/u.test(trimmed)) {
    return { stage: 'cargo_finished', label: 'Rust 编译完成，准备后续打包…' };
  }
  if (/\bBundling\s+\S+\.(?:exe|msi)\b|\bRunning\s+makensis\b/iu.test(trimmed)) {
    return { stage: 'nsis_bundle', label: '正在压缩并生成 NSIS 安装包…' };
  }
  return undefined;
}
