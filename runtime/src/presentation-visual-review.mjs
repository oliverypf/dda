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
  'topology',
  'flowchart',
  'sequence',
  'freeform',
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
  'Inspect each screenshot for: (1) diagram accuracy against user focus/feedback and slide claims (wrong arrow direction, missing/extra connectors, misconnected nodes, mismatched labels, tangled lines, or broken custom SVG geometry); (2) visual crowding, text clipping/overflow, awkward orphan line wraps, or colliding boxes/arrows/SVG text; (3) 3-band Huawei slide hierarchy — top/bottom key points (topBullets/bottomBullets/bullets) MUST stay clean and unboxed (flag mindless box-in-box around prose or redundant outer wrappers around diagrams/tables!), while the middle band carries either a clean table or a hierarchical solution diagram (architecture/topology/flowchart/sequence/interaction) where outer big boxes (layers/domains/stages/groups/actorGroups/phases) wrap related inner small boxes; (4) Huawei engineering VI restraint on huawei-exec decks (pure #FFFFFF inner boxes with crisp #191919 black borders, #F5F5F5 headers for outer domain/table headers, red #C7000B titles, Microsoft YaHei typography, black body text, red+bold ONLY for focal emphasis, minimal decorative stripes, zero pastel/pink/rainbow AI-style tinted card fills); (5) redundant headers, cluttered footers, or truly broken lopsided panels.',
  'CRITICAL: Never demand filler prose or extra bullets on a clean, concise executive slide with intentional whitespace; only suggest concrete layout/copy/diagram improvements that genuinely elevate executive accuracy and readability. When a slide includes diagramSummary (node IDs, edge indices, actor IDs, message steps, or SVG text), reference exact IDs/indices/text in issue and suggestedPatch (prefer presentation.patch op="patch_diagram" or "update_slide").',
  'Return ONLY strict JSON matching:',
  '{"status":"PASS"|"REVISE","score":0-100,"summary":"concise 1-sentence verdict","findings":[{"slide":1,"severity":"high"|"medium"|"low","category":"crowding"|"whitespace"|"contrast"|"diagram"|"hierarchy"|"truncation","issue":"exact visual problem with spatial region and node/edge IDs","suggestedPatch":"concrete presentation.patch change"}]}',
  'If all slides are visually crisp, accurate, balanced, and executive-ready, return status="PASS" with findings=[].'
].join('\n');

const VISION_REVIEW_TIMEOUT_MS = 45_000;

export const supportsVisionModel = sharedSupportsVisionModel;
export const selectVisionModelEntry = selectSharedVisionModelEntry;

const SKETCH_FIDELITY_PROMPT_ADDENDUM = [
  'REFERENCE SKETCH COMPARISON (highest priority — compare each rendered slide directly against the attached reference sketch image(s)):',
  '(a) Missing or hallucinated boxes, containers, text labels, or annotations;',
  '(b) 2D spatial layout mismatch (left/center/right, top/bottom, container nesting, row/column alignment);',
  '(c) Shape primitive mismatch (cylinder, diamond, cloud, chevron, ellipse, dashed container, block arrow, brace, callout);',
  '(d) Arrow direction, port attachment, dashed/solid line style, arrowhead polarity, or connector label mismatch;',
  '(e) Overlap, crowding, or clipped text inside shapes.',
  'Emit category="sketch_mismatch" (or "diagram") with exact element IDs, suggested x/y/w/h, shape, reverseEdges, updateEdges, or addNodes for presentation.patch (op="patch_diagram").'
].join('\n');

const SKETCH_EXTRACT_SYSTEM_PROMPT = [
  'You are an expert technical architect and PowerPoint vector designer converting a hand-drawn sketch, whiteboard photo, wireframe, or diagram image into a 100% native editable PowerPoint blueprint on a normalized 1000x560 canvas (origin top-left).',
  'Regularize rough hand-drawn positions onto clean aligned rows/columns and symmetric box sizes while faithfully preserving the exact 2D topology, container nesting, shape types, colors, verbatim labels, and arrow directions.',
  'NEVER output SVG markup; use ONLY native PPT element shapes:',
  'container, roundRect, rect, pill, ellipse, diamond, cylinder, cloud, hexagon, octagon, pentagon, parallelogram, trapezoid, triangle, chevron, homePlate, notchedArrow, rightArrow, leftArrow, upArrow, downArrow, leftRightArrow, upDownArrow, circularArrow, document, cube, funnel, donut, callout, leftBrace, rightBrace, leftBracket, rightBracket, star, plus, text.',
  'Return ONLY strict JSON matching:',
  '{"summary":"1-2 sentence overview","recommendedLayout":"freeform"|"architecture"|"topology"|"flowchart"|"sequence","slideTitle":"concise title","subtitle":"optional 1-line subtitle","canvas":{"width":1000,"height":560},"elements":[{"id":"el_1","shape":"container|roundRect|cylinder|...","x":0,"y":0,"w":180,"h":80,"label":"verbatim label","detail":"optional","bullets":[],"badge":"","status":"","tone":"neutral|accent|secondary|emerald|amber|rose|violet","fill":"#optional","stroke":"#optional","borderStyle":"solid|dashed|dotted|none","emphasis":false}],"edges":[{"from":"el_1","to":"el_2","label":"optional","fromPort":"auto|top|bottom|left|right","toPort":"auto|top|bottom|left|right","routing":"orthogonal|straight","style":"solid|dashed","bidirectional":false,"tone":""}],"notes":["optional layout note"]}'
].join('\n');

const parseImageDimensions = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf.length >= 24 && buf.toString('ascii', 12, 16) === 'IHDR') {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf.length >= 10) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) break;
      const marker = buf[offset + 1];
      const segLen = buf.readUInt16BE(offset + 2);
      if ([0xc0, 0xc1, 0xc2].includes(marker) && offset + 9 <= buf.length) {
        const height = buf.readUInt16BE(offset + 5);
        const width = buf.readUInt16BE(offset + 7);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (segLen < 2) break;
      offset += 2 + segLen;
    }
  }
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf.length >= 30 && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && buf.length >= 30) {
      const width = 1 + buf.readUIntLE(24, 3);
      const height = 1 + buf.readUIntLE(27, 3);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8L' && buf.length >= 25) {
      const bits = buf.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }
  return null;
};

const extractJsonObject = (rawText) => {
  const cleaned = String(rawText ?? '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(cleaned)?.[1]?.trim() ?? cleaned;
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(fenced.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const sanitizeSketchBlueprint = (parsed) => {
  const canvasW = Math.max(100, Number(parsed?.canvas?.width) || 1000);
  const canvasH = Math.max(100, Number(parsed?.canvas?.height) || 560);
  const usedIds = new Set();
  const elements = Array.isArray(parsed?.elements)
    ? parsed.elements.slice(0, 36).map((el, idx) => {
        if (!el || typeof el !== 'object') return null;
        const x = Number(el.x);
        const y = Number(el.y);
        const w = Number(el.w ?? el.width);
        const h = Number(el.h ?? el.height);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
        let id = String(el.id ?? '').trim().slice(0, 48) || `el_${idx + 1}`;
        if (usedIds.has(id)) {
          let s = 2;
          while (usedIds.has(`${id}_${s}`)) s += 1;
          id = `${id}_${s}`;
        }
        usedIds.add(id);
        return {
          id,
          shape: String(el.shape ?? el.kind ?? 'roundRect').trim().slice(0, 32) || 'roundRect',
          x: Math.round(Math.max(0, Math.min(canvasW - 10, x))),
          y: Math.round(Math.max(0, Math.min(canvasH - 10, y))),
          w: Math.round(Math.max(16, Math.min(canvasW, w))),
          h: Math.round(Math.max(16, Math.min(canvasH, h))),
          ...(typeof el.label === 'string' && el.label.trim() ? { label: el.label.trim().slice(0, 120) } : {}),
          ...(typeof el.detail === 'string' && el.detail.trim() ? { detail: el.detail.trim().slice(0, 160) } : {}),
          ...(Array.isArray(el.bullets) && el.bullets.length ? { bullets: el.bullets.filter((b) => typeof b === 'string' && b.trim()).slice(0, 5).map((b) => b.trim().slice(0, 110)) } : {}),
          ...(typeof el.badge === 'string' && el.badge.trim() ? { badge: el.badge.trim().slice(0, 24) } : {}),
          ...(typeof el.status === 'string' && el.status.trim() ? { status: el.status.trim().slice(0, 18) } : {}),
          ...(typeof el.tone === 'string' && el.tone.trim() ? { tone: el.tone.trim().slice(0, 24) } : {}),
          ...(typeof el.fill === 'string' && el.fill.trim() ? { fill: el.fill.trim().slice(0, 16) } : {}),
          ...(typeof el.stroke === 'string' && el.stroke.trim() ? { stroke: el.stroke.trim().slice(0, 16) } : {}),
          ...(typeof el.borderStyle === 'string' && ['solid', 'dashed', 'dotted', 'none'].includes(el.borderStyle.trim().toLowerCase()) ? { borderStyle: el.borderStyle.trim().toLowerCase() } : {}),
          ...(el.emphasis === true ? { emphasis: true } : {})
        };
      }).filter(Boolean)
    : [];
  const validIds = new Set(elements.map((e) => e.id));
  const edges = Array.isArray(parsed?.edges)
    ? parsed.edges.slice(0, 40).map((edge) => {
        if (!edge || typeof edge !== 'object') return null;
        const from = String(edge.from ?? '').trim();
        const to = String(edge.to ?? '').trim();
        if (!from || !to || !validIds.has(from) || !validIds.has(to)) return null;
        return {
          from,
          to,
          ...(typeof edge.label === 'string' && edge.label.trim() ? { label: edge.label.trim().slice(0, 80) } : {}),
          ...(typeof edge.fromPort === 'string' && ['auto', 'top', 'bottom', 'left', 'right'].includes(edge.fromPort.toLowerCase()) ? { fromPort: edge.fromPort.toLowerCase() } : {}),
          ...(typeof edge.toPort === 'string' && ['auto', 'top', 'bottom', 'left', 'right'].includes(edge.toPort.toLowerCase()) ? { toPort: edge.toPort.toLowerCase() } : {}),
          ...(edge.routing === 'straight' ? { routing: 'straight' } : { routing: 'orthogonal' }),
          ...(edge.style === 'dashed' || edge.dashed === true ? { style: 'dashed' } : {}),
          ...(edge.bidirectional === true ? { bidirectional: true } : {}),
          ...(typeof edge.tone === 'string' && edge.tone.trim() ? { tone: edge.tone.trim().slice(0, 24) } : {})
        };
      }).filter(Boolean)
    : [];
  const recLayout = ['freeform', 'architecture', 'topology', 'flowchart', 'sequence'].includes(parsed?.recommendedLayout)
    ? parsed.recommendedLayout
    : 'freeform';
  return {
    summary: typeof parsed?.summary === 'string' ? parsed.summary.trim().slice(0, 400) : '',
    recommendedLayout: recLayout,
    slideTitle: typeof parsed?.slideTitle === 'string' ? parsed.slideTitle.trim().slice(0, 120) : '',
    ...(typeof parsed?.subtitle === 'string' && parsed.subtitle.trim() ? { subtitle: parsed.subtitle.trim().slice(0, 180) } : {}),
    canvas: { width: canvasW, height: canvasH },
    elements,
    edges,
    notes: Array.isArray(parsed?.notes)
      ? parsed.notes.filter((n) => typeof n === 'string' && n.trim()).slice(0, 8).map((n) => n.trim().slice(0, 200))
      : []
  };
};

export async function inspectSketchForPresentation({
  imageBytes,
  mimeType = 'image/png',
  fileName = 'sketch.png',
  focus = '',
  visionReviewer,
  ocrFallback,
  signal
} = {}) {
  const buf = Buffer.isBuffer(imageBytes) ? imageBytes : Buffer.from(imageBytes ?? []);
  const dims = parseImageDimensions(buf);
  const dataBase64 = buf.toString('base64');
  const focusText = typeof focus === 'string' && focus.trim() ? focus.trim().slice(0, 600) : '';

  const runOcrFallback = async (fallbackReason, extra = {}) => {
    if (typeof ocrFallback === 'function') {
      try {
        const ocr = await ocrFallback();
        const ocrLines = Array.isArray(ocr?.lines) ? ocr.lines : [];
        const imgW = Number(ocr?.image?.width ?? dims?.width) || 1000;
        const imgH = Number(ocr?.image?.height ?? dims?.height) || 560;
        const elements = ocrLines
          .filter((line) => line && typeof line.text === 'string' && line.text.trim())
          .slice(0, 36)
          .map((line, idx) => {
            const box = Array.isArray(line.box) && line.box.length === 4 ? line.box : null;
            const rawX = box ? Number(box[0]) : 60 + (idx % 4) * 220;
            const rawY = box ? Number(box[1]) : 60 + Math.floor(idx / 4) * 90;
            const rawW = box ? Math.max(20, Number(box[2])) : 180;
            const rawH = box ? Math.max(16, Number(box[3])) : 52;
            return {
              id: `ocr_${idx + 1}`,
              shape: 'roundRect',
              x: Math.round((rawX / imgW) * 1000),
              y: Math.round((rawY / imgH) * 560),
              w: Math.round(Math.max(70, Math.min(480, (rawW / imgW) * 1000 + 28))),
              h: Math.round(Math.max(38, Math.min(180, (rawH / imgH) * 560 + 18))),
              label: line.text.trim().slice(0, 100)
            };
          });
        if (elements.length > 0) {
          return {
            status: 'OCR_FALLBACK',
            fileName,
            ...(dims ? { imageDimensions: dims } : {}),
            fallbackReason,
            recommendedLayout: 'freeform',
            canvas: { width: 1000, height: 560 },
            elements,
            edges: [],
            ocrEngine: ocr?.engine ?? 'local-ocr',
            ...extra,
            note: 'Vision model unavailable; extracted positioned OCR text blocks as starting freeform elements. Inspect/refine boxes and add connectors manually via presentation.build.'
          };
        }
      } catch {
        // Fall through to UNAVAILABLE status when local OCR also fails.
      }
    }
    return {
      status: 'UNAVAILABLE',
      fileName,
      ...(dims ? { imageDimensions: dims } : {}),
      fallbackReason,
      recommendedLayout: 'freeform',
      canvas: { width: 1000, height: 560 },
      elements: [],
      edges: [],
      ...extra,
      note: extra.note || 'No vision model or OCR boxes available to parse this sketch; ask the user to describe nodes/arrows or configure a vision model.'
    };
  };

  if (typeof visionReviewer !== 'function') {
    return runOcrFallback('VISION_REVIEWER_UNCONFIGURED');
  }

  const userLines = [
    `Analyze reference sketch image "${fileName}"${dims ? ` (${dims.width}x${dims.height}px)` : ''}.`,
    'Extract every container, shape primitive, verbatim label, and connector arrow onto a normalized 1000x560 canvas so presentation.build (layout="freeform") can recreate it with 100% native editable PowerPoint elements.'
  ];
  if (focusText) {
    userLines.push(`Additional user instructions / focus: ${focusText}`);
  }
  const customContent = [
    { type: 'text', text: userLines.join('\n') },
    { type: 'input-image', dataUrl: `data:${mimeType};base64,${dataBase64}` }
  ];

  try {
    const raw = await visionReviewer({
      system: SKETCH_EXTRACT_SYSTEM_PROMPT,
      deckTitle: fileName,
      focus: focusText,
      slides: [],
      customContent,
      reason: 'presentation-inspect-sketch',
      signal
    });
    if (raw && typeof raw === 'object' && raw.unavailable === true) {
      return runOcrFallback(
        raw.visionUnsupported ? 'VISION_MODEL_UNSUPPORTED' : 'VISION_MODEL_UNAVAILABLE',
        {
          ...(raw.visionUnsupported ? { visionUnsupported: true } : {}),
          ...(Number.isInteger(Number(raw.httpStatus)) ? { visionHttpStatus: Number(raw.httpStatus) } : {}),
          ...(Array.isArray(raw.rejectedModels) && raw.rejectedModels.length ? { rejectedModels: raw.rejectedModels } : {}),
          ...(raw.reason ? { note: raw.reason } : {})
        }
      );
    }
    const reviewerModel = raw && typeof raw === 'object' && typeof raw.reviewerModel === 'string' ? raw.reviewerModel : undefined;
    const reviewerSource = raw && typeof raw === 'object' && typeof raw.reviewerSource === 'string' ? raw.reviewerSource : undefined;
    const rawPayload = raw && typeof raw === 'object' && typeof raw.rawText === 'string' ? raw.rawText : raw;
    const parsed = typeof rawPayload === 'string'
      ? extractJsonObject(rawPayload)
      : (rawPayload && typeof rawPayload === 'object' ? rawPayload : null);
    if (!parsed) {
      return runOcrFallback('VISION_NON_JSON_RESPONSE', {
        ...(reviewerModel ? { reviewerModel } : {}),
        ...(reviewerSource ? { reviewerSource } : {}),
        ...(typeof rawPayload === 'string' ? { rawExcerpt: rawPayload.replace(/\s+/gu, ' ').trim().slice(0, 260) } : {})
      });
    }
    const blueprint = sanitizeSketchBlueprint(parsed);
    return {
      status: 'EXTRACTED',
      fileName,
      ...(dims ? { imageDimensions: dims } : {}),
      ...(reviewerModel ? { reviewerModel } : {}),
      ...(reviewerSource ? { reviewerSource } : {}),
      ...blueprint,
      imageDataBase64: dataBase64,
      imageMimeType: mimeType
    };
  } catch (error) {
    const unsupported = isVisionUnsupportedError(error);
    const cause = describeVisionError(error, { maxChars: 220 });
    return runOcrFallback(
      unsupported ? 'VISION_MODEL_UNSUPPORTED' : 'VISION_EXTRACT_ERROR',
      {
        ...(unsupported ? { visionUnsupported: true } : {}),
        ...(Number.isInteger(Number(error?.httpStatus)) ? { visionHttpStatus: Number(error.httpStatus) } : {}),
        note: cause
      }
    );
  }
}

const buildVisualReviewUserPrompt = ({ deckTitle = '', focus = '', slides = [], layoutAudit, visualCheck, referenceImageCount = 0 } = {}) => {
  const lines = [
    `Deck title: ${deckTitle || '(untitled)'}`,
    `Reviewing ${slides.length} rendered 16:9 slide screenshot(s): ${slides.map((s) => `#${s.slide} (${s.layout || 'slide'})`).join(', ')}.`
  ];
  if (referenceImageCount > 0) {
    lines.push(`Comparing against ${referenceImageCount} attached reference sketch / target diagram image(s). Perform a strict side-by-side fidelity audit first.`);
  }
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

  const reviewer = async ({ system, deckTitle, focus, slides = [], referenceImages = [], layoutAudit, visualCheck, customContent, reason = 'presentation-visual-review', signal } = {}) => {
    const activeProvider = typeof getActiveProvider === 'function' ? getActiveProvider() : undefined;
    const validRefs = Array.isArray(referenceImages)
      ? referenceImages.filter((r) => r && typeof r.dataBase64 === 'string' && r.dataBase64.length > 0)
      : [];
    const content = Array.isArray(customContent) && customContent.length > 0
      ? customContent
      : [
          { type: 'text', text: buildVisualReviewUserPrompt({ deckTitle, focus, slides, layoutAudit, visualCheck, referenceImageCount: validRefs.length }) }
        ];
    if (!Array.isArray(customContent) || customContent.length === 0) {
      validRefs.forEach((ref, idx) => {
        content.push({
          type: 'text',
          text: `Reference Sketch / Target Diagram Image ${idx + 1}${ref.name ? ` (${ref.name})` : ''} — compare rendered PPT slide(s) directly against this sketch for completeness, 2D spatial layout, shape types, and arrow directions:`
        });
        content.push({
          type: 'input-image',
          dataUrl: `data:${ref.mimeType || 'image/png'};base64,${ref.dataBase64}`
        });
      });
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
  referenceImages = [],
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
  const validRefs = Array.isArray(referenceImages)
    ? referenceImages.filter((r) => r && typeof r.dataBase64 === 'string' && r.dataBase64.length > 0)
    : [];
  try {
    const raw = await visionReviewer({
      system: validRefs.length > 0
        ? `${VISUAL_REVIEW_SYSTEM_PROMPT}\n${SKETCH_FIDELITY_PROMPT_ADDENDUM}`
        : VISUAL_REVIEW_SYSTEM_PROMPT,
      deckTitle: deck?.title ?? '',
      ...(focusText ? { focus: focusText } : {}),
      layoutAudit,
      visualCheck,
      referenceImages: validRefs,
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
