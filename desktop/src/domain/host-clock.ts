export interface HostClockOptions {
  wallNow?: () => number;
  monotonicNow?: () => number;
  /** Threshold above which an unexpected wall-clock jump invalidates an older anchor. */
  wallJumpThresholdMs?: number;
}

export interface HostClock {
  /** Return the best-known OS wall-clock timestamp in Unix epoch milliseconds. */
  now(): number;
  /** Anchor the clock to an authoritative OS wall-clock sample (e.g. Tauri `host_now_ms`). */
  sync(hostMs: number): number;
  /**
   * Calibrate from a live Node.js runtime event timestamp when it diverges
   * significantly from our current clock estimate (e.g. WebView2 QPC lag).
   */
  observeRuntimeTime(emittedAtMs: number): boolean;
  /** Clear any cached anchor (useful for tests or manual resets). */
  reset(): void;
}

interface ClockAnchor {
  hostMs: number;
  monotonicMs: number;
  wallMs: number;
}

const defaultMonotonicNow = (): number =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

const isPositiveFinite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * Host-synchronized wall clock for the desktop WebView.
 *
 * On Windows, Chromium/WebView2's `Date.now()` extrapolates from a cached
 * `QueryPerformanceCounter` baseline for up to ~60s after system sleep,
 * hibernation, or VM host clock steps, whereas Rust (`SystemTime::now()`) and
 * newly spawned Node.js runtimes read the OS wall clock immediately.
 *
 * Anchoring authoritative host timestamps against `performance.now()` prevents
 * stale pre-sleep timestamps without double-jumping when Chromium's own
 * `Date.now()` later catches up.
 */
export const createHostClock = (options: HostClockOptions = {}): HostClock => {
  const wallNow = options.wallNow ?? (() => Date.now());
  const monotonicNow = options.monotonicNow ?? defaultMonotonicNow;
  const wallJumpThresholdMs = options.wallJumpThresholdMs ?? 5_000;

  let anchor: ClockAnchor | undefined;

  const setAnchor = (hostMs: number): number => {
    const rounded = Math.round(hostMs);
    anchor = {
      hostMs: rounded,
      monotonicMs: monotonicNow(),
      wallMs: wallNow()
    };
    return rounded;
  };

  const now = (): number => {
    const wall = wallNow();
    if (!anchor) return wall;
    const elapsedMonotonic = Math.max(0, monotonicNow() - anchor.monotonicMs);
    const projected = Math.round(anchor.hostMs + elapsedMonotonic);
    const wallJumpFromAnchor = Math.abs((wall - anchor.wallMs) - elapsedMonotonic);
    const wallDiffFromProjected = Math.abs(wall - projected);
    if (wallJumpFromAnchor > wallJumpThresholdMs && wallDiffFromProjected > wallJumpThresholdMs) {
      // The OS/browser wall clock stepped *after* our last host sync and did
      // not merely catch up to our host anchor. Drop the stale anchor so we do
      // not stay pinned to pre-sleep monotonic time.
      anchor = undefined;
      return wall;
    }
    return projected;
  };

  const sync = (hostMs: number): number => {
    if (!isPositiveFinite(hostMs)) return now();
    return setAnchor(hostMs);
  };

  const observeRuntimeTime = (emittedAtMs: number): boolean => {
    if (!isPositiveFinite(emittedAtMs)) return false;
    const current = now();
    if (Math.abs(emittedAtMs - current) <= wallJumpThresholdMs) return false;
    setAnchor(emittedAtMs);
    return true;
  };

  const reset = (): void => {
    anchor = undefined;
  };

  return { now, sync, observeRuntimeTime, reset };
};
