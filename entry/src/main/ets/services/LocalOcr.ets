import { image } from '@kit.ImageKit';
import { textRecognition } from '@kit.CoreVisionKit';
import { LocalWorkspace, workspaceParts } from './LocalWorkspace';

export interface LocalOcrResult {
  ok: boolean;
  path: string;
  text: string;
  truncated: boolean;
  engine: string;
  errorCode?: string;
  message?: string;
}

export type LocalOcrTestHandler = (
  workspace: LocalWorkspace,
  virtualPath: string,
  maxChars: number
) => Promise<LocalOcrResult>;

let testHandler: LocalOcrTestHandler | undefined = undefined;

export function setLocalOcrTestHandler(handler?: LocalOcrTestHandler): void {
  testHandler = handler;
}

const DEFAULT_OCR_MAX_CHARS: number = 12000;
const MAX_OCR_CHARS: number = 48000;

export async function runLocalOcr(
  workspace: LocalWorkspace,
  virtualPath: string,
  maxChars: number = DEFAULT_OCR_MAX_CHARS
): Promise<LocalOcrResult> {
  const boundedMax = Math.max(256, Math.min(MAX_OCR_CHARS, Math.trunc(maxChars || DEFAULT_OCR_MAX_CHARS)));
  if (testHandler) {
    return testHandler(workspace, virtualPath, boundedMax);
  }
  let resolved = '';
  try {
    const parts = workspaceParts(virtualPath);
    const root = workspace.activeRoot().replace(/\/+$/, '');
    resolved = parts.length > 0 ? root + '/' + parts.join('/') : root;
  } catch (_) {
    resolved = '';
  }
  if (!resolved) {
    return {
      ok: false,
      path: virtualPath,
      text: '',
      truncated: false,
      engine: 'harmonyos-core-vision',
      errorCode: 'OCR_PATH_UNAVAILABLE',
      message: '无法解析图片本地路径，请确认文件位于当前项目工作区内。'
    };
  }
  let imageSource: image.ImageSource | undefined = undefined;
  let pixelMap: image.PixelMap | undefined = undefined;
  try {
    imageSource = image.createImageSource(resolved);
    if (!imageSource) {
      return {
        ok: false,
        path: virtualPath,
        text: '',
        truncated: false,
        engine: 'harmonyos-core-vision',
        errorCode: 'OCR_IMAGE_DECODE_FAILED',
        message: '无法解码图片文件，请确认文件为常见图片格式（PNG/JPG/WEBP）。'
      };
    }
    pixelMap = await imageSource.createPixelMap();
    const visionInfo: textRecognition.VisionInfo = {
      pixelMap: pixelMap
    };
    const result = await textRecognition.recognizeText(visionInfo);
    const rawText = (result && typeof result.value === 'string' ? result.value : '').trim();
    const truncated = rawText.length > boundedMax;
    return {
      ok: true,
      path: virtualPath,
      text: truncated ? rawText.slice(0, boundedMax) : rawText,
      truncated: truncated,
      engine: 'harmonyos-core-vision'
    };
  } catch (err) {
    const msg = (err as Error).message || '本机 OCR 识别不可用';
    return {
      ok: false,
      path: virtualPath,
      text: '',
      truncated: false,
      engine: 'harmonyos-core-vision',
      errorCode: 'OCR_UNAVAILABLE',
      message: '本机离线 OCR 失败：' + msg
    };
  } finally {
    if (pixelMap) {
      try { await pixelMap.release(); } catch (_) {}
    }
    if (imageSource) {
      try { await imageSource.release(); } catch (_) {}
    }
  }
}
