#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertReleaseHarnessStore, isControlledRelease, resolveReleaseChannel } from './release-channel.mjs';
import { diagnoseThreadHistory, readThreadHistory, scanThreadDiagnosticErrors } from './thread-history-reader.mjs';
import { resolveStoreFile } from './platform/paths.mjs';

// Shared by index.mjs and the desktop's lightweight, read-only entry point.
// Never import the execution harness, model clients, or recovery controllers here.
export async function runHistoryCommand(command, args = process.argv.slice(3)) {
  const value = (name) => {
    for (let index = 0; index < args.length; index++) {
      if (args[index] === name) return args[index + 1]?.startsWith('--') ? undefined : args[index + 1];
      if (args[index].startsWith(`${name}=`)) return args[index].slice(name.length + 1);
    }
  };
  const operation = value('--operation') ?? 'list';
  if (command !== 'thread-events' && command !== 'diagnose' && !(value('--summary') === 'true'
    && (command === 'dashboard' || (command === 'thread' && ['list', 'get'].includes(operation))))) {
    throw new Error('HISTORY_READ_COMMAND_REQUIRED');
  }
  const releaseChannel = resolveReleaseChannel();
  const defaultPath = (name) => resolveStoreFile(name);
  const trajectoryPath = value('--trajectory-store') ?? process.env.DDA_TRAJECTORY_STORE ?? defaultPath('trajectory.jsonl');
  const scopedTrajectory = value('--trajectory-store') !== undefined || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const harnessPath = assertReleaseHarnessStore(value('--harness-event-store') ?? process.env.DDA_HARNESS_EVENT_STORE
    ?? (!scopedTrajectory ? defaultPath('hmcodex.db')
      : isControlledRelease(releaseChannel) && trajectoryPath ? `${trajectoryPath}.db` : undefined));
  const explicitThreadStore = value('--thread-store') !== undefined || Boolean(process.env.DDA_THREAD_STORE?.trim());
  const threadPath = value('--thread-store') ?? process.env.DDA_THREAD_STORE
    ?? (command !== 'thread' && scopedTrajectory && trajectoryPath ? `${trajectoryPath}.threads.json` : defaultPath('threads.json'));
  if (command === 'diagnose') {
    if (value('--list-errors') === 'true' || args.includes('--list-errors')) {
      return scanThreadDiagnosticErrors({
        harnessPath,
        threadPath,
        trajectoryPath,
        explicitThreadStore
      });
    }
    if (value('--rsi-summary') === 'true' || args.includes('--rsi-summary')) {
      const { aggregateCrossTaskRsi } = await import('./task-diagnostics.mjs');
      const parsedLimit = Number(value('--limit'));
      return aggregateCrossTaskRsi({
        harnessPath,
        threadPath,
        trajectoryPath,
        explicitThreadStore,
        workspaceRoot: value('--workspace'),
        ...(Number.isInteger(parsedLimit) && parsedLimit > 0 ? { limit: parsedLimit } : {})
      });
    }
    const threadId = value('--thread-id');
    const runId = value('--run-id');
    const titleQuery = value('--title');
    if (!threadId && !runId && !titleQuery) throw new Error('DIAGNOSE_TARGET_REQUIRED');
    if (value('--full') === 'true' || args.includes('--full')) {
      const { collectTaskDiagnosticBundle } = await import('./task-diagnostics.mjs');
      return collectTaskDiagnosticBundle({
        harnessPath,
        threadPath,
        trajectoryPath,
        explicitThreadStore,
        threadId,
        runId,
        titleQuery,
        includeOfflineReport: true
      });
    }
    return diagnoseThreadHistory({
      harnessPath,
      threadPath,
      trajectoryPath,
      explicitThreadStore,
      threadId,
      runId,
      titleQuery
    });
  }
  const listOnly = command === 'dashboard' || (command === 'thread' && operation === 'list');
  const threadId = value('--thread-id');
  if (!listOnly && !threadId) throw new Error('THREAD_ID_REQUIRED');
  const result = await readThreadHistory({ harnessPath, threadPath, trajectoryPath, explicitThreadStore,
    listOnly, summariesOnly: command === 'thread', threadId,
    limit: value('--limit') ?? 100, before: value('--before') });
  if (command !== 'dashboard') return result;
  return { ...result, summaryOnly: true, releaseChannel,
    execution: { ok: true, records: [] }, feedback: [], memories: [], dreams: [], plugins: [], pluginVersions: [],
    evolution: { proposals: [], reports: [], control: { enabled: true, changedAtMs: 0 } } };
}

async function runHistoryWorker() {
  const { createInterface } = await import('node:readline');
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) continue;
    let id;
    try {
      const request = JSON.parse(line);
      id = request?.id;
      const argv = Array.isArray(request?.args) ? request.args.map(String) : [];
      if (argv.length === 0) throw new Error('HISTORY_READ_COMMAND_REQUIRED');
      const result = await runHistoryCommand(argv[0], argv.slice(1));
      process.stdout.write(`${JSON.stringify({ id, ok: true, result })}\n`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stdout.write(`${JSON.stringify({ id, ok: false, error: message })}\n`);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--worker') {
    await runHistoryWorker();
  } else {
    try { console.log(JSON.stringify(await runHistoryCommand(process.argv[2]))); }
    catch (error) { console.log(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })); process.exitCode = 1; }
  }
}
