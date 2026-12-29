import { LocalWorkspace } from './LocalWorkspace';
import { encodeUtf8 } from './LocalFileIO';

export interface DiagramGroupSpec {
  title: string;
  items: string[];
}

export interface PresentationSlideSpec {
  title: string;
  subtitle?: string;
  kicker?: string;
  bullets: string[];
  topBullets?: string[];
  bottomBullets?: string[];
  diagramGroups?: DiagramGroupSpec[];
  takeaway?: string;
  layout?: string;
  leftTitle?: string;
  leftBullets?: string[];
  rightTitle?: string;
  rightBullets?: string[];
  columns?: string[];
  rows?: string[][];
  notes?: string;
  accent?: string;
}

export interface PresentationStorylinePlanResult {
  ok: boolean;
  title: string;
  needsDetailUnpacking: boolean;
  granularityScore: number;
  detailGaps: string[];
  suggestedQuestions: string[];
  suggestedOptions: string[];
  slides: PresentationSlideSpec[];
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
  setting?: string;
  mood?: string;
  shot?: string;
  emotion?: string;
  action?: string;
  callout?: string;
}

export interface DramaInspectResult {
  ok: boolean;
  path: string;
  title: string;
  sceneCount: number;
  totalDurationSec: number;
  characters: DramaCharacterSpec[];
  scenes: DramaSceneSpec[];
  summary: string;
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

interface RichTextSegment {
  text: string;
  bold: boolean;
}

function parseRichBoldSegments(raw: string): RichTextSegment[] {
  const text: string = raw ?? '';
  const segs: RichTextSegment[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf('**', cursor);
    if (start < 0) {
      segs.push({ text: text.slice(cursor), bold: false });
      break;
    }
    if (start > cursor) {
      segs.push({ text: text.slice(cursor, start), bold: false });
    }
    const end = text.indexOf('**', start + 2);
    if (end < 0) {
      segs.push({ text: text.slice(start), bold: false });
      break;
    }
    if (end > start + 2) {
      segs.push({ text: text.slice(start + 2, end), bold: true });
    }
    cursor = end + 2;
  }
  return segs.length > 0 ? segs : [{ text: '', bold: false }];
}

function renderRichInlineXml(raw: string, fontSize: string, baseColor: string): string {
  const segs = parseRichBoldSegments(raw);
  const parts: string[] = [];
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    if (!seg.text) continue;
    const color = seg.bold ? 'C7000B' : baseColor;
    const boldAttr = seg.bold ? ' b="1"' : '';
    parts.push('<a:r><a:rPr lang="zh-CN" sz="' + fontSize + '"' + boldAttr + '><a:solidFill><a:srgbClr val="' + color + '"/></a:solidFill><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>' + escapeXml(seg.text) + '</a:t></a:r>');
  }
  return parts.join('');
}

function renderRichInlineHtml(raw: string): string {
  const segs = parseRichBoldSegments(raw);
  const parts: string[] = [];
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    if (!seg.text) continue;
    if (seg.bold) {
      parts.push('<strong class="emph">' + escapeHtml(seg.text) + '</strong>');
    } else {
      parts.push(escapeHtml(seg.text));
    }
  }
  return parts.join('');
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
    const topPts: string[] = slide.topBullets ?? [];
    const bottomPts: string[] = slide.bottomBullets ?? [];
    const diagGroups: DiagramGroupSpec[] = slide.diagramGroups ?? [];
    const hasStructuredMiddle: boolean = diagGroups.length > 0 ||
      Boolean(slide.rows && slide.rows.length > 0) ||
      Boolean(slide.leftBullets && slide.leftBullets.length > 0) ||
      Boolean(slide.rightBullets && slide.rightBullets.length > 0);
    const bodyLines: string[] = [];
    for (let k = 0; k < topPts.length; k += 1) { bodyLines.push(topPts[k]); }
    if (slide.leftBullets && slide.leftBullets.length > 0) {
      if (slide.leftTitle) { bodyLines.push('【' + slide.leftTitle + '】'); }
      for (let k = 0; k < slide.leftBullets.length; k += 1) { bodyLines.push(slide.leftBullets[k]); }
    }
    if (slide.rightBullets && slide.rightBullets.length > 0) {
      if (slide.rightTitle) { bodyLines.push('【' + slide.rightTitle + '】'); }
      for (let k = 0; k < slide.rightBullets.length; k += 1) { bodyLines.push(slide.rightBullets[k]); }
    }
    if (slide.rows && slide.rows.length > 0) {
      if (slide.columns && slide.columns.length > 0) { bodyLines.push(slide.columns.join(' | ')); }
      for (let r = 0; r < slide.rows.length; r += 1) { bodyLines.push(slide.rows[r].join(' | ')); }
    }
    if (!hasStructuredMiddle && topPts.length === 0) {
      for (let k = 0; k < (slide.bullets ?? []).length; k += 1) { bodyLines.push(slide.bullets[k]); }
    }
    if (bottomPts.length > 0) {
      for (let k = 0; k < bottomPts.length; k += 1) { bodyLines.push(bottomPts[k]); }
    }
    const sourceBullets: string[] = bodyLines.length > 0 ? bodyLines : (slide.bullets ?? []);
    const bulletXml = sourceBullets.map((b: string): string =>
      '<a:p><a:pPr spcAft="700"/>' + renderRichInlineXml('• ' + b, '1450', '191919') + '</a:p>'
    ).join('');
    let diagramXml = '';
    if (diagGroups.length > 0) {
      const areaX = 685800;
      const areaW = 10820400;
      const gap = 180000;
      const gCount = diagGroups.length;
      const gW = Math.floor((areaW - gap * (gCount - 1)) / gCount);
      const gY = topPts.length > 0 ? 2350000 : 1450000;
      const gH = (bottomPts.length > 0 || slide.takeaway) ? 2650000 : 3500000;
      const groupParts: string[] = [];
      let shapeId = 20;
      for (let gi = 0; gi < gCount; gi += 1) {
        const g = diagGroups[gi];
        const gx = areaX + gi * (gW + gap);
        groupParts.push('<p:sp><p:nvSpPr><p:cNvPr id="' + shapeId + '" name="DiagGroup' + gi + '"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
          '<p:spPr><a:xfrm><a:off x="' + gx + '" y="' + gY + '"/><a:ext cx="' + gW + '" cy="' + gH + '"/></a:xfrm>' +
          '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>' +
          '<a:ln w="12700"><a:solidFill><a:srgbClr val="191919"/></a:solidFill></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>');
        shapeId += 1;
        groupParts.push('<p:sp><p:nvSpPr><p:cNvPr id="' + shapeId + '" name="DiagGroupHdr' + gi + '"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
          '<p:spPr><a:xfrm><a:off x="' + gx + '" y="' + gY + '"/><a:ext cx="' + gW + '" cy="360000"/></a:xfrm>' +
          '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="F5F5F5"/></a:solidFill>' +
          '<a:ln w="12700"><a:solidFill><a:srgbClr val="191919"/></a:solidFill></a:ln></p:spPr>' +
          '<p:txBody><a:bodyPr lIns="120000" rIns="120000" anchor="ctr"/><a:lstStyle/><a:p>' +
          renderRichInlineXml(g.title, '1250', '191919') + '</a:p></p:txBody></p:sp>');
        shapeId += 1;
        const innerItems = g.items ?? [];
        const innerGap = 110000;
        const innerStartY = gY + 460000;
        const availH = gH - 560000;
        const itemH = innerItems.length > 0 ? Math.min(540000, Math.floor((availH - innerGap * Math.max(0, innerItems.length - 1)) / innerItems.length)) : 400000;
        for (let ii = 0; ii < innerItems.length; ii += 1) {
          const iy = innerStartY + ii * (itemH + innerGap);
          groupParts.push('<p:sp><p:nvSpPr><p:cNvPr id="' + shapeId + '" name="DiagNode' + gi + '_' + ii + '"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
            '<p:spPr><a:xfrm><a:off x="' + (gx + 130000) + '" y="' + iy + '"/><a:ext cx="' + (gW - 260000) + '" cy="' + itemH + '"/></a:xfrm>' +
            '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>' +
            '<a:ln w="9525"><a:solidFill><a:srgbClr val="191919"/></a:solidFill></a:ln></p:spPr>' +
            '<p:txBody><a:bodyPr lIns="100000" rIns="100000" anchor="ctr"/><a:lstStyle/><a:p>' +
            renderRichInlineXml(innerItems[ii], '1150', '191919') + '</a:p></p:txBody></p:sp>');
          shapeId += 1;
        }
      }
      diagramXml = groupParts.join('');
    }
    const kickerXml = slide.kicker
      ? '<p:sp><p:nvSpPr><p:cNvPr id="9" name="Kicker"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="685800" y="182880"/><a:ext cx="10820400" cy="200000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
        '<p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="1050"><a:solidFill><a:srgbClr val="262626"/></a:solidFill><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>' +
        escapeXml(slide.kicker) + '</a:t></a:r></a:p></p:txBody></p:sp>'
      : '';
    const subtitleXml = slide.subtitle
      ? '<p:sp><p:nvSpPr><p:cNvPr id="10" name="Subtitle"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="685800" y="838200"/><a:ext cx="10820400" cy="230000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
        '<p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="1150"><a:solidFill><a:srgbClr val="262626"/></a:solidFill><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>' +
        escapeXml(slide.subtitle) + '</a:t></a:r></a:p></p:txBody></p:sp>'
      : '';
    const bodyHeightEmu: string = diagGroups.length > 0 ? '900000' : (slide.takeaway ? '3962400' : '4663440');
    const bodyTextXml = diagGroups.length > 0
      ? (topPts.map((b: string): string => '<a:p><a:pPr spcAft="400"/>' + renderRichInlineXml('• ' + b, '1250', '191919') + '</a:p>').join('') || '<a:p/>')
      : (bulletXml || '<a:p/>');
    const bottomPtsXml = (diagGroups.length > 0 && bottomPts.length > 0)
      ? '<p:sp><p:nvSpPr><p:cNvPr id="12" name="BottomPts"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="685800" y="5100000"/><a:ext cx="10820400" cy="860000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln><a:noFill/></a:ln></p:spPr>' +
        '<p:txBody><a:bodyPr lIns="0" tIns="40000" rIns="0" bIns="0"/><a:lstStyle/>' +
        bottomPts.map((b: string): string => '<a:p><a:pPr spcAft="300"/>' + renderRichInlineXml('• ' + b, '1180', '191919') + '</a:p>').join('') +
        '</p:txBody></p:sp>'
      : '';
    const takeawayXml = slide.takeaway
      ? '<p:sp><p:nvSpPr><p:cNvPr id="13" name="TakeawayRule"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="685800" y="5486400"/><a:ext cx="10820400" cy="12700"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="191919"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>' +
        '<p:sp><p:nvSpPr><p:cNvPr id="11" name="TakeawayBg"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="685800" y="5510000"/><a:ext cx="10820400" cy="520000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln><a:noFill/></a:ln></p:spPr>' +
        '<p:txBody><a:bodyPr lIns="0" tIns="60000" rIns="0" bIns="60000" anchor="ctr"/><a:lstStyle/><a:p>' +
        renderRichInlineXml(slide.takeaway, '1150', '191919') + '</a:p></p:txBody></p:sp>'
      : '';
    entries.push({
      name: 'ppt/slides/slide' + idx + '.xml',
      data: encodeUtf8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
        '<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' +
        '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
        kickerXml +
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="685800" y="388620"/><a:ext cx="10820400" cy="434340"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
        '<p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="2200" b="1"><a:solidFill><a:srgbClr val="C7000B"/></a:solidFill><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/></a:rPr><a:t>' +
        escapeXml(slide.title || title) + '</a:t></a:r></a:p></p:txBody></p:sp>' +
        subtitleXml +
        '<p:sp><p:nvSpPr><p:cNvPr id="3" name="HeaderRule"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="685800" y="1104900"/><a:ext cx="10820400" cy="9525"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>' +
        '<p:sp><p:nvSpPr><p:cNvPr id="5" name="BodyPoints"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="685800" y="1371600"/><a:ext cx="10820400" cy="' + bodyHeightEmu + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln><a:noFill/></a:ln></p:spPr>' +
        '<p:txBody><a:bodyPr lIns="0" tIns="60000" rIns="0" bIns="60000"/><a:lstStyle/>' + bodyTextXml + '</p:txBody></p:sp>' +
        diagramXml +
        bottomPtsXml +
        takeawayXml +
        '<p:sp><p:nvSpPr><p:cNvPr id="6" name="FooterLine"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="685800" y="6309360"/><a:ext cx="10820400" cy="9525"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>' +
        '<p:sp><p:nvSpPr><p:cNvPr id="7" name="Footer"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="685800" y="6355080"/><a:ext cx="8800000" cy="300000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
        '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="zh-CN" sz="1000"><a:solidFill><a:srgbClr val="666666"/></a:solidFill></a:rPr><a:t>' +
        escapeXml(title || '汇报材料') + '</a:t></a:r></a:p></p:txBody></p:sp>' +
        '<p:sp><p:nvSpPr><p:cNvPr id="8" name="PageNum"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>' +
        '<p:spPr><a:xfrm><a:off x="9800000" y="6355080"/><a:ext cx="1706200" cy="300000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
        '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="r"/><a:r><a:rPr lang="zh-CN" sz="1000"><a:solidFill><a:srgbClr val="666666"/></a:solidFill></a:rPr><a:t>' +
        idx + ' / ' + slides.length + '</a:t></a:r></a:p></p:txBody></p:sp>' +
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
    const topPts = s.topBullets ?? [];
    const bottomPts = s.bottomBullets ?? [];
    const topHtml = topPts.length > 0
      ? '<ul class="top-points">' + topPts.map((b: string): string => '<li>' + renderRichInlineHtml(b) + '</li>').join('') + '</ul>'
      : '';
    const bottomHtml = bottomPts.length > 0
      ? '<ul class="bottom-points">' + bottomPts.map((b: string): string => '<li>' + renderRichInlineHtml(b) + '</li>').join('') + '</ul>'
      : '';
    let midHtml = '';
    if (s.diagramGroups && s.diagramGroups.length > 0) {
      const groupsHtml = s.diagramGroups.map((g: DiagramGroupSpec): string => {
        const nodesHtml = (g.items ?? []).map((it: string): string =>
          '<div class="diag-node">' + renderRichInlineHtml(it) + '</div>'
        ).join('');
        return '<div class="diag-group"><div class="diag-group-hdr">' + escapeHtml(g.title) + '</div><div class="diag-nodes">' + nodesHtml + '</div></div>';
      }).join('');
      midHtml = '<div class="diagram-grid">' + groupsHtml + '</div>';
    } else if (s.rows && s.rows.length > 0) {
      const ths = (s.columns ?? []).map((c: string): string => '<th>' + renderRichInlineHtml(c) + '</th>').join('');
      const trs = s.rows.map((row: string[]): string =>
        '<tr>' + row.map((cell: string): string => '<td>' + renderRichInlineHtml(cell) + '</td>').join('') + '</tr>'
      ).join('');
      midHtml = '<table class="clean-table">' + (ths ? '<thead><tr>' + ths + '</tr></thead>' : '') + '<tbody>' + trs + '</tbody></table>';
    } else if ((s.leftBullets && s.leftBullets.length > 0) || (s.rightBullets && s.rightBullets.length > 0)) {
      const leftItems = (s.leftBullets ?? []).map((b: string): string => '<li>' + renderRichInlineHtml(b) + '</li>').join('');
      const rightItems = (s.rightBullets ?? []).map((b: string): string => '<li>' + renderRichInlineHtml(b) + '</li>').join('');
      midHtml = '<div class="two-col"><div class="col">' +
        (s.leftTitle ? '<h3>' + escapeHtml(s.leftTitle) + '</h3>' : '') + '<ul>' + leftItems + '</ul></div>' +
        '<div class="col">' + (s.rightTitle ? '<h3>' + escapeHtml(s.rightTitle) + '</h3>' : '') + '<ul>' + rightItems + '</ul></div></div>';
    } else {
      const items = (s.bullets ?? []).map((b: string): string => '<div class="pt-item">' + renderRichInlineHtml(b) + '</div>').join('');
      midHtml = '<div class="main-points">' + items + '</div>';
    }
    return '<section class="slide">' +
      (s.kicker ? '<div class="kicker">' + escapeHtml(s.kicker) + '</div>' : '') +
      '<h2>' + escapeHtml(s.title) + '</h2>' +
      (s.subtitle ? '<p class="sub">' + escapeHtml(s.subtitle) + '</p>' : '') +
      '<div class="rule"></div>' +
      '<div class="content-band">' + topHtml + midHtml + bottomHtml + '</div>' +
      (s.takeaway ? '<div class="takeaway">' + renderRichInlineHtml(s.takeaway) + '</div>' : '') +
      '<footer><span>' + escapeHtml(title) + '</span><span>' + (idx + 1) + ' / ' + slides.length + '</span></footer></section>';
  }).join('\n');
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>' + escapeHtml(title) +
    '</title><style>body{margin:0;font-family:"Microsoft YaHei",Arial,sans-serif;background:#ffffff;color:#191919;display:flex;flex-direction:column;gap:24px;padding:24px;align-items:center}' +
    '.slide{width:min(960px,96vw);aspect-ratio:16/9;background:#FFFFFF;border:1px solid #191919;border-radius:0;padding:26px 52px 46px;box-sizing:border-box;position:relative;display:flex;flex-direction:column}' +
    '.kicker{font-size:12px;color:#262626;margin:0 0 4px}h2{font-size:24px;font-weight:700;color:#C7000B;margin:0 0 4px}.sub{color:#262626;font-size:13px;margin:0 0 8px}' +
    '.rule{height:1px;background:#BFBFBF;margin:0 0 12px}' +
    '.content-band{flex:1;display:flex;flex-direction:column;gap:10px;overflow:hidden}' +
    '.top-points,.bottom-points{margin:0;padding-left:18px;font-size:13px;line-height:1.5;color:#191919}' +
    '.bottom-points{padding-top:8px;border-top:1px solid #E5E5E5}' +
    '.main-points{display:flex;flex-direction:column;gap:0;flex:1;justify-content:center}.pt-item{padding:10px 0;border-bottom:1px solid #E5E5E5;font-size:14px;line-height:1.5;color:#191919}.pt-item:last-child{border-bottom:none}' +
    '.diagram-grid{flex:1;display:flex;gap:14px;align-items:stretch}' +
    '.diag-group{flex:1;background:#FFFFFF;border:1px solid #191919;display:flex;flex-direction:column}' +
    '.diag-group-hdr{background:#F5F5F5;color:#191919;border-bottom:1px solid #191919;padding:6px 10px;font-size:13px;font-weight:700}' +
    '.diag-nodes{flex:1;padding:10px;display:flex;flex-direction:column;gap:8px;justify-content:center}' +
    '.diag-node{background:#FFFFFF;border:1px solid #191919;padding:7px 10px;font-size:12.5px;line-height:1.4;color:#191919}' +
    '.two-col{display:flex;gap:24px;flex:1}.col{flex:1;padding:4px 0}.col h3{margin:0 0 8px;padding-bottom:6px;border-bottom:1px solid #191919;font-size:15px;color:#191919}' +
    '.clean-table{width:100%;border-collapse:collapse;font-size:13px;background:#FFFFFF}.clean-table th{background:#F5F5F5;color:#191919;border:1px solid #191919;padding:6px 8px;text-align:left}.clean-table td{border:1px solid #191919;padding:6px 8px;color:#191919}' +
    '.takeaway{margin-top:8px;border-top:1px solid #191919;padding:8px 0 0;font-size:13px;color:#191919;font-weight:600}' +
    'strong.emph{color:#C7000B;font-weight:700}' +
    'ul{margin:0;padding-left:20px;font-size:14px;line-height:1.6;color:#191919}' +
    'footer{position:absolute;left:52px;right:52px;bottom:14px;padding-top:6px;border-top:1px solid #BFBFBF;display:flex;justify-content:space-between;color:#262626;font-size:11px}</style></head><body>' +
    sections + '</body></html>';
}

export function planPresentationStoryline(topic: string, slideCount: number = 5): PresentationSlideSpec[] {
  const safeTopic = topic && topic.trim() ? topic.trim() : '方案汇报';
  const count = Math.max(3, Math.min(12, slideCount));
  const templates: PresentationSlideSpec[] = [
    {
      kicker: '00 / 执行总览',
      title: safeTopic + '：核心结论、路径取舍与拍板诉求',
      subtitle: '围绕痛点根因、候选路线、机制边界与回退底线形成可拍板汇报闭环',
      bullets: ['核心结论与关键收益（按实测或[待校准]口径表述）', '为什么不选替代路径：量化硬约束与取舍代价', '请求决策者拍板事项与通过/延期影响']
    },
    {
      kicker: '01 / 现状与根因',
      title: '锚定现网瓶颈与不做代价，区分已交付与待解短板',
      subtitle: '避免罗列现象，直接拆解耦合点、故障耗时与机会成本',
      bullets: ['现网基线与已完成能力（引用实测/项目记录）', '核心瓶颈根因与关键依赖排序', '不改造的业务/合规/稳定性硬代价']
    },
    {
      kicker: '02 / 路径取舍',
      title: '对比 2–3 条候选路线，诚实写明推荐方案硬代价',
      subtitle: '明确吸收借鉴项、不照搬项及被淘汰路径的约束原因',
      bullets: ['候选 A（局部优化）：改造成本与残留瓶颈', '候选 B（推荐渐进解耦）：关键收益与运维/双跑代价', '候选 C（全量重构/外采）：预算周期与协议兼容性限制']
    },
    {
      kicker: '03 / 机制深潜',
      title: '拆解状态/密钥/协议边界与切换回退底线',
      subtitle: '按五要素颗粒度落实工程方案：根因 -> 取舍 -> 机制 -> 底线 -> 验收',
      bullets: ['核心链路与控制面/数据面职责解耦', '性能/报文/兼容性开销估算与灰度开关', '异常触发阈值与自动熔断/人工回切规程'],
      takeaway: '切换底线：灰度异常超过阈值时按场景开关回切基线，严禁无回退路径全量上线。'
    },
    {
      kicker: '04 / 边界与拍板',
      title: '明确本期不做清单（Non-Goals）、风险兜底与验收标准',
      subtitle: '锁死范围边界与可独立核验的验收口径，方便领导决策',
      bullets: ['明确不做（Non-Goals）：防范围蔓延与机会成本失控', 'Top 风险与触发阈值 + 熔断/降级预案', '关键验收指标与待领导拍板清单']
    }
  ];
  const slides: PresentationSlideSpec[] = [];
  for (let i = 0; i < count; i += 1) {
    if (i < templates.length - 1) {
      slides.push(templates[i]);
    } else if (i === count - 1) {
      slides.push(templates[templates.length - 1]);
    } else {
      slides.push({
        kicker: '03 / 专项机制 ' + (i - 2),
        title: '专项改造 ' + (i - 2) + '：机制边界、开销代价与回退底线',
        subtitle: '补齐端到端数据流、故障隔离与可独立验证的验收方法',
        bullets: ['待解难点与现网根因约束', '改造机制、状态隔离与关键开销', '回退底线与灰度验收口径']
      });
    }
  }
  return slides;
}

export function analyzePresentationStorylinePlan(
  topic: string,
  slideCount: number = 6,
  brief: string = '',
  providedSlides?: PresentationSlideSpec[]
): PresentationStorylinePlanResult {
  const safeTopic = topic && topic.trim() ? topic.trim() : '方案汇报';
  const combinedParts: string[] = [safeTopic];
  if (brief && brief.trim()) { combinedParts.push(brief.trim()); }
  if (providedSlides && providedSlides.length > 0) {
    for (let i = 0; i < providedSlides.length; i += 1) {
      const s = providedSlides[i];
      combinedParts.push(s.title ?? '');
      combinedParts.push(s.subtitle ?? '');
      for (let b = 0; b < (s.bullets ?? []).length; b += 1) { combinedParts.push(s.bullets[b]); }
      if (s.takeaway) { combinedParts.push(s.takeaway); }
    }
  }
  const combined = combinedParts.join('\n');
  const detailGaps: string[] = [];
  const suggestedQuestions: string[] = [];

  const hasPlaceholder = /(?:TODO|TBD|待补充|待填写|此处补充|占位|XX%|XXX)/i.test(combined);
  const hasBaseline = /(?:\d+(?:\.\d+)?\s*(?:%|ms|s|秒|分钟|小时|天|万|亿|倍|人|项|条|个)|SLA|SLO|P95|P99|现网|基线|已上线|已完成|故障|瓶颈)/i.test(combined);
  if (hasPlaceholder || !hasBaseline) {
    detailGaps.push(hasPlaceholder ? 'placeholder_or_missing_baseline' : 'missing_baseline_and_pain_metrics');
    suggestedQuestions.push('现网基线与痛点数据：目前已经上线了哪些能力？核心痛点指标是多少（如时延/故障止损耗时/覆盖率；无真实数请说明，我会标 [待校准] 而非留“待补充”）？');
  }
  const hasAudienceAsk = /(?:CTO|总裁|部长|主任|委员会|客户|CIO|一号位|评审会|立项|批准|拍板|决策|预算|HC|试点)/i.test(combined);
  if (!hasAudienceAsk) {
    detailGaps.push('missing_audience_and_decision_ask');
    suggestedQuestions.push('汇报对象与拍板诉求：这套胶片面向哪位决策者？希望现场拍板什么（批准技术路线、预算/HC 投入，还是授权灰度试点）？');
  }
  const hasRouteOptions = /(?:方案\s*[A-C1-3]|对比|选型|自研|外采|旁路|网关|解耦|主备|机密|控制面|数据面|双层)/i.test(combined);
  if (!hasRouteOptions) {
    detailGaps.push('missing_route_options_and_tradeoffs');
    suggestedQuestions.push('路线取舍与硬代价：除了主推方案外，领导最可能反问的备选路线是什么（如局部修补 vs 渐进解耦 vs 全量重构/外采）？主推方案需承担什么代价？');
  }
  const hasBoundaries = /(?:不做|边界|non-?goal|底线|红线|回退|回切|降级|熔断|兼容|零落盘|不劣化)/i.test(combined);
  if (!hasBoundaries) {
    detailGaps.push('missing_boundaries_and_redlines');
    suggestedQuestions.push('边界与回退底线：本期明确不做什么（Non-Goals）？上线或灰度遇到哪类具体异常阈值时触发回退/熔断/人工切换？');
  }
  const hasDiagramHierarchy = /(?:分层|子系统|域|模块划分|流程图|架构图|交互图|时序|调用链|状态机|分支|数据表|对比表)/i.test(combined);
  if (!hasDiagramHierarchy) {
    detailGaps.push('diagram_and_flow_hierarchy');
    suggestedQuestions.push('方案图分层与表格维度：架构分哪几层、各包含哪些子模块？核心流程有哪些异常分支？组件交互链路和对比表维度有哪些？');
  }

  const penalty = detailGaps.length * 16 + (hasPlaceholder ? 16 : 0);
  const granularityScore = Math.max(15, Math.min(100, 100 - penalty));
  const needsDetailUnpacking = hasPlaceholder || detailGaps.length >= 2;
  const suggestedOptions: string[] = needsDetailUnpacking
    ? [
        '(推荐) 继续逐项追问我现网基线、架构模块分层、核心流程与交互细节，挖透后再生成',
        '我先补充业务痛点与总体架构模块，后续核心流程、交互链路与表格维度请继续追问我',
        '按华为设计方案标准逐轮对齐：痛点基线 → 选型对比表 → 架构/流程/交互图 → 验收指标',
        '先基于已有信息梳理缺失细节清单与追问提纲，暂不生成简陋初稿'
      ]
    : [
        '(推荐) 确认按此大纲与取舍口径生成胶片',
        '继续追问各模块架构分层、流程分支与切换红线细节',
        '强化方案选型表与资源投入对比，面向高层拍板收敛',
        '精简核心机制页，细则参数下沉附录备查'
      ];
  const slides: PresentationSlideSpec[] = providedSlides && providedSlides.length > 0
    ? providedSlides
    : planPresentationStoryline(safeTopic, slideCount);
  return {
    ok: true,
    title: safeTopic,
    needsDetailUnpacking: needsDetailUnpacking,
    granularityScore: granularityScore,
    detailGaps: detailGaps,
    suggestedQuestions: suggestedQuestions,
    suggestedOptions: suggestedOptions,
    slides: slides
  };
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
  const bareTitleRe = /^(?:背景介绍|项目背景|现状分析|总体架构|系统架构|核心功能|功能介绍|实施计划|风险分析|总结与展望)$/;
  const buzzRe = /全面赋能|核心抓手|全链路闭环|全面提升|体系化推进|高质量发展/g;
  const anchorRe = /(?:\d+(?:\.\d+)?\s*(?:%|ms|秒|分钟|小时|天|万|亿|倍|人|项|条)|SLA|SLO|P95|P99|拆分|解耦|主备|网关|中继|回退|回切|熔断|降级|灰度|验收)/i;
  let allDeckText = '';
  for (let i = 0; i < slides.length; i += 1) {
    const s = slides[i];
    const hasContent = (s.bullets && s.bullets.length > 0) ||
      (s.leftBullets && s.leftBullets.length > 0) ||
      (s.rightBullets && s.rightBullets.length > 0) ||
      (s.rows && s.rows.length > 0);
    if (!s.title || !s.title.trim()) {
      issues.push('第 ' + (i + 1) + ' 页缺少标题。');
    }
    const serialized = JSON.stringify(s);
    allDeckText += ' ' + serialized;
    if (mode === 'content') {
      if (!hasContent) {
        issues.push('第 ' + (i + 1) + ' 页缺少要点内容。');
      }
      if (/TODO|TBD|待补充|待填写|占位|XX%/i.test(serialized)) {
        issues.push('第 ' + (i + 1) + ' 页存在未完成占位符（请先向用户追问具体事实，不要留“待补充”）。');
      }
      if (s.title && bareTitleRe.test(s.title.trim())) {
        issues.push('第 ' + (i + 1) + ' 页标题「' + s.title.trim() + '」是裸主题标签，请改写为结论先行的观点句。');
      }
      const buzzHits = serialized.match(buzzRe);
      if (buzzHits !== null && buzzHits.length >= 2 && !anchorRe.test(serialized)) {
        issues.push('第 ' + (i + 1) + ' 页空洞套话偏多且缺乏机制或量化锚点，请补充具体工程细节。');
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
  if (mode === 'content' && slides.length >= 5 && !/不做|边界|回退|回切|降级|熔断|拍板|批准|决策|验收/.test(allDeckText)) {
    issues.push('整套汇报缺少明确不做边界、回退兜底或决策拍板项，难以达到领导评审深度。');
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
  const settings: string[] = ['night-office', 'meeting-room', 'executive-office', 'city-rooftop', 'coffee-shop', 'morning-office'];
  const moods: string[] = ['alert', 'tense', 'dramatic', 'hopeful'];
  const shots: string[] = ['establishing', 'over-shoulder', 'close-up', 'two-shot'];
  const emotions: string[] = ['anxious', 'angry', 'determined', 'relieved'];
  const scenes: DramaSceneSpec[] = [];
  for (let i = 0; i < n; i += 1) {
    const isFirst = i === 0;
    const isLast = i === n - 1;
    const label = isFirst ? '黄金开场冲突' : (isLast ? '余韵收束反转' : (i === n - 2 ? '高潮摊牌' : '矛盾升级'));
    const line = isFirst
      ? '三分钟后就要演示，' + topic + ' 的关键记录怎么不见了？'
      : (isLast
        ? topic + ' —— 这一次，我们只拿证据说话。'
        : (i % 2 === 1 ? '别催了！没有确认范围，谁都别想动。' : '等等，你看这一行差异！'));
    scenes.push({
      title: '第 ' + (i + 1) + ' 幕 · ' + label,
      speaker: i % 2 === 0 ? '林澈' : '苏敏',
      dialogue: line,
      stageDirection: isFirst ? '推镜建立紧张感，窗外夜雨反光。' : (isLast ? '拉远收束，晨光洒入室内。' : '正反打切特写，节奏收紧。'),
      durationSec: isFirst || isLast ? 5 : 4,
      setting: isLast ? 'morning-office' : settings[i % (settings.length - 1)],
      mood: isLast ? 'hopeful' : (isFirst ? 'alert' : moods[i % moods.length]),
      shot: isFirst ? 'establishing' : shots[i % shots.length],
      emotion: isLast ? 'relieved' : emotions[i % emotions.length],
      action: isFirst ? 'phone' : (isLast ? 'hold-document' : (i % 2 === 1 ? 'pointing' : 'thinking'))
    });
  }
  return scenes;
}

export function inspectDramaDeliverable(rawHtml: string, path: string): DramaInspectResult {
  const marker = '<script id="drama-data" type="application/json">';
  const startIdx = rawHtml.indexOf(marker);
  const endIdx = startIdx >= 0 ? rawHtml.indexOf('</script>', startIdx + marker.length) : -1;
  if (startIdx >= 0 && endIdx > startIdx) {
    try {
      const jsonStr = rawHtml.slice(startIdx + marker.length, endIdx);
      const parsed = JSON.parse(jsonStr) as Record<string, Object>;
      const title = typeof parsed['title'] === 'string' ? (parsed['title'] as string) : path;
      const chars = Array.isArray(parsed['characters']) ? (parsed['characters'] as DramaCharacterSpec[]) : [];
      const scenes = Array.isArray(parsed['scenes']) ? (parsed['scenes'] as DramaSceneSpec[]) : [];
      let totalSec = 0;
      for (let i = 0; i < scenes.length; i += 1) {
        totalSec += Math.max(2, scenes[i].durationSec ?? 5);
      }
      return {
        ok: true,
        path: path,
        title: title,
        sceneCount: scenes.length,
        totalDurationSec: totalSec,
        characters: chars,
        scenes: scenes,
        summary: '《' + title + '》共 ' + scenes.length + ' 幕（' + totalSec + 's），角色 ' + chars.length + ' 位。'
      };
    } catch {
      // Fallback below
    }
  }
  return {
    ok: false,
    path: path,
    title: path,
    sceneCount: 0,
    totalDurationSec: 0,
    characters: [],
    scenes: [],
    summary: '未在 ' + path + ' 中解析到 drama-data 结构化剧本数据。'
  };
}

function buildHarmonyDramaHtml(title: string, characters: DramaCharacterSpec[], scenes: DramaSceneSpec[], srt: string): string {
  const payloadObj: Record<string, Object> = {
    'title': title,
    'characters': characters,
    'scenes': scenes,
    'srt': srt
  };
  const safeJson = JSON.stringify(payloadObj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  const lines: string[] = [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/>',
    '<meta name="viewport" content="width=device-width,initial-scale=1"/>',
    '<title>' + escapeHtml(title) + ' · dda 微短剧</title>',
    '<style>*{box-sizing:border-box}body{margin:0;background:#04060d;color:#f1f5ff;font-family:"Microsoft YaHei","PingFang SC",system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;padding:16px;gap:12px}',
    '.frame{width:min(960px,96vw);border-radius:14px;overflow:hidden;border:1px solid #1e2d4a;background:#050814;box-shadow:0 24px 64px rgba(0,0,0,.72)}',
    'canvas#stage{display:block;width:100%;height:auto;aspect-ratio:16/9}',
    '.bar{width:min(960px,96vw);display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:12px;color:#94a8c8}',
    '.bar button{background:#10192b;color:#f1f5ff;border:1px solid #243658;border-radius:8px;padding:7px 12px;cursor:pointer;font-size:13px}',
    '.bar button:hover{border-color:#38bdf8}.track{flex:1;min-width:120px;height:7px;background:#19253d;border-radius:99px;cursor:pointer;overflow:hidden}',
    '#fill{height:100%;width:0;background:linear-gradient(90deg,#38bdf8,#a78bfa)}',
    '.pills{width:min(960px,96vw);display:flex;gap:8px;flex-wrap:wrap}',
    '.pill{background:#0d1526;color:#94a8c8;border:1px solid #1e2d4a;border-radius:999px;padding:5px 12px;font-size:12px;cursor:pointer}',
    '.pill.on{color:#f1f5ff;border-color:#38bdf8;background:#12243f}</style></head><body>',
    '<div class="frame"><canvas id="stage" width="1280" height="720"></canvas></div>',
    '<div class="bar"><button id="btnPlay">▶ 播放</button><button id="btnReplay">⟲</button><button id="btnMute">🔊</button>',
    '<div id="track" class="track"><div id="fill"></div></div><span id="clock">00:00 / 00:00</span><button id="btnSrt">SRT</button></div>',
    '<div id="pills" class="pills"></div>',
    '<script id="drama-data" type="application/json">' + safeJson + '</script>',
    '<script>(()=>{',
    'const DATA=JSON.parse(document.getElementById("drama-data").textContent);',
    'const c=document.getElementById("stage"),g=c.getContext("2d"),W=1280,H=720;',
    'let cursor=0;const timed=DATA.scenes.map((s,i)=>{const d=Math.max(2,s.durationSec||5);const o={...s,idx:i,start:cursor,end:cursor+d,dur:d};cursor+=d;return o;});',
    'const total=Math.max(1,cursor);const cols=["#38bdf8","#fbbf24","#34d399","#a78bfa","#fb7185"];',
    'const pillsEl=document.getElementById("pills");',
    'timed.forEach((s,i)=>{const b=document.createElement("button");b.className="pill";b.textContent=(i+1)+". "+s.title;b.onclick=()=>seek(s.start,true);pillsEl.appendChild(b);});',
    'function rr(x,y,w,h,r){g.beginPath();g.moveTo(x+r,y);g.arcTo(x+w,y,x+w,y+h,r);g.arcTo(x+w,y+h,x,y+h,r);g.arcTo(x,y+h,x,y,r);g.arcTo(x,y,x+w,y,r);g.closePath();}',
    'function wrap(txt,maxW){const ch=Array.from(String(txt||"")),out=[];let cur="";for(const x of ch){if(g.measureText(cur+x).width>maxW&&cur){out.push(cur);cur=x;}else cur+=x;}if(cur)out.push(cur);return out.slice(0,2);}',
    'function drawBg(s,t){const gr=g.createLinearGradient(0,0,W*0.4,H);if(s.setting==="morning-office"){gr.addColorStop(0,"#1c2b4a");gr.addColorStop(0.6,"#6c4338");gr.addColorStop(1,"#201620");}else if(s.mood==="alert"){gr.addColorStop(0,"#090a16");gr.addColorStop(0.6,"#27101c");gr.addColorStop(1,"#080c18");}else{gr.addColorStop(0,"#060a18");gr.addColorStop(0.6,"#101d38");gr.addColorStop(1,"#16122e");}g.fillStyle=gr;g.fillRect(0,0,W,H);for(let i=0;i<14;i++){const bw=55+(i*37%70),bh=130+(i*83%250);g.fillStyle="rgba(10,16,32,0.58)";g.fillRect((i/14)*W,H*0.74-bh,bw,bh);}g.fillStyle="rgba(8,14,28,0.92)";g.fillRect(0,H*0.74,W,H*0.26);const pulse=0.06+0.04*Math.sin(t*3);g.fillStyle="rgba(56,189,248,"+pulse+")";g.fillRect(0,H*0.74,W,2);}',
    'function drawActor(name,x,y,sc,col,active,t,side){g.save();g.translate(x,y+Math.sin(t*2+x)*3*sc);g.globalAlpha=active?1:0.55;const halo=g.createRadialGradient(0,-20*sc,10*sc,0,-20*sc,140*sc);halo.addColorStop(0,col+(active?"44":"18"));halo.addColorStop(1,"rgba(0,0,0,0)");g.fillStyle=halo;g.beginPath();g.arc(0,-20*sc,140*sc,0,Math.PI*2);g.fill();g.fillStyle="#1c2740";g.beginPath();g.moveTo(-76*sc,180*sc);g.quadraticCurveTo(-80*sc,54*sc,-26*sc,32*sc);g.lineTo(26*sc,32*sc);g.quadraticCurveTo(80*sc,54*sc,76*sc,180*sc);g.closePath();g.fill();g.strokeStyle=col;g.lineWidth=active?3*sc:1.2*sc;g.stroke();g.fillStyle="#f2cfb8";g.beginPath();g.ellipse(0,-42*sc,38*sc,48*sc,0,0,Math.PI*2);g.fill();g.fillStyle="#192136";g.beginPath();g.ellipse(0,-66*sc,41*sc,30*sc,0,Math.PI,Math.PI*2);g.fill();const open=active?Math.max(1.5,Math.abs(Math.sin(t*13))*7)*sc:1.5*sc;g.fillStyle="#241b2e";g.beginPath();g.arc(-14*sc,-44*sc,4.5*sc,0,Math.PI*2);g.arc(14*sc,-44*sc,4.5*sc,0,Math.PI*2);g.fill();g.fillStyle="#7f3042";g.beginPath();g.ellipse(side*2*sc,-16*sc,9*sc,open,0,0,Math.PI*2);g.fill();g.fillStyle="rgba(6,11,22,0.88)";rr(g,-58*sc,110*sc,116*sc,28*sc,14*sc);g.fill();g.strokeStyle=col;g.lineWidth=1.5*sc;g.stroke();g.fillStyle="#f1f5ff";g.font="700 "+Math.round(14*sc)+"px sans-serif";g.textAlign="center";g.textBaseline="middle";g.fillText(name,0,124*sc);g.restore();}',
    'function render(t){const s=timed.find(x=>t>=x.start&&t<x.end)||timed[timed.length-1];const lt=Math.max(0,t-s.start);drawBg(s,t);const names=Array.from(new Set([s.speaker,...DATA.characters.map(x=>x.name)]));const leftN=names[0]||s.speaker,rightN=names[1]||"";const sc=s.shot==="close-up"?1.28:1.05;if(rightN&&s.shot!=="close-up"){drawActor(leftN,W*0.30,H*0.52,sc,cols[0],s.speaker===leftN,t,1);drawActor(rightN,W*0.70,H*0.52,sc,cols[1],s.speaker===rightN,t,-1);}else{drawActor(s.speaker,W*0.5,H*0.52,sc*1.12,cols[s.idx%cols.length],true,t,1);}',
    'g.fillStyle="rgba(4,8,18,0.84)";g.fillRect(0,0,W,36);g.fillRect(0,H-30,W,30);rr(24,52,Math.min(W-48,420),34,17);g.fillStyle="rgba(6,11,22,0.78)";g.fill();g.fillStyle="#38bdf8";g.font="700 14px sans-serif";g.textAlign="left";g.textBaseline="middle";g.fillText("ACT "+String(s.idx+1).padStart(2,"0")+" · "+s.title,40,69);',
    'if(s.callout){g.fillStyle="#fbbf24";g.font="800 16px sans-serif";g.fillText(s.callout,28,108);}',
    'g.font="800 26px sans-serif";const ls=wrap(s.dialogue,W*0.74);const lh=36,bh=ls.length*lh+24,bw=Math.min(W*0.80,Math.max(360,Math.max(...ls.map(l=>g.measureText(l).width))+80)),bx=(W-bw)/2,by=H-48-bh;',
    'g.fillStyle="rgba(5,10,22,0.88)";rr(bx,by,bw,bh,14);g.fill();g.strokeStyle=cols[s.idx%cols.length];g.lineWidth=1.5;g.stroke();',
    'g.fillStyle=cols[s.idx%cols.length];rr(bx+16,by-14,Math.max(76,g.measureText(s.speaker).width*0.6+26),26,13);g.fill();g.fillStyle="#050814";g.font="800 14px sans-serif";g.textAlign="center";g.fillText(s.speaker,bx+16+Math.max(76,g.measureText(s.speaker).width*0.6+26)/2,by-1);',
    'g.font="800 26px sans-serif";g.fillStyle="#fff";g.textAlign="center";ls.forEach((l,i)=>g.fillText(l,W/2,by+24+i*lh+8));',
    'const pills=pillsEl.querySelectorAll(".pill");timed.forEach((x,i)=>pills[i]&&pills[i].classList.toggle("on",x.idx===s.idx));',
    'document.getElementById("fill").style.width=(Math.min(100,t/total*100))+"%";const f=v=>String(Math.floor(v/60)).padStart(2,"0")+":"+String(Math.floor(v%60)).padStart(2,"0");document.getElementById("clock").textContent=f(t)+" / "+f(total);}',
    'let playing=false,cur=0,anchor=0,anchorT=0,raf=0,muted=false,lastIdx=-1,ac=null;',
    'function tone(freq,dur){if(muted)return;try{if(!ac)ac=new(window.AudioContext||window.webkitAudioContext)();const o=ac.createOscillator(),gn=ac.createGain();o.type="triangle";o.frequency.value=freq;gn.gain.setValueAtTime(0.08,ac.currentTime);gn.gain.exponentialRampToValueAtTime(0.001,ac.currentTime+dur);o.connect(gn);gn.connect(ac.destination);o.start();o.stop(ac.currentTime+dur);}catch{}}',
    'function speak(s){if(muted||!("speechSynthesis"in window))return;try{window.speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(s.dialogue);u.lang="zh-CN";u.rate=1.06;window.speechSynthesis.speak(u);}catch{}}',
    'function step(now){if(!playing)return;cur=anchorT+(now-anchor)/1000;if(cur>=total){cur=total;render(cur);pause();return;}const s=timed.find(x=>cur>=x.start&&cur<x.end);if(s&&s.idx!==lastIdx){lastIdx=s.idx;tone(s.mood==="alert"?220:330,0.22);speak(s);}render(cur);raf=requestAnimationFrame(step);}',
    'function play(){playing=true;lastIdx=-1;anchor=performance.now();anchorT=cur;document.getElementById("btnPlay").textContent="❚❚ 暂停";raf=requestAnimationFrame(step);}',
    'function pause(){playing=false;if(raf)cancelAnimationFrame(raf);try{window.speechSynthesis&&window.speechSynthesis.cancel();}catch{}document.getElementById("btnPlay").textContent="▶ 播放";}',
    'function seek(t,ap){cur=Math.max(0,Math.min(total,t));render(cur);if(ap){lastIdx=-1;play();}}',
    'document.getElementById("btnPlay").onclick=()=>playing?pause():play();',
    'document.getElementById("btnReplay").onclick=()=>seek(0,true);',
    'document.getElementById("btnMute").onclick=()=>{muted=!muted;document.getElementById("btnMute").textContent=muted?"🔇":"🔊";};',
    'document.getElementById("track").onclick=e=>{const r=e.currentTarget.getBoundingClientRect();seek((e.clientX-r.left)/r.width*total,playing);};',
    'document.getElementById("btnSrt").onclick=()=>{const b=new Blob([DATA.srt],{type:"text/plain;charset=utf-8"});const a=document.createElement("a");a.href=URL.createObjectURL(b);a.download="short-drama.srt";a.click();};',
    'render(0.3);})();</script></body></html>'
  ];
  return lines.join('\n');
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
  const html = buildHarmonyDramaHtml(title, characters, safeScenes, srt);
  await workspace.writeBinaryFile(srtPath, encodeUtf8(srt), true);
  await workspace.writeBinaryFile(htmlPath, encodeUtf8(html), true);
  return {
    ok: true,
    outputs: [htmlPath, srtPath],
    sceneCount: safeScenes.length,
    summary: '已生成 ' + safeScenes.length + ' 幕短剧互动母带 ' + htmlPath + '（含角色舞台/字幕动画/WebAudio 配乐）与字幕 ' + srtPath
  };
}

export function reviewDramaScenes(scenes: DramaSceneSpec[], characters: DramaCharacterSpec[], mode: string): DeliverableReviewResult {
  const issues: string[] = [];
  if (scenes.length < 2) {
    issues.push('分幕数量过少（当前 ' + scenes.length + ' 幕），建议至少 3–5 幕形成钩子-冲突-反转弧线。');
  }
  const knownNames: string[] = characters.map((c: DramaCharacterSpec): string => c.name.trim());
  const coldOpenRe = /^(?:大家好|欢迎来到|今天我们|本视频将|什么是)/;
  let narratorCount = 0;
  const settings: string[] = [];
  const emotions: string[] = [];
  for (let i = 0; i < scenes.length; i += 1) {
    const s = scenes[i];
    if (s.setting && settings.indexOf(s.setting) < 0) settings.push(s.setting);
    if (s.emotion && emotions.indexOf(s.emotion) < 0) emotions.push(s.emotion);
    if (s.speaker === '旁白' || s.speaker === 'narrator') narratorCount += 1;
    if (mode === 'script') {
      if (!s.dialogue || s.dialogue.trim().length < 4) {
        issues.push('第 ' + (i + 1) + ' 幕台词过短。');
      }
      if (s.dialogue && s.dialogue.trim().length > 42) {
        issues.push('第 ' + (i + 1) + ' 幕台词超过 42 字，短剧建议控制在 8–26 字以保持快节奏。');
      }
      if (i === 0 && coldOpenRe.test(s.dialogue.trim())) {
        issues.push('第 1 幕开场像宣讲开场白，建议改为冲突危机或异常事件直接切入。');
      }
    } else {
      if (knownNames.length > 0 && s.speaker !== '旁白' && knownNames.indexOf(s.speaker.trim()) < 0) {
        issues.push('第 ' + (i + 1) + ' 幕角色「' + s.speaker + '」不在角色档案中，可能存在形象不一致风险。');
      }
    }
  }
  if (mode === 'script' && scenes.length >= 4 && narratorCount / scenes.length > 0.3) {
    issues.push('旁白占比过高（' + narratorCount + '/' + scenes.length + '），建议改写为角色对手戏推动冲突。');
  }
  if (mode === 'script' && scenes.length >= 3 && emotions.length === 1) {
    issues.push('多幕情绪过于单一（' + emotions[0] + '），建议拉开冲突到反转的情绪落差。');
  }
  if (mode !== 'script' && scenes.length >= 3 && settings.length === 1) {
    issues.push('全部场景停留在同一环境（' + settings[0] + '），建议跨幕切换空间提升画面新鲜感。');
  }
  const score = Math.max(40, 100 - issues.length * 12);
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
