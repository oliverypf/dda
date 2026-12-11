import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { persistJsonFile } from '../persistent-json-store.mjs';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Tracks processes this application started. Reclaim only consults that
 * record and an identity marker owned by the child; it never scans the system
 * process table.
 */
export function createProcessSupervisor({ platform = process.platform, registryPath } = {}) {
  const records = new Map();
  const exitedResults = new Map();
  const ownerId = randomUUID();
  let persistChain = Promise.resolve();

  const persist = () => {
    if (!registryPath) return Promise.resolve();
    const run = async () => {
      const snapshot = [...records.values()].map((record) => ({
        ownerId,
        processId: record.processId,
        pid: record.pid,
        pgid: record.pgid,
        startedAtMs: record.startedAtMs,
        marker: record.marker,
        commandDigest: record.commandDigest,
        workspace: record.workspace,
        runId: record.runId,
        cancelState: record.cancelState
      }));
      await mkdir(dirname(registryPath), { recursive: true, mode: 0o700 });
      await persistJsonFile(registryPath, { schemaVersion: '1.0', processes: snapshot }, {
        merge: (existing, incoming) => {
          const prior = Array.isArray(existing?.processes) ? existing.processes : [];
          const ownIds = new Set(snapshot.map((record) => record.processId));
          return {
            schemaVersion: '1.0',
            processes: [
              ...prior.filter((record) => record?.ownerId !== ownerId && !ownIds.has(record?.processId)),
              ...incoming.processes
            ]
          };
        }
      });
    };
    const next = persistChain.then(run, run);
    persistChain = next.catch(() => undefined);
    return next;
  };

  return {
    records,
    spawn(spec = {}) {
      if (typeof spec.executable !== 'string' || !spec.executable || !Array.isArray(spec.argv)) {
        throw new Error('PROCESS_SPEC_INVALID');
      }
      const detached = platform !== 'win32';
      const marker = typeof spec.marker === 'string' && spec.marker
        ? `${spec.marker}#${randomUUID()}`
        : undefined;
      const child = spawn(spec.executable, spec.argv, {
        cwd: spec.cwd,
        env: { ...(spec.env ?? process.env), ...(marker ? { DDA_PROCESS_MARKER: marker } : {}) },
        detached,
        stdio: spec.stdio ?? ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false
      });
      const record = {
        processId: spec.processId ?? randomUUID(),
        pid: child.pid,
        pgid: detached ? child.pid : undefined,
        startedAtMs: Date.now(),
        workspace: spec.workspace,
        runId: spec.runId,
        commandDigest: spec.commandDigest,
        timeoutMs: spec.timeoutMs,
        marker,
        cancelState: 'RUNNING',
        child
      };
      records.set(record.processId, record);
      child.once('exit', (exitCode, signal) => {
        if (record.cancelState === 'RUNNING') record.cancelState = 'EXITED';
        exitedResults.set(record.processId, { exitCode, signal });
        while (exitedResults.size > 64) exitedResults.delete(exitedResults.keys().next().value);
        if (records.delete(record.processId)) {
          void persist().catch(() => undefined);
        }
      });
      void persist().catch(() => undefined);
      return record;
    },
    async cancel(processId, reason = 'USER_REQUESTED') {
      const record = records.get(processId);
      if (!record) return { ok: false, code: 'PROCESS_NOT_FOUND' };
      record.cancelState = 'CANCEL_REQUESTED';
      record.cancelReason = reason;
      await persist().catch(() => undefined);
      return { ok: true, processId, reason, state: 'UNKNOWN_UNTIL_TERMINAL_EVENT' };
    },
    async terminateGroup(processId, graceMs = 2000) {
      const record = records.get(processId);
      if (!record?.pid) return;
      record.cancelState = 'TERMINATING';
      const pid = record.pid;
      if (platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
        record.child.kill('SIGTERM');
      } else if (!record.pgid) {
        record.child.kill('SIGTERM');
      } else {
        try { process.kill(-pid, 'SIGTERM'); } catch { record.child.kill('SIGTERM'); }
      }
      await Promise.race([
        new Promise((resolve) => record.child.once('exit', resolve)),
        delay(graceMs).then(() => {
          if (platform !== 'win32' && record.pgid) {
            try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
          } else {
            record.child.kill('SIGKILL');
          }
        })
      ]);
      record.cancelState = 'TERMINATED';
      records.delete(processId);
      await persist().catch(() => undefined);
    },
    wait(processId) {
      const record = records.get(processId);
      if (!record) {
        const exited = exitedResults.get(processId);
        if (exited) return persistChain.then(() => exited);
        return Promise.reject(new Error('PROCESS_NOT_FOUND'));
      }
      if (record.child.exitCode !== null || record.child.signalCode !== null) {
        return persistChain.then(() => ({ exitCode: record.child.exitCode, signal: record.child.signalCode }));
      }
      return new Promise((resolve, reject) => {
        record.child.once('exit', (exitCode, signal) => {
          void persistChain.then(() => resolve({ exitCode, signal }));
        });
        record.child.once('error', reject);
      });
    },
    flush() {
      return persistChain;
    }
  };
}

async function processIdentityMatches(pid, marker) {
  try {
    const environment = (await readFile(`/proc/${pid}/environ`, 'utf8')).split('\0');
    if (environment.includes(`DDA_PROCESS_MARKER=${marker}`)) return true;
  } catch {
    // Older records do not have an environment marker. Fall back to an exact
    // argv token so a path that merely contains the marker cannot match.
  }
  try {
    const argv = (await readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0').filter(Boolean);
    return argv.includes(marker);
  } catch {
    return false;
  }
}

const isPidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
};

export async function reclaimRecordedProcesses(registryPath, {
  graceMs = 500,
  now = Date.now(),
  maxAgeMs = 24 * 60 * 60 * 1000,
  platform = process.platform
} = {}) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(registryPath, 'utf8'));
  } catch {
    return { reclaimed: [] };
  }
  const processes = Array.isArray(parsed?.processes) ? parsed.processes : [];
  const reclaimed = [];
  const prunedIds = new Set();
  const remaining = [];
  for (const record of processes) {
    if (!Number.isInteger(record?.pid) || record.pid <= 1 || typeof record.marker !== 'string' || !record.marker) {
      if (record?.processId) prunedIds.add(record.processId);
      continue;
    }
    if (!Number.isInteger(record.startedAtMs) || now - record.startedAtMs > maxAgeMs || now + 60_000 < record.startedAtMs) {
      if (record?.processId) prunedIds.add(record.processId);
      continue;
    }
    if (platform !== 'linux') {
      if (!isPidAlive(record.pid)) {
        if (record?.processId) prunedIds.add(record.processId);
        continue;
      }
      remaining.push(record);
      continue;
    }
    if (!await processIdentityMatches(record.pid, record.marker)) {
      if (!isPidAlive(record.pid)) {
        if (record?.processId) prunedIds.add(record.processId);
        continue;
      }
      remaining.push(record);
      continue;
    }
    const signalTarget = record.pgid && record.pgid === record.pid ? -record.pid : record.pid;
    try { process.kill(signalTarget, 'SIGTERM'); } catch {
      if (record?.processId) prunedIds.add(record.processId);
      continue;
    }
    await delay(graceMs);
    try { process.kill(signalTarget, 0); process.kill(signalTarget, 'SIGKILL'); } catch { /* exited */ }
    reclaimed.push({ pid: record.pid, processId: record.processId });
    prunedIds.add(record.processId);
  }
  if (reclaimed.length > 0 || prunedIds.size > 0 || remaining.length !== processes.length) {
    await persistJsonFile(registryPath, { schemaVersion: '1.0', processes: remaining }, {
      merge: (existing) => ({
        schemaVersion: '1.0',
        processes: (Array.isArray(existing?.processes) ? existing.processes : [])
          .filter((record) => record?.processId && !prunedIds.has(record.processId) && Number.isInteger(record?.pid) && record.pid > 1)
      })
    }).catch(() => undefined);
  }
  return { reclaimed };
}
