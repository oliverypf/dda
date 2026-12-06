// Multimodal VLM visual self-check for presentations compiled by presentation.build / presentation.patch.
// Captures bounded PNG screenshots of key slides via Playwright and optionally runs a single-turn
// aesthetic & density audit through an image-capable model provider, returning slide-indexed findings
// that can be applied directly via presentation.patch.

import {
  closeHeadlessBrowser,
  createHeadlessBrowserSession,
  launchHeadlessBrowser
} from './presentation-builder.mjs';

const VISUAL_HEAVY_LAYOUTS = new Set([
  'architecture',
  'flowchart',
  'sequence',
  'diagram',
  'chart',
  'table',
  'cards',
  'comparison'
]);

const DEFAULT_MAX_REVIEW_SLIDES = 6;
const MAX_REVIEW_SLIDES = 12;

export function selectSlidesForVisualReview(deck, layoutAudit, visualCheck, { maxSlides = DEFAULT_MAX_REVIEW_SLIDES, explicitSlides } = {}) {
  const slides = Array.isArray(deck?.slides) ? deck.slides : [];
  if (!slides.length) return [];
  const cap = Math.max(1, Math.min(MAX_REVIEW_SLIDES, Number(maxSlides) || DEFAULT_MAX_REVIEW_SLIDES));
  if (Array.isArray(explicitSlides) && explicitSlides.length > 0) {
    return [...new Set(
      explicitSlides
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= slides.length)
    )].slice(0, cap);
  }
  const scores = new Map();
  const bump = (slideNum, weight) => {
    if (!Number.isInteger(slideNum) || slideNum < 1 || slideNum > slides.length) return;
    scores.set(slideNum, (scores.get(slideNum) ?? 0) + weight);
  };
  // Always inspect cover (slide 1) and closing/summary slide.
  bump(1, 50);
  if (slides.length > 1) bump(slides.length, 25);

  for (const warn of Array.isArray(layoutAudit?.warnings) ? layoutAudit.warnings : []) {
    if (Number.isInteger(warn?.slide) && warn.slide >= 1) bump(warn.slide, 40);
  }
  for (const list of [visualCheck?.overflows, visualCheck?.overlaps, visualCheck?.outOfBounds, visualCheck?.edgeLabelIssues]) {
    for (const issue of Array.isArray(list) ? list : []) {
      const slideNum = Number(issue?.slide ?? issue?.slideNumber);
      if (Number.isInteger(slideNum) && slideNum >= 1) bump(slideNum, 60);
    }
  }
  slides.forEach((slide, idx) => {
    const slideNum = idx + 1;
    if (VISUAL_HEAVY_LAYOUTS.has(String(slide?.layout ?? '').toLowerCase())) {
      bump(slideNum, 30);
    } else {
      bump(slideNum, 5);
    }
  });
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, cap)
    .map(([slideNum]) => slideNum)
    .sort((a, b) => a - b);
}

export async function captureSlideReviewImages(previewHtml, {
  slideIndices = [],
  browserSession,
  timeoutMs = 15000,
  signal
} = {}) {
  if (typeof previewHtml !== 'string' || !previewHtml.trim() || !slideIndices.length) {
    return { status: 'SKIPPED', engine: 'skipped', images: [] };
  }
  const ownSession = !browserSession;
  const session = browserSession ?? createHeadlessBrowserSession({ launch: launchHeadlessBrowser, signal });
  let context;
  try {
    const acquired = await session.acquire();
    if (!acquired?.browser) {
      return { status: 'UNAVAILABLE', engine: acquired?.engine ?? 'unavailable', images: [], note: acquired?.error ?? 'browser unavailable' };
    }
    context = await acquired.browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1
    });
    const page = await context.newPage();
    await page.setContent(previewHtml, { waitUntil: 'load', timeout: timeoutMs });
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    const locators = page.locator('.slide');
    const total = await locators.count();
    const images = [];
    for (const slideNum of slideIndices) {
      if (slideNum < 1 || slideNum > total) continue;
      const buf = await locators.nth(slideNum - 1).screenshot({
        type: 'png',
        animations: 'disabled',
        timeout: timeoutMs
      });
      images.push({
        slide: slideNum,
        mimeType: 'image/png',
        bytes: buf.byteLength,
        dataBase64: buf.toString('base64')
      });
    }
    return { status: 'CAPTURED', engine: acquired.engine, images };
  } catch (error) {
    return {
      status: 'UNAVAILABLE',
      engine: 'error',
      images: [],
      note: error instanceof Error ? error.message.slice(0, 200) : String(error ?? 'capture failed')
    };
  } finally {
    if (context) await closeHeadlessBrowser(context, { timeoutMs: 1500 });
    if (ownSession) await session.close();
  }
}

const VISUAL_REVIEW_SYSTEM_PROMPT = [
  'You are an executive presentation design reviewer auditing rendered 16:9 slide screenshots.',
  'Inspect each screenshot for: (1) visual crowding or text clipping/overflow, (2) unbalanced whitespace or sparse empty panels, (3) low color contrast or unreadable labels/arrows in diagrams/charts, (4) hierarchy/alignment issues, (5) redundant headers or cluttered footers.',
  'Return ONLY strict JSON matching:',
  '{"status":"PASS"|"REVISE","score":0-100,"summary":"concise 1-sentence verdict","findings":[{"slide":1,"severity":"high"|"medium"|"low","category":"crowding"|"whitespace"|"contrast"|"diagram"|"hierarchy"|"truncation","issue":"exact visual problem","suggestedPatch":"concrete presentation.patch change"}]}',
  'If all slides are visually crisp, balanced, and executive-ready, return status="PASS" with findings=[].'
].join('\n');

export function parseVisualReviewJson(rawText) {
  const cleaned = String(rawText ?? '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(cleaned)?.[1]?.trim() ?? cleaned;
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(fenced.slice(start, end + 1));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const status = parsed.status === 'REVISE' ? 'REVISE' : 'PASS';
    const score = Number.isFinite(Number(parsed.score)) ? Math.max(0, Math.min(100, Math.round(Number(parsed.score)))) : (status === 'PASS' ? 90 : 70);
    const findings = Array.isArray(parsed.findings)
      ? parsed.findings
          .filter((item) => item && typeof item === 'object' && typeof item.issue === 'string' && item.issue.trim())
          .slice(0, 20)
          .map((item) => ({
            slide: Number.isInteger(Number(item.slide)) ? Number(item.slide) : 1,
            severity: ['high', 'medium', 'low'].includes(item.severity) ? item.severity : 'medium',
            category: String(item.category ?? 'hierarchy').slice(0, 40),
            issue: String(item.issue).trim().slice(0, 300),
            ...(typeof item.suggestedPatch === 'string' && item.suggestedPatch.trim()
              ? { suggestedPatch: item.suggestedPatch.trim().slice(0, 300) }
              : {})
          }))
      : [];
    return {
      status: findings.some((f) => f.severity === 'high') ? 'REVISE' : status,
      score,
      summary: typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 300) : '',
      findings
    };
  } catch {
    return null;
  }
}

export async function reviewPresentationVisuals({
  deck,
  previewHtml,
  layoutAudit,
  visualCheck,
  visionReviewer,
  maxSlides = DEFAULT_MAX_REVIEW_SLIDES,
  explicitSlides,
  browserSession,
  signal
} = {}) {
  const selectedSlides = selectSlidesForVisualReview(deck, layoutAudit, visualCheck, { maxSlides, explicitSlides });
  if (!selectedSlides.length) {
    return { status: 'SKIPPED', selectedSlides: [], capturedCount: 0, findings: [] };
  }
  const capture = await captureSlideReviewImages(previewHtml, { slideIndices: selectedSlides, browserSession, signal });
  if (capture.status !== 'CAPTURED' || !capture.images.length) {
    return {
      status: 'UNAVAILABLE',
      engine: capture.engine,
      selectedSlides,
      capturedCount: 0,
      findings: [],
      note: capture.note ?? 'Unable to capture slide screenshots for visual review.'
    };
  }
  if (typeof visionReviewer !== 'function') {
    return {
      status: 'CAPTURED_ONLY',
      engine: capture.engine,
      selectedSlides,
      capturedCount: capture.images.length,
      totalImageBytes: capture.images.reduce((sum, img) => sum + img.bytes, 0),
      findings: [],
      note: 'Slide screenshots captured cleanly; configure an image-capable vision model to enable automated VLM aesthetic review.'
    };
  }
  try {
    const raw = await visionReviewer({
      system: VISUAL_REVIEW_SYSTEM_PROMPT,
      deckTitle: deck?.title ?? '',
      slides: capture.images.map((img) => ({
        slide: img.slide,
        title: deck?.slides?.[img.slide - 1]?.title ?? '',
        layout: deck?.slides?.[img.slide - 1]?.layout ?? '',
        mimeType: img.mimeType,
        dataBase64: img.dataBase64
      })),
      signal
    });
    const parsed = typeof raw === 'string' ? parseVisualReviewJson(raw) : (raw && typeof raw === 'object' ? parseVisualReviewJson(JSON.stringify(raw)) : null);
    if (!parsed) {
      return {
        status: 'CAPTURED_ONLY',
        engine: capture.engine,
        selectedSlides,
        capturedCount: capture.images.length,
        findings: [],
        note: 'Vision reviewer returned non-JSON output; static + DOM checks remain authoritative.'
      };
    }
    return {
      ...parsed,
      engine: capture.engine,
      selectedSlides,
      capturedCount: capture.images.length
    };
  } catch (error) {
    return {
      status: 'CAPTURED_ONLY',
      engine: capture.engine,
      selectedSlides,
      capturedCount: capture.images.length,
      findings: [],
      note: `Vision reviewer skipped (${error instanceof Error ? error.message.slice(0, 140) : 'error'}).`
    };
  }
}
