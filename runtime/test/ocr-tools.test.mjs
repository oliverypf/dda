import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createToolRegistry } from '../src/tool-registry.mjs';
import {
  OCR_ERROR_CODES,
  OCR_SCHEMA_VERSION,
  createOcrExtractor,
  detectImageFormat,
  normalizeWinRtCjkSpacing,
  parseRapidOcrJsonOutput,
  polygonToBox,
  registerOcrTools
} from '../src/ocr-tools.mjs';

const execFileAsync = promisify(execFile);

const makeMinimalPng = (width = 320, height = 180) => {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
};

const makeWorkspace = async () => mkdtemp(join(tmpdir(), 'dda-ocr-test-'));

test('detectImageFormat identifies PNG/JPEG/BMP/GIF/WEBP/TIFF and rejects non-images', () => {
  const png = detectImageFormat(makeMinimalPng(640, 480));
  assert.deepEqual(png, { format: 'png', width: 640, height: 480 });

  assert.deepEqual(detectImageFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), { format: 'jpeg' });

  const bmp = Buffer.alloc(26);
  bmp.write('BM', 0, 'ascii');
  bmp.writeInt32LE(128, 18);
  bmp.writeInt32LE(-64, 22);
  assert.deepEqual(detectImageFormat(bmp), { format: 'bmp', width: 128, height: 64 });

  const gif = Buffer.alloc(12);
  gif.write('GIF89a', 0, 'ascii');
  gif.writeUInt16LE(100, 6);
  gif.writeUInt16LE(50, 8);
  assert.deepEqual(detectImageFormat(gif), { format: 'gif', width: 100, height: 50 });

  const webp = Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary');
  assert.deepEqual(detectImageFormat(webp), { format: 'webp' });

  assert.deepEqual(detectImageFormat(Buffer.from([0x49, 0x49, 0x2a, 0x00, 0, 0, 0, 0, 0, 0, 0, 0])), { format: 'tiff' });
  assert.equal(detectImageFormat(Buffer.from('hello plain text file')), null);
});

test('normalizeWinRtCjkSpacing collapses CJK character spaces without harming English words', () => {
  assert.equal(
    normalizeWinRtCjkSpacing('DDA 桌 面 截 图 OCR 测 试 2026'),
    'DDA 桌面截图 OCR 测试 2026'
  );
  assert.equal(
    normalizeWinRtCjkSpacing('错 误 ： 文 件 未 找 到 （ index.mjs ）'),
    '错误：文件未找到（index.mjs）'
  );
  assert.equal(
    normalizeWinRtCjkSpacing('Error: file not found at runtime/src/index.mjs:42'),
    'Error: file not found at runtime/src/index.mjs:42'
  );
});

test('polygonToBox and parseRapidOcrJsonOutput normalize RapidOCR-json output', () => {
  assert.deepEqual(polygonToBox([[10, 20], [110, 22], [108, 52], [12, 50]]), [10, 20, 100, 32]);
  assert.deepEqual(polygonToBox([5.4, 8.6, 20.2, 11.7]), [5, 9, 20, 12]);

  const rawStdout = [
    'RapidOCR-json v0.2.0',
    'OCR init completed.',
    JSON.stringify({
      code: 100,
      data: [
        { box: [[10, 10], [210, 10], [210, 40], [10, 40]], score: 0.987654, text: '设置窗口' },
        { box: [[10, 60], [310, 60], [310, 90], [10, 90]], score: 0.95, text: 'npm run build' }
      ]
    })
  ].join('\n');
  const parsed = parseRapidOcrJsonOutput(rawStdout);
  assert.equal(parsed.lines.length, 2);
  assert.deepEqual(parsed.lines[0], { text: '设置窗口', score: 0.9877, box: [10, 10, 200, 30] });

  const empty = parseRapidOcrJsonOutput('OCR init completed.\n{"code":101,"data":"No text found"}\n');
  assert.deepEqual(empty.lines, []);
});

test('ocr.extract_text prefers RapidOCR in auto mode and respects includeBoxes', async () => {
  const workspace = await makeWorkspace();
  try {
    await writeFile(join(workspace, 'screen.png'), makeMinimalPng(1920, 1080));
    const registry = createToolRegistry();
    registerOcrTools(registry, {
      workspaceRoot: workspace,
      platform: 'win32',
      discoverRapidOcr: async () => ({ kind: 'rapidocr-json', executable: 'RapidOCR-json.exe' }),
      runRapidOcr: async () => ({
        engine: 'rapidocr',
        engineDetail: 'rapidocr-json',
        lines: [
          { text: '构建成功', score: 0.99, box: [12, 24, 120, 30] },
          { text: '0 errors, 0 warnings', score: 0.97, box: [12, 64, 240, 28] }
        ]
      }),
      runWinRtOcr: async () => {
        throw new Error('WinRT should not be invoked when RapidOCR succeeds');
      }
    });

    const compact = await registry.invoke('ocr.extract_text', { path: 'screen.png' });
    assert.equal(compact.ok, true);
    assert.equal(compact.schemaVersion, OCR_SCHEMA_VERSION);
    assert.equal(compact.engine, 'rapidocr');
    assert.equal(compact.engineDetail, 'rapidocr-json');
    assert.equal(compact.fallbackUsed, false);
    assert.equal(compact.image.width, 1920);
    assert.equal(compact.image.height, 1080);
    assert.equal(compact.text, '构建成功\n0 errors, 0 warnings');
    assert.equal(compact.lines[0].box, undefined);

    const withBoxes = await registry.invoke('ocr.extract_text', { path: 'screen.png', includeBoxes: true });
    assert.deepEqual(withBoxes.lines[0].box, [12, 24, 120, 30]);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('ocr.extract_text falls back to Windows WinRT OCR when RapidOCR is unavailable or fails', async () => {
  const workspace = await makeWorkspace();
  try {
    await writeFile(join(workspace, 'shot.png'), makeMinimalPng(1280, 720));

    // Case 1: RapidOCR not installed -> auto falls back to WinRT
    const registryUnavailable = createToolRegistry();
    registerOcrTools(registryUnavailable, {
      workspaceRoot: workspace,
      platform: 'win32',
      discoverRapidOcr: async () => null,
      runWinRtOcr: async () => ({
        engine: 'winrt',
        engineDetail: 'winrt-ocr',
        language: 'zh-Hans-CN',
        width: 1280,
        height: 720,
        lines: [{ text: '系统托盘通知', box: [20, 30, 140, 24] }]
      })
    });

    const fallback1 = await registryUnavailable.invoke('ocr.extract_text', { path: 'shot.png', includeBoxes: true });
    assert.equal(fallback1.engine, 'winrt');
    assert.equal(fallback1.engineDetail, 'winrt-ocr');
    assert.equal(fallback1.fallbackUsed, true);
    assert.equal(fallback1.fallbackReason, 'RAPIDOCR_UNAVAILABLE');
    assert.equal(fallback1.language, 'zh-Hans-CN');
    assert.equal(fallback1.text, '系统托盘通知');
    assert.deepEqual(fallback1.lines[0].box, [20, 30, 140, 24]);

    // Explicit engine:"rapidocr" must NOT fall back
    await assert.rejects(
      () => registryUnavailable.invoke('ocr.extract_text', { path: 'shot.png', engine: 'rapidocr' }),
      (error) => error?.code === OCR_ERROR_CODES.ENGINE_UNAVAILABLE
    );

    // Case 2: RapidOCR throws -> auto falls back to WinRT
    const registryFailed = createToolRegistry();
    registerOcrTools(registryFailed, {
      workspaceRoot: workspace,
      platform: 'win32',
      discoverRapidOcr: async () => ({ kind: 'rapidocr-python', executable: 'python.exe' }),
      runRapidOcr: async () => {
        const err = new Error('OCR_EXECUTION_FAILED:onnx crash');
        err.code = OCR_ERROR_CODES.EXECUTION_FAILED;
        throw err;
      },
      runWinRtOcr: async () => ({
        engine: 'winrt',
        engineDetail: 'winrt-ocr',
        language: 'en-US',
        lines: [{ text: 'Recovered via WinRT' }]
      })
    });

    const fallback2 = await registryFailed.invoke('ocr.extract_text', { path: 'shot.png' });
    assert.equal(fallback2.engine, 'winrt');
    assert.equal(fallback2.fallbackUsed, true);
    assert.equal(fallback2.fallbackReason, 'RAPIDOCR_FAILED:OCR_EXECUTION_FAILED');
    assert.equal(fallback2.text, 'Recovered via WinRT');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('ocr.extract_text enforces workspace path boundaries, format validation, and text truncation', async () => {
  const workspace = await makeWorkspace();
  const outside = await makeWorkspace();
  try {
    await writeFile(join(workspace, 'fake.png'), 'not a png image');
    await writeFile(join(workspace, 'note.txt'), 'plain text');
    await writeFile(join(workspace, 'valid.png'), makeMinimalPng(400, 200));
    await writeFile(join(outside, 'desktop.png'), makeMinimalPng(400, 200));

    let accessMode = 'REQUIRE_APPROVAL';
    const registry = createToolRegistry();
    registerOcrTools(registry, {
      workspaceRoot: workspace,
      getAccessMode: () => accessMode,
      platform: 'linux',
      discoverRapidOcr: async () => ({ kind: 'rapidocr-json', executable: '/usr/bin/RapidOCR-json' }),
      runRapidOcr: async () => ({
        engine: 'rapidocr',
        engineDetail: 'rapidocr-json',
        lines: Array.from({ length: 10 }, (_, idx) => ({ text: `Line ${idx}: ${'A'.repeat(40)}` }))
      })
    });

    // Rejects fake PNG magic bytes
    await assert.rejects(
      () => registry.invoke('ocr.extract_text', { path: 'fake.png' }),
      (error) => error?.code === OCR_ERROR_CODES.UNSUPPORTED_FORMAT
    );

    // Rejects unsupported extension
    await assert.rejects(
      () => registry.invoke('ocr.extract_text', { path: 'note.txt' }),
      (error) => error?.code === OCR_ERROR_CODES.UNSUPPORTED_FORMAT
    );

    // Rejects outside path under REQUIRE_APPROVAL
    await assert.rejects(
      () => registry.invoke('ocr.extract_text', { path: join(outside, 'desktop.png') }),
      (error) => error?.code === 'SAFETY_WORKSPACE_PATH_FORBIDDEN'
    );

    // Allows outside path when FULL_ACCESS is enabled
    accessMode = 'FULL_ACCESS';
    const outsideResult = await registry.invoke('ocr.extract_text', {
      path: join(outside, 'desktop.png'),
      maxChars: 120
    });
    assert.equal(outsideResult.ok, true);
    assert.equal(outsideResult.truncated, true);
    assert.equal(outsideResult.text.length, 120);

    // Rejects WinRT on Linux
    await assert.rejects(
      () => registry.invoke('ocr.extract_text', { path: 'valid.png', engine: 'winrt' }),
      (error) => error?.code === OCR_ERROR_CODES.ENGINE_UNAVAILABLE
    );

    // Rejects invalid language tag
    await assert.rejects(
      () => registry.invoke('ocr.extract_text', { path: 'valid.png', language: 'bad;cmd' }),
      (error) => error?.code === OCR_ERROR_CODES.INVALID_LANGUAGE
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('ocr.extract_text live Windows WinRT OCR reads a real Chinese+English desktop screenshot PNG', {
  skip: process.platform !== 'win32'
}, async () => {
  const workspace = await makeWorkspace();
  const imgPath = join(workspace, 'desktop-shot.png');
  try {
    const drawScript = [
      'Add-Type -AssemblyName System.Drawing',
      '$bmp = New-Object System.Drawing.Bitmap 900, 240',
      '$g = [System.Drawing.Graphics]::FromImage($bmp)',
      '$g.Clear([System.Drawing.Color]::White)',
      '$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias',
      '$font = New-Object System.Drawing.Font("Microsoft YaHei", 22)',
      '$g.DrawString("DDA 桌面截图 OCR 测试 2026", $font, [System.Drawing.Brushes]::Black, 20, 30)',
      '$g.DrawString("Error: file not found at runtime/src/index.mjs:42", $font, [System.Drawing.Brushes]::Black, 20, 110)',
      '$g.Dispose()',
      '$bmp.Save($env:DDA_TEST_IMG, [System.Drawing.Imaging.ImageFormat]::Png)',
      '$bmp.Dispose()'
    ].join('; ');
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', drawScript],
      { env: { ...process.env, DDA_TEST_IMG: imgPath }, windowsHide: true }
    );

    const registry = createToolRegistry();
    const extractor = createOcrExtractor({
      workspaceRoot: workspace,
      discoverRapidOcr: async () => null
    });
    registerOcrTools(registry, { extractor });

    const result = await registry.invoke('ocr.extract_text', {
      path: 'desktop-shot.png',
      engine: 'auto',
      includeBoxes: true
    });

    assert.equal(result.ok, true);
    assert.equal(result.engine, 'winrt');
    assert.equal(result.engineDetail, 'winrt-ocr');
    assert.equal(result.fallbackUsed, true);
    assert.equal(result.fallbackReason, 'RAPIDOCR_UNAVAILABLE');
    assert.equal(result.image.format, 'png');
    assert.equal(result.image.width, 900);
    assert.equal(result.image.height, 240);
    assert.match(result.image.sha256, /^sha256:[0-9a-f]{64}$/u);
    assert.ok(result.text.includes('桌面截图'), `expected Chinese text in OCR result, got: ${result.text}`);
    assert.ok(result.text.includes('index.mjs'), `expected English path in OCR result, got: ${result.text}`);
    assert.ok(result.lines.length >= 2);
    assert.equal(result.lines[0].box.length, 4);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
