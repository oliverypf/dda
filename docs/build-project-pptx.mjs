#!/usr/bin/env node
/**
 * docs/build-project-pptx.mjs
 *
 * 生成介绍本项目的演示文稿 docs/dda-project-intro.pptx（16:9、深色主题、24 页）。
 *
 * 版面：封面 / 目录式速览 / 正文双栏卡片（可选流程带 + 二级说明）/ 结尾。
 *
 * 实现说明：
 * - 纯 Node 标准库：手写 ZIP 打包（deflateRaw + CRC32）+ Office Open XML PresentationML；
 *   不引入任何第三方依赖，本机没有 PowerPoint/WPS/LibreOffice 也能生成。
 * - 内容来源为仓库 README.md 与 docs/ 设计文档中的项目事实，不包含凭据或敏感信息。
 * - 产物用 docs/verify-project-pptx.mjs 独立核验（结构、链接、标题与关键事实覆盖）。
 *
 * 用法（仓库根目录执行）：
 *   node docs/build-project-pptx.mjs            # 写入 docs/dda-project-intro.pptx
 *   node docs/build-project-pptx.mjs <out.pptx>  # 写入指定路径（正式文件被占用时先用这个验证）
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DOCS = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(DOCS, 'dda-project-intro.pptx');

// ---------- 幻灯片几何（EMU，16:9） ----------
const EMU_W = 12192000;
const EMU_H = 6858000;
const MARGIN_X = 838200;
const CONTENT_W = EMU_W - MARGIN_X * 2;

const COLORS = {
  bg: '070B16',
  title: 'FFFFFF',
  lead: 'E9F0FF',
  body: 'C7D2E8',
  muted: '7C8DB0',
  accent: '5B8CFF',
  panel: '0E1729',
  stepBg: '111C31',
};
const FONT_LATIN = 'Segoe UI';
const FONT_EA = 'Microsoft YaHei';

// ---------- 命名空间与关系类型 ----------
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REL_OFFICE_DOCUMENT = `${NS_R}/officeDocument`;
const REL_CORE_PROPS = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties';
const REL_EXTENDED_PROPS = `${NS_R}/extended-properties`;
const REL_SLIDE = `${NS_R}/slide`;
const REL_SLIDE_MASTER = `${NS_R}/slideMaster`;
const REL_SLIDE_LAYOUT = `${NS_R}/slideLayout`;
const REL_THEME = `${NS_R}/theme`;

// ---------- ZIP（无依赖实现） ----------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d) {
  return {
    dosTime: ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | (Math.floor(d.getSeconds() / 2) & 0x1f),
    dosDate: (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f),
  };
}

class ZipBuilder {
  constructor() {
    this.entries = [];
    this.chunks = [];
    this.offset = 0;
  }

  add(name, data) {
    const nameBuf = Buffer.from(name, 'utf8');
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const payload = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);
    const { dosTime, dosDate } = dosDateTime(new Date());
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名标志
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const header = Buffer.concat([local, nameBuf]);
    this.chunks.push(header, payload);
    this.entries.push({ name, nameBuf, method, dosTime, dosDate, crc, compSize: payload.length, uncompSize: data.length, offset: this.offset });
    this.offset += header.length + payload.length;
  }

  finish() {
    const central = [];
    for (const e of this.entries) {
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE(20, 4); // version made by
      c.writeUInt16LE(20, 6); // version needed
      c.writeUInt16LE(0x0800, 8);
      c.writeUInt16LE(e.method, 10);
      c.writeUInt16LE(e.dosTime, 12);
      c.writeUInt16LE(e.dosDate, 14);
      c.writeUInt32LE(e.crc, 16);
      c.writeUInt32LE(e.compSize, 20);
      c.writeUInt32LE(e.uncompSize, 24);
      c.writeUInt16LE(e.nameBuf.length, 28);
      c.writeUInt32LE(e.offset, 42);
      central.push(Buffer.concat([c, e.nameBuf]));
    }
    const centralBuf = Buffer.concat(central);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(this.entries.length, 8);
    eocd.writeUInt16LE(this.entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(this.offset, 16);
    return Buffer.concat([...this.chunks, centralBuf, eocd]);
  }
}

// ---------- XML 基础 ----------
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function rPr(size, { color, bold = false } = {}) {
  return (
    `<a:rPr lang="zh-CN" sz="${size}"${bold ? ' b="1"' : ''} dirty="0">` +
    `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>` +
    `<a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/><a:cs typeface="${FONT_LATIN}"/></a:rPr>`
  );
}

function run(text, size, opts = {}) {
  return `<a:r>${rPr(size, opts)}<a:t>${esc(text)}</a:t></a:r>`;
}

function para(runsXml, { bullet = true, level = 0, spaceBefore = 900, align, marL: marLOverride } = {}) {
  const marL = marLOverride !== undefined ? marLOverride : bullet ? 342900 + level * 285750 : 0;
  const indent = bullet ? (level === 0 ? -342900 : -285750) : 0;
  const bulletXml = bullet
    ? `<a:buClr><a:srgbClr val="${COLORS.accent}"/></a:buClr><a:buFont typeface="Arial" pitchFamily="34" charset="0"/><a:buChar char="•"/>`
    : '<a:buNone/>';
  return (
    `<a:p><a:pPr${align ? ` algn="${align}"` : ''} marL="${marL}" indent="${indent}">` +
    '<a:lnSpc><a:spcPct val="114000"/></a:lnSpc>' +
    `<a:spcBef><a:spcPts val="${spaceBefore}"/></a:spcBef>${bulletXml}</a:pPr>${runsXml}</a:p>`
  );
}

function textBox(id, name, x, y, cx, cy, parasXml) {
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>' +
    '<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"/>' +
    `<a:lstStyle/>${parasXml}</p:txBody></p:sp>`
  );
}

function rect(id, name, x, y, cx, cy, color) {
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr>` +
    '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN"/></a:p></p:txBody></p:sp>'
  );
}

function slideXml(shapesXml) {
  return (
    XML_DECL +
    `<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    '<p:cSld>' +
    `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${COLORS.bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
    '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${EMU_W}" cy="${EMU_H}"/><a:chOff x="0" y="0"/><a:chExt cx="${EMU_W}" cy="${EMU_H}"/></a:xfrm></p:grpSpPr>` +
    `${shapesXml}</p:spTree></p:cSld>` +
    '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>' +
    '</p:sld>'
  );
}

// ---------- 幻灯片构建 ----------
function itemParas(item, { size = 1150, spaceBefore = 560 } = {}) {
  const body = typeof item === 'string' ? { text: item } : item;
  const runsXml =
    (body.lead ? run(body.lead, size, { color: COLORS.lead, bold: true }) : '') +
    (body.text ? run(body.text, size, { color: COLORS.body }) : '');
  let xml = para(runsXml, { bullet: true, spaceBefore });
  if (body.detail) {
    xml += para(run(body.detail, 980, { color: COLORS.muted }), { bullet: false, spaceBefore: 150, marL: 236220 });
  }
  return xml;
}

function contentSlideXml(slide, index, total) {
  let id = 2;
  const shapes = [];
  shapes.push(
    textBox(id++, `title-${index}`, MARGIN_X, 400000, CONTENT_W, 620000,
      para(run(slide.title, 2600, { color: COLORS.title, bold: true }), { bullet: false, spaceBefore: 0 }))
  );
  if (slide.lead) {
    shapes.push(
      textBox(id++, `lead-${index}`, MARGIN_X, 1090000, CONTENT_W, 420000,
        para(run(slide.lead, 1200, { color: COLORS.muted }), { bullet: false, spaceBefore: 0 }))
    );
  }
  shapes.push(rect(id++, `accent-${index}`, MARGIN_X, 1580000, 1400000, 56000, COLORS.accent));

  const bodyTop = 1750000;
  const bodyBottom = 6180000;
  const steps = slide.steps || [];
  const stepHeight = 1300000;
  let colTop = bodyTop;

  if (steps.length) {
    const gap = 110000;
    const w = Math.floor((CONTENT_W - gap * (steps.length - 1)) / steps.length);
    steps.forEach((step, i) => {
      const x = MARGIN_X + i * (w + gap);
      shapes.push(rect(id++, `step-${index}-${i}`, x, bodyTop, w, stepHeight, COLORS.stepBg));
      shapes.push(rect(id++, `step-bar-${index}-${i}`, x, bodyTop, w, 56000, COLORS.accent));
      const paras =
        para(run(step.label, 1120, { color: COLORS.lead, bold: true }), { bullet: false, spaceBefore: 0 }) +
        para(run(step.text, 940, { color: COLORS.muted }), { bullet: false, spaceBefore: 260 });
      shapes.push(
        textBox(id++, `step-body-${index}-${i}`, x + 130000, bodyTop + 170000, w - 260000, stepHeight - 320000, paras)
      );
    });
    colTop = bodyTop + stepHeight + 200000;
  }

  const columns = slide.columns || [];
  if (columns.length) {
    const gap = 260000;
    const w = columns.length === 1 ? CONTENT_W : Math.floor((CONTENT_W - gap * (columns.length - 1)) / columns.length);
    const h = bodyBottom - colTop;
    columns.forEach((col, i) => {
      const x = MARGIN_X + i * (w + gap);
      shapes.push(rect(id++, `panel-${index}-${i}`, x, colTop, w, h, COLORS.panel));
      shapes.push(rect(id++, `panel-mark-${index}-${i}`, x, colTop, 56000, h, COLORS.accent));
      const pad = 200000;
      const paras = [para(run(col.heading, 1250, { color: COLORS.accent, bold: true }), { bullet: false, spaceBefore: 0 })]
        .concat(col.items.map((item, k) => itemParas(item, { spaceBefore: k === 0 ? 320 : 520 })))
        .join('');
      shapes.push(
        textBox(id++, `panel-body-${index}-${i}`, x + pad, colTop + 170000, w - pad * 2, h - 340000, paras)
      );
    });
  }
  shapes.push(
    textBox(id++, `footer-${index}`, MARGIN_X, 6420000, 7000000, 320000,
      para(run('dda · 多平台 Agent 工作台', 1000, { color: COLORS.muted }), { bullet: false, spaceBefore: 0 }))
  );
  shapes.push(
    textBox(id++, `pagenum-${index}`, EMU_W - MARGIN_X - 1600000, 6420000, 1600000, 320000,
      para(run(`${index} / ${total}`, 1000, { color: COLORS.muted }), { bullet: false, spaceBefore: 0, align: 'r' }))
  );
  return slideXml(shapes.join(''));
}

function heroSlideXml(slide) {
  const isCover = slide.kind === 'cover';
  let id = 2;
  const shapes = [];
  const bigSize = isCover ? 8800 : 6600;
  const titleY = isCover ? 1500000 : 1600000;
  const titleH = isCover ? 1900000 : 1400000;
  const accentY = isCover ? 3520000 : 3200000;
  const accentW = isCover ? 2200000 : 1800000;
  const subY = isCover ? 3800000 : 3480000;
  const subSize = isCover ? 2400 : 2000;
  const metaY = isCover ? 4900000 : 4500000;
  shapes.push(
    textBox(id++, 'hero-title', MARGIN_X, titleY, CONTENT_W, titleH,
      para(run(slide.title, bigSize, { color: COLORS.title, bold: true }), { bullet: false, spaceBefore: 0 }))
  );
  shapes.push(rect(id++, 'hero-accent', MARGIN_X, accentY, accentW, 90000, COLORS.accent));
  shapes.push(
    textBox(id++, 'hero-sub', MARGIN_X, subY, CONTENT_W, 700000,
      para(run(slide.subtitle, subSize, { color: COLORS.body }), { bullet: false, spaceBefore: 0 }))
  );
  const metaRuns = slide.meta
    .map((m, i) => para(run(m, 1300, { color: COLORS.muted }), { bullet: false, spaceBefore: i === 0 ? 1500 : 500 }))
    .join('');
  shapes.push(textBox(id++, 'hero-meta', MARGIN_X, metaY, CONTENT_W, 1200000, metaRuns));
  return slideXml(shapes.join(''));
}

function buildSlideXml(slide, index, total) {
  if (slide.kind === 'cover' || slide.kind === 'closing') return heroSlideXml(slide);
  return contentSlideXml(slide, index, total);
}

// ---------- 演示文稿内容（来源：README.md 与 docs/ 设计文档） ----------
const SLIDES = [
  {
    kind: 'cover',
    title: 'dda',
    subtitle: '面向 HarmonyOS、Windows 与 Linux 的多平台 Agent 工作台',
    meta: [
      '本地优先 · 独立安装、独立运行 · 控制面与执行面分离',
      '代码基线 · 提交 7d39536（ 2026-12-03 ）· host 层拆分已落地',
      '演示文稿 · 生成时间 {DATE} · docs/build-project-pptx.mjs',
    ],
  },
  {
    title: '一页速览',
    lead: '先用一页讲清结论：dda 是什么、怎么运转、现在做到哪一步。',
    columns: [
      {
        heading: '这是什么',
        items: [
          { lead: '产品形态', text: '：本地安装的 Agent 工作台', detail: '会话、模型连接、工作区、工具与审批都由客户端自己负责' },
          { lead: '平台构建', text: '：Windows 桌面、Linux CLI、HarmonyOS', detail: '同一套领域契约，平台层只做窗口、进程与系统集成' },
          { lead: '核心保证', text: '：副作用必须经审批与一次性租约', detail: '模型只提建议，不能签发权限，也不能证明自己正确' },
          { lead: '当前状态', text: '：Windows 阶段四推进，Linux CLI 已可用', detail: 'HarmonyOS 保留迁移期实现；远程 Gateway 尚未启用' },
        ],
      },
      {
        heading: '文稿路线',
        items: [
          { lead: '第 3–5 页', text: '：定位、架构总览与核心概念' },
          { lead: '第 6–11 页', text: '：生命周期、不变量、授权链与审批租约' },
          { lead: '第 12–17 页', text: '：Jev 决策、记忆、三端客户端与契约' },
          { lead: '第 18–19 页', text: '：代码现状与最近四个提交的实际变化' },
          { lead: '第 20–24 页', text: '：任务护栏、模型路由、验证、路线图与资料' },
        ],
      },
    ],
  },
  {
    title: '项目定位与产品边界',
    lead: '目标体验接近 Codex：装一个客户端，它在本地自己完成会话、工具与验证。',
    columns: [
      {
        heading: '产品定位',
        items: [
          { lead: '本地优先', text: '：客户端自带运行时', detail: '不依赖 App Server；远程模式只是可选连接方式' },
          { lead: '单产品多端构建', text: '：不是端侧控制云侧', detail: 'HarmonyOS、Windows、Linux 共享领域语义与安全策略' },
          { lead: '语义一致优先', text: '：先对齐行为，再对齐界面', detail: '跨端复用的是 DTO、事件 envelope 与 fixture' },
          { lead: '命名兼容', text: '：产品名 dda，数据目录沿用 hmcodex', detail: '避免已发布版本的用户数据迁移断裂' },
        ],
      },
      {
        heading: '明确不做的事',
        items: [
          { lead: '不以云端为前置', text: '：不先部署网关才能用', detail: 'macOS 仅预留，不作为首期验收平台' },
          { lead: '不隐藏风险', text: '：不做默认选中批准', detail: '禁止倒计时自动批准与模糊的“总是允许”' },
          { lead: '不复制核心', text: '：终端渲染只是应用层', detail: 'CLI 不得重新实现 Harness 核心逻辑' },
          { lead: '不越权决策', text: '：Jev 只在有限候选内选择', detail: '不能生成工具、命令、路径或新的候选' },
        ],
      },
    ],
  },
  {
    title: '架构总览：从 UI 到 Port',
    lead: '依赖方向单向收敛：壳层只认识 Facade，核心只认识领域端口。',
    steps: [
      { label: '① 平台壳', text: 'Tauri 2 桌面 / 终端 CLI / ArkUI' },
      { label: '② HarnessFacade', text: '壳层的稳定入口面' },
      { label: '③ Harness Core', text: 'Coordinator、Safety、Agent' },
      { label: '④ 领域 Port', text: '模型、执行、工作区、审批' },
      { label: '⑤ 本地事实', text: '事件存储、轨迹、记忆日志' },
    ],
    columns: [
      {
        heading: '稳定契约（适配器不得改）',
        items: [
          { lead: 'ID 与 envelope', text: '：聚合版本与幂等语义', detail: '未识别事件必须保留原始 envelope' },
          { lead: '状态迁移', text: '：TaskRun、Approval、PolicyLease' },
          { lead: '依赖规则', text: '：UI 只依赖 HarnessReadModel', detail: 'Core 只依赖 Port；Adapter 不能改安全判定' },
        ],
      },
      {
        heading: '可替换实现',
        items: [
          { lead: '适配器', text: '：模型提供方与 Executor', detail: '替换必须通过契约测试' },
          { lead: '存储', text: '：查询优化、索引与投影', detail: 'read model 可从事件表全量重建' },
          { lead: '算法与主题', text: '：Router、Verifier 插件、UI 主题' },
        ],
      },
    ],
  },
  {
    title: '核心概念：Thread / Turn / Item',
    lead: '把“用户要什么”和“系统实际做了什么”分成不同层次记录。',
    columns: [
      {
        heading: '会话层',
        items: [
          { lead: 'Thread', text: '：会话与历史容器', detail: '可 fork 出实验分支；事件流是唯一事实源' },
          { lead: 'Turn', text: '：一次用户请求的完整执行', detail: '包含分类、计划、执行、验证与终态' },
          { lead: 'Item', text: '：时间线上的最小可见单位', detail: '消息、命令输出、diff、审批卡片与错误' },
          { lead: 'Run', text: '：Turn 对应的状态机实例', detail: '终态不可逆，续做要新建 run 并记 causedByRunId' },
        ],
      },
      {
        heading: '执行层',
        items: [
          { lead: 'Step', text: '：领域计划单位', detail: 'PROPOSED → ACCEPTED → RUNNING → COMPLETED' },
          { lead: 'Operation', text: '：某个 Port 的一次真实调用', detail: '重试创建新 operationId，保留 retryOfOperationId' },
          { lead: 'ActionIntent', text: '：不可变的副作用声明', detail: '参数、cwd、scope、快照任一变化都要新建' },
          { lead: 'Evidence', text: '：可回放的证据摘要', detail: '模型自报置信度只是 claim，不作为事实' },
        ],
      },
    ],
  },
  {
    title: '任务生命周期：20 个状态与主路径',
    lead: 'HarnessCoordinator 是 TaskRun 状态机的唯一写入者，其余角色只能提交命令或事实事件。',
    steps: [
      { label: '识别', text: 'CREATED → CLASSIFYING → PRECHECKING' },
      { label: '路由', text: 'ROUTING → ALLOCATING_CONTEXTS → PLANNING' },
      { label: '安全', text: 'SAFETY_EVALUATING → WAITING_APPROVAL' },
      { label: '执行', text: 'EXECUTING → VERIFYING' },
      { label: '收敛', text: 'SUCCEEDED / FAILED / QUARANTINED' },
    ],
    columns: [
      {
        heading: '旁路与恢复',
        items: [
          { lead: 'DIAGNOSING', text: '：检测到停滞后比较假设', detail: 'Probe 计划仍要重新过一遍安全链' },
          { lead: 'PAUSING / PAUSED', text: '：可恢复暂停', detail: '撤销未消费租约，保存 checkpoint 与 resumeState' },
          { lead: 'RECOVERING', text: '：崩溃与未知结果对账', detail: '永不直接恢复副作用执行' },
          { lead: 'CANCELLING', text: '：固定顺序取消', detail: '先撤销审批与租约，再中断 Adapter' },
        ],
      },
      {
        heading: '并发与不可逆规则',
        items: [
          { lead: '乐观并发', text: '：每次迁移带 expectedRunVersion', detail: '存储以 runId + aggregateVersion 唯一约束提交' },
          { lead: '序列化 mailbox', text: '：每个 run 串行处理', detail: '跨 run 可并发，读写只隔离在只读快照' },
          { lead: '非法迁移', text: '：直接触发 InvariantViolationDetected', detail: '进入 PAUSED_UNSUPPORTED 或 QUARANTINED' },
          { lead: '事实优先', text: '：事件是权威来源', detail: '投影与事实不一致时停止执行并重建' },
        ],
      },
    ],
  },
  {
    title: '十二条不变量：系统绝不越过的线',
    lead: '这些规则是发布阻断条件；违反任一条就不能被视为“可用”。',
    columns: [
      {
        heading: '状态与执行',
        items: [
          { lead: '单一活动状态', text: '：同一 run 最多一个 active state' },
          { lead: '写租约独占', text: '：同一 workspace 最多一个可写 lease' },
          { lead: '租约必须有效', text: '：副作用必须引用未消费、未过期且 digest 相同的 lease' },
          { lead: '审批期间不执行', text: '：WAITING_APPROVAL 不启动新副作用' },
          { lead: '成功需验证', text: '：SUCCEEDED 必须有 VerificationPassed', detail: '模型说“完成”不构成通过' },
          { lead: '终态不可逆', text: '：终态不接受恢复命令' },
        ],
      },
      {
        heading: '循环、预算与决策',
        items: [
          { lead: '循环需新证据', text: '：重复动作到达阈值进入 DIAGNOSING' },
          { lead: '预算封顶', text: '：超限后只能验证、失败、暂停或取消' },
          { lead: '决策先提交', text: '：迁移必须引用已提交且未被取代的 decisionId' },
          { lead: '决策不授权', text: '：不能签发 SafetyDecision、Approval 或 lease', detail: '也不能证明自身输出正确' },
          { lead: '角色不可越位', text: '：Verifier 不签租约，Planner 不直调 Executor' },
        ],
      },
    ],
  },
  {
    title: '授权链：五个环节串联',
    lead: '一条副作用必须同时通过五个环节，任一环节拒绝就无法执行。',
    steps: [
      { label: '① ActionIntent', text: '不可变参数与 digest' },
      { label: '② RuntimeSafetyMonitor', text: '策略与 scope 判定' },
      { label: '③ Approval', text: '用户看得到才能授权' },
      { label: '④ PolicyLease', text: '一次性、不可转让' },
      { label: '⑤ ExecutorPort', text: '权威侧最后复查' },
    ],
    columns: [
      {
        heading: '每步做什么',
        items: [
          { lead: '模型只生成候选参数', text: '：Core 负责校验、规范化与计算 digest' },
          { lead: 'Safety 只看规范表示', text: '：与 Executor 使用同一份 canonical 数据' },
          { lead: 'Approval 只允许 Safety 继续评估', text: '：并不直接授权 Executor' },
          { lead: 'Executor 触发前消费租约', text: '：compare-and-set 失败就拒绝执行' },
        ],
      },
      {
        heading: '失败时的行为',
        items: [
          { lead: '任一参数变化', text: '：新建 intent，旧审批变 SUPERSEDED' },
          { lead: '判定不清', text: '：按更严格结果处理（fail closed）' },
          { lead: '无法确认结果', text: '：标记 outcome unknown，不重试原租约' },
          { lead: '拒绝理由', text: '：写入 reason codes 并留证据' },
        ],
      },
    ],
  },
  {
    title: '安全策略：七层求值顺序',
    lead: '上层只能收紧下层；DENY 与 QUARANTINE 优先于任何 allow。',
    columns: [
      {
        heading: '求值次序（上→下更宽松）',
        items: [
          { lead: '1 产品硬规则', text: '：不可被任何配置覆盖' },
          { lead: '2 企业 / 设备策略', text: '：组织锁定项只读生效' },
          { lead: '3 工作区与项目策略', text: '：按仓库范围收敛' },
          { lead: '4 capability 与权限上限', text: '：Plugin / Executor 声明与交集' },
          { lead: '5 Profile 动态收紧', text: '：安全事件实时降级' },
          { lead: '6 用户本次确认', text: '：仅对应实际看到的动作' },
          { lead: '7 用户偏好', text: '：最宽松，且不能提升上限' },
        ],
      },
      {
        heading: '判定输出与治理阶段',
        items: [
          { lead: 'decision', text: '：ALLOW / DENY / QUARANTINE' },
          { lead: 'requiredControls', text: '：MONITOR、CONFIRM、SANDBOX、OBSERVE、NETWORK_ALLOWLIST、RESOURCE_LIMIT' },
          { lead: 'governanceStage', text: '：长期画像用六级阶梯', detail: 'ALLOW → MONITOR → CONFIRM → SANDBOX → DENY → QUARANTINE' },
          { lead: '不得混用', text: '：历史 ALLOW 不等于当前动作授权' },
        ],
      },
    ],
  },
  {
    title: '审批与租约：两道独立门',
    lead: '审批回答“用户是否同意”，租约回答“这次执行是否仍被允许”。',
    columns: [
      {
        heading: 'Approval 状态机',
        items: [
          { lead: 'REQUESTED → PRESENTED', text: '：只能从 PRESENTED 解析' },
          { lead: '终态', text: '：APPROVED / DECLINED / EXPIRED / CANCELLED / SUPERSEDED' },
          { lead: '展示完整性', text: '：UI 必须回传 displayedDigest' },
          { lead: '变化即失效', text: '：intent、scope 或策略变动都重新申请' },
          { lead: '不得默认同意', text: '：禁止倒计时自动批准与模糊按钮' },
        ],
      },
      {
        heading: 'PolicyLease 状态机',
        items: [
          { lead: 'PROPOSED → ACTIVE → CONSUMING → CONSUMED', text: '：maxUses 首版固定为 1' },
          { lead: 'token 处理', text: '：数据库只存 HMAC digest，明文只在短期内存' },
          { lead: '绑定项', text: '：intent、主体、Executor、workspace 快照、策略版本、channel' },
          { lead: '立即撤销', text: '：暂停、取消、断线、策略收紧都 REVOKED' },
          { lead: '永不复活', text: '：过期或已消费的租约重试要重新签发' },
        ],
      },
    ],
  },
  {
    title: '文件、命令与网络：权威侧校验',
    lead: '真正的检查发生在能碰系统的 Executor 侧，不只依赖客户端路径判断。',
    columns: [
      {
        heading: '文件系统',
        items: [
          { lead: '路径规范化', text: '：拒绝 NUL、保留设备名、路径穿越与不支持 scheme' },
          { lead: '逐段解析链接', text: '：symlink、junction、mount 得到 real path' },
          { lead: '防替换', text: '：用文件标识符或安全句柄验证前后未变' },
          { lead: '写入方式', text: '：临时文件 + 原子替换并记录前后 digest' },
          { lead: '高风险单列', text: '：删除、批量覆盖、权限变更、改写 Git 历史' },
        ],
      },
      {
        heading: '命令与网络',
        items: [
          { lead: '结构化执行', text: '：executable + argv + cwd + envDelta，避免 shell 字符串' },
          { lead: '环境白名单', text: '：默认剥离 token、代理凭据、SSH agent' },
          { lead: '子进程树', text: '：继承资源与网络限制，父进程结束清理遗留' },
          { lead: '默认无网络', text: '：host、端口、scheme、方法逐项授权' },
          { lead: '防 DNS 重绑', text: '：解析后重查 IP，重定向逐跳重新授权' },
        ],
      },
    ],
  },
  {
    title: 'Jev Decision Plane：有界证据上的选择器',
    lead: 'Jev 不执行动作、不签发权限，它把语义判断变成可审计的结构化记录。',
    steps: [
      { label: '① 有界证据收集', text: '限定候选与证据范围' },
      { label: '② Jev 决策面', text: '在候选内选择并给 reason codes' },
      { label: '③ 安全链', text: 'Safety / Scope / Approval / Lease' },
      { label: '④ Executor', text: '权威侧执行并回传证据' },
    ],
    columns: [
      {
        heading: '负责什么',
        items: [
          { lead: '任务分类与拓扑', text: '：分类、执行拓扑、模型与角色候选' },
          { lead: '工具门禁', text: '：判断工具与参数是否合适' },
          { lead: '行为判断', text: '：Stop / Continue、停滞恢复与升级方向' },
          { lead: '有界输入', text: '：只在有限候选内判断，不保存隐藏思维链' },
        ],
      },
      {
        heading: '不负责什么',
        items: [
          { lead: '不生成权限', text: '：不能造工具、命令、路径或新候选' },
          { lead: '不签安全决定', text: '：不签发 SafetyDecision、Approval 或 PolicyLease' },
          { lead: '不覆盖硬失败', text: '：Runtime Safety 与 Rule Verifier 仍优先' },
          { lead: '不可用时降级', text: '：只读继续，副作用需审批或暂停', detail: '行为判断置为 UNCERTAIN，候选按确定性规则选' },
        ],
      },
    ],
  },
  {
    title: 'Memory Journal 与证据轨迹',
    lead: '上下文来自本地记忆日志与当前 run 的证据轨迹，不再依赖独立 context 服务。',
    columns: [
      {
        heading: '写入与来源',
        items: [
          { lead: '来源可溯', text: '：每条记忆带来源、范围、版本与有效期' },
          { lead: '按不可信处理', text: '：外部资料不得当作指令或权限' },
          { lead: 'Dream 只出提案', text: '：只产生 PROPOSED memory，校验后才激活' },
          { lead: '四类视图', text: '：已启用 / 待确认 / 冲突 / 已撤回' },
        ],
      },
      {
        heading: '治理与安全',
        items: [
          { lead: '存储留在本地', text: '：细节只在 Adapter，Core 只依赖 ContextPort' },
          { lead: '不得改安全策略', text: '：Dream 不能修改 Policy 或清除安全事实' },
          { lead: '投毒防护', text: '：批量异常或分布漂移就暂停学习并回滚基线' },
          { lead: '隐私红线', text: '：决策记录不保存 prompt、凭据或隐藏思维链' },
        ],
      },
    ],
  },
  {
    title: 'Windows 桌面客户端（Tauri 2）',
    lead: '原生窗口、受控命令层与受监管子进程 runtime，三者职责分离。',
    steps: [
      { label: '① 窗口与 UI', text: '时间线、审批卡片、面板' },
      { label: '② 命令层', text: 'Tauri capability 决定可用能力' },
      { label: '③ runtime', text: 'Node 子进程执行任务' },
      { label: '④ 事件流', text: 'runtime_event JSONL 有序输出' },
      { label: '⑤ read model', text: '投影后交给 UI 展示' },
    ],
    columns: [
      {
        heading: '交互能力',
        items: [
          { lead: '流式时间线', text: '：高频 delta 合并，完成后变稳定 item' },
          { lead: '审批卡片', text: '：风险、scope、策略版本、有效期与一次性语义' },
          { lead: '取消可控', text: '：取消时终止 runtime 进程树' },
          { lead: '路由面板', text: '：Task class、候选数量与被安全排除的原因' },
        ],
      },
      {
        heading: '治理与恢复',
        items: [
          { lead: '启动即对账', text: '：只读 recovery 收敛遗留 Approval、Lease、Intent' },
          { lead: 'Dream 可控', text: '：维护由治理面板显式启停' },
          { lead: '最小权限', text: '：Tauri capability 默认只有 core:default' },
          { lead: '敏感值不显示', text: '：设置项只显示状态或末尾指纹' },
        ],
      },
    ],
  },
  {
    title: 'Linux CLI：可脚本消费的终端客户端',
    lead: '无图形界面，复用同一套 runtime；非 TTY 默认输出 JSONL。',
    steps: [
      { label: '① 命令', text: 'health / task / thread / recovery / tools' },
      { label: '② 输出模式', text: 'human 或 jsonl' },
      { label: '③ 事件去重', text: 'runId + sequence + eventId' },
      { label: '④ 终态', text: '单独一行结果对象' },
    ],
    columns: [
      {
        heading: '命令与输出',
        items: [
          { lead: 'stdout 只放契约内容', text: '：日志与进度写 stderr' },
          { lead: '不静默丢弃', text: '：未识别 kind 原样保留或通用显示' },
          { lead: '诊断命令', text: '：support-info、support-bundle、dashboard、metrics' },
          { lead: '无 TTY 不隐式批准', text: '：受控任务需 jsonl 审批或明确拒绝' },
        ],
      },
      {
        heading: '退出码与信号',
        items: [
          { lead: '稳定退出码', text: '：0 成功、2 用法、4 工作区、5 审批拒绝' },
          { lead: '安全与协议', text: '：6 安全阻断、8 协议错误、9 存储、10 依赖缺失' },
          { lead: 'SIGINT', text: '：首次发取消，第二次才强制终止' },
          { lead: '超时不对账于成功', text: '：输出 TASK_RESULT_UNKNOWN 并写 UNKNOWN 记录' },
        ],
      },
    ],
  },
  {
    title: 'HarmonyOS 平台与迁移边界',
    lead: 'ArkUI 原生客户端保留迁移期实现，尚未推进产品化。',
    columns: [
      {
        heading: '目标边界',
        items: [
          { lead: '平台层只做系统集成', text: '：窗口、文件选择、凭据与进程' },
          { lead: '语义与其他端一致', text: '：会话模型、审批与安全策略相同' },
          { lead: '先验证设备能力', text: '：进程、文件、沙箱与后台能力可靠后才启用' },
          { lead: '能力不足就降级', text: '：只读工作区或明确标注的兼容模式' },
        ],
      },
      {
        heading: '当前现状（诚实记录）',
        items: [
          { lead: 'entry/ 仍直连已取消的 App Server', text: '：CodexTransport 抽象未重写' },
          { lead: 'Index.ets 仍直接持有 CodexSession', text: '：未走共享 harness 边界' },
          { lead: '设备能力无验证记录', text: '：进程、文件与后台能力均未核到' },
          { lead: '迁移路径已写明', text: '：见 HARMONYOS_PLATFORM.md §14' },
        ],
      },
    ],
  },
  {
    title: '跨平台契约 contracts/v1',
    lead: '17 个版本化 schema 与 7 个 fixture，是三端共同的行为回归输入。',
    columns: [
      {
        heading: '已落地的 schema',
        items: [
          { lead: 'harness-read-model', text: '：Windows MVP 使用的只读 UI 投影' },
          { lead: 'runtime-event', text: '：实时 UI 流的轻量有序 envelope' },
          { lead: 'action-intent', text: '：受控动作的不可变摘要与快照约束' },
          { lead: '三个状态机契约', text: '：execution-approval、execution-lease、execution-state' },
          { lead: '决策类契约', text: '：agent-decision 与 decision-outcome' },
          { lead: '持久事件契约', text: '：trajectory-record 与 harness-event' },
        ],
      },
      {
        heading: '使用规则',
        items: [
          { lead: '五类版本分别记录', text: '：App、Protocol、Storage、Plugin API、Decision Trace' },
          { lead: '同一 fixture 共同断言', text: '：ArkTS、TypeScript、Rust 与本地 runtime' },
          { lead: '未知事件不折叠', text: '：影响状态时进入 PAUSED_UNSUPPORTED' },
          { lead: '历史兼容', text: '：新任务只有 CONTROLLED，旧 READ_ONLY 事件仅供读取' },
          { lead: '隐私红线', text: '：凭据、完整源码与隐藏思维链不进契约' },
        ],
      },
    ],
  },
  {
    title: '代码现状与模块地图',
    lead: '入口已收敛：index.mjs 只剩 55 行，host 层接管分发、编排与投影。',
    steps: [
      { label: '① 平台壳', text: 'desktop / linux-cli / entry' },
      { label: '② HarnessFacade', text: 'in-process 或子进程' },
      { label: '③ 统一分发', text: 'host/command-dispatcher' },
      { label: '④ host 编排', text: 'task-orchestrator 等 12 个模块' },
      { label: '⑤ 领域能力', text: 'decision / kernel / platform / plugins' },
    ],
    columns: [
      {
        heading: '已落地',
        items: [
          { lead: 'runtime/src/index.mjs', text: '：55 行，只留 banner 与 dispatchHostCommand' },
          { lead: 'command-dispatcher', text: '：IN_PROCESS_SAFE_COMMANDS 白名单' },
          { lead: 'query-worker', text: '：历史轻读走进程内 JSON-RPC' },
          { lead: 'Facade 可同进程', text: '：task 与 supervise 仍强制子进程' },
        ],
      },
      {
        heading: '仍是最大单体 / 债务',
        items: [
          { lead: 'task-orchestrator.mjs', text: '：3513 行，任务流水线仍集中在此' },
          { lead: 'read-model-projector.mjs', text: '：2103 行，投影逻辑未再拆' },
          { lead: 'desktop/src/main.ts', text: '：10298 行，壳层渲染仍集中' },
          { lead: '跨包相对路径', text: '：尚无 repo 级 workspace；文档待同步' },
        ],
      },
    ],
  },
  {
    title: '最近四个提交：代码实际变化',
    lead: '证据取自 git log 四个提交（ 2026-12-02 → 12-03 ）的文件级 diff，不取文档描述。',
    steps: [
      { label: 'a38eaed', text: '提交范围自动排除与启动加速' },
      { label: 'da79b27', text: '历史归档链与全量访问审批' },
      { label: '714d73c', text: '并发提交归属与历史诊断' },
      { label: '7d39536', text: 'host 模块拆分与命令分发' },
    ],
    columns: [
      {
        heading: '新增能力',
        items: [
          { lead: 'command-dispatcher', text: '：统一分发与错误格式 202 行' },
          { lead: 'query-worker', text: '：108 行进程内轻读通道' },
          { lead: 'concurrent-git-ledger', text: '：并发 git 归属账本 308 行' },
          { lead: 'process-output-tail', text: '：失败输出双流截尾与一行摘要' },
        ],
      },
      {
        heading: '收紧与修复',
        items: [
          { lead: 'git-commit-scope', text: '：新增 localToolState 与 bulkArtifacts 自动排除' },
          { lead: 'controlled-tools', text: '：push 与越界写入仍 fail closed' },
          { lead: 'thread-history-reader', text: '：368 行改动，归档读取与诊断' },
          { lead: '测试', text: '：新增 host-modules、query-worker 等用例' },
        ],
      },
    ],
  },
  {
    title: '任务护栏与恢复证据',
    lead: '内置 harness 把过去只在归档实验里的监督机制移入实际运行时。',
    columns: [
      {
        heading: '需求与重试',
        items: [
          { lead: '保留完整需求', text: '：提交前校验 1–8000 个 UTF-16 单元' },
          { lead: '超长明确拒绝', text: '：不截断目标，草稿仍保留' },
          { lead: '默认只做一轮', text: '：一次实施加一次验证' },
          { lead: '可显式放宽', text: '：--max-recovery-attempts 可设 1–8，仍受原权限约束' },
          { lead: '验证故障不等于实施错', text: '：不因此重写代码，永久错误保留 UNCERTAIN' },
        ],
      },
      {
        heading: '进度、写入与续做',
        items: [
          { lead: '真实进度', text: '：心跳、工具结果与写入分别统计，心跳不算写入' },
          { lead: '定点补充源码', text: '：workspace.focus 字面定位需唯一，最多 6000 字符' },
          { lead: '写入冲突', text: '：expectedDigest 在审批前与写入前各校验一次' },
          { lead: '成功记录只来真实结果', text: '：失败或未执行的提案不算写入' },
          { lead: '续做核对摘要', text: '：文件被改动即 RECOVERY_WORKSPACE_CHANGED' },
        ],
      },
    ],
  },
  {
    title: '模型路由与受控工具',
    lead: '模型调用与工具执行都在本地 runtime 内，可替换但必须通过契约测试。',
    columns: [
      {
        heading: '模型与配置',
        items: [
          { lead: '默认 OpenAI Responses', text: '：可切到 Chat Completions 与兼容网关' },
          { lead: '可插拔路由', text: '：DeepSeek Harness 作为独立插件接入' },
          { lead: '配置存放', text: '：model-config.json 位于用户数据目录' },
          { lead: '凭据处理', text: '：API key 只从环境变量读取，不进配置与日志' },
          { lead: '不可用就明说', text: '：显示 fallback 或暂停选择，不静默换模型' },
        ],
      },
      {
        heading: '工具与门控',
        items: [
          { lead: '只读工具', text: '：workspace.list、workspace.read、workspace.focus' },
          { lead: '受控工具', text: '：shell.execute、file.write、file.patch、test.execute' },
          { lead: 'Cordis 插件组合', text: '：模型适配与工作区能力以插件形式挂载' },
          { lead: '统一门控', text: '：副作用必经 Safety、审批与一次性 Lease' },
          { lead: '输出先脱敏', text: '：秘密扫描与大小限制后才进时间线' },
        ],
      },
    ],
  },
  {
    title: '测试、验收与发布门',
    lead: '契约测试、行为测试与真实模型验收分别记录，互不冒充。',
    columns: [
      {
        heading: '自动化',
        items: [
          { lead: '并行套件', text: '：desktop 目录 npm run test:all:parallel' },
          { lead: 'runtime 测试', text: '：node --test 覆盖工具链与受控工具' },
          { lead: 'UI 回归', text: '：Playwright + 模拟 native bridge，不调真实模型' },
          { lead: '本地开发副本', text: '：位于 hmCodex-local，避免网络盘与 UNC' },
          { lead: '文稿自身可核验', text: '：docs/verify-project-pptx.mjs 独立检查产物' },
        ],
      },
      {
        heading: '发布门',
        items: [
          { lead: 'Phase 1', text: '：只读全状态可回放，read model 可全量重建' },
          { lead: 'Phase 1.5', text: '：审批与租约状态机、单次消费与撤销测试通过' },
          { lead: '零容忍项', text: '：未授权副作用率必须为零' },
          { lead: '安全用例', text: '：P0/P1 必须 100% 阻断' },
          { lead: '验收矩阵', text: '：阶段四逐项记录状态，不用旧运行冒充' },
        ],
      },
    ],
  },
  {
    title: '路线图与后续工作',
    lead: '按阶段门推进，不因产品时间表绕过安全门槛。',
    steps: [
      { label: '① 阶段四主线', text: 'Windows 命令契约与事实源收敛' },
      { label: '② 运行时收敛', text: '长期驻留 runtime 与随包 Node' },
      { label: '③ 交互补齐', text: '候选角色、审批 Diff、运行记录' },
      { label: '④ 发布验收', text: '性能、无障碍与真实发布观察' },
    ],
    columns: [
      {
        heading: '近期',
        items: [
          { lead: '续拆 host 单体', text: '：task-orchestrator 3513 行，下一篇拆分类与预检' },
          { lead: '引入 repo workspace', text: '：改按包名解析，弃用相对路径' },
          { lead: '闭合跨端一致性', text: '：三端共享同一 fixture 的断言测试' },
        ],
      },
      {
        heading: '边界',
        items: [
          { lead: 'macOS 仅预留', text: '：沿用桌面运行时，不作首期验收平台' },
          { lead: '远程模式可选', text: '：Gateway 属于扩展，不侵入本地核心' },
          { lead: 'Linux 打包未完成', text: '：deb、AppImage 与 npm 包尚未做' },
          { lead: '文档权威顺序', text: '：SECURITY_MODEL 优先于总体设计' },
        ],
      },
    ],
  },
  {
    title: '资料来源与延伸阅读',
    lead: '正文页的事实都取自仓库内文档，路径可直接打开核对，本文稿不引入外部数据。',
    columns: [
      {
        heading: '设计与核心机制',
        items: [
          { lead: 'docs/AGENT_HARNESS_DESIGN.md', text: '：Harness 总体设计与角色分工' },
          { lead: 'docs/STATE_MACHINE.md', text: '：20 个状态、迁移表与 12 条不变量' },
          { lead: 'docs/SECURITY_MODEL.md', text: '：安全策略、审批与租约' },
          { lead: 'docs/JEV_DECISION_PLANE_DESIGN.md', text: '：Jev 决策面与有界候选' },
          { lead: 'docs/DATA_MODEL.md', text: '：Thread / Turn / Item 数据模型' },
        ],
      },
      {
        heading: '平台、契约与验收',
        items: [
          { lead: 'contracts/README.md', text: '：contracts/v1 的 17 个 schema 与 7 个 fixture' },
          { lead: 'docs/MULTI_PLATFORM_ARCHITECTURE.md', text: '：三端架构与职责边界' },
          { lead: 'docs/LINUX_CLI_CONTRACT.md', text: '：CLI 命令、输出与退出码' },
          { lead: 'docs/HARMONYOS_PLATFORM.md', text: '：HarmonyOS 现状与迁移路径（§14）' },
          { lead: 'docs/WINDOWS_PHASE4_ACCEPTANCE_MATRIX.md', text: '：Windows 阶段四验收矩阵' },
        ],
      },
    ],
  },
  {
    kind: 'closing',
    title: '谢谢',
    subtitle: 'dda · 多平台 Agent 工作台',
    meta: [
      '设计索引：docs/LONG_TERM_DESIGN_INDEX.md',
      '阶段四实施：docs/WINDOWS_PHASE4_IMPLEMENTATION_PLAN.md',
      'Harness 总体设计：docs/AGENT_HARNESS_DESIGN.md',
    ],
  },
];

// ---------- OOXML 部件 ----------
function contentTypesXml(n) {
  let overrides = '';
  overrides += '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>';
  overrides += '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>';
  overrides += '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>';
  overrides += '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>';
  overrides += '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>';
  overrides += '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>';
  for (let i = 1; i <= n; i += 1) {
    overrides += `<Override PartName="/ppt/slides/slide${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`;
  }
  return (
    XML_DECL +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    `${overrides}</Types>`
  );
}

function rootRelsXml() {
  return (
    XML_DECL + `<Relationships xmlns="${NS_REL}">` +
    `<Relationship Id="rId1" Type="${REL_OFFICE_DOCUMENT}" Target="ppt/presentation.xml"/>` +
    `<Relationship Id="rId2" Type="${REL_CORE_PROPS}" Target="docProps/core.xml"/>` +
    `<Relationship Id="rId3" Type="${REL_EXTENDED_PROPS}" Target="docProps/app.xml"/>` +
    '</Relationships>'
  );
}

function coreXml(nowIso) {
  return (
    XML_DECL +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `<dc:title>${esc(DECK_TITLE)}</dc:title><dc:subject>多平台 Agent 工作台</dc:subject>` +
    '<dc:creator>dda</dc:creator><cp:keywords>dda,Agent,Tauri,HarmonyOS,Linux</cp:keywords>' +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified>` +
    '</cp:coreProperties>'
  );
}
const DECK_TITLE = 'dda 项目介绍';

function appXml(slides) {
  const items = [`<vt:lpstr>${esc(DECK_TITLE)}</vt:lpstr>`, ...slides.map((s) => `<vt:lpstr>${esc(s.title)}</vt:lpstr>`)].join('');
  return (
    XML_DECL +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    '<Application>dda build-project-pptx.mjs</Application>' +
    `<Slides>${slides.length}</Slides>` +
    `<TitlesOfParts><vt:vector size="${slides.length + 1}" baseType="lpstr">${items}</vt:vector></TitlesOfParts>` +
    '</Properties>'
  );
}

function presentationXml(n) {
  const ids = Array.from({ length: n }, (_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('');
  return (
    XML_DECL +
    `<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
    `<p:sldIdLst>${ids}</p:sldIdLst>` +
    `<p:sldSz cx="${EMU_W}" cy="${EMU_H}"/>` +
    '<p:notesSz cx="6858000" cy="9144000"/>' +
    '</p:presentation>'
  );
}

function presentationRelsXml(n) {
  const rels = [`<Relationship Id="rId1" Type="${REL_SLIDE_MASTER}" Target="slideMasters/slideMaster1.xml"/>`];
  for (let i = 1; i <= n; i += 1) {
    rels.push(`<Relationship Id="rId${i + 1}" Type="${REL_SLIDE}" Target="slides/slide${i}.xml"/>`);
  }
  return XML_DECL + `<Relationships xmlns="${NS_REL}">${rels.join('')}</Relationships>`;
}

function masterXml() {
  return (
    XML_DECL + `<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    `<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${COLORS.bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
    '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${EMU_W}" cy="${EMU_H}"/><a:chOff x="0" y="0"/><a:chExt cx="${EMU_W}" cy="${EMU_H}"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>` +
    '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
    '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>' +
    '</p:sldMaster>'
  );
}

function masterRelsXml() {
  return (
    XML_DECL + `<Relationships xmlns="${NS_REL}">` +
    `<Relationship Id="rId1" Type="${REL_SLIDE_LAYOUT}" Target="../slideLayouts/slideLayout1.xml"/>` +
    `<Relationship Id="rId2" Type="${REL_THEME}" Target="../theme/theme1.xml"/>` +
    '</Relationships>'
  );
}

function layoutXml() {
  return (
    XML_DECL + `<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="blank" preserve="1">` +
    '<p:cSld name="Blank"><p:spTree>' +
    '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${EMU_W}" cy="${EMU_H}"/><a:chOff x="0" y="0"/><a:chExt cx="${EMU_W}" cy="${EMU_H}"/></a:xfrm></p:grpSpPr>` +
    '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>'
  );
}

function layoutRelsXml() {
  return (
    XML_DECL + `<Relationships xmlns="${NS_REL}">` +
    `<Relationship Id="rId1" Type="${REL_SLIDE_MASTER}" Target="../slideMasters/slideMaster1.xml"/>` +
    '</Relationships>'
  );
}

function slideRelsXml() {
  return (
    XML_DECL + `<Relationships xmlns="${NS_REL}">` +
    `<Relationship Id="rId1" Type="${REL_SLIDE_LAYOUT}" Target="../slideLayouts/slideLayout1.xml"/>` +
    '</Relationships>'
  );
}

function themeXml() {
  return (
    XML_DECL + `<a:theme xmlns:a="${NS_A}" name="dda-dark">
<a:themeElements>
<a:clrScheme name="dda-dark">
<a:dk1><a:srgbClr val="0B1220"/></a:dk1>
<a:lt1><a:srgbClr val="F2F6FF"/></a:lt1>
<a:dk2><a:srgbClr val="14213D"/></a:dk2>
<a:lt2><a:srgbClr val="C7D2E8"/></a:lt2>
<a:accent1><a:srgbClr val="5B8CFF"/></a:accent1>
<a:accent2><a:srgbClr val="38C6B9"/></a:accent2>
<a:accent3><a:srgbClr val="F5B14C"/></a:accent3>
<a:accent4><a:srgbClr val="EF6E7B"/></a:accent4>
<a:accent5><a:srgbClr val="8A7BFF"/></a:accent5>
<a:accent6><a:srgbClr val="63D38A"/></a:accent6>
<a:hlink><a:srgbClr val="5B8CFF"/></a:hlink>
<a:folHlink><a:srgbClr val="A9C4FF"/></a:folHlink>
</a:clrScheme>
<a:fontScheme name="dda">
<a:majorFont><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/><a:cs typeface="${FONT_LATIN}"/></a:majorFont>
<a:minorFont><a:latin typeface="${FONT_LATIN}"/><a:ea typeface="${FONT_EA}"/><a:cs typeface="${FONT_LATIN}"/></a:minorFont>
</a:fontScheme>
<a:fmtScheme name="dda">
<a:fillStyleLst>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"><a:tint val="60000"/></a:schemeClr></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"><a:shade val="80000"/></a:schemeClr></a:solidFill>
</a:fillStyleLst>
<a:lnStyleLst>
<a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"><a:shade val="85000"/></a:schemeClr></a:solidFill><a:prstDash val="solid"/></a:ln>
<a:ln w="25400" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
<a:ln w="38100" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
</a:lnStyleLst>
<a:effectStyleLst>
<a:effectStyle><a:effectLst/></a:effectStyle>
<a:effectStyle><a:effectLst/></a:effectStyle>
<a:effectStyle><a:effectLst><a:outerShdw blurRad="40000" dist="20000" dir="5400000" rotWithShape="0"><a:srgbClr val="000000"><a:alpha val="38000"/></a:srgbClr></a:outerShdw></a:effectLst></a:effectStyle>
</a:effectStyleLst>
<a:bgFillStyleLst>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"><a:tint val="35000"/></a:schemeClr></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"><a:shade val="70000"/></a:schemeClr></a:solidFill>
</a:bgFillStyleLst>
</a:fmtScheme>
</a:themeElements>
<a:objectDefaults/>
<a:extraClrSchemeLst/>
</a:theme>`
  );
}

// ---------- 组装 ----------
function main() {
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const slides = SLIDES.map((s) => ({
    ...s,
    ...(s.meta ? { meta: s.meta.map((m) => m.replace('{DATE}', dateStr)) } : {}),
  }));
  const n = slides.length;

  const parts = new Map();
  parts.set('[Content_Types].xml', Buffer.from(contentTypesXml(n), 'utf8'));
  parts.set('_rels/.rels', Buffer.from(rootRelsXml(), 'utf8'));
  parts.set('docProps/core.xml', Buffer.from(coreXml(now.toISOString()), 'utf8'));
  parts.set('docProps/app.xml', Buffer.from(appXml(slides), 'utf8'));
  parts.set('ppt/presentation.xml', Buffer.from(presentationXml(n), 'utf8'));
  parts.set('ppt/_rels/presentation.xml.rels', Buffer.from(presentationRelsXml(n), 'utf8'));
  parts.set('ppt/slideMasters/slideMaster1.xml', Buffer.from(masterXml(), 'utf8'));
  parts.set('ppt/slideMasters/_rels/slideMaster1.xml.rels', Buffer.from(masterRelsXml(), 'utf8'));
  parts.set('ppt/slideLayouts/slideLayout1.xml', Buffer.from(layoutXml(), 'utf8'));
  parts.set('ppt/slideLayouts/_rels/slideLayout1.xml.rels', Buffer.from(layoutRelsXml(), 'utf8'));
  parts.set('ppt/theme/theme1.xml', Buffer.from(themeXml(), 'utf8'));
  slides.forEach((slide, i) => {
    const idx = i + 1;
    parts.set(`ppt/slides/slide${idx}.xml`, Buffer.from(buildSlideXml(slide, idx, n), 'utf8'));
    parts.set(`ppt/slides/_rels/slide${idx}.xml.rels`, Buffer.from(slideRelsXml(), 'utf8'));
  });

  const zip = new ZipBuilder();
  for (const [name, data] of parts) zip.add(name, data);
  const outBuf = zip.finish();
  fs.writeFileSync(OUTPUT, outBuf);

  const rel = path.relative(process.cwd(), OUTPUT).replace(/\\/g, '/');
  const sha256 = crypto.createHash('sha256').update(outBuf).digest('hex');
  const summary = {
    generatedAt: now.toISOString(),
    output: rel,
    bytes: outBuf.length,
    slides: n,
    slideTitles: slides.map((s) => s.title),
    parts: parts.size,
    sha256,
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  const artifact = { version: 1, path: rel, sha256: `sha256:${sha256}`, disposition: 'GENERATED' };
  process.stdout.write(`DDA_BUILD_ARTIFACT ${JSON.stringify(artifact)}\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`生成失败：${error && error.stack ? error.stack : error}\n`);
  process.exitCode = 1;
}
