import { describe, expect, it } from 'vitest';
import { createHostClock } from './host-clock';

describe('createHostClock', () => {
  it('uses authoritative host time when WebView2 Date.now() lags behind after VM resume', () => {
    // Reproduces the exact 2026-12-06 08:26 -> 12:29 (+4h 3m 10s) VM wake lag.
    let wallMs = Date.parse('2026-12-06T00:26:33.000Z'); // 08:26:33+08:00 (stale WebView2)
    let monoMs = 10_000;
    const clock = createHostClock({
      wallNow: () => wallMs,
      monotonicNow: () => monoMs
    });

    const hostWakeMs = Date.parse('2026-12-06T04:29:43.000Z'); // 12:29:43+08:00 (OS wall clock)
    clock.sync(hostWakeMs);

    // 5 seconds later, WebView2 Date.now() is still stale at 08:26:38.
    wallMs += 5_000;
    monoMs += 5_000;
    expect(clock.now()).toBe(hostWakeMs + 5_000);

    // 35 seconds later, Chromium's QPC cache expires and Date.now() jumps to true OS time.
    // The clock must NOT double-jump by adding +4h a second time.
    monoMs += 35_000;
    wallMs = hostWakeMs + 40_000;
    expect(clock.now()).toBe(hostWakeMs + 40_000);
  });

  it('drops a pre-sleep anchor when Date.now() already jumped ahead after wake', () => {
    let wallMs = Date.parse('2026-12-06T00:26:00.000Z');
    let monoMs = 1_000;
    const clock = createHostClock({
      wallNow: () => wallMs,
      monotonicNow: () => monoMs
    });

    // Anchor recorded before sleep when both clocks agreed.
    clock.sync(wallMs);

    // Machine sleeps 4 hours; monotonic clock pauses while OS/browser wall clock jumps.
    monoMs += 5_000;
    wallMs = Date.parse('2026-12-06T04:29:05.000Z');
    expect(clock.now()).toBe(wallMs);
  });

  it('drops a pre-step anchor when OS clock steps backward and browser clock reflects it', () => {
    let wallMs = Date.parse('2026-12-06T04:30:00.000Z');
    let monoMs = 5_000;
    const clock = createHostClock({
      wallNow: () => wallMs,
      monotonicNow: () => monoMs
    });
    clock.sync(wallMs);

    monoMs += 2_000;
    wallMs = Date.parse('2026-12-06T04:20:02.000Z');
    expect(clock.now()).toBe(wallMs);
  });

  it('calibrates from live runtime events when drift exceeds the threshold', () => {
    let wallMs = Date.parse('2026-12-06T00:26:33.000Z');
    let monoMs = 1_000;
    const clock = createHostClock({
      wallNow: () => wallMs,
      monotonicNow: () => monoMs
    });

    // Minor 500ms jitter does not trigger recalibration.
    expect(clock.observeRuntimeTime(wallMs + 500)).toBe(false);

    // Large 4-hour drift immediately recalibrates to runtime OS time.
    const runtimeMs = Date.parse('2026-12-06T04:29:51.000Z');
    expect(clock.observeRuntimeTime(runtimeMs)).toBe(true);
    monoMs += 3_000;
    wallMs += 3_000;
    expect(clock.now()).toBe(runtimeMs + 3_000);
  });

  it('ignores non-finite or non-positive timestamps', () => {
    const wallMs = 1_700_000_000_000;
    const clock = createHostClock({ wallNow: () => wallMs, monotonicNow: () => 100 });
    expect(clock.sync(0)).toBe(wallMs);
    expect(clock.sync(Number.NaN)).toBe(wallMs);
    expect(clock.observeRuntimeTime(-1)).toBe(false);
    expect(clock.now()).toBe(wallMs);
  });
});
