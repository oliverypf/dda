import { LocalWorkspace } from './LocalWorkspace';
import { encodeUtf8 } from './LocalFileIO';

export interface PresentationSlideSpec {
  title: string;
  subtitle?: string;
  bullets: string[];
  notes?: string;
  accent?: string;
}

export interface DeliverableBuildResult {
  ok: boolean;
  outputs: string[];
  slideCount?: number;
  sceneCount?: number;
  summary: string;
  message?: string;
}

export interface DeliverableReviewResult {
  ok: boolean;
  score: number;
  issues: string[];
  summary: string;
}

export interface DramaSceneSpec {
  title: string;
  speaker: string;
  dialogue: string;
  stageDirection?: string;
  durationSec?: number;
}

export interface DramaCharacterSpec {
  name: string;
  role: string;
  appearance: string;
  voiceTone: string;
}

interface ZipEntry {
  name: string;
  data: Uint8Array;
}

function escapeXml(raw: string): string {
  return (raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeHtml(raw: string): string {
  return (raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Pure ArkTS CRC-32 + uncompressed STORE ZIP writer so generated .pptx files are
// valid OOXML packages that open directly in PowerPoint / WPS / LibreOffice.
const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function writeU16(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xFF;
  buf[offset + 1] = (value >>> 8) & 0xFF;
}

function writeU32(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xFF;
  buf[offset + 1] = (value >>> 8) & 0xFF;
  buf[offset + 2] = (value >>> 16) & 0xFF;
  buf[offset + 3] = (value >>> 24) & 0xFF;
}

function buildStoreZip(entries: ZipEntry[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const nameBytes = encodeUtf8(entries[i].name);
    const data = entries[i].data;
    const sum = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    writeU32(local, 0, 0x04034b50);
    writeU16(local, 4, 20);
    writeU16(local, 6, 0x0800); // UTF-8
    writeU16(local, 8, 0); // STORE
    writeU16(local, 10, 0);
    writeU16(local, 12, 0);
    writeU32(local, 14, sum);
    writeU32(local, 18, data.length);
    writeU32(local, 22, data.length);
    writeU16(local, 26, nameBytes.length);
    writeU16(local, 28, 0);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    locals.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    writeU32(central, 0, 0x02014b50);
    writeU16(central, 4, 20);
    writeU16(central, 6, 20);
    writeU16(central, 8, 0x0800);
    writeU16(central, 10, 0);
    writeU16(central, 12, 0);
    writeU16(central, 14, 0);
    writeU32(central, 16, sum);
    writeU32(central, 20, data.length);
    writeU32(central, 24, data.length);
    writeU16(central, 28, nameBytes.length);
    writeU16(central, 30, 0);
    writeU16(central, 32, 0);
    writeU16(central, 34, 0);
    writeU16(central, 36, 0);
    writeU32(central, 38, 0);
    writeU32(central, 42, offset);
    central.set(nameBytes, 46);
    centrals.push(central);
    offset += local.length;
  }
  let cdSize = 0;
  for (let i = 0; i < centrals.length; i += 1) { cdSize += centrals[i].length; }
  const eocd = new Uint8Array(22);
  writeU32(eocd, 0, 0x06054b50);
  writeU16(eocd, 4, 0);
  writeU16(eocd, 6, 0);
  writeU16(eocd, 8, entries.length);
  writeU16(eocd, 10, entries.length);
  writeU32(eocd, 12, cdSize);
  writeU32(eocd, 16, offset);
  writeU16(eocd, 20, 0);

  const total = new Uint8Array(offset + cdSize + eocd.length);
  let pos = 0;
  for (let i = 0; i < locals.length; i += 1) {
    total.set(locals[i], pos);
    pos += locals[i].length;
  }
  for (let i = 0; i < centrals.length; i += 1) {
    total.set(centrals[i], pos);
    pos += centrals[i].length;
  }
  total.set(eocd, pos);
  return total;
}

function buildPptxBytes(title: string, slides: PresentationSlideSpec[]): Uint8Array {
  const entries: ZipEntry[] = [];
  const slideOverrides: string[] = [];
  const sldIds: string[] = [];
  const presRels: string[] = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>'
  ];
  for (let i = 0; i < slides.length; i += 1) {
    const idx = i + 1;
    slideOverrides.push('<Override PartName="/ppt/slides/slide' + idx + '.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>');
    sldIds.push('<p:sldId id="' + (255 + idx) + '" r:id="rId' + (idx + 1) + '"/>');
    presRels.push('<Relationship Id="rId' + (idx + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide' + idx + '.xml"/>');
  }
  entries.push({
    name: '[Content_Types].xml',
    data: encodeUtf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
      '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>' +
      '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>' +
      slideOverrides.join('') + '</Types>')
  });
  entries.push({
    name: '_rels/.rels',
    data: encodeUtf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>' +
      '</Relationships>')
  });
  entries.push({
    name: 'ppt/presentation.xml',
    data: encodeUtf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
      'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
      '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
      '<p:sldIdLst>' + sldIds.join('') + '</p:sldIdLst>' +
      '<p:sldSz cx="12192000" cy="6858000"/>' +
      '<p:notesSz cx="6858000" cy="9144000"/></p:presentation>')
  });
  entries.push({
    name: 'ppt/_rels/presentation.xml.rels',
    data: encodeUtf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      presRels.join('') + '</Relationships>')
  });
  entries.push({
    name: 'ppt/slideMasters/slideMaster1.xml',
    data: encodeUtf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
      'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
      '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>' +
      '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
      '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>')
  });
  entries.push({
    name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    data: encodeUtf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
      '</Relationships>')
  });
  entries.push({
    name: 'ppt/slideLayouts/slideLayout1.xml',
    data: encodeUtf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
      'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">' +
      '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld></p:sldLayout>')
  });
  entries.push({
    name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    data: encodeUtf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>' +
      '</Relationships>')
  });
  for (let i = 0; i < slides.length; i += 1) {
    const slide = slides[i];
    const idx = i + 1;
    const bulletXml = (slide.bullets ?? []).map((b: string): string =>
      '<a:p><a:r><a:rPr lang="zh-CN" sz="1800"/><a:t>• ' + escapeXml(b) + '</a:t></a:r></a:p>'
    ).join('');
    entries.push({
      name: 'ppt/slides/slide' + idx + '.xml',
      data: encodeUtf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
        '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="685800" y="457200"/><a:ext cx="10820400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
        '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="3000" b="1"/><a:t>' +
        escapeXml(slide.title || title) + '</a:t></a:r></a:p></p:txBody></p:sp>' +
        '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="685800" y="1600200"/><a:ext cx="10820400" cy="4572000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
        '<p:txBody><a:bodyPr/><a:lstStyle/>' + (bulletXml || '<a:p/>') + '</p:txBody></p:sp>' +
        '</p:spTree></p:cSld></p:sld>')
    });
    entries.push({
      name: 'ppt/slides/_rels/slide' + idx + '.xml.rels',
      data: encodeUtf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
        '</Relationships>')
    });
  }
  return buildStoreZip(entries);
}

function buildPresentationHtml(title: string, slides: PresentationSlideSpec[]): string {
  const sections = slides.map((s: PresentationSlideSpec, idx: number): string => {
    const items = (s.bullets ?? []).map((b: string): string => '<li>' + escapeHtml(b) + '</li>').join('');
    return '<section class="slide"><div class="meta">' + (idx + 1) + ' / ' + slides.length +
      '</div><h2>' + escapeHtml(s.title) + '</h2>' +
      (s.subtitle ? '<p class="sub">' + escapeHtml(s.subtitle) + '</p>' : '') +
      '<ul>' + items + '</ul></section>';
  }).join('\n');
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>' + escapeHtml(title) +
    '</title><style>body{margin:0;font-family:sans-serif;background:#0f172a;color:#f8fafc;display:flex;flex-direction:column;gap:24px;padding:24px;align-items:center}' +
    '.slide{width:min(960px,96vw);aspect-ratio:16/9;background:#1e293b;border:1px solid #334155;border-radius:16px;padding:40px 56px;box-sizing:border-box;position:relative}' +
    '.meta{position:absolute;top:20px;right:28px;color:#94a3b8;font-size:13px}h2{font-size:32px;margin:0 0 12px}.sub{color:#38bdf8;margin:0 0 20px}ul{font-size:20px;line-height:1.7}</style></head><body>' +
    sections + '</body></html>';
}

export function planPresentationStoryline(topic: string, slideCount: number = 5): PresentationSlideSpec[] {
  const count = Math.max(3, Math.min(12, slideCount));
  const slides: PresentationSlideSpec[] = [
    { title: topic || '方案汇报', subtitle: '执行摘要与目标', bullets: ['核心结论与业务价值', '关键挑战与解决路径', '预期量化收益'] },
    { title: '现状分析与关键问题', bullets: ['当前架构与流程瓶颈', '主要风险与痛点证据', '优先级判断依据'] }
  ];
  for (let i = 2; i < count - 1; i += 1) {
    slides.push({ title: '核心方案模块 ' + (i - 1), bullets: ['设计边界与关键能力', '与上下游系统的衔接', '验证指标与里程碑'] });
  }
  slides.push({ title: '实施路线与下一步', bullets: ['分阶段落地计划', '风险管控与回滚机制', '所需资源与确认项'] });
  return slides;
}

export async function buildPresentationDeliverable(workspace: LocalWorkspace, stem: string, title: string,
  slides: PresentationSlideSpec[]): Promise<DeliverableBuildResult> {
  const cleanStem = (stem || 'presentation').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64) || 'presentation';
  const safeSlides = slides.length > 0 ? slides : planPresentationStoryline(title, 4);
  const htmlPath = '/' + cleanStem + '.html';
  const pptxPath = '/' + cleanStem + '.pptx';
  const html = buildPresentationHtml(title, safeSlides);
  const pptx = buildPptxBytes(title, safeSlides);
  await workspace.writeBinaryFile(htmlPath, encodeUtf8(html), true);
  await workspace.writeBinaryFile(pptxPath, pptx, true);
  return {
    ok: true,
    outputs: [pptxPath, htmlPath],
    slideCount: safeSlides.length,
    summary: '已生成 ' + safeSlides.length + ' 页演示文稿：' + pptxPath + ' 与预览页 ' + htmlPath
  };
}

export function reviewPresentationSlides(slides: PresentationSlideSpec[], mode: string): DeliverableReviewResult {
  const issues: string[] = [];
  if (slides.length < 3) {
    issues.push('页数偏少（当前 ' + slides.length + ' 页），建议至少包含封面、主体与总结 3 页。');
  }
  for (let i = 0; i < slides.length; i += 1) {
    const s = slides[i];
    if (!s.title || !s.title.trim()) {
      issues.push('第 ' + (i + 1) + ' 页缺少标题。');
    }
    if (mode === 'content') {
      if (!s.bullets || s.bullets.length === 0) {
        issues.push('第 ' + (i + 1) + ' 页缺少要点内容。');
      }
      if (/TODO|待补充|占位/i.test(JSON.stringify(s))) {
        issues.push('第 ' + (i + 1) + ' 页存在未完成占位符。');
      }
    } else {
      if ((s.bullets ?? []).length > 6) {
        issues.push('第 ' + (i + 1) + ' 页要点过多（' + s.bullets.length + ' 条），存在版面拥挤风险。');
      }
      for (let b = 0; b < (s.bullets ?? []).length; b += 1) {
        if (s.bullets[b].length > 90) {
          issues.push('第 ' + (i + 1) + ' 页第 ' + (b + 1) + ' 条文本过长，建议拆分精简。');
        }
      }
    }
  }
  const score = Math.max(40, 100 - issues.length * 12);
  return {
    ok: issues.length === 0,
    score: score,
    issues: issues,
    summary: (mode === 'content' ? '内容评审' : '视觉审校') + '得分 ' + score + '/100，发现 ' + issues.length + ' 项建议。'
  };
}

function formatSrtTime(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n: number): string => n < 10 ? '0' + n : String(n);
  return pad(h) + ':' + pad(m) + ':' + pad(s) + ',000';
}

export function planDramaScript(topic: string, sceneCount: number = 4): DramaSceneSpec[] {
  const n = Math.max(2, Math.min(10, sceneCount));
  const scenes: DramaSceneSpec[] = [];
  for (let i = 0; i < n; i += 1) {
    scenes.push({
      title: '第 ' + (i + 1) + ' 幕 · ' + (i === 0 ? '开场冲突' : i === n - 1 ? '收束反转' : '推进升级'),
      speaker: i % 2 === 0 ? '主角' : '对手',
      dialogue: topic + ' — 第 ' + (i + 1) + ' 幕核心台词。',
      stageDirection: '中景切换，灯光对比增强。',
      durationSec: 6
    });
  }
  return scenes;
}

export async function buildDramaDeliverable(workspace: LocalWorkspace, stem: string, title: string,
  scenes: DramaSceneSpec[], characters: DramaCharacterSpec[]): Promise<DeliverableBuildResult> {
  const cleanStem = (stem || 'short-drama').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64) || 'short-drama';
  const safeScenes = scenes.length > 0 ? scenes : planDramaScript(title, 4);
  const htmlPath = '/' + cleanStem + '.html';
  const srtPath = '/' + cleanStem + '.srt';
  let cursor = 0;
  const srtBlocks: string[] = [];
  for (let i = 0; i < safeScenes.length; i += 1) {
    const sc = safeScenes[i];
    const dur = Math.max(2, sc.durationSec ?? 5);
    srtBlocks.push((i + 1) + '\n' + formatSrtTime(cursor) + ' --> ' + formatSrtTime(cursor + dur) +
      '\n' + sc.speaker + '：' + sc.dialogue);
    cursor += dur;
  }
  const srt = srtBlocks.join('\n\n') + '\n';
  const payloadJson = JSON.stringify({ title: title, characters: characters, scenes: safeScenes });
  const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>' + escapeHtml(title) +
    '</title><style>body{margin:0;background:#09090b;color:#fafafa;font-family:sans-serif;display:flex;flex-direction:column;align-items:center;padding:24px;gap:12px}' +
    'canvas{width:min(860px,96vw);aspect-ratio:16/9;background:#18181b;border:1px solid #27272a;border-radius:12px}' +
    'button{padding:8px 18px;border-radius:8px;border:0;background:#2563eb;color:#fff;font-size:14px;cursor:pointer}</style></head><body>' +
    '<h2>' + escapeHtml(title) + '</h2><canvas id="stage" width="1280" height="720"></canvas>' +
    '<div><button id="play">播放互动母带</button></div>' +
    '<script>const DATA=' + payloadJson.replace(/</g, '\\u003c') + ';const c=document.getElementById("stage").getContext("2d");' +
    'let idx=0;function draw(i){const s=DATA.scenes[i];if(!s)return;c.fillStyle="#18181b";c.fillRect(0,0,1280,720);' +
    'c.fillStyle="#38bdf8";c.font="bold 28px sans-serif";c.fillText(s.title,64,96);' +
    'c.fillStyle="#f4f4f5";c.font="36px sans-serif";c.fillText(s.speaker+"："+s.dialogue,64,560);' +
    'c.fillStyle="#a1a1aa";c.font="22px sans-serif";c.fillText(s.stageDirection||"",64,620);}draw(0);' +
    'document.getElementById("play").onclick=()=>{idx=0;const t=setInterval(()=>{draw(idx++);if(idx>=DATA.scenes.length)clearInterval(t);},4000);};</script></body></html>';
  await workspace.writeBinaryFile(srtPath, encodeUtf8(srt), true);
  await workspace.writeBinaryFile(htmlPath, encodeUtf8(html), true);
  return {
    ok: true,
    outputs: [htmlPath, srtPath],
    sceneCount: safeScenes.length,
    summary: '已生成 ' + safeScenes.length + ' 幕短剧互动母带 ' + htmlPath + ' 与字幕 ' + srtPath
  };
}

export function reviewDramaScenes(scenes: DramaSceneSpec[], characters: DramaCharacterSpec[], mode: string): DeliverableReviewResult {
  const issues: string[] = [];
  if (scenes.length < 2) {
    issues.push('分幕数量过少（当前 ' + scenes.length + ' 幕）。');
  }
  const knownNames: string[] = characters.map((c: DramaCharacterSpec): string => c.name.trim());
  for (let i = 0; i < scenes.length; i += 1) {
    const s = scenes[i];
    if (mode === 'script') {
      if (!s.dialogue || s.dialogue.trim().length < 4) {
        issues.push('第 ' + (i + 1) + ' 幕台词过短。');
      }
    } else {
      if (knownNames.length > 0 && knownNames.indexOf(s.speaker.trim()) < 0) {
        issues.push('第 ' + (i + 1) + ' 幕角色「' + s.speaker + '」不在角色档案中，可能存在形象不一致风险。');
      }
    }
  }
  const score = Math.max(45, 100 - issues.length * 12);
  return {
    ok: issues.length === 0,
    score: score,
    issues: issues,
    summary: (mode === 'script' ? '剧本审校' : '视觉一致性审校') + '得分 ' + score + '/100，发现 ' + issues.length + ' 项建议。'
  };
}

export interface DiagramNodeSpec {
  id: string;
  label: string;
  detail?: string;
  group?: string;
}

export interface DiagramEdgeSpec {
  from: string;
  to: string;
  label?: string;
}

function buildDiagramSvg(title: string, nodes: DiagramNodeSpec[], edges: DiagramEdgeSpec[]): string {
  const count = Math.max(1, nodes.length);
  const cols = Math.min(4, count);
  const rows = Math.ceil(count / cols);
  const padX = 48;
  const padTop = 76;
  const boxW = 210;
  const boxH = 74;
  const gapX = 56;
  const gapY = 58;
  const width = Math.max(760, padX * 2 + cols * boxW + Math.max(0, cols - 1) * gapX);
  const height = padTop + rows * boxH + Math.max(0, rows - 1) * gapY + 56;
  const cxMap: Map<string, number> = new Map();
  const cyMap: Map<string, number> = new Map();
  const parts: string[] = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + ' ' + height + '" width="100%">',
    '<defs><marker id="dda-arr" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9 z" fill="#163a6b"/></marker></defs>',
    '<rect x="0" y="0" width="' + width + '" height="' + height + '" rx="12" fill="#f8fafc"/>',
    '<text x="' + padX + '" y="42" font-size="20" font-weight="700" fill="#0f172a" font-family="sans-serif">' + escapeXml(title || '方案架构图') + '</text>'
  ];
  for (let i = 0; i < nodes.length; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = padX + col * (boxW + gapX);
    const y = padTop + row * (boxH + gapY);
    cxMap.set(nodes[i].id, x + boxW / 2);
    cyMap.set(nodes[i].id, y + boxH / 2);
  }
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    const x1 = cxMap.get(e.from);
    const y1 = cyMap.get(e.from);
    const x2 = cxMap.get(e.to);
    const y2 = cyMap.get(e.to);
    if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) continue;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    parts.push('<path d="M ' + x1 + ' ' + y1 + ' L ' + mx + ' ' + y1 + ' L ' + mx + ' ' + y2 + ' L ' + x2 + ' ' + y2 + '" fill="none" stroke="#163a6b" stroke-width="1.8" marker-end="url(#dda-arr)"/>');
    if (e.label) {
      parts.push('<rect x="' + (mx - 38) + '" y="' + (my - 11) + '" width="76" height="22" rx="11" fill="#ffffff" stroke="#cbd5e1"/><text x="' + mx + '" y="' + (my + 4) + '" text-anchor="middle" font-size="11.5" font-weight="600" fill="#334155" font-family="sans-serif">' + escapeXml(e.label.slice(0, 14)) + '</text>');
    }
  }
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = padX + col * (boxW + gapX);
    const y = padTop + row * (boxH + gapY);
    const stroke = i % 2 === 0 ? '#163a6b' : '#c7000b';
    parts.push('<rect x="' + x + '" y="' + y + '" width="' + boxW + '" height="' + boxH + '" rx="10" fill="#ffffff" stroke="' + stroke + '" stroke-width="1.8"/>');
    parts.push('<text x="' + (x + boxW / 2) + '" y="' + (y + (n.detail ? 31 : 42)) + '" text-anchor="middle" font-size="13.5" font-weight="700" fill="#0f172a" font-family="sans-serif">' + escapeXml(n.label.slice(0, 18)) + '</text>');
    if (n.detail) {
      parts.push('<text x="' + (x + boxW / 2) + '" y="' + (y + 52) + '" text-anchor="middle" font-size="11.5" fill="#475569" font-family="sans-serif">' + escapeXml(n.detail.slice(0, 24)) + '</text>');
    }
  }
  parts.push('</svg>');
  return parts.join('\n');
}

function buildDiagramInteractiveHtml(title: string, svg: string): string {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>' + escapeHtml(title) +
    '</title><style>body{margin:0;background:#f1f5f9;color:#0f172a;font-family:sans-serif;display:flex;flex-direction:column;min-height:100vh}' +
    'header{padding:12px 20px;background:#ffffff;border-bottom:1px solid #cbd5e1;font-weight:700;display:flex;justify-content:space-between;align-items:center}' +
    'main{flex:1;padding:24px;display:flex;justify-content:center;align-items:center;overflow:auto}' +
    'svg{max-width:100%;height:auto;border-radius:12px;box-shadow:0 6px 24px rgba(15,23,42,.08)}</style></head><body>' +
    '<header><span>' + escapeHtml(title) + '</span><span style="font-size:12px;color:#64748b">离线矢量方案图</span></header>' +
    '<main>' + svg + '</main></body></html>';
}

export async function buildDiagramDeliverable(workspace: LocalWorkspace, stem: string, title: string,
  nodes: DiagramNodeSpec[], edges: DiagramEdgeSpec[], rawSvg?: string): Promise<DeliverableBuildResult> {
  const cleanStem = (stem || 'diagram').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64) || 'diagram';
  const safeNodes: DiagramNodeSpec[] = nodes.length > 0 ? nodes : [
    { id: 'input', label: '业务输入层', detail: '渠道与接口' },
    { id: 'core', label: '核心处理引擎', detail: '编排与校验' },
    { id: 'store', label: '持久化与可观测', detail: '审计与监控' }
  ];
  const safeEdges: DiagramEdgeSpec[] = edges.length > 0 ? edges : [
    { from: safeNodes[0].id, to: safeNodes[1 % safeNodes.length].id, label: '请求' },
    { from: safeNodes[1 % safeNodes.length].id, to: safeNodes[2 % safeNodes.length].id, label: '落盘' }
  ];
  const svg = (rawSvg && rawSvg.indexOf('<svg') >= 0 && !/<script|<foreignObject|\bon[a-z]+\s*=|https?:\/\/(?!www\.w3\.org\/)/i.test(rawSvg))
    ? rawSvg
    : buildDiagramSvg(title, safeNodes, safeEdges);
  const svgPath = '/' + cleanStem + '.svg';
  const htmlPath = '/' + cleanStem + '.html';
  await workspace.writeBinaryFile(svgPath, encodeUtf8(svg), true);
  await workspace.writeBinaryFile(htmlPath, encodeUtf8(buildDiagramInteractiveHtml(title, svg)), true);
  return {
    ok: true,
    outputs: [svgPath, htmlPath],
    summary: '已生成离线方案图：' + svgPath + ' 与交互预览页 ' + htmlPath
  };
}

export function reviewDiagramSpec(nodes: DiagramNodeSpec[], edges: DiagramEdgeSpec[], svg?: string): DeliverableReviewResult {
  const issues: string[] = [];
  if (nodes.length < 2 && (!svg || svg.indexOf('<svg') < 0)) {
    issues.push('节点数量过少，建议至少包含 2 个节点及连线。');
  }
  if (svg && /<script|<foreignObject|\bon[a-z]+\s*=|https?:\/\/(?!www\.w3\.org\/)/i.test(svg)) {
    issues.push('SVG 包含不安全标签、事件或外部链接。');
  }
  if (nodes.length > 0 && edges.length === 0) {
    issues.push('节点之间缺少连线关系。');
  }
  const score = Math.max(40, 100 - issues.length * 15);
  return {
    ok: issues.length === 0,
    score: score,
    issues: issues,
    summary: '方案图审校得分 ' + score + '/100，发现 ' + issues.length + ' 项建议。'
  };
}
