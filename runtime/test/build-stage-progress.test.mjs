import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createOutputLineForwarder, parseBuildStageProgressLine } from '../src/platform/build-stage-progress.mjs';
import { RestrictedWindowsExecutor } from '../src/restricted-windows-executor.mjs';
import { ACTIONS, CAPABILITIES, RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';

test('createOutputLineForwarder splits chunked UTF-8 lines, flushes remainder, and isolates listener errors', () => {
  const seen = [];
  const forwarder = createOutputLineForwarder((line) => {
    seen.push(line);
    if (line === 'boom') throw new Error('observer error');
  });
  forwarder.push(Buffer.from('first '));
  forwarder.push(Buffer.from('line\r\nboom\n  \nlast'));
  assert.deepEqual(seen, ['first line', 'boom']);
  forwarder.flush();
  assert.deepEqual(seen, ['first line', 'boom', 'last']);
});

test('parseBuildStageProgressLine maps structured DDA_BUILD_STAGE and Tauri/Cargo/NSIS milestones', () => {
  assert.deepEqual(
    parseBuildStageProgressLine('DDA_BUILD_STAGE {"version":1,"stage":"build_lock","status":"waiting","holderPid":15212}'),
    {
      stage: 'build_lock.waiting',
      label: '等待另一构建任务释放锁 (PID 15212)…',
      holderPid: 15212
    }
  );
  assert.deepEqual(
    parseBuildStageProgressLine('DDA_BUILD_STAGE {"version":1,"stage":"build_lock","status":"acquired","waitedMs":118400}'),
    {
      stage: 'build_lock.acquired',
      label: '已获取构建锁（排队 118s），开始构建…',
      waitedMs: 118400
    }
  );
  assert.deepEqual(
    parseBuildStageProgressLine('DDA_BUILD_STAGE {"version":1,"stage":"version_bump","status":"completed","next":"0.1.12"}'),
    {
      stage: 'version_bump',
      label: '已更新安装包版本至 v0.1.12'
    }
  );
  assert.deepEqual(
    parseBuildStageProgressLine('DDA_BUILD_STAGE {"version":1,"stage":"tauri_bundle","status":"started","bundles":["nsis"]}'),
    {
      stage: 'tauri_bundle',
      label: '源码未变动，正在直接打包安装包…'
    }
  );
  assert.deepEqual(
    parseBuildStageProgressLine('Running beforeBuildCommand `npm run build`'),
    { stage: 'frontend_build', label: '正在构建前端资源 (tsc / vite)…' }
  );
  assert.deepEqual(
    parseBuildStageProgressLine('   Compiling dda-desktop v0.1.11 (C:\\work\\desktop\\src-tauri)'),
    { stage: 'cargo_compile', label: '正在编译 Rust 桌面主程序…' }
  );
  assert.deepEqual(
    parseBuildStageProgressLine('    Finished `release` profile [optimized] target(s) in 32.10s'),
    { stage: 'cargo_finished', label: 'Rust 编译完成，准备后续打包…' }
  );
  assert.deepEqual(
    parseBuildStageProgressLine('    Bundling dda_0.1.11_x64-setup.exe'),
    { stage: 'nsis_bundle', label: '正在压缩并生成 NSIS 安装包…' }
  );
  assert.equal(parseBuildStageProgressLine('ordinary log output'), undefined);
  assert.equal(parseBuildStageProgressLine('DDA_BUILD_STAGE {invalid json'), undefined);
});

test('RestrictedWindowsExecutor streams stdout lines to onOutputLine while child runs', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-progress-exec-'));
  try {
    const observed = [];
    const monitor = new RuntimeSafetyMonitor({
      workspaceRoot: workspace,
      allowedCommands: ['node']
    });
    const executor = new RestrictedWindowsExecutor({
      monitor,
      onOutputLine: ({ stream, line, action, command }) => {
        observed.push({ stream, line, action, command });
      }
    });
    const lease = monitor.issueLease({
      capabilities: [CAPABILITIES.SHELL],
      commands: ['node'],
      maxUses: 1
    });
    const result = await executor.execute(
      ACTIONS.SHELL,
      {
        command: 'node',
        args: ['-e', 'console.log(\'DDA_BUILD_STAGE {"version":1,"stage":"prereq","status":"started"}\'); console.log(\'done\');']
      },
      { lease }
    );
    assert.equal(result.ok, true);
    assert.ok(observed.some((entry) =>
      entry.stream === 'stdout'
      && entry.action === ACTIONS.SHELL
      && entry.command === 'node'
      && parseBuildStageProgressLine(entry.line)?.stage === 'prereq'
    ));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
