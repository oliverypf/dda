// Governed image resolution & offline SVG->PNG rasterization for WeChat iLink sending.

import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { closeHeadlessBrowser, launchHeadlessBrowser } from './presentation-builder.mjs';
import { MAX_WECHAT_IMAGE_BYTES, detectWechatRasterImageFormat } from './wechat-ilink.mjs';

const RASTER_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
const MAX_SVG_BYTES = 2 * 1024 * 1024;
const SENSITIVE_NAME_RE = /(?:^|[\\/])(?:\.env(?:\.[^\\/]+)?|\.git|id_rsa|id_ed25519|credentials?|secrets?|cookies?|wechat-secrets\.json|connector-secrets\.json)(?:$|[\\/])/iu;

function escapeAttr(val) {
  return String(val ?? '').replace(/&/gu, '&amp;').replace(/"/gu, '&quot;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
}

function parseSvgDimensions(svgText) {
  const vbMatch = /viewBox\s*=\s*["']\s*[+-]?\d*\.?\d+[\s,]+[+-]?\d*\.?\d+[\s,]+(\d*\.?\d+)[\s,]+(\d*\.?\d+)\s*["']/iu.exec(svgText);
  if (vbMatch) {
    const w = Number(vbMatch[1]);
    const h = Number(vbMatch[2]);
    if (Number.isFinite(w) && Number.isFinite(h) && w >= 1 && h >= 1) {
      return { width: Math.min(2400, Math.max(320, Math.round(w))), height: Math.min(2400, Math.max(240, Math.round(h))) };
    }
  }
  const wMatch = /\bwidth\s*=\s*["']\s*(\d*\.?\d+)(?:px)?\s*["']/iu.exec(svgText);
  const hMatch = /\bheight\s*=\s*["']\s*(\d*\.?\d+)(?:px)?\s*["']/iu.exec(svgText);
  if (wMatch && hMatch) {
    const w = Number(wMatch[1]);
    const h = Number(hMatch[1]);
    if (Number.isFinite(w) && Number.isFinite(h) && w >= 1 && h >= 1) {
      return { width: Math.min(2400, Math.max(320, Math.round(w))), height: Math.min(2400, Math.max(240, Math.round(h))) };
    }
  }
  return { width: 1280, height: 720 };
}

export async function rasterizeSvgToPng(svgMarkup, { timeoutMs = 12_000, signal } = {}) {
  if (typeof svgMarkup !== 'string' || !svgMarkup.trim() || signal?.aborted) {
    return null;
  }
  const dims = parseSvgDimensions(svgMarkup);
  const launched = await launchHeadlessBrowser({ timeoutMs: Math.min(8_000, timeoutMs), signal }).catch(() => null);
  if (!launched?.browser) return null;
  const { browser } = launched;
  let context;
  try {
    context = await browser.newContext({
      viewport: { width: dims.width, height: dims.height },
      deviceScaleFactor: 2
    });
    // Strict offline sandbox: block all network / file:// fetches from SVG elements.
    await context.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith('data:') || url === 'about:blank') {
        return route.continue();
      }
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box}html,body{margin:0;padding:0;width:${escapeAttr(dims.width)}px;height:${escapeAttr(dims.height)}px;overflow:hidden;background:#fff}svg{display:block;width:${escapeAttr(dims.width)}px;height:${escapeAttr(dims.height)}px}</style></head><body>${svgMarkup}</body></html>`;
    await page.setContent(html, { waitUntil: 'load', timeout: timeoutMs });
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    const pngBuffer = await page.screenshot({ type: 'png', animations: 'disabled', timeout: timeoutMs });
    return Buffer.isBuffer(pngBuffer) && pngBuffer.length > 0 ? pngBuffer : null;
  } catch {
    return null;
  } finally {
    if (context) await closeHeadlessBrowser(context, { timeoutMs: 1_500 }).catch(() => {});
    await closeHeadlessBrowser(browser, { timeoutMs: 2_500 }).catch(() => {});
  }
}

async function resolveFallbackPath(rawPath, workspaceRoot) {
  const clean = String(rawPath ?? '').trim();
  if (!clean) throw new Error('WECHAT_IMAGE_PATH_REQUIRED');
  if (SENSITIVE_NAME_RE.test(clean)) throw new Error('WECHAT_IMAGE_SENSITIVE_PATH');
  const baseRoot = workspaceRoot ? await realpath(resolve(workspaceRoot)).catch(() => resolve(workspaceRoot)) : '';
  const candidate = isAbsolute(clean) ? resolve(clean) : resolve(baseRoot || process.cwd(), clean);
  const linkInfo = await lstat(candidate).catch(() => null);
  if (!linkInfo) throw new Error('WECHAT_IMAGE_NOT_FOUND');
  if (linkInfo.isSymbolicLink()) throw new Error('WECHAT_IMAGE_SYMLINK_FORBIDDEN');
  const resolved = await realpath(candidate);
  if (SENSITIVE_NAME_RE.test(resolved)) throw new Error('WECHAT_IMAGE_SENSITIVE_PATH');
  if (baseRoot && !isAbsolute(clean)) {
    const rel = relative(baseRoot, resolved);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error('WECHAT_IMAGE_PATH_FORBIDDEN');
    }
  }
  const meta = await stat(resolved);
  if (!meta.isFile()) throw new Error('WECHAT_IMAGE_NOT_FILE');
  return { absolutePath: resolved, displayPath: baseRoot ? (relative(baseRoot, resolved).replaceAll('\\', '/') || clean) : resolved, metadata: meta };
}

export async function resolveGovernedWechatImage({
  imagePath,
  monitor,
  workspaceRoot,
  signal,
  rasterizeImpl = rasterizeSvgToPng
} = {}) {
  const cleanPath = String(imagePath ?? '').trim();
  if (!cleanPath) throw new Error('WECHAT_IMAGE_PATH_REQUIRED');

  const resolved = monitor && typeof monitor.canonicalPath === 'function'
    ? await monitor.canonicalPath(cleanPath, { allowEmpty: false })
    : await resolveFallbackPath(cleanPath, workspaceRoot);

  const absPath = resolved.absolutePath;
  const displayPath = resolved.path || resolved.displayPath || cleanPath;
  const ext = extname(absPath).toLowerCase();

  let bytes;
  let rasterizedFromSvg = false;

  if (ext === '.svg') {
    const meta = resolved.metadata ?? await stat(absPath);
    if (meta.size > MAX_SVG_BYTES) throw new Error('WECHAT_IMAGE_TOO_LARGE');
    const svgText = await readFile(absPath, 'utf8');
    if (typeof rasterizeImpl === 'function') {
      bytes = await rasterizeImpl(svgText, { signal });
      if (bytes && bytes.length > 0) {
        rasterizedFromSvg = true;
      }
    }
    if (!bytes || bytes.length === 0) {
      // Fallback to sibling <stem>.png if present (still governed by monitor/path rules).
      const siblingPngPath = cleanPath.replace(/\.svg$/iu, '.png');
      try {
        const siblingResolved = monitor && typeof monitor.canonicalPath === 'function'
          ? await monitor.canonicalPath(siblingPngPath, { allowEmpty: false })
          : await resolveFallbackPath(siblingPngPath, workspaceRoot);
        const sibMeta = siblingResolved.metadata ?? await stat(siblingResolved.absolutePath);
        if (sibMeta.size <= MAX_WECHAT_IMAGE_BYTES) {
          bytes = await readFile(siblingResolved.absolutePath);
          rasterizedFromSvg = true;
        }
      } catch {
        // Handled by error check below.
      }
    }
    if (!bytes || bytes.length === 0) {
      throw new Error('WECHAT_SVG_RASTERIZE_UNAVAILABLE');
    }
  } else if (RASTER_EXTS.has(ext)) {
    const meta = resolved.metadata ?? await stat(absPath);
    if (meta.size <= 0) throw new Error('WECHAT_IMAGE_EMPTY');
    if (meta.size > MAX_WECHAT_IMAGE_BYTES) throw new Error('WECHAT_IMAGE_TOO_LARGE');
    bytes = await readFile(absPath);
  } else {
    throw new Error(`WECHAT_IMAGE_EXTENSION_UNSUPPORTED:${ext || 'none'}`);
  }

  if (bytes.length === 0) throw new Error('WECHAT_IMAGE_EMPTY');
  if (bytes.length > MAX_WECHAT_IMAGE_BYTES) throw new Error('WECHAT_IMAGE_TOO_LARGE');
  const format = detectWechatRasterImageFormat(bytes);
  if (!format) throw new Error('WECHAT_IMAGE_FORMAT_UNSUPPORTED');

  return {
    bytes,
    format,
    displayPath,
    rasterizedFromSvg
  };
}
