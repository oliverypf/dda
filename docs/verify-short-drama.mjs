#!/usr/bin/env node
/**
 * 只读校验 docs/artifacts/dda-short-drama.* （dda 微短剧成片）。
 *
 * 不重新渲染、不修改成片：只读文件摘要、解析容器结构，再用系统 Chrome/Edge
 * 解码播放、seek 与像素取样，最后把量化阈值判定写入
 * docs/artifacts/dda-short-drama.verify.json。
 *
 * 阈值取自 docs/dda-short-drama-script.md 第 3 节（92 秒 / 6 幕 / 无音轨）。
 *
 * 用法：
 *   node docs/verify-short-drama.mjs
 *   node docs/verify-short-drama.mjs --chrome "C:\path\chrome.exe"
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DOCS = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DOCS, '..');
const ARTIFACTS = path.join(DOCS, 'artifacts');
const EVIDENCE = path.join(ARTIFACTS, 'dda-short-drama.verify.json');

const FILES = {
  mp4: path.join(ARTIFACTS, 'dda-short-drama.mp4'),
  webm: path.join(ARTIFACTS, 'dda-short-drama.webm'),
  html: path.join(ARTIFACTS, 'dda-short-drama.html'),
  render: path.join(ARTIFACTS, 'dda-short-drama.render.json'),
};

const THRESHOLDS = {
  durationSecRange: [89, 96],
  width: 1280,
  height: 720,
  readyState: 4,
  seekPointsSec: [5, 30, 55, 80],
  seekToleranceSec: 0.5,
  // 6 幕边界（14/30/46/62/78），末幕结束于 92s。
  sceneBoundariesSec: [14, 30, 46, 62, 78],
  sceneCutToleranceSec: 2,
  minLumaMean: 10,
  // 第 1 幕第 2 句（林澈，2.4s 起打字 22 字）是单句逐字窗口：窗内字幕带亮像素应单调上升。
  captionWindowSec: [2.5, 3.5],
  captionSampleFps: 6,
  // 单行字幕实际只占下方区域 0.02%–0.06% 的亮像素，用相对增长而非绝对阈值。
  captionMinRatio: 0.0001,
  captionMinGrowth: 2,
  captionMonotonicShare: 0.6,
  lumaSampleFps: 1,
  sampleWidth: 320,
  sampleHeight: 180,
  expectedScenes: 6,
  sceneCutMadPeakRatio: 2,
  sceneCutMadMin: 0.5,
  sceneCutPeakWindow: 1,
};

const KEYWORDS = ['dda', 'READ_ONLY', 'ActionIntent', 'PolicyLease', 'Verifier', '林澈', '苏敏'];
const CHARACTERS = ['林澈', '苏敏', 'dda'];

// 各幕时长（与 docs/dda-short-drama-script.md 一致）：14+16+16+16+16+14=92
const SCENE_SPANS = (() => {
  let acc = 0;
  return [14, 16, 16, 16, 16, 14].map((dur) => {
    const span = { start: acc, end: acc + dur };
    acc += dur;
    return span;
  });
})();

function argValue(name) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function exists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function resolveBrowser() {
  const explicit = argValue('--chrome') || process.env.DDA_CHROME_PATH;
  if (explicit) {
    if (!exists(explicit)) throw new Error(`找不到指定的浏览器：${explicit}`);
    return explicit;
  }
  const envDirs = [];
  for (const [key, value] of Object.entries(process.env)) {
    if (!value) continue;
    if (/^programfiles(x86)?$/i.test(key)) envDirs.push(value);
  }
  const roots = [...envDirs, 'C:/Program Files', 'C:/Program Files (x86)'];
  const relatives = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'];
  for (const root of roots) {
    for (const rel of relatives) {
      const candidate = path.join(root, rel);
      if (exists(candidate)) return candidate;
    }
  }
  throw new Error('未找到 Chrome / Edge，请用 --chrome 指定可执行文件路径');
}

function loadPlaywright() {
  const requireFromDesktop = createRequire(path.join(ROOT, 'desktop', 'package.json'));
  return requireFromDesktop('playwright-core');
}

function rel(p) {
  return path.relative(ROOT, p).replace(/\\/g, '/');
}

function describeFile(p) {
  const buf = fs.readFileSync(p);
  return { file: rel(p), bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
}

function indexIn(buf, token, from = 0, to = buf.length) {
  const at = buf.indexOf(Buffer.from(token, 'latin1'), from);
  return at >= 0 && at < to ? at : -1;
}

function parseMp4(filePath) {
  const buf = fs.readFileSync(filePath);
  const topLevel = [];
  let offset = 0;
  while (offset + 8 <= buf.length) {
    let size = buf.readUInt32BE(offset);
    const type = buf.toString('latin1', offset + 4, offset + 8);
    let headerSize = 8;
    if (size === 1) {
      size = Number(buf.readBigUInt64BE(offset + 8));
      headerSize = 16;
    } else if (size === 0) {
      size = buf.length - offset;
    }
    if (!/^[\x20-\x7e]{4}$/.test(type) || size < headerSize) break;
    topLevel.push({ type, size, offset });
    offset += size;
  }

  const moov = topLevel.find((b) => b.type === 'moov');
  const moovEnd = moov ? moov.offset + moov.size : 0;
  let mvhd = null;
  if (moov) {
    const at = indexIn(buf, 'mvhd', moov.offset + 8, moovEnd);
    if (at >= 0) {
      const payload = at + 4;
      const version = buf[payload];
      if (version === 1) {
        mvhd = {
          version,
          timescale: buf.readUInt32BE(payload + 24),
          duration: Number(buf.readBigUInt64BE(payload + 28)),
        };
      } else {
        mvhd = {
          version,
          timescale: buf.readUInt32BE(payload + 16),
          duration: buf.readUInt32BE(payload + 20),
        };
      }
    }
  }

  return {
    topLevel: topLevel.map((b) => b.type),
    fragmented: topLevel.some((b) => b.type === 'moof'),
    mvhd,
    mvhdDurationSec:
      mvhd && mvhd.timescale > 0 && mvhd.duration > 0
        ? Number((mvhd.duration / mvhd.timescale).toFixed(3))
        : null,
    videoSampleEntry: {
      avc1: indexIn(buf, 'avc1', moov ? moov.offset : 0, moovEnd || buf.length) >= 0,
      avcC: indexIn(buf, 'avcC', moov ? moov.offset : 0, moovEnd || buf.length) >= 0,
    },
    audio: {
      mp4a: indexIn(buf, 'mp4a') >= 0,
      sounHandler: indexIn(buf, 'soun') >= 0,
    },
  };
}

function parseWebm(filePath) {
  const buf = fs.readFileSync(filePath);
  const magic = buf.subarray(0, 4).toString('hex');
  return {
    ebmlMagic: magic,
    ebmlValid: magic === '1a45dfa3',
    videoCodec: { vp9: indexIn(buf, 'V_VP9') >= 0, vp8: indexIn(buf, 'V_VP8') >= 0 },
    audio: {
      aOpus: indexIn(buf, 'A_OPUS') >= 0,
      opusHead: indexIn(buf, 'OpusHead') >= 0,
      aVorbis: indexIn(buf, 'A_VORBIS') >= 0,
    },
    durationElement: buf.indexOf(Buffer.from('4489', 'hex')) >= 0,
  };
}

const MIME_BY_EXT = { '.mp4': 'video/mp4', '.webm': 'video/webm' };

/** 在浏览器里解码、seek 并逐秒取样（blob: 载入，避免 file:// 污染 canvas）。 */
async function analyzePlayback(context, filePath, fallbackDurationSec) {
  const page = await context.newPage();
  try {
    const base64 = fs.readFileSync(filePath).toString('base64');
    const mime = MIME_BY_EXT[path.extname(filePath).toLowerCase()] || 'video/mp4';
    await page.goto('about:blank', { waitUntil: 'load', timeout: 30_000 });
    await page.evaluate(
      async ({ base64Data, mimeType }) => {
        const binary = atob(base64Data);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: mimeType });
        const video = document.createElement('video');
        video.muted = true;
        video.preload = 'auto';
        video.src = URL.createObjectURL(blob);
        video.style.cssText = 'position:fixed;left:0;top:0;width:160px;height:90px';
        document.body.appendChild(video);
        await new Promise((resolve, reject) => {
          video.addEventListener('loadedmetadata', () => resolve(), { once: true });
          video.addEventListener(
            'error',
            () => reject(new Error(`VIDEO_ERROR_${video.error ? video.error.code : 'unknown'}`)),
            { once: true }
          );
          setTimeout(() => reject(new Error('VIDEO_LOAD_TIMEOUT')), 20_000);
        });
      },
      { base64Data: base64, mimeType: mime }
    );
    await page
      .waitForFunction(
        () => {
          const v = document.querySelector('video');
          return Boolean(v && v.readyState >= 4);
        },
        null,
        { timeout: 30_000 }
      )
      .catch(() => {});

    return await page.evaluate(
      async ({ seekPoints, fallback, captionWindow, captionFps, lumaFps, sampleWidth, sampleHeight }) => {
        const video = document.querySelector('video');
        const seekTo = (t) =>
          new Promise((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              video.removeEventListener('seeked', finish);
              resolve();
            };
            video.addEventListener('seeked', finish);
            video.currentTime = t;
            setTimeout(finish, 5000);
          });

        const info = {
          duration: Number.isFinite(video.duration) ? Number(video.duration.toFixed(3)) : String(video.duration),
          width: video.videoWidth,
          height: video.videoHeight,
          readyState: video.readyState,
          error: video.error ? String(video.error.code) : null,
        };

        if (!Number.isFinite(info.duration)) {
          await seekTo(1e6);
          if (Number.isFinite(video.duration)) info.durationAfterSeek = Number(video.duration.toFixed(3));
        }
        const duration = Number.isFinite(video.duration) ? video.duration : fallback;

        const seekChecks = [];
        for (const target of seekPoints) {
          await seekTo(target);
          seekChecks.push({ target, currentTime: Number(video.currentTime.toFixed(3)) });
        }

        const W = sampleWidth;
        const H = sampleHeight;
        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d', { alpha: false });

        const grab = () => {
          ctx.drawImage(video, 0, 0, W, H);
          return ctx.getImageData(0, 0, W, H).data;
        };
        const lumaMean = (data) => {
          let sum = 0;
          for (let i = 0; i < data.length; i += 4) {
            sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
          }
          return Number((sum / (W * H)).toFixed(2));
        };

        const lumaSeries = [];
        const step = 1 / lumaFps;
        let previousData = null;
        for (let t = 0; t <= Math.max(0, duration - 0.2) + 1e-6; t += step) {
          await seekTo(Math.min(t, Math.max(0, duration - 0.2)));
          const data = grab();
          let mad = null;
          if (previousData) {
            let sum = 0;
            let count = 0;
            for (let i = 0; i < data.length; i += 4) {
              sum += Math.abs(data[i] - previousData[i]);
              sum += Math.abs(data[i + 1] - previousData[i + 1]);
              sum += Math.abs(data[i + 2] - previousData[i + 2]);
              count += 3;
            }
            mad = Number((sum / count).toFixed(3));
          }
          previousData = Uint8ClampedArray.from(data);
          lumaSeries.push({ t: Number(t.toFixed(2)), luma: lumaMean(data), mad });
        }

        // 字幕带：画面下方 30% 区域的亮像素占比，用于判定逐字推进。
        const series = [];
        for (let t = captionWindow[0]; t <= captionWindow[1] - 1e-6; t += 1 / captionFps) {
          await seekTo(t);
          const data = grab();
          const yStart = Math.floor(H * 0.7);
          let bright = 0;
          let total = 0;
          for (let y = yStart; y < H; y += 1) {
            for (let x = 0; x < W; x += 1) {
              const i = (y * W + x) * 4;
              const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
              total += 1;
              if (luma > 140) bright += 1;
            }
          }
          series.push({ t: Number(t.toFixed(2)), ratio: Number((bright / total).toFixed(5)) });
        }

        return { info, seekChecks, lumaSeries, captionSeries: series };
      },
      {
        seekPoints: THRESHOLDS.seekPointsSec,
        fallback: fallbackDurationSec,
        captionWindow: THRESHOLDS.captionWindowSec,
        captionFps: THRESHOLDS.captionSampleFps,
        lumaFps: THRESHOLDS.lumaSampleFps,
        sampleWidth: THRESHOLDS.sampleWidth,
        sampleHeight: THRESHOLDS.sampleHeight,
      }
    );
  } finally {
    await page.close();
  }
}

function detectSceneCuts(lumaSeries) {
  const points = lumaSeries.filter((s) => typeof s.mad === 'number');
  if (!points.length) return [];
  const sorted = points.map((s) => s.mad).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const floor = Math.max(median * THRESHOLDS.sceneCutMadPeakRatio, THRESHOLDS.sceneCutMadMin);
  const peaks = [];
  for (let i = 0; i < points.length; i += 1) {
    const point = points[i];
    if (point.mad < floor) continue;
    const before = points[i - 1] ? points[i - 1].mad : -1;
    const after = points[i + 1] ? points[i + 1].mad : -1;
    if (point.mad >= before && point.mad >= after) peaks.push({ t: point.t, delta: point.mad });
  }
  const merged = [];
  for (const peak of peaks) {
    const last = merged[merged.length - 1];
    if (last && peak.t - last.t <= THRESHOLDS.sceneCutPeakWindow) {
      if (peak.delta > last.delta) {
        last.t = peak.t;
        last.delta = peak.delta;
      }
      continue;
    }
    merged.push({ ...peak });
  }
  return merged;
}

function checkCaption(captionSeries) {
  if (!captionSeries.length) return { ok: false, reason: 'EMPTY_SERIES' };
  const values = captionSeries.map((s) => s.ratio);
  const first = values[0];
  const last = values[values.length - 1];
  let nonDecreasing = 0;
  for (let i = 1; i < values.length; i += 1) {
    if (values[i] >= values[i - 1] - 0.0005) nonDecreasing += 1;
  }
  const share = Number((nonDecreasing / (values.length - 1)).toFixed(3));
  const growthOk =
    last >= THRESHOLDS.captionMinRatio && last >= Math.max(THRESHOLDS.captionMinRatio, first * THRESHOLDS.captionMinGrowth);
  return {
    ok: growthOk && share >= THRESHOLDS.captionMonotonicShare,
    firstRatio: first,
    lastRatio: last,
    nonDecreasingShare: share,
    growthOk,
    samples: values.length,
    series: captionSeries,
  };
}

/** 母版页面：外部请求、页面错误、幕数、角色与关键词。 */
async function inspectSourcePage(context) {
  const page = await context.newPage();
  const externalRequests = [];
  const pageErrors = [];
  page.on('request', (request) => {
    if (/^https?:/i.test(request.url())) externalRequests.push(request.url());
  });
  page.on('pageerror', (error) => pageErrors.push(String(error && error.message ? error.message : error)));
  try {
    await page.goto(pathToFileURL(FILES.html).href, { waitUntil: 'load', timeout: 30_000 });
    await page.waitForTimeout(600);
    // 暂停后再逐幕跳点：母版只渲染当前一幕，加载瞬间拿不到后面几幕的机制词。
    await page.click('#play');
    const track = await page.$('#track');
    const trackBox = track ? await track.boundingBox() : null;
    if (!trackBox) throw new Error('母版中找不到 #track 进度条');
    const total = SCENE_SPANS[SCENE_SPANS.length - 1].end;
    const jump = async (target) => {
      await page.mouse.click(trackBox.x + (trackBox.width * target) / total, trackBox.y + trackBox.height / 2);
      await page.waitForTimeout(260);
    };
    const readSubtitle = () =>
      page.evaluate(() => (document.getElementById('subtitle') ? document.getElementById('subtitle').textContent : ''));

    // 逐字打字探针：第 1 幕首句在 0.5s 后开始打字，跳点时字数应递增。
    const typingProbe = [];
    for (const at of [0.7, 1.0, 1.3, 1.6, 2.0]) {
      await jump(at);
      const text = await readSubtitle();
      typingProbe.push({ t: at, chars: text.length, sample: text });
    }

    const scenes = [];
    for (const span of SCENE_SPANS) {
      await jump(Math.max(0, span.end - 0.4));
      scenes.push(
        await page.evaluate(() => ({
          no: document.getElementById('no') ? document.getElementById('no').textContent : null,
          title: document.getElementById('ttl') ? document.getElementById('ttl').textContent : null,
          clock: document.getElementById('clock') ? document.getElementById('clock').textContent : null,
          chips: Array.from(document.querySelectorAll('#chips i')).map((el) => el.textContent),
          bubbles: Array.from(document.querySelectorAll('.bubble')).map((el) => ({
            who: el.querySelector('.who') ? el.querySelector('.who').textContent : null,
            text: el.querySelector('.line') ? el.querySelector('.line').textContent : '',
          })),
          cardOn: Boolean(document.getElementById('card') && document.getElementById('card').className.includes('on')),
          cardTitle: document.getElementById('cardT') ? document.getElementById('cardT').textContent : null,
        }))
      );
    }

    await jump(0);
    const facts = await page.evaluate(() => {
      const stage = document.querySelector('.stage-wrap');
      return {
        title: document.title,
        sceneDots: document.getElementById('dots') ? document.getElementById('dots').children.length : 0,
        timeline: Array.from(document.querySelectorAll('#dots i')).map((el) => el.title),
        declaredTotal: document.getElementById('time') ? document.getElementById('time').textContent : null,
        stageBox: stage
          ? {
              width: Math.round(stage.getBoundingClientRect().width),
              height: Math.round(stage.getBoundingClientRect().height),
            }
          : null,
        embeddedMedia: {
          img: document.querySelectorAll('img').length,
          video: document.querySelectorAll('video').length,
          audio: document.querySelectorAll('audio').length,
          scriptSrc: document.querySelectorAll('script[src]').length,
          linkHref: document.querySelectorAll('link[href]').length,
        },
      };
    });

    const renderedText = scenes
      .map((s) =>
        [s.title || '', s.clock || '', ...s.chips, ...s.bubbles.map((b) => `${b.who || ''}${b.text}`)].join(' ')
      )
      .join(' ');
    const speakers = Array.from(
      new Set(scenes.flatMap((s) => s.bubbles.map((b) => b.who)).filter(Boolean))
    );
    const keywordPresence = {};
    for (const keyword of KEYWORDS) keywordPresence[keyword] = renderedText.includes(keyword);
    const typingChars = typingProbe.map((p) => p.chars);
    const typingNonDecreasing = typingChars.every((v, i) => i === 0 || v >= typingChars[i - 1]);

    return {
      ...facts,
      scenes,
      renderedText,
      speakers,
      keywordPresence,
      typingProbe,
      typing: {
        chars: typingChars,
        nonDecreasing: typingNonDecreasing,
        grew: typingChars[typingChars.length - 1] > typingChars[0] * 2,
      },
      externalRequests: externalRequests.length,
      externalRequestUrls: externalRequests.slice(0, 5),
      pageErrors: pageErrors.length,
      pageErrorMessages: pageErrors.slice(0, 5),
    };
  } finally {
    await page.close();
  }
}

function evaluate(mp4, webm, mp4Playback, webmPlayback, mp4Cuts, subtitle, sourcePage, renderEvidence) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });

  const mp4Duration = mp4Playback.info.durationAfterSeek || mp4Playback.info.duration;
  const [minDur, maxDur] = THRESHOLDS.durationSecRange;
  add(
    'mp4 时长在阈值内',
    typeof mp4Duration === 'number' && mp4Duration >= minDur && mp4Duration <= maxDur,
    { duration: mp4Duration, range: THRESHOLDS.durationSecRange }
  );
  add(
    'mp4 分辨率为 1280x720',
    mp4Playback.info.width === THRESHOLDS.width && mp4Playback.info.height === THRESHOLDS.height,
    { width: mp4Playback.info.width, height: mp4Playback.info.height }
  );
  add('mp4 readyState=4 且无解码错误', mp4Playback.info.readyState === THRESHOLDS.readyState && !mp4Playback.info.error, {
    readyState: mp4Playback.info.readyState,
    error: mp4Playback.info.error,
  });
  add(
    'mp4 为 H.264（avc1 + avcC）',
    mp4.videoSampleEntry.avc1 && mp4.videoSampleEntry.avcC,
    mp4.videoSampleEntry
  );
  add('mp4 无音轨（无 mp4a / soun）', !mp4.audio.mp4a && !mp4.audio.sounHandler, mp4.audio);
  add('webm 为 EBML/VP9 容器', webm.ebmlValid && webm.videoCodec.vp9, {
    ebmlMagic: webm.ebmlMagic,
    codec: webm.videoCodec,
  });
  add('webm 无音轨', !webm.audio.aOpus && !webm.audio.opusHead && !webm.audio.aVorbis, webm.audio);

  const seekAll = mp4Playback.seekChecks.every(
    (c) => Math.abs(c.currentTime - c.target) <= THRESHOLDS.seekToleranceSec
  );
  add('mp4 四个 seek 点全部命中', seekAll && mp4Playback.seekChecks.length >= 4, mp4Playback.seekChecks);

  const matched = THRESHOLDS.sceneBoundariesSec.map((boundary) => {
    const nearest = mp4Cuts.reduce(
      (best, cut) => (best === null || Math.abs(cut.t - boundary) < Math.abs(best.t - boundary) ? cut : best),
      null
    );
    return nearest ? { boundary, cut: nearest.t, offset: Number(Math.abs(nearest.t - boundary).toFixed(2)), delta: nearest.delta } : { boundary, cut: null };
  });
  const cutsOk =
    mp4Cuts.length >= THRESHOLDS.sceneBoundariesSec.length &&
    matched.every((m) => m.cut !== null && m.offset <= THRESHOLDS.sceneCutToleranceSec);
  add('检出幕切点且与分镜边界对齐（±2s）', cutsOk, { detected: mp4Cuts.length, matched });

  const lumaValues = mp4Playback.lumaSeries.map((s) => s.luma);
  const darkFrames = lumaValues.filter((v) => v < THRESHOLDS.minLumaMean).length;
  add('无整段黑屏', darkFrames <= 1, {
    min: Math.min(...lumaValues),
    max: Math.max(...lumaValues),
    darkFrames,
    samples: lumaValues.length,
  });

  add('字幕逐字推进（下方带亮像素单调增长）', subtitle.ok, subtitle);
  add(
    '母版字幕逐字打字（DOM 字数只增不减）',
    sourcePage.typing.nonDecreasing && sourcePage.typing.grew,
    sourcePage.typingProbe
  );
  add(
    '三句对白分属三个角色',
    ['林澈', '苏敏', 'dda'].every((name) => sourcePage.speakers.includes(name)),
    { speakers: sourcePage.speakers }
  );
  add(
    '六幕均有结束卡与标题',
    sourcePage.scenes.length === THRESHOLDS.expectedScenes &&
      sourcePage.scenes.every((s) => s.cardOn && s.cardTitle && s.title),
    sourcePage.scenes.map((s) => ({ no: s.no, title: s.title, cardOn: s.cardOn, cardTitle: s.cardTitle }))
  );
  add(
    '每幕对白句数 ≥ 3',
    sourcePage.scenes.every((s) => s.bubbles.length >= 3),
    sourcePage.scenes.map((s) => s.bubbles.length)
  );

  add('母版自包含（外部请求 0）', sourcePage.externalRequests === 0, {
    externalRequests: sourcePage.externalRequests,
    urls: sourcePage.externalRequestUrls,
  });
  add('母版无页面错误', sourcePage.pageErrors === 0, {
    pageErrors: sourcePage.pageErrors,
    messages: sourcePage.pageErrorMessages,
  });
  add('母版声明 6 幕且总长 01:32', sourcePage.sceneDots === THRESHOLDS.expectedScenes && /01:32/.test(sourcePage.declaredTotal || ''), {
    sceneDots: sourcePage.sceneDots,
    declaredTotal: sourcePage.declaredTotal,
  });
  const missingKeywords = KEYWORDS.filter((k) => !sourcePage.keywordPresence[k]);
  add('关键机制词齐全', missingKeywords.length === 0, { missing: missingKeywords });
  add('三个角色都在母版中出现', CHARACTERS.every((c) => sourcePage.keywordPresence[c] === true || sourcePage.speakers.includes(c)), {
    characters: CHARACTERS,
  });
  add(
    '渲染记录为 playback-complete 且 6 幕全部出现',
    renderEvidence.endedBy === 'playback-complete' &&
      Array.isArray(renderEvidence.scenesSeenDuringCapture) &&
      renderEvidence.scenesSeenDuringCapture.length === THRESHOLDS.expectedScenes,
    {
      endedBy: renderEvidence.endedBy,
      scenes: renderEvidence.scenesSeenDuringCapture,
      frames: renderEvidence.frames,
      framesPerSecond: renderEvidence.framesPerSecond,
    }
  );

  return { checks, ok: checks.every((c) => c.ok) };
}

async function main() {
  for (const [key, file] of Object.entries(FILES)) {
    if (!exists(file)) throw new Error(`缺少文件（${key}）：${rel(file)}`);
  }

  const browserPath = resolveBrowser();
  const { chromium } = loadPlaywright();

  const files = {
    mp4: describeFile(FILES.mp4),
    webm: describeFile(FILES.webm),
    html: describeFile(FILES.html),
  };
  const mp4 = parseMp4(FILES.mp4);
  const webm = parseWebm(FILES.webm);
  const renderEvidence = JSON.parse(fs.readFileSync(FILES.render, 'utf8'));

  const browser = await chromium.launch({
    executablePath: browserPath,
    headless: true,
    args: ['--disable-background-timer-throttling', '--hide-scrollbars', '--force-device-scale-factor=1', '--mute-audio'],
  });
  const context = await browser.newContext({ viewport: { width: 1320, height: 1000 }, deviceScaleFactor: 1 });

  try {
    const mp4Playback = await analyzePlayback(context, FILES.mp4, renderEvidence.outputs[1]?.duration);
    const webmPlayback = await analyzePlayback(context, FILES.webm, renderEvidence.outputs[0]?.duration);
    const mp4Cuts = detectSceneCuts(mp4Playback.lumaSeries);
    const subtitle = checkCaption(mp4Playback.captionSeries);
    const sourcePage = await inspectSourcePage(context);

    const verdict = evaluate(mp4, webm, mp4Playback, webmPlayback, mp4Cuts, subtitle, sourcePage, renderEvidence);

    const evidence = {
      generatedAt: new Date().toISOString(),
      browser: browserPath,
      files,
      thresholds: THRESHOLDS,
      mp4: { ...mp4, playback: { info: mp4Playback.info, seekChecks: mp4Playback.seekChecks } },
      webm: { ...webm, playback: { info: webmPlayback.info, seekChecks: webmPlayback.seekChecks } },
      sceneCuts: mp4Cuts,
      lumaSeries: mp4Playback.lumaSeries,
      captionCheck: subtitle,
      sourcePage,
      renderEvidence: {
        endedBy: renderEvidence.endedBy,
        frames: renderEvidence.frames,
        uniqueFrames: renderEvidence.uniqueFrames,
        framesPerSecond: renderEvidence.framesPerSecond,
        scenesSeenDuringCapture: renderEvidence.scenesSeenDuringCapture,
      },
      verdict,
    };

    fs.writeFileSync(EVIDENCE, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    process.stdout.write(
      `${JSON.stringify(
        {
          verdict: verdict.ok,
          passed: verdict.checks.filter((c) => c.ok).length,
          total: verdict.checks.length,
          failed: verdict.checks.filter((c) => !c.ok).map((c) => c.name),
          sceneCuts: mp4Cuts.map((c) => c.t),
          mp4: mp4Playback.info,
          webm: webmPlayback.info,
        },
        null,
        2
      )}\n`
    );
    if (!verdict.ok) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  process.stderr.write(`校验失败：${error && error.stack ? error.stack : error}\n`);
  process.exitCode = 1;
});
