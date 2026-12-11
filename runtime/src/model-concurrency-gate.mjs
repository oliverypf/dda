import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync } from 'node:fs';
import { mkdir, open, readFile, rename, stat, unlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createPlatformPaths } from './platform/paths.mjs';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const clampInt = (raw, fallback, { min = 0, max = 16 } = {}) => {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
};

export const isLoopbackHost = (hostname) => {
  const normalized = String(hostname ?? '').trim().toLowerCase();
  if (!normalized) return false;
  if (LOOPBACK_HOSTS.has(normalized)) return true;
  return normalized.startsWith('127.');
};

const defaultSlotRoot = () => {
  const configured = typeof process.env.DDA_MODEL_SLOT_DIR === 'string' ? process.env.DDA_MODEL_SLOT_DIR.trim() : '';
  if (configured) return configured;
  const dataDir = createPlatformPaths(process.env).dataDir();
  return join(dataDir || join(tmpdir(), 'hmcodex'), 'model-slots');
};

const hostKeyForEndpoint = (endpoint) => {
  try {
    const parsed = new URL(endpoint);
    const hostPort = `${parsed.hostname.toLowerCase()}:${parsed.port || (parsed.protocol === 'https:' ? '443' : '80')}`;
    const label = parsed.hostname.toLowerCase().replace(/[^a-z0-9.-]+/gu, '_').slice(0, 40) || 'host';
    const digest = createHash('sha256').update(hostPort).digest('hex').slice(0, 12);
    return { hostname: parsed.hostname, dirName: `${label}-${digest}`, hostPort };
  } catch {
    const digest = createHash('sha256').update(String(endpoint ?? 'unknown')).digest('hex').slice(0, 12);
    return { hostname: '', dirName: `endpoint-${digest}`, hostPort: 'unknown' };
  }
};

const isPidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
};

const tryReclaimStaleSlot = async (slotPath, staleMs) => {
  let info;
  try {
    info = await stat(slotPath);
  } catch {
    return false;
  }
  const ageMs = Date.now() - info.mtimeMs;
  if (ageMs >= staleMs) {
    await unlink(slotPath).catch(() => {});
    return true;
  }
  let raw = '';
  try {
    raw = await readFile(slotPath, 'utf8');
  } catch {
    return false;
  }
  if (!raw.trim()) {
    // Another process may be between open('wx') and write(); only reclaim empty files after 2s.
    if (ageMs >= 2000) {
      await unlink(slotPath).catch(() => {});
      return true;
    }
    return false;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    if (ageMs >= 2000) {
      await unlink(slotPath).catch(() => {});
      return true;
    }
    return false;
  }
  if (Number.isInteger(parsed?.pid) && parsed.pid > 0 && !isPidAlive(parsed.pid)) {
    await unlink(slotPath).catch(() => {});
    return true;
  }
  return false;
};

const noopRelease = async () => {};

const DEFAULT_MODEL_MAX_CONCURRENCY = 4;
const MAX_RATE_LIMIT_COOLDOWN_MS = 60_000;

const readCooldownRemainingMs = async (slotDir) => {
  try {
    const raw = await readFile(join(slotDir, 'cooldown.json'), 'utf8');
    const parsed = JSON.parse(raw);
    const until = Number(parsed?.cooldownUntilMs);
    if (!Number.isFinite(until)) return 0;
    return Math.min(MAX_RATE_LIMIT_COOLDOWN_MS, Math.max(0, until - Date.now()));
  } catch {
    return 0;
  }
};

/**
 * Record a short cross-process cooldown for an endpoint host after an HTTP 429
 * so concurrent tasks pause instead of piling onto a rate-limited gateway.
 */
export async function noteModelRateLimit(endpoint, waitMs, options = {}) {
  const durationMs = Math.min(MAX_RATE_LIMIT_COOLDOWN_MS, Math.max(0, Math.round(Number(waitMs) || 0)));
  if (durationMs <= 0) return;

  const { hostname, dirName, hostPort } = hostKeyForEndpoint(endpoint);
  const hasExplicitSlotDir = Boolean(options.slotDir || (typeof process.env.DDA_MODEL_SLOT_DIR === 'string' && process.env.DDA_MODEL_SLOT_DIR.trim()));
  if (isLoopbackHost(hostname) && !options.forceLoopback && !hasExplicitSlotDir) {
    return;
  }

  const slotDir = join(options.slotDir || defaultSlotRoot(), dirName);
  const cooldownPath = join(slotDir, 'cooldown.json');
  const nextUntil = Date.now() + durationMs;
  try {
    await mkdir(slotDir, { recursive: true });
    const currentRemaining = await readCooldownRemainingMs(slotDir);
    if (Date.now() + currentRemaining >= nextUntil) return;
    const tempPath = `${cooldownPath}.${process.pid}.${randomUUID()}.tmp`;
    const handle = await open(tempPath, 'wx');
    try {
      await handle.writeFile(JSON.stringify({
        cooldownUntilMs: nextUntil,
        host: hostPort,
        pid: process.pid,
        updatedAtMs: Date.now()
      }), 'utf8');
    } finally {
      await handle.close().catch(() => {});
    }
    try {
      await rename(tempPath, cooldownPath);
    } catch (renameError) {
      await unlink(tempPath).catch(() => {});
      throw renameError;
    }
  } catch {
    // Cooldown coordination is best-effort; never fail a request if disk write fails.
  }
}

export const resolveModelMaxConcurrency = (options = {}) => (
  options.maxConcurrency !== undefined
    ? clampInt(options.maxConcurrency, DEFAULT_MODEL_MAX_CONCURRENCY, { min: 0, max: 16 })
    : clampInt(process.env.DDA_MODEL_MAX_CONCURRENCY, DEFAULT_MODEL_MAX_CONCURRENCY, { min: 0, max: 16 })
);

/**
 * Cross-process file-lock semaphore limiting concurrent model HTTP requests per endpoint host.
 */
export async function acquireModelSlot(endpoint, options = {}) {
  const signal = options.signal;
  signal?.throwIfAborted?.();
  const maxConcurrency = resolveModelMaxConcurrency(options);
  if (maxConcurrency <= 0) return noopRelease;

  const { hostname, dirName, hostPort } = hostKeyForEndpoint(endpoint);
  const hasExplicitSlotDir = Boolean(options.slotDir || (typeof process.env.DDA_MODEL_SLOT_DIR === 'string' && process.env.DDA_MODEL_SLOT_DIR.trim()));
  if (isLoopbackHost(hostname) && !options.forceLoopback && !hasExplicitSlotDir) {
    return noopRelease;
  }

  const slotDir = join(options.slotDir || defaultSlotRoot(), dirName);
  const staleMs = clampInt(options.staleMs, 180_000, { min: 100, max: 3_600_000 });
  const pollMinMs = clampInt(options.pollMinMs, 120, { min: 5, max: 5000 });
  const pollMaxMs = clampInt(options.pollMaxMs, 260, { min: pollMinMs, max: 10_000 });

  await mkdir(slotDir, { recursive: true });
  const cooldownMs = await readCooldownRemainingMs(slotDir);
  if (cooldownMs > 0) {
    await delay(cooldownMs, undefined, { signal });
  }
  const token = randomUUID();
  let consecutiveEperm = 0;

  for (;;) {
    signal?.throwIfAborted?.();
    let reclaimed = false;
    for (let index = 0; index < maxConcurrency; index += 1) {
      signal?.throwIfAborted?.();
      const slotPath = join(slotDir, `slot-${index}.lock`);
      let handle;
      try {
        handle = await open(slotPath, 'wx');
        consecutiveEperm = 0;
      } catch (error) {
        if (process.platform === 'win32' && error?.code === 'EPERM' && consecutiveEperm < 50) {
          // NTFS returns EPERM when O_EXCL races with a concurrent unlink (delete-pending).
          consecutiveEperm += 1;
          continue;
        }
        if (error?.code !== 'EEXIST') throw error;
        consecutiveEperm = 0;
        if (await tryReclaimStaleSlot(slotPath, staleMs)) {
          reclaimed = true;
        }
        continue;
      }

      try {
        await handle.writeFile(JSON.stringify({
          token,
          pid: process.pid,
          acquiredAtMs: Date.now(),
          host: hostPort
        }), 'utf8');
      } catch (error) {
        await handle.close().catch(() => {});
        await unlink(slotPath).catch(() => {});
        throw error;
      }
      await handle.close().catch(() => {});

      let released = false;
      const heartbeatMs = Math.min(30_000, Math.max(1000, Math.floor(staleMs / 3)));
      const heartbeat = setInterval(() => {
        const now = new Date();
        utimes(slotPath, now, now).catch(() => {});
      }, heartbeatMs);
      heartbeat.unref?.();

      const syncCleanup = () => {
        if (released) return;
        released = true;
        clearInterval(heartbeat);
        try {
          const current = JSON.parse(readFileSync(slotPath, 'utf8'));
          if (current?.token === token) unlinkSync(slotPath);
        } catch {
          // Best-effort cleanup on process exit.
        }
      };
      process.once('exit', syncCleanup);

      return async () => {
        if (released) return;
        released = true;
        clearInterval(heartbeat);
        process.off('exit', syncCleanup);
        try {
          const current = JSON.parse(await readFile(slotPath, 'utf8'));
          if (current?.token === token) await unlink(slotPath);
        } catch {
          // Slot may already be removed or reclaimed.
        }
      };
    }

    if (reclaimed) continue;
    const span = Math.max(0, pollMaxMs - pollMinMs);
    const waitMs = pollMinMs + (span > 0 ? Math.floor(Math.random() * (span + 1)) : 0);
    await delay(waitMs, undefined, { signal });
  }
}
