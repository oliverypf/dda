// Governed standalone diagram.* tools & CLI subcommand (`dda diagram build|inspect|patch`).
// Writes vector .svg (with embedded lossless spec metadata), interactive offline .html,
// and optional 2x Retina .png through dda's host lease, path-scope, and Playwright visual checks.

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ACTIONS, CAPABILITIES, MAX_BOUNDED_OUTPUT, SAFETY_ERROR_CODES, SafetyError } from './runtime-safety-monitor.mjs';
import {
  DIAGRAM_KINDS,
  auditDiagramSpec,
  checkAndRasterizeDiagram,
  describeDiagramSpecGeometry,
  extractDiagramSpecFromSvg,
  normalizeDiagramSpec,
  renderDiagramInteractiveHtml,
  renderDiagramSvg
} from './diagram-builder.mjs';
import {
  applyDiagramPatchToSlide,
  archSidebarSchema,
  calloutSchema,
  customThemeSchema,
  diagramPatchSchema,
  edgeSchema,
  formatVersionedPresentationPath,
  parseVersionedPresentationPath,
  strictArchLayerSchema,
  strictFlowNodeSchema,
  strictLegendItemSchema,
  strictSeqActorSchema,
  strictSeqMessageSchema,
  toneSchema,
  topoBottomBarSchema,
  topoStageSchema
} from './presentation-tools.mjs';
import { argValue, hasFlag, positionalOperation } from './host/cli-args-and-commands.mjs';

const sha256 = (value) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const normalizePathKey = (value) => (process.platform === 'win32' ? String(value).toLowerCase() : String(value));
const MAX_VERSION_ATTEMPTS = 999;
const MAX_SVG_BYTES = 2 * 1024 * 1024;

const normalizeDiagramSvgPath = (rawPath, title = 'solution-diagram') => {
  const clean = String(rawPath ?? '').trim().replaceAll('\\', '/');
  if (!clean) {
    const slug = String(title).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff_-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 48) || 'solution-diagram';
    return `docs/artifacts/${slug}.svg`;
  }
  const ext = extname(clean).toLowerCase();
  if (ext === '.svg') return clean;
  if (['.html', '.htm', '.png'].includes(ext)) return `${clean.slice(0, -ext.length)}.svg`;
  return `${clean}.svg`;
};

const companionPathsFor = (svgPath) => {
  const stem = svgPath.replace(/\.svg$/iu, '');
  return { htmlPath: `${stem}.html`, pngPath: `${stem}.png` };
};

async function resolveNextVersionedMonitorTarget(monitor, requestedPath, { allowOverwrite = false, createdPathsThisRun } = {}) {
  const initial = await monitor.canonicalPath(requestedPath, { forWrite: true });
  if (initial.exists && initial.metadata?.isDirectory()) {
    throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'target is a directory');
  }
  const initialKey = normalizePathKey(initial.absolutePath);
  const createdInThisRun = Boolean(createdPathsThisRun?.has(initialKey));
  if (!initial.exists || allowOverwrite || createdInThisRun) {
    return {
      targetPath: initial.path,
      canonical: initial,
      versioned: false,
      exclusive: !initial.exists && !allowOverwrite && !createdInThisRun
    };
  }
  const parsed = parseVersionedPresentationPath(initial.path);
  for (let nextVersion = parsed.version + 1; nextVersion <= parsed.version + MAX_VERSION_ATTEMPTS; nextVersion += 1) {
    const candidatePath = formatVersionedPresentationPath(parsed, nextVersion);
    const candidate = await monitor.canonicalPath(candidatePath, { forWrite: true });
    if (!candidate.exists) {
      return {
        targetPath: candidate.path,
        canonical: candidate,
        versioned: true,
        version: nextVersion,
        exclusive: true
      };
    }
  }
  throw new SafetyError('EXECUTOR_WRITE_FAILED', `no available versioned path for ${initial.path}`);
}

async function atomicWriteBytes(targetAbsolutePath, data, { exclusive = false } = {}) {
  await mkdir(dirname(targetAbsolutePath), { recursive: true });
  if (exclusive) {
    try {
      await writeFile(targetAbsolutePath, data, { flag: 'wx', mode: 0o600 });
      return;
    } catch (error) {
      if (error?.code === 'EEXIST') throw new SafetyError('EXECUTOR_WRITE_TARGET_EXISTS', 'target file already exists');
      throw error;
    }
  }
  const tmpPath = `${targetAbsolutePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, data, { flag: 'wx', mode: 0o600 });
    await rename(tmpPath, targetAbsolutePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

const diagramPatchError = (message) => {
  const err = new Error(`DIAGRAM_PATCH_INVALID:${message}`);
  err.name = 'DiagramPatchError';
  err.code = 'DIAGRAM_PATCH_INVALID';
  return err;
};

const applyDiagramOps = (rawSpec, ops) => {
  if (!Array.isArray(ops) || ops.length === 0) {
    throw diagramPatchError('diagram.patch ops must be a non-empty array');
  }
  let next = structuredClone(rawSpec);
  for (let i = 0; i < ops.length; i += 1) {
    const item = ops[i];
    const op = item?.op;
    const prefix = `ops[${i}] (${op || 'unknown'})`;
    if (op === 'patch_diagram') {
      next = applyDiagramPatchToSlide(next, item.diagramPatch ?? item.patch ?? item.set, prefix);
    } else if (op === 'update_meta') {
      const fields = item.meta ?? item.set;
      if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
        for (const [k, v] of Object.entries(fields)) {
          if (['title', 'subtitle', 'kicker', 'callout', 'theme', 'customTheme', 'legend'].includes(k)) {
            next[k] = structuredClone(v);
          }
        }
      }
    } else if (op === 'replace_spec') {
      if (!item.spec || typeof item.spec !== 'object') {
        throw diagramPatchError(`${prefix}: spec object is required`);
      }
      next = structuredClone(item.spec);
    } else {
      throw diagramPatchError(`${prefix}: unsupported diagram patch op`);
    }
  }
  return next;
};

const seqPhaseSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', maxLength: 64 },
    label: { type: 'string', maxLength: 64 },
    fromStep: { type: 'integer', minimum: 1, maximum: 64 },
    toStep: { type: 'integer', minimum: 1, maximum: 64 },
    from: { type: 'integer', minimum: 1, maximum: 64 },
    to: { type: 'integer', minimum: 1, maximum: 64 },
    tone: toneSchema
  }
};

const comparisonItemSchema = {
  anyOf: [
    { type: 'string', maxLength: 160 },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', maxLength: 64 },
        label: { type: 'string', maxLength: 120 },
        title: { type: 'string', maxLength: 120 },
        name: { type: 'string', maxLength: 120 },
        detail: { type: 'string', maxLength: 200 },
        body: { type: 'string', maxLength: 200 },
        description: { type: 'string', maxLength: 200 },
        tone: toneSchema,
        kind: { type: 'string', maxLength: 32 },
        status: { type: 'string', maxLength: 24 },
        badge: { type: 'string', maxLength: 32 },
        tag: { type: 'string', maxLength: 32 },
        emphasis: { type: 'boolean' }
      }
    }
  ]
};

const comparisonSideSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', maxLength: 32 },
    type: { type: 'string', maxLength: 32 },
    layout: { type: 'string', maxLength: 32 },
    title: { type: 'string', maxLength: 120 },
    heading: { type: 'string', maxLength: 120 },
    label: { type: 'string', maxLength: 120 },
    subtitle: { type: 'string', maxLength: 160 },
    badge: { type: 'string', maxLength: 32 },
    tone: toneSchema,
    stages: { type: 'array', maxItems: 6, items: topoStageSchema },
    domains: { type: 'array', maxItems: 6, items: topoStageSchema },
    zones: { type: 'array', maxItems: 6, items: topoStageSchema },
    bottomBar: topoBottomBarSchema,
    layers: { type: 'array', maxItems: 8, items: strictArchLayerSchema },
    direction: { type: 'string', maxLength: 16 },
    lanes: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 60 } },
    nodes: { type: 'array', maxItems: 24, items: strictFlowNodeSchema },
    edges: { type: 'array', maxItems: 32, items: edgeSchema },
    actors: { type: 'array', maxItems: 10, items: strictSeqActorSchema },
    messages: { type: 'array', maxItems: 24, items: strictSeqMessageSchema },
    phases: { type: 'array', maxItems: 8, items: seqPhaseSchema },
    svg: { type: 'string', maxLength: 65536 },
    items: { type: 'array', maxItems: 12, items: comparisonItemSchema },
    bullets: { type: 'array', maxItems: 12, items: comparisonItemSchema }
  }
};

const diagramMetaPatchSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', maxLength: 180 },
    subtitle: { type: 'string', maxLength: 240 },
    kicker: { type: 'string', maxLength: 64 },
    callout: calloutSchema,
    theme: { type: 'string', maxLength: 48 },
    customTheme: customThemeSchema,
    legend: { type: 'array', maxItems: 8, items: strictLegendItemSchema }
  }
};

const diagramSpecSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', maxLength: 32 },
    type: { type: 'string', maxLength: 32 },
    layout: { type: 'string', maxLength: 32 },
    title: { type: 'string', maxLength: 180 },
    subtitle: { type: 'string', maxLength: 240 },
    kicker: { type: 'string', maxLength: 64 },
    theme: { type: 'string', maxLength: 48 },
    customTheme: customThemeSchema,
    callout: calloutSchema,
    stages: { type: 'array', maxItems: 6, items: topoStageSchema, description: 'For kind="topology": 2-5 horizontal domain stages ({ id, title, subtitle, badge, tone, borderStyle, internalFlow, nodes[] }).' },
    domains: { type: 'array', maxItems: 6, items: topoStageSchema },
    zones: { type: 'array', maxItems: 6, items: topoStageSchema },
    bottomBar: topoBottomBarSchema,
    layers: { type: 'array', maxItems: 8, items: strictArchLayerSchema, description: 'For kind="architecture": 2-7 stacked layers ({ id, title, groups[], nodes[] }).' },
    leftSidebar: archSidebarSchema,
    sidebar: archSidebarSchema,
    rightSidebar: archSidebarSchema,
    flowDirection: { type: 'string', maxLength: 16 },
    direction: { type: 'string', maxLength: 16 },
    lanes: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 60 } },
    nodes: { type: 'array', maxItems: 24, items: strictFlowNodeSchema },
    edges: { type: 'array', maxItems: 32, items: edgeSchema },
    actors: { type: 'array', maxItems: 10, items: strictSeqActorSchema },
    messages: { type: 'array', maxItems: 24, items: strictSeqMessageSchema },
    phases: { type: 'array', maxItems: 8, items: seqPhaseSchema },
    legend: { type: 'array', maxItems: 8, items: strictLegendItemSchema },
    left: comparisonSideSchema,
    right: comparisonSideSchema,
    mermaid: { type: 'string', maxLength: 32768, description: 'For kind="mermaid": Mermaid flowchart/sequenceDiagram/stateDiagram-v2 source.' },
    svg: { type: 'string', maxLength: 65536, description: 'For kind="svg": offline-safe <svg>...</svg> markup.' }
  }
};

const DIAGRAM_BUILD_PROMPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['spec'],
  properties: {
    path: { type: 'string', description: 'Target .svg path relative to workspace root (default docs/artifacts/<slug>.svg).' },
    spec: {
      type: 'object',
      additionalProperties: true,
      description: 'Diagram spec. kind: "topology" (stages[2..5], domains, zones, bottomBar, edges, legend), "architecture" (layers[].groups[].nodes[], leftSidebar, rightSidebar, zones, legend), "flowchart" (direction/flowDirection, lanes, nodes, edges), "sequence" (actors, messages, phases), "comparison" (left, right), "mermaid" (mermaid source), or "svg" (raw offline <svg>). Optional metadata: title, subtitle, kicker, theme, customTheme, callout.'
    },
    overwrite: { type: 'boolean', description: 'Only set true when explicitly asked to overwrite an existing .svg.' },
    exportPng: { type: 'boolean', description: 'Export 2x Retina PNG alongside .svg and .html (default true).' },
    checkLayout: { type: 'boolean', description: 'Run Playwright SVG overlap/bounds DOM check (default true).' }
  }
};

const DIAGRAM_PATCH_PROMPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['path', 'ops'],
  properties: {
    path: { type: 'string', description: 'Target workspace .svg diagram path built by diagram.build.' },
    ops: {
      type: 'array',
      minItems: 1,
      maxItems: 12,
      description: 'Ordered patch operations applied to the embedded diagram spec.',
      items: {
        type: 'object',
        required: ['op'],
        additionalProperties: false,
        properties: {
          op: { type: 'string', enum: ['patch_diagram', 'update_meta', 'replace_spec'] },
          diagramPatch: { type: 'object', additionalProperties: true, description: 'Surgical edits (updateNodes, addNodes, removeNodes, updateEdges, addEdges, removeEdges, updateMessages, addMessages, removeMessages, replaceSvg).' },
          patch: { type: 'object', additionalProperties: true, description: 'Alias for diagramPatch.' },
          meta: { type: 'object', additionalProperties: true, description: 'Fields to update: title, subtitle, kicker, callout, theme, customTheme, legend.' },
          set: { type: 'object', additionalProperties: true, description: 'Alias for diagramPatch or meta.' },
          spec: { type: 'object', additionalProperties: true, description: 'Replacement full diagram spec (for op="replace_spec").' }
        }
      }
    },
    overwrite: { type: 'boolean' },
    exportPng: { type: 'boolean' },
    checkLayout: { type: 'boolean' }
  }
};

export function registerDiagramTools(registry, {
  monitor,
  leaseProvider,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed,
  onLeaseFinished,
  visionReviewer
} = {}) {
  if (!monitor) throw new Error('registerDiagramTools requires monitor');
  const createdPathsThisRun = new Set();
  const builtDiagramsThisRun = new Map();

  const getLease = async ({ capability, request, context }) => (
    typeof leaseProvider === 'function' ? leaseProvider({ capability, request, context }) : undefined
  );

  const loadDiagramState = async (canonical) => {
    const key = normalizePathKey(canonical.absolutePath);
    if (builtDiagramsThisRun.has(key)) return { ...builtDiagramsThisRun.get(key), source: 'run_cache' };
    if (!canonical.exists || canonical.metadata?.isDirectory()) return null;
    if (canonical.metadata?.size > MAX_SVG_BYTES) {
      throw new SafetyError(SAFETY_ERROR_CODES.CONTENT_TOO_LARGE, `svg exceeds ${MAX_SVG_BYTES} bytes`);
    }
    const svgText = await readFile(canonical.absolutePath, 'utf8');
    const rawSpec = extractDiagramSpecFromSvg(svgText);
    if (rawSpec) {
      const spec = normalizeDiagramSpec(rawSpec);
      const audit = auditDiagramSpec(spec);
      const loaded = { source: 'embedded_svg', rawSpec, spec, svgMarkup: svgText, audit };
      builtDiagramsThisRun.set(key, loaded);
      return loaded;
    }
    return { source: 'svg_only', svgMarkup: svgText, rawSpec: null, spec: null, audit: null };
  };

  const compileAndWrite = async ({ actionName, requestedPath, rawSpec, overwrite, exportPng, checkLayout, context }) => {
    const signal = context?.signal;
    const spec = normalizeDiagramSpec(rawSpec);
    const svgPathNorm = normalizeDiagramSvgPath(requestedPath, spec.title);
    const resolvedSvg = await resolveNextVersionedMonitorTarget(monitor, svgPathNorm, { allowOverwrite: overwrite, createdPathsThisRun });
    const { htmlPath, pngPath } = companionPathsFor(resolvedSvg.targetPath);
    const resolvedHtml = await resolveNextVersionedMonitorTarget(monitor, htmlPath, { allowOverwrite: true, createdPathsThisRun });
    const resolvedPng = exportPng !== false
      ? await resolveNextVersionedMonitorTarget(monitor, pngPath, { allowOverwrite: true, createdPathsThisRun })
      : null;

    const svgMarkup = renderDiagramSvg(spec, { embedMetadata: true });
    const htmlMarkup = renderDiagramInteractiveHtml(spec, svgMarkup);
    const layoutAudit = auditDiagramSpec(spec);
    const visualCheck = checkLayout === false && exportPng === false
      ? { status: 'SKIPPED', engine: 'skipped', svgIssues: [], pngBuffer: null }
      : await checkAndRasterizeDiagram(svgMarkup, { exportPng: exportPng !== false, signal });

    const svgBuf = Buffer.from(svgMarkup, 'utf8');
    const htmlBuf = Buffer.from(htmlMarkup, 'utf8');
    const leaseRequest = {
      path: resolvedSvg.targetPath,
      kind: spec.kind,
      theme: spec.themeId,
      bytes: svgBuf.byteLength,
      htmlPath: resolvedHtml.targetPath,
      ...(resolvedPng && visualCheck.pngBuffer ? { pngPath: resolvedPng.targetPath } : {})
    };
    let lease;
    let effectStarted = false;
    try {
      lease = await getLease({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, context });
      if (typeof leaseProvider === 'function' && !lease) throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED);
      await onLeaseStarted?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, context });
      effectStarted = true;

      const auth = await monitor.authorize(ACTIONS.WRITE_FILE, { path: resolvedSvg.targetPath, content: '' }, lease);
      await atomicWriteBytes(auth.path.absolutePath, svgBuf, { exclusive: resolvedSvg.exclusive });
      createdPathsThisRun.add(normalizePathKey(auth.path.absolutePath));

      const htmlTarget = await monitor.canonicalPath(resolvedHtml.targetPath, { forWrite: true });
      await atomicWriteBytes(htmlTarget.absolutePath, htmlBuf, { exclusive: false });
      createdPathsThisRun.add(normalizePathKey(htmlTarget.absolutePath));

      let writtenPngPath;
      let writtenPngDigest;
      if (resolvedPng && visualCheck.pngBuffer) {
        const pngTarget = await monitor.canonicalPath(resolvedPng.targetPath, { forWrite: true });
        await atomicWriteBytes(pngTarget.absolutePath, visualCheck.pngBuffer, { exclusive: false });
        createdPathsThisRun.add(normalizePathKey(pngTarget.absolutePath));
        writtenPngPath = pngTarget.path;
        writtenPngDigest = sha256(visualCheck.pngBuffer);
      }

      const contentDigest = sha256(svgBuf);
      const htmlContentDigest = sha256(htmlBuf);
      const stateKey = normalizePathKey(auth.path.absolutePath);
      builtDiagramsThisRun.set(stateKey, {
        rawSpec: structuredClone(spec.rawSpec),
        spec,
        svgMarkup,
        audit: layoutAudit,
        pngBuffer: visualCheck.pngBuffer || null
      });

      const out = {
        ok: true,
        action: actionName,
        kind: spec.kind,
        theme: spec.themeId,
        path: auth.path.path,
        contentDigest,
        htmlPath: htmlTarget.path,
        htmlContentDigest,
        ...(writtenPngPath ? { pngPath: writtenPngPath, pngContentDigest: writtenPngDigest } : {}),
        ...(resolvedSvg.versioned ? { versioned: true, version: resolvedSvg.version } : {}),
        layoutAudit,
        visualCheck: {
          status: visualCheck.status,
          engine: visualCheck.engine,
          svgIssues: visualCheck.svgIssues ?? []
        },
        diagramSummary: describeDiagramSpecGeometry(spec)
      };
      await onLeaseConsumed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, result: out, context });
      await onLeaseFinished?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, ok: true, effectApplied: true, output: out, context });
      return out;
    } catch (error) {
      try { await onLeaseFailed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, error, context }); } catch {}
      try { await onLeaseFinished?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, ok: false, effectApplied: effectStarted, error, context }); } catch {}
      if (!effectStarted && !error?.code) {
        throw new Error('Lease preparation failed', { cause: error });
      }
      throw error;
    }
  };

  registry.register({
    name: 'diagram.build',
    description: [
      'Compile a structured solution diagram into a pure-vector offline .svg (with embedded lossless spec for future diagram.patch), an interactive pan/zoom/highlight .html viewer, and a 2x Retina .png.',
      'Choose kind: "topology" (stages[2..5] + internalFlow + bottomBar + legend + edges for E2E/trust-boundary/AS-IS->TO-BE solution diagrams), "architecture" (layers[].groups[] + dual sidebars + status + legend), "flowchart" (lanes + decisions + loop-back), "sequence" (actors + messages + phases[]), "comparison" (left vs right sub-diagrams/cards), "mermaid" (flowchart/sequenceDiagram/stateDiagram-v2), or "svg" (offline custom <svg>).',
      'Always prefer diagram.build over hand-coding raw SVG or ASCII diagrams when the user asks to draw a solution/architecture/topology/flow/sequence diagram.'
    ].join(' '),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', maxLength: 260, description: 'Target .svg path relative to workspace root (defaults to docs/artifacts/<slug>.svg).' },
        spec: diagramSpecSchema,
        overwrite: { type: 'boolean', description: 'Only set true when explicitly asked to overwrite an existing .svg.' },
        exportPng: { type: 'boolean', description: 'Export 2x Retina PNG alongside .svg and .html (default true).' },
        checkLayout: { type: 'boolean', description: 'Run Playwright SVG overlap/bounds DOM check (default true).' }
      },
      required: ['spec']
    },
    promptSchema: DIAGRAM_BUILD_PROMPT_SCHEMA,
    readOnly: false,
    metadata: { actionClass: 'MUTATE', capability: CAPABILITIES.WRITE_FILE, maxOutputBytes: MAX_BOUNDED_OUTPUT },
    handler: async (input, context) => compileAndWrite({
      actionName: 'diagram.build',
      requestedPath: input.path,
      rawSpec: input.spec,
      overwrite: input.overwrite === true,
      exportPng: input.exportPng,
      checkLayout: input.checkLayout,
      context
    })
  });

  registry.register({
    name: 'diagram.patch',
    description: 'Apply surgical updates (patch_diagram, update_meta, replace_spec) to an existing .svg diagram built by diagram.build (via embedded spec metadata), regenerating .svg, interactive .html, and 2x .png.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 260 },
        ops: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          items: {
            type: 'object',
            required: ['op'],
            additionalProperties: false,
            properties: {
              op: { type: 'string', enum: ['patch_diagram', 'update_meta', 'replace_spec'] },
              diagramPatch: diagramPatchSchema,
              patch: diagramPatchSchema,
              meta: diagramMetaPatchSchema,
              set: { anyOf: [diagramPatchSchema, diagramMetaPatchSchema] },
              spec: diagramSpecSchema
            }
          }
        },
        overwrite: { type: 'boolean' },
        exportPng: { type: 'boolean' },
        checkLayout: { type: 'boolean' }
      },
      required: ['path', 'ops']
    },
    promptSchema: DIAGRAM_PATCH_PROMPT_SCHEMA,
    readOnly: false,
    metadata: { actionClass: 'MUTATE', capability: CAPABILITIES.WRITE_FILE, maxOutputBytes: MAX_BOUNDED_OUTPUT },
    handler: async (input, context) => {
      const canonical = await monitor.canonicalPath(normalizeDiagramSvgPath(input.path), { allowEmpty: false });
      const loaded = await loadDiagramState(canonical);
      if (!loaded?.rawSpec) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, `No editable DDA diagram spec found inside "${input.path}". Use diagram.build to create a fresh diagram.`);
      }
      const patchedRaw = applyDiagramOps(loaded.rawSpec, input.ops);
      return compileAndWrite({
        actionName: 'diagram.patch',
        requestedPath: canonical.path,
        rawSpec: patchedRaw,
        overwrite: input.overwrite === true,
        exportPng: input.exportPng,
        checkLayout: input.checkLayout,
        context
      });
    }
  });

  registry.register({
    name: 'diagram.inspect',
    description: 'Read-only inspection of a workspace .svg diagram: returns embedded rawSpec, deterministic diagramSummary (nodes, edges, stages, regions), layoutAudit, and optional rendered PNG screenshot for visual inspection.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 260 },
        renderImage: { type: 'boolean' }
      },
      required: ['path']
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE', maxOutputBytes: MAX_BOUNDED_OUTPUT },
    handler: async (input, context) => {
      const canonical = await monitor.canonicalPath(normalizeDiagramSvgPath(input.path), { allowEmpty: false });
      const loaded = await loadDiagramState(canonical);
      if (!loaded) {
        throw new SafetyError(SAFETY_ERROR_CODES.WORKSPACE_NOT_FOUND, `Diagram not found: ${input.path}`);
      }
      let pngBuffer = loaded.pngBuffer || null;
      if (!pngBuffer && input.renderImage !== false) {
        const rendered = await checkAndRasterizeDiagram(loaded.svgMarkup, { exportPng: true, signal: context?.signal });
        pngBuffer = rendered.pngBuffer || null;
      }
      return {
        ok: true,
        path: canonical.path,
        source: loaded.source,
        editable: Boolean(loaded.rawSpec),
        ...(loaded.rawSpec ? { rawSpec: loaded.rawSpec } : {}),
        ...(loaded.audit ? { layoutAudit: loaded.audit } : {}),
        diagramSummary: loaded.spec ? describeDiagramSpecGeometry(loaded.spec) : null,
        ...(pngBuffer ? {
          _visualAttachments: [{
            slide: 1,
            mimeType: 'image/png',
            dataBase64: pngBuffer.toString('base64'),
            caption: `Diagram preview: ${canonical.path}`
          }]
        } : {})
      };
    }
  });

  registry.register({
    name: 'diagram.visual_review',
    description: 'Read-only visual & topological audit of a workspace .svg diagram. Renders a screenshot via Playwright, pairs it with diagramSummary, and invokes the configured VLM reviewer (with deterministic fallback when no vision model is available).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 260 },
        focus: { type: 'string', maxLength: 400 }
      },
      required: ['path']
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE', maxOutputBytes: MAX_BOUNDED_OUTPUT },
    handler: async (input, context) => {
      const canonical = await monitor.canonicalPath(normalizeDiagramSvgPath(input.path), { allowEmpty: false });
      const loaded = await loadDiagramState(canonical);
      if (!loaded) {
        throw new SafetyError(SAFETY_ERROR_CODES.WORKSPACE_NOT_FOUND, `Diagram not found: ${input.path}`);
      }
      const checked = await checkAndRasterizeDiagram(loaded.svgMarkup, { exportPng: true, signal: context?.signal });
      const diagramSummary = loaded.spec ? describeDiagramSpecGeometry(loaded.spec) : null;
      const attachments = checked.pngBuffer ? [{
        slide: 1,
        mimeType: 'image/png',
        dataBase64: checked.pngBuffer.toString('base64'),
        caption: `Diagram visual review: ${canonical.path}`
      }] : [];

      if (typeof visionReviewer === 'function' && checked.pngBuffer) {
        const res = await visionReviewer({
          deckTitle: loaded.spec?.title || canonical.path,
          focus: input.focus || '',
          slides: [{
            slide: 1,
            layout: loaded.spec?.kind || 'diagram',
            title: loaded.spec?.title || canonical.path,
            diagramSummary,
            mimeType: 'image/png',
            dataBase64: checked.pngBuffer.toString('base64')
          }],
          layoutAudit: loaded.audit,
          visualCheck: { svgIssues: checked.svgIssues || [] },
          reason: 'diagram-visual-review',
          signal: context?.signal
        });
        if (res && !res.unavailable && typeof res.rawText === 'string') {
          let parsed = null;
          try {
            const jsonMatch = /\{[\s\S]*\}/u.exec(res.rawText);
            parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : null;
          } catch {
            parsed = null;
          }
          if (parsed && (parsed.status === 'PASS' || parsed.status === 'REVISE')) {
            return {
              ok: true,
              path: canonical.path,
              status: parsed.status,
              score: Number(parsed.score) || (parsed.status === 'PASS' ? 92 : 70),
              summary: String(parsed.summary || '').slice(0, 300),
              findings: Array.isArray(parsed.findings) ? parsed.findings : [],
              visualCheck: { status: checked.status, svgIssues: checked.svgIssues || [] },
              ...(attachments.length ? { _visualAttachments: attachments } : {})
            };
          }
        }
      }

      const issueCount = (checked.svgIssues?.length || 0) + (loaded.audit?.blockingCount || 0);
      return {
        ok: true,
        path: canonical.path,
        status: issueCount > 0 ? 'REVISE' : 'PASS',
        score: issueCount > 0 ? Math.max(40, 85 - issueCount * 15) : 90,
        summary: issueCount > 0
          ? `检测到 ${issueCount} 项结构或排版问题，建议通过 diagram.patch 修正。`
          : '确定性拓扑与 SVG 几何检查通过（未配置或跳过 VLM 视觉评审）。',
        findings: [
          ...(loaded.audit?.warnings || []).map((w) => ({ severity: w.severity === 'blocking' ? 'high' : 'low', category: 'diagram', issue: w.message })),
          ...(checked.svgIssues || []).map((i) => ({ severity: 'high', category: 'crowding', issue: `${i.kind}: ${i.text}` }))
        ],
        visualCheck: { status: checked.status, svgIssues: checked.svgIssues || [] },
        ...(attachments.length ? { _visualAttachments: attachments } : {})
      };
    }
  });
}

export async function runDiagramCommand() {
  const op = positionalOperation() || 'build';
  if (op === 'build') {
    const specPath = argValue('--spec');
    const outPath = argValue('--output') || 'docs/artifacts/solution-diagram.svg';
    const exportPng = !hasFlag('--no-png');
    if (!specPath) throw new Error('DIAGRAM_SPEC_REQUIRED: pass --spec <file.json>');
    const raw = JSON.parse(await readFile(resolve(specPath), 'utf8'));
    const spec = normalizeDiagramSpec(raw);
    const svg = renderDiagramSvg(spec, { embedMetadata: true });
    const html = renderDiagramInteractiveHtml(spec, svg);
    const absSvg = resolve(normalizeDiagramSvgPath(outPath, spec.title));
    await atomicWriteBytes(absSvg, Buffer.from(svg, 'utf8'));
    const { htmlPath, pngPath } = companionPathsFor(absSvg);
    await atomicWriteBytes(htmlPath, Buffer.from(html, 'utf8'));
    let wrotePng = null;
    if (exportPng) {
      const checked = await checkAndRasterizeDiagram(svg, { exportPng: true });
      if (checked.pngBuffer) {
        await atomicWriteBytes(pngPath, checked.pngBuffer);
        wrotePng = pngPath;
      }
    }
    return { ok: true, kind: spec.kind, path: absSvg, htmlPath, ...(wrotePng ? { pngPath: wrotePng } : {}), layoutAudit: auditDiagramSpec(spec) };
  }
  if (op === 'inspect') {
    const filePath = argValue('--file') || argValue('--path');
    if (!filePath) throw new Error('DIAGRAM_FILE_REQUIRED: pass --file <diagram.svg>');
    const abs = resolve(filePath);
    const info = await stat(abs);
    if (!info.isFile()) throw new Error('DIAGRAM_NOT_A_FILE');
    const svg = await readFile(abs, 'utf8');
    const rawSpec = extractDiagramSpecFromSvg(svg);
    const spec = rawSpec ? normalizeDiagramSpec(rawSpec) : null;
    return { ok: true, path: abs, editable: Boolean(rawSpec), ...(spec ? { kind: spec.kind, diagramSummary: describeDiagramSpecGeometry(spec), layoutAudit: auditDiagramSpec(spec) } : {}) };
  }
  throw new Error(`DIAGRAM_OP_UNSUPPORTED:${op}`);
}
