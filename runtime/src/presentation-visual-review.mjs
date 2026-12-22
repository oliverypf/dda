// Multimodal VLM visual self-check for presentations compiled by presentation.build / presentation.patch.
// Captures bounded PNG screenshots of key slides via Playwright and optionally runs a single-turn
// aesthetic & density audit through an image-capable model provider, returning slide-indexed findings
// that can be applied directly via presentation.patch.

import {
  closeHeadlessBrowser,
  createHeadlessBrowserSession,
  launchHeadlessBrowser
} from './presentation-builder.mjs';
import {
  describeVisionError,
  isVisionUnsupportedError,
  markModelVisionUnsupported,
  selectVisionModelEntry as selectSharedVisionModelEntry,
  supportsVisionModel as sharedSupportsVisionModel
} from './vision-model.mjs';

const VISUAL_HEAVY_LAYOUTS = new Set([
  'executive-summary',
  'roadmap',
  'matrix',
  'composite',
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
  for (const list of [visualCheck?.overflows, visualCheck?.overlaps, visualCheck?.outOfBounds, visualCheck?.edgeLabelIssues, visualCheck?.svgIssues]) {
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
      const slideLocator = locators.nth(slideNum - 1);
      let buf = await slideLocator.screenshot({
        type: 'png',
        animations: 'disabled',
        timeout: timeoutMs
      });
      let mimeType = 'image/png';
      // Compress large PNG slides (> 64 KB) to JPEG quality 80 so multi-slide
      // captures remain well below ToolRegistry output and VLM request caps.
      if (buf.byteLength > 64 * 1024) {
        try {
          const jpgBuf = await slideLocator.screenshot({
            type: 'jpeg',
            quality: 80,
            animations: 'disabled',
            timeout: timeoutMs
          });
          if (jpgBuf.byteLength > 0 && jpgBuf.byteLength < buf.byteLength) {
            buf = jpgBuf;
            mimeType = 'image/jpeg';
          }
        } catch {
          // Fall back to the captured PNG if JPEG encoding is unavailable.
        }
      }
      images.push({
        slide: slideNum,
        mimeType,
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
  'You are an executive presentation & technical diagram reviewer (Huawei / management-consulting caliber) auditing rendered 16:9 slide screenshots paired with each slide\'s exact diagram topology when available.',
  'Inspect each screenshot for: (1) diagram accuracy against user focus/feedback and slide claims (wrong arrow direction, missing/extra connectors, misconnected nodes, mismatched labels, tangled lines, or broken custom SVG geometry); (2) visual crowding, text clipping/overflow, awkward orphan line wraps, or colliding boxes/arrows/SVG text; (3) 5-second executive hierarchy and alignment; (4) color contrast and VI restraint; (5) redundant headers, cluttered footers, or truly broken lopsided panels.',
  'CRITICAL: Never demand filler prose or extra bullets on a clean, concise executive slide with intentional whitespace; only suggest concrete layout/copy/diagram improvements that genuinely elevate executive accuracy and readability. When a slide includes diagramSummary (node IDs, edge indices, actor IDs, message steps, or SVG text), reference exact IDs/indices/text in issue and suggestedPatch (prefer presentation.patch op="patch_diagram" or "update_slide").',
  'Return ONLY strict JSON matching:',
  '{"status":"PASS"|"REVISE","score":0-100,"summary":"concise 1-sentence verdict","findings":[{"slide":1,"severity":"high"|"medium"|"low","category":"crowding"|"whitespace"|"contrast"|"diagram"|"hierarchy"|"truncation","issue":"exact visual problem with spatial region and node/edge IDs","suggestedPatch":"concrete presentation.patch change"}]}',
  'If all slides are visually crisp, accurate, balanced, and executive-ready, return status="PASS" with findings=[].'
].join('\n');

const VISION_REVIEW_TIMEOUT_MS = 45_000;

export const supportsVisionModel = sharedSupportsVisionModel;
export const selectVisionModelEntry = selectSharedVisionModelEntry;

const buildVisualReviewUserPrompt = ({ deckTitle = '', focus = '', slides = [], layoutAudit, visualCheck } = {}) => {
  const lines = [
    `Deck title: ${deckTitle || '(untitled)'}`,
    `Reviewing ${slides.length} rendered 16:9 slide screenshot(s): ${slides.map((s) => `#${s.slide} (${s.layout || 'slide'})`).join(', ')}.`
  ];
  if (typeof focus === 'string' && focus.trim()) {
    lines.push(`User revision focus (highest priority — verify whether the rendered diagram/slide matches or contradicts this feedback): ${focus.trim().slice(0, 600)}`);
  }
  const blockingWarnings = Array.isArray(layoutAudit?.warnings)
    ? layoutAudit.warnings.filter((w) => w?.severity === 'blocking').slice(0, 8)
    : [];
  if (blockingWarnings.length > 0) {
    lines.push(`Static blocking warnings already detected: ${blockingWarnings.map((w) => `slide ${w.slide} ${w.code}`).join('; ')}.`);
  }
  const domIssues = [
    ...(Array.isArray(visualCheck?.overflows) ? visualCheck.overflows.map((i) => `slide ${i.slide} overflow`) : []),
    ...(Array.isArray(visualCheck?.overlaps) ? visualCheck.overlaps.map((i) => `slide ${i.slide} overlap`) : []),
    ...(Array.isArray(visualCheck?.outOfBounds) ? visualCheck.outOfBounds.map((i) => `slide ${i.slide} outOfBounds`) : []),
    ...(Array.isArray(visualCheck?.edgeLabelIssues) ? visualCheck.edgeLabelIssues.map((i) => `slide ${i.slide} edgeLabel ${i.kind}`) : []),
    ...(Array.isArray(visualCheck?.svgIssues) ? visualCheck.svgIssues.map((i) => `slide ${i.slide} ${i.kind}`) : [])
  ].slice(0, 10);
  if (domIssues.length > 0) {
    lines.push(`Playwright DOM issues already detected: ${domIssues.join('; ')}.`);
  }
  lines.push('Audit each attached slide screenshot visually and return ONLY the required JSON object.');
  return lines.join('\n');
};

export function createModelVisionReviewer({
  getActiveProvider,
  resolveModelEntryProvider,
  modelConfig,
  timeoutMs = VISION_REVIEW_TIMEOUT_MS,
  onVisionSwitch,
  onVisionRestore,
  logger,
  env = process.env
} = {}) {
  const checkAvailability = () => {
    const activeProvider = typeof getActiveProvider === 'function' ? getActiveProvider() : undefined;
    return selectVisionModelEntry(modelConfig, activeProvider, { env });
  };

  const reviewer = async ({ system, deckTitle, focus, slides = [], layoutAudit, visualCheck, customContent, reason = 'presentation-visual-review', signal } = {}) => {
    const activeProvider = typeof getActiveProvider === 'function' ? getActiveProvider() : undefined;
    const content = Array.isArray(customContent) && customContent.length > 0
      ? customContent
      : [
          { type: 'text', text: buildVisualReviewUserPrompt({ deckTitle, focus, slides, layoutAudit, visualCheck }) }
        ];
    if (!Array.isArray(customContent) || customContent.length === 0) {
      for (const slide of slides) {
        const topologyText = slide.diagramSummary
          ? `\nDiagram topology (exact IDs/regions/edges): ${JSON.stringify(slide.diagramSummary).slice(0, 3200)}`
          : '';
        content.push({
          type: 'text',
          text: `Slide ${slide.slide} (layout=${slide.layout || 'unknown'}): ${slide.title || '(untitled)'}${topologyText}`
        });
        content.push({
          type: 'input-image',
          dataUrl: `data:${slide.mimeType || 'image/png'};base64,${slide.dataBase64}`
        });
      }
    }
    const attachedImageCount = content.filter((b) => b?.type === 'input-image').length;

    const triedCandidates = new Set();
    const rejectedModels = [];
    let lastHttpStatus;
    let lastUnsupportedCause = '';
    let ignoreActive = false;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const selection = selectVisionModelEntry(modelConfig, activeProvider, { env, ignoreActive });
      if (!selection.available) {
        if (rejectedModels.length > 0) {
          return {
            unavailable: true,
            visionUnsupported: true,
            ...(lastHttpStatus ? { httpStatus: lastHttpStatus } : {}),
            rejectedModels,
            reason: `Vision model ${rejectedModels.join(', ')} rejected image inputs (${lastUnsupportedCause || 'HTTP 406'}); no alternative vision-capable model is available. Rely on layoutAudit, Playwright visualCheck, and diagramSummaries without retrying presentation.visual_review.`
          };
        }
        return {
          unavailable: true,
          ...(selection.visionUnsupported ? { visionUnsupported: true } : {}),
          reason: selection.reason
        };
      }

      const candidateKey = `${selection.source}:${selection.entry?.provider ?? activeProvider?.provider ?? ''}:${selection.model ?? ''}`;
      if (triedCandidates.has(candidateKey)) {
        return {
          unavailable: true,
          visionUnsupported: rejectedModels.length > 0,
          ...(lastHttpStatus ? { httpStatus: lastHttpStatus } : {}),
          ...(rejectedModels.length > 0 ? { rejectedModels } : {}),
          reason: rejectedModels.length > 0
            ? `Vision model ${rejectedModels.join(', ')} rejected image inputs (${lastUnsupportedCause || 'HTTP 406'}); no alternative vision-capable model is available.`
            : selection.reason || 'No alternative vision-capable model is available.'
        };
      }
      triedCandidates.add(candidateKey);

      let provider = selection.useActive ? activeProvider : undefined;
      if (!provider && selection.entry && typeof resolveModelEntryProvider === 'function') {
        provider = await resolveModelEntryProvider(selection.entry);
      }
      if (!provider || typeof provider.stream !== 'function') {
        if (rejectedModels.length > 0) {
          return {
            unavailable: true,
            visionUnsupported: true,
            ...(lastHttpStatus ? { httpStatus: lastHttpStatus } : {}),
            rejectedModels,
            reason: `Vision model ${rejectedModels.join(', ')} rejected image inputs (${lastUnsupportedCause || 'HTTP 406'}); fallback vision provider stream interface is unavailable.`
          };
        }
        return { unavailable: true, reason: 'Vision model provider stream interface is unavailable.' };
      }

      const switchedModel = Boolean(!selection.useActive && activeProvider && provider !== activeProvider);
      if (switchedModel) {
        await onVisionSwitch?.({
          reason,
          fromModel: activeProvider.model,
          fromProvider: activeProvider.provider,
          toModel: provider.model || selection.model,
          toProvider: provider.provider,
          imageCount: attachedImageCount
        });
      }

      const controller = new AbortController();
      const onAbort = () => controller.abort(signal?.reason ?? new Error('VISUAL_REVIEW_ABORTED'));
      if (signal?.aborted) onAbort();
      else signal?.addEventListener?.('abort', onAbort, { once: true });
      const timer = setTimeout(() => controller.abort(new Error('VISUAL_REVIEW_TIMEOUT')), Math.max(5_000, timeoutMs));

      let rawText = '';
      let reviewOk = false;
      let reviewError;
      let shouldFallbackNext = false;
      try {
        for await (const chunk of provider.stream({
          cacheRole: 'visual-review',
          system,
          messages: [{ role: 'user', content }],
          tools: [],
          maxTokens: 1600,
          temperature: 0.1,
          signal: controller.signal
        })) {
          if (controller.signal.aborted) throw controller.signal.reason ?? new Error('VISUAL_REVIEW_ABORTED');
          if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
            rawText += chunk.text;
          }
          if (chunk?.type === 'finish' && ['error', 'aborted'].includes(chunk.reason?.kind)) {
            throw new Error(`VISUAL_REVIEW_${String(chunk.reason?.kind ?? 'FAILED').toUpperCase()}`);
          }
        }
        reviewOk = true;
        return {
          rawText,
          reviewerModel: provider.model || selection.model || 'vision-model',
          reviewerSource: selection.source
        };
      } catch (error) {
        const failedModel = provider.model || selection.model || 'unknown';
        reviewError = describeVisionError(error, { maxChars: 200 });
        logger?.warn?.(`presentation visual review model fallback | model=${failedModel} | error=${reviewError}`);
        if (isVisionUnsupportedError(error)) {
          markModelVisionUnsupported(provider);
          if (selection.entry) markModelVisionUnsupported(selection.entry);
          if (selection.useActive) {
            ignoreActive = true;
            if (activeProvider) {
              markModelVisionUnsupported({
                provider: activeProvider.provider ?? modelConfig?.provider,
                model: activeProvider.model ?? modelConfig?.model,
                ...(activeProvider.endpoint ?? modelConfig?.endpoint ? { endpoint: activeProvider.endpoint ?? modelConfig?.endpoint } : {}),
                ...(activeProvider.baseURL ?? modelConfig?.baseURL ? { baseURL: activeProvider.baseURL ?? modelConfig?.baseURL } : {})
              });
            }
          }
          if (!rejectedModels.includes(failedModel)) rejectedModels.push(failedModel);
          const statusNum = Number(error?.httpStatus);
          if (Number.isInteger(statusNum) && statusNum > 0) lastHttpStatus = statusNum;
          else if (/\b406\b/.test(reviewError)) lastHttpStatus = 406;
          lastUnsupportedCause = reviewError;
          shouldFallbackNext = true;
        } else {
          throw error;
        }
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener?.('abort', onAbort);
        if (switchedModel) {
          await onVisionRestore?.({
            reason,
            fromModel: provider.model || selection.model,
            fromProvider: provider.provider,
            toModel: activeProvider.model,
            toProvider: activeProvider.provider,
            imageCount: attachedImageCount,
            ok: reviewOk,
            ...(reviewError ? { error: reviewError } : {})
          });
        }
      }
      if (!shouldFallbackNext) break;
    }

    return {
      unavailable: true,
      visionUnsupported: rejectedModels.length > 0,
      ...(lastHttpStatus ? { httpStatus: lastHttpStatus } : {}),
      ...(rejectedModels.length > 0 ? { rejectedModels } : {}),
      reason: `Vision model ${rejectedModels.join(', ') || 'configured'} rejected image inputs (${lastUnsupportedCause || 'HTTP 406'}); no alternative vision-capable model is available. Rely on layoutAudit, Playwright visualCheck, and diagramSummaries without retrying presentation.visual_review.`
    };
  };

  reviewer.checkAvailability = checkAvailability;
  return reviewer;
}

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
  diagramSummaries,
  focus,
  includeCapturedImages = false,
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
  const capturedImagesPayload = includeCapturedImages ? { capturedImages: capture.images } : {};
  const totalImageBytes = capture.images.reduce((sum, img) => sum + img.bytes, 0);
  const summaryMap = diagramSummaries instanceof Map
    ? diagramSummaries
    : new Map(
        Array.isArray(diagramSummaries)
          ? diagramSummaries.map((entry) => [entry.slide, entry.summary])
          : []
      );
  const focusText = typeof focus === 'string' && focus.trim() ? focus.trim().slice(0, 600) : '';
  if (typeof visionReviewer !== 'function') {
    return {
      status: 'CAPTURED_ONLY',
      engine: capture.engine,
      selectedSlides,
      capturedCount: capture.images.length,
      totalImageBytes,
      fallbackReason: 'VISION_REVIEWER_UNCONFIGURED',
      findings: [],
      note: 'Slide screenshots captured cleanly; configure an image-capable vision model to enable automated VLM aesthetic review.'
    };
  }
  try {
    const raw = await visionReviewer({
      system: VISUAL_REVIEW_SYSTEM_PROMPT,
      deckTitle: deck?.title ?? '',
      ...(focusText ? { focus: focusText } : {}),
      layoutAudit,
      visualCheck,
      slides: capture.images.map((img) => ({
        slide: img.slide,
        title: deck?.slides?.[img.slide - 1]?.title ?? '',
        layout: deck?.slides?.[img.slide - 1]?.layout ?? '',
        ...(summaryMap.has(img.slide) ? { diagramSummary: summaryMap.get(img.slide) } : {}),
        mimeType: img.mimeType,
        dataBase64: img.dataBase64
      })),
      signal
    });
    if (raw && typeof raw === 'object' && raw.unavailable === true) {
      // Omit raw base64 screenshots on unavailable/406 fallback so the tool result
      // stays compact (never hitting TOOL_OUTPUT_TOO_LARGE) and does not re-trigger
      // redundant multimodal calls downstream.
      return {
        status: 'CAPTURED_ONLY',
        engine: capture.engine,
        selectedSlides,
        capturedCount: capture.images.length,
        totalImageBytes,
        ...(raw.visionUnsupported ? { visionUnsupported: true } : {}),
        ...(Number.isInteger(Number(raw.httpStatus)) ? { visionHttpStatus: Number(raw.httpStatus) } : {}),
        ...(Array.isArray(raw.rejectedModels) && raw.rejectedModels.length ? { rejectedModels: raw.rejectedModels } : {}),
        fallbackReason: raw.visionUnsupported ? 'VISION_MODEL_UNSUPPORTED' : 'VISION_MODEL_UNAVAILABLE',
        findings: [],
        note: raw.reason || 'Slide screenshots captured cleanly; configure an image-capable vision model to enable automated VLM aesthetic review.'
      };
    }
    const reviewerModel = raw && typeof raw === 'object' && typeof raw.reviewerModel === 'string'
      ? raw.reviewerModel
      : undefined;
    const reviewerSource = raw && typeof raw === 'object' && typeof raw.reviewerSource === 'string'
      ? raw.reviewerSource
      : undefined;
    const rawPayload = raw && typeof raw === 'object' && typeof raw.rawText === 'string'
      ? raw.rawText
      : raw;
    const parsed = typeof rawPayload === 'string'
      ? parseVisualReviewJson(rawPayload)
      : (rawPayload && typeof rawPayload === 'object' ? parseVisualReviewJson(JSON.stringify(rawPayload)) : null);
    if (!parsed) {
      const rawExcerpt = typeof rawPayload === 'string' ? rawPayload.replace(/\s+/gu, ' ').trim().slice(0, 240) : '';
      return {
        status: 'CAPTURED_ONLY',
        engine: capture.engine,
        selectedSlides,
        capturedCount: capture.images.length,
        totalImageBytes,
        ...(reviewerModel ? { reviewerModel } : {}),
        ...(reviewerSource ? { reviewerSource } : {}),
        fallbackReason: 'VISION_NON_JSON_RESPONSE',
        ...(rawExcerpt ? { rawSummaryExcerpt: rawExcerpt } : {}),
        findings: [],
        note: 'Vision reviewer returned non-JSON output; static + DOM checks remain authoritative.'
      };
    }
    return {
      ...parsed,
      engine: capture.engine,
      selectedSlides,
      capturedCount: capture.images.length,
      totalImageBytes,
      ...(reviewerModel ? { reviewerModel } : {}),
      ...(reviewerSource ? { reviewerSource } : {}),
      ...capturedImagesPayload
    };
  } catch (error) {
    const unsupported = isVisionUnsupportedError(error);
    const cause = describeVisionError(error, { maxChars: 220 });
    const httpStatus = Number.isInteger(Number(error?.httpStatus)) && Number(error.httpStatus) > 0
      ? Number(error.httpStatus)
      : (/\b406\b/.test(cause) ? 406 : undefined);
    // Omit raw base64 screenshots on VLM error/406 fallback to keep tool output
    // strictly within MAX_BOUNDED_OUTPUT and avoid re-sending rejected images.
    return {
      status: 'CAPTURED_ONLY',
      engine: capture.engine,
      selectedSlides,
      capturedCount: capture.images.length,
      totalImageBytes,
      ...(unsupported ? { visionUnsupported: true } : {}),
      ...(httpStatus ? { visionHttpStatus: httpStatus } : {}),
      fallbackReason: unsupported ? 'VISION_MODEL_UNSUPPORTED' : 'VISION_REVIEW_ERROR',
      findings: [],
      note: unsupported
        ? `Vision reviewer rejected image inputs (${cause}). Do not retry presentation.visual_review; static layoutAudit, Playwright visualCheck, and diagramSummaries remain authoritative.`
        : `Vision reviewer skipped (${cause}). Static layoutAudit and Playwright visualCheck remain authoritative.`
    };
  }
}
