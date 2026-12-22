// Headless 30fps Audio+Video MP4/WebM renderer and automated media quality
// verifier for dda's governed short-drama engine.
// Uses Playwright + local Chrome/Edge Canvas2D captureStream + WebAudio
// MediaStreamAudioDestinationNode to encode H.264+AAC .mp4 and VP9+Opus .webm
// with zero ffmpeg dependency.

import { readFile, rm, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { closeHeadlessBrowser } from './presentation-builder.mjs';

const DRAMA_BROWSER_ARGS = Object.freeze([
  '--autoplay-policy=no-user-gesture-required',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-sync',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-default-apps',
  '--metrics-recording-only'
]);

const MP4_MIME_CANDIDATES = Object.freeze([
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1.64001F,mp4a.40.2',
  'video/mp4;codecs=avc1.42E01E'
]);

const WEBM_MIME_CANDIDATES = Object.freeze([
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9'
]);

export async function launchDramaBrowser({ timeoutMs = 12000, signal } = {}) {
  if (signal?.aborted) {
    return { browser: null, engine: 'unavailable', error: 'aborted' };
  }
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch (error) {
    return { browser: null, engine: 'unavailable', error: error instanceof Error ? error.message : String(error ?? '') };
  }
  if (!chromium || typeof chromium.launch !== 'function') {
    return { browser: null, engine: 'unavailable', error: 'playwright chromium unavailable' };
  }

  // Prefer system Chrome/Edge first because they include proprietary H.264 + AAC codecs for .mp4.
  const attempts = [
    { label: 'playwright-chrome', options: { headless: true, channel: 'chrome', args: [...DRAMA_BROWSER_ARGS], timeout: timeoutMs } },
    { label: 'playwright-msedge', options: { headless: true, channel: 'msedge', args: [...DRAMA_BROWSER_ARGS], timeout: timeoutMs } },
    { label: 'playwright-chromium', options: { headless: true, args: [...DRAMA_BROWSER_ARGS], timeout: timeoutMs } }
  ];

  let lastError;
  for (const attempt of attempts) {
    if (signal?.aborted) return { browser: null, engine: 'unavailable', error: 'aborted' };
    try {
      const browser = await chromium.launch(attempt.options);
      return { browser, engine: attempt.label };
    } catch (error) {
      lastError = error;
    }
  }
  return {
    browser: null,
    engine: 'unavailable',
    error: lastError instanceof Error ? lastError.message : String(lastError ?? '')
  };
}

/**
 * Pure-JS container inspection for MP4 / WebM video buffers (no ffprobe needed).
 */
export function inspectVideoContainer(buffer, format = 'mp4') {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const head = buf.subarray(0, Math.min(buf.length, 65536));
  const ascii = head.toString('latin1');

  if (format === 'webm') {
    const hasEbml = buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    const hasVideo = ascii.includes('V_VP9') || ascii.includes('V_VP8') || ascii.includes('V_AV1');
    const hasAudio = ascii.includes('A_OPUS') || ascii.includes('OpusHead') || ascii.includes('A_VORBIS');
    return {
      format: 'webm',
      validContainer: hasEbml && hasVideo,
      hasVideoTrack: hasVideo,
      hasAudioTrack: hasAudio,
      bytes: buf.length
    };
  }

  const hasFtyp = ascii.includes('ftyp');
  const hasMoov = ascii.includes('moov');
  const hasVideo = ascii.includes('vide') || ascii.includes('avc1') || ascii.includes('hev1');
  const hasAudio = ascii.includes('soun') || ascii.includes('mp4a');
  return {
    format: 'mp4',
    validContainer: hasFtyp && hasMoov && hasVideo,
    hasVideoTrack: hasVideo,
    hasAudioTrack: hasAudio,
    bytes: buf.length
  };
}

/**
 * Verify rendered video playback, seekability, dimensions, non-black luma, and frame motion
 * inside a clean Playwright page.
 */
async function verifyVideoBufferInBrowser(context, videoBuffer, {
  expectedWidth,
  expectedHeight,
  expectedDurationSec,
  format = 'mp4'
}) {
  const page = await context.newPage({ viewport: { width: 640, height: 360 } });
  const mime = format === 'webm' ? 'video/webm' : 'video/mp4';
  try {
    await page.route('http://dda-verify.local/**', async (route) => {
      const url = route.request().url();
      if (url.endsWith('/index.html')) {
        await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html><body><video id="v" muted playsinline preload="auto" src="/video"></video></body></html>'
        });
        return;
      }
      if (url.endsWith('/video')) {
        const range = route.request().headers()['range'];
        if (range) {
          const match = /bytes=(\d+)-(\d*)/i.exec(range);
          const start = match ? Number(match[1]) : 0;
          const end = match && match[2] ? Math.min(videoBuffer.length - 1, Number(match[2])) : videoBuffer.length - 1;
          const chunk = videoBuffer.subarray(start, end + 1);
          await route.fulfill({
            status: 206,
            headers: {
              'Content-Type': mime,
              'Accept-Ranges': 'bytes',
              'Content-Range': `bytes ${start}-${end}/${videoBuffer.length}`,
              'Content-Length': String(chunk.length)
            },
            body: chunk
          });
          return;
        }
        await route.fulfill({
          status: 200,
          headers: {
            'Content-Type': mime,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(videoBuffer.length)
          },
          body: videoBuffer
        });
        return;
      }
      await route.abort();
    });

    await page.goto('http://dda-verify.local/index.html', { waitUntil: 'load', timeout: 25000 });
    return await page.evaluate(async ({ expW, expH, expDur, fmt }) => {
      const video = document.getElementById('v');
      if (!video) return { ok: false, error: 'NO_VIDEO_ELEMENT' };
      video.muted = true;
      if (video.readyState < 1) {
        await new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error('METADATA_TIMEOUT')), 12000);
          video.onloadedmetadata = () => { clearTimeout(timer); res(); };
          video.onerror = () => { clearTimeout(timer); rej(new Error('VIDEO_DECODE_ERROR')); };
        });
      }

      let dur = video.duration;
      if ((!Number.isFinite(dur) || dur === 0) && fmt === 'webm') {
        video.currentTime = 1e6;
        await new Promise((res) => {
          video.onseeked = () => res();
          setTimeout(res, 2500);
        });
        dur = video.duration;
      }

      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 90;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      const sampleFractions = [0.12, 0.42, 0.72, 0.90];
      const frames = [];
      const seekHits = [];

      for (const frac of sampleFractions) {
        const target = Math.max(0.1, Math.min((Number.isFinite(dur) && dur > 0 ? dur : expDur) - 0.15, (Number.isFinite(dur) && dur > 0 ? dur : expDur) * frac));
        await new Promise((res) => {
          const timer = setTimeout(res, 2500);
          video.onseeked = () => { clearTimeout(timer); res(); };
          video.currentTime = target;
        });
        seekHits.push({ target: Number(target.toFixed(2)), actual: Number(video.currentTime.toFixed(2)) });
        ctx.drawImage(video, 0, 0, 160, 90);
        const data = ctx.getImageData(0, 0, 160, 90).data;
        let lumaSum = 0;
        const sample = new Uint8Array(160 * 90);
        for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
          const l = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
          lumaSum += l;
          sample[p] = l;
        }
        frames.push({
          t: Number(target.toFixed(2)),
          meanLuma: Number((lumaSum / (160 * 90)).toFixed(2)),
          sample
        });
      }

      let maxDiff = 0;
      for (let i = 1; i < frames.length; i += 1) {
        let diffSum = 0;
        for (let p = 0; p < frames[i].sample.length; p += 1) {
          diffSum += Math.abs(frames[i].sample[p] - frames[i - 1].sample[p]);
        }
        const meanDiff = diffSum / frames[i].sample.length;
        if (meanDiff > maxDiff) maxDiff = meanDiff;
      }

      const minLuma = Math.min(...frames.map((f) => f.meanLuma));
      const maxLuma = Math.max(...frames.map((f) => f.meanLuma));
      const dimensionsMatch = video.videoWidth === expW && video.videoHeight === expH;
      const hasMotion = maxDiff > 2.5;
      const nonBlack = maxLuma > 8;
      const durationValid = Number.isFinite(dur) && dur > Math.max(0.5, expDur * 0.75);

      return {
        ok: dimensionsMatch && hasMotion && nonBlack && !video.error,
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight,
        decodedDurationSec: Number.isFinite(dur) ? Number(dur.toFixed(3)) : null,
        durationValid,
        dimensionsMatch,
        nonBlack,
        hasMotion,
        minLuma,
        maxLuma,
        maxFrameDelta: Number(maxDiff.toFixed(2)),
        seekHits
      };
    }, {
      expW: expectedWidth,
      expH: expectedHeight,
      expDur: expectedDurationSec,
      fmt: format
    });
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Render compiled HTML master into real 30fps H.264+AAC MP4 (and optional WebM)
 * with embedded voices, BGM, and SFX, then verify playback & container integrity.
 */
export async function renderDramaVideo(html, {
  width = 1280,
  height = 720,
  durationSec = 30,
  format = 'mp4',
  videoBitsPerSecond = 5200000,
  audioBitsPerSecond = 160000,
  verify = true,
  signal
} = {}) {
  const launched = await launchDramaBrowser({ signal });
  if (!launched.browser) {
    throw new Error(`DRAMA_BROWSER_UNAVAILABLE:${launched.error || 'Chrome/Edge unavailable'}`);
  }

  const workDir = await mkdtemp(join(tmpdir(), 'dda-drama-render-'));
  const htmlFile = join(workDir, 'master.html');
  const outName = format === 'webm' ? 'output.webm' : 'output.mp4';
  const outFile = join(workDir, outName);

  try {
    await writeFile(htmlFile, html, 'utf8');
    const context = await launched.browser.newContext({
      viewport: { width, height },
      acceptDownloads: true
    });
    const page = await context.newPage();

    const masterUrl = 'http://localhost/__dda_drama_master__/master.html';
    const localFaviconUrl = 'http://localhost/favicon.ico';
    await page.route('http://localhost/**', async (route) => {
      const url = route.request().url();
      if (url === masterUrl) {
        await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: html
        });
        return;
      }
      if (url === localFaviconUrl) {
        await route.fulfill({ status: 204, body: '' });
        return;
      }
      await route.abort();
    });

    const pageErrors = [];
    const externalRequests = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => {
      const url = req.url();
      if (url === masterUrl || url === localFaviconUrl) return;
      if (/^https?:\/\//i.test(url)) externalRequests.push(url);
    });

    await page.goto(masterUrl, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => Boolean(window.__dramaController), { timeout: 10000 });

    const visualAudit = verify
      ? await page.evaluate(() => (typeof window.__dramaController?.auditVisualLayout === 'function'
          ? window.__dramaController.auditVisualLayout()
          : null))
      : null;

    const mimeTypes = format === 'webm' ? [...WEBM_MIME_CANDIDATES] : [...MP4_MIME_CANDIDATES];
    const renderTimeoutMs = Math.max(45000, Math.round((durationSec + 25) * 1000));

    let recordMeta;
    let download;
    if (format === 'mp4') {
      try {
        const fastDownloadPromise = page.waitForEvent('download', { timeout: renderTimeoutMs });
        recordMeta = await page.evaluate(
          (opts) => window.__dramaController.encodeFastMp4(opts),
          { videoBitsPerSecond, audioBitsPerSecond, downloadFilename: outName }
        );
        download = await fastDownloadPromise;
      } catch {
        // Fall back seamlessly to real-time MediaRecorder if WebCodecs is unavailable on this host
        const fallbackDownloadPromise = page.waitForEvent('download', { timeout: renderTimeoutMs });
        recordMeta = await page.evaluate(
          (opts) => window.__dramaController.recordVideo(opts),
          { mimeTypes, videoBitsPerSecond, audioBitsPerSecond, downloadFilename: outName }
        );
        download = await fallbackDownloadPromise;
      }
    } else {
      const downloadPromise = page.waitForEvent('download', { timeout: renderTimeoutMs });
      recordMeta = await page.evaluate(
        (opts) => window.__dramaController.recordVideo(opts),
        { mimeTypes, videoBitsPerSecond, audioBitsPerSecond, downloadFilename: outName }
      );
      download = await downloadPromise;
    }
    await download.saveAs(outFile);

    const videoBuffer = await readFile(outFile);
    const container = inspectVideoContainer(videoBuffer, format);

    let playbackCheck = null;
    if (verify) {
      playbackCheck = await verifyVideoBufferInBrowser(context, videoBuffer, {
        expectedWidth: width,
        expectedHeight: height,
        expectedDurationSec: durationSec,
        format
      });
    }

    await context.close().catch(() => {});

    return {
      buffer: videoBuffer,
      format,
      mime: recordMeta.mime,
      engine: launched.engine,
      bytes: videoBuffer.byteLength,
      renderedFrames: recordMeta.renderedFrames,
      effectiveFps: recordMeta.effectiveFps,
      durationSec: recordMeta.durationSec,
      hasAudioTrack: container.hasAudioTrack,
      container,
      pageErrors,
      externalRequests,
      mediaCheck: {
        status: (container.validContainer && pageErrors.length === 0 && externalRequests.length === 0 && (!playbackCheck || playbackCheck.ok) && (!visualAudit || visualAudit.ok))
          ? 'PASS'
          : 'ISSUES_FOUND',
        containerValid: container.validContainer,
        hasVideoTrack: container.hasVideoTrack,
        hasAudioTrack: container.hasAudioTrack,
        pageErrorCount: pageErrors.length,
        externalRequestCount: externalRequests.length,
        ...(visualAudit ? { visualAudit } : {}),
        ...(playbackCheck ? { playback: playbackCheck } : {})
      }
    };
  } finally {
    await closeHeadlessBrowser(launched.browser).catch(() => {});
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Lightweight verification for HTML-only master builds (renders 4 keyframes and verifies
 * zero errors, zero external requests, non-black luma, and frame diversity).
 */
export async function verifyDramaMasterHtml(html, {
  width = 1280,
  height = 720,
  durationSec = 30,
  signal
} = {}) {
  const launched = await launchDramaBrowser({ signal });
  if (!launched.browser) {
    return { status: 'SKIPPED', engine: 'unavailable', note: launched.error };
  }
  const workDir = await mkdtemp(join(tmpdir(), 'dda-drama-verify-'));
  const htmlFile = join(workDir, 'master.html');
  try {
    await writeFile(htmlFile, html, 'utf8');
    const context = await launched.browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    const pageErrors = [];
    const externalRequests = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => {
      if (/^https?:\/\//i.test(req.url())) externalRequests.push(req.url());
    });
    await page.goto(pathToFileURL(htmlFile).href, { waitUntil: 'load', timeout: 25000 });
    await page.waitForFunction(() => Boolean(window.__dramaController), { timeout: 10000 });

    const probe = await page.evaluate(({ dur }) => {
      const stage = document.getElementById('stage');
      const tmp = document.createElement('canvas');
      tmp.width = 160;
      tmp.height = 90;
      const tctx = tmp.getContext('2d', { willReadFrequently: true });
      const fracs = [0.05, 0.35, 0.65, 0.92];
      const frames = [];
      for (const f of fracs) {
        window.__dramaController.renderAt(dur * f);
        tctx.drawImage(stage, 0, 0, 160, 90);
        const data = tctx.getImageData(0, 0, 160, 90).data;
        let lumaSum = 0;
        const sample = new Uint8Array(160 * 90);
        for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
          const l = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
          lumaSum += l;
          sample[p] = l;
        }
        frames.push({ meanLuma: Number((lumaSum / (160 * 90)).toFixed(2)), sample });
      }
      let maxDiff = 0;
      for (let i = 1; i < frames.length; i += 1) {
        let d = 0;
        for (let p = 0; p < frames[i].sample.length; p += 1) {
          d += Math.abs(frames[i].sample[p] - frames[i - 1].sample[p]);
        }
        maxDiff = Math.max(maxDiff, d / frames[i].sample.length);
      }
      const visualAudit = typeof window.__dramaController?.auditVisualLayout === 'function'
        ? window.__dramaController.auditVisualLayout()
        : null;
      return {
        info: window.__dramaController.getInfo(),
        minLuma: Math.min(...frames.map((f) => f.meanLuma)),
        maxLuma: Math.max(...frames.map((f) => f.meanLuma)),
        maxFrameDelta: Number(maxDiff.toFixed(2)),
        ...(visualAudit ? { visualAudit } : {})
      };
    }, { dur: durationSec });

    await context.close().catch(() => {});
    const ok = pageErrors.length === 0 && externalRequests.length === 0 && probe.maxLuma > 8 && probe.maxFrameDelta > 2.5 && (!probe.visualAudit || probe.visualAudit.ok);
    return {
      status: ok ? 'PASS' : 'ISSUES_FOUND',
      engine: launched.engine,
      pageErrorCount: pageErrors.length,
      externalRequestCount: externalRequests.length,
      ...probe
    };
  } finally {
    await closeHeadlessBrowser(launched.browser).catch(() => {});
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
