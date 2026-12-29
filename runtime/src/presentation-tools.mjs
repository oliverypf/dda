// Governed presentation.build tool and CLI presentation subcommand.
// Compiles structured Deck Spec JSON into native editable .pptx files through
// dda's host lease, path-scope, and OOXML/Playwright layout verification gates.

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { ACTIONS, CAPABILITIES, MAX_BOUNDED_OUTPUT, SAFETY_ERROR_CODES, SafetyError } from './runtime-safety-monitor.mjs';
import { MAX_INPUT_IMAGE_BYTES } from './image-inputs.mjs';
import { createOcrExtractor, detectImageFormat } from './ocr-tools.mjs';
import { MAX_PPTX_BYTES, readPptxMetadata } from './decision/pptx-metadata.mjs';
import {
  DEFAULT_THEME,
  MAX_ARCHITECTURE_LAYERS,
  MAX_SOURCES,
  PRESENTATION_LAYOUTS,
  PRESENTATION_LAYOUT_ALIASES,
  PRESENTATION_STYLE_OPTIONS,
  PRESENTATION_THEMES,
  PRESENTATION_THEME_ALIASES,
  auditDeckSpec,
  buildPresentationBuffer,
  checkDeckPreviewLayout,
  createHeadlessBrowserSession,
  extractDeckSpecFromPptx,
  normalizeDeckSpec,
  renderDeckPreviewHtml
} from './presentation-builder.mjs';
import { describeSlideDiagramGeometry, FREEFORM_SHAPE_KINDS } from './presentation-diagrams.mjs';
import { inspectReferenceStyleFile } from './presentation-style-extractor.mjs';
import { captureSlideReviewImages, inspectSketchForPresentation, reviewPresentationVisuals } from './presentation-visual-review.mjs';
import {
  EVIDENCE_SOURCE_TYPES,
  PROPOSAL_TYPES,
  planPresentationStoryline,
  reviewPresentationContent
} from './presentation-content-review.mjs';
import { argValue, hasFlag, positionalOperation } from './host/cli-args-and-commands.mjs';

const sha256 = (value) => `sha256:${createHash('sha256').update(value).digest('hex')}`;

const columnSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    heading: { type: 'string', maxLength: 100 },
    title: { type: 'string', maxLength: 100 },
    label: { type: 'string', maxLength: 100 },
    name: { type: 'string', maxLength: 100 },
    subtitle: { type: 'string', maxLength: 180 },
    badge: { type: 'string', maxLength: 32 },
    tag: { type: 'string', maxLength: 32 },
    icon: { type: 'string', maxLength: 24, description: 'Optional semantic icon badge token (check, x, warn, question, star, shield, lock, bolt, layers, database, target, code, git).' },
    tone: { type: 'string', maxLength: 32 },
    body: { type: 'string', maxLength: 500 },
    text: { type: 'string', maxLength: 500 },
    detail: { type: 'string', maxLength: 500 },
    description: { type: 'string', maxLength: 500 },
    bullets: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 220 } },
    items: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 220 } },
    emphasis: { type: 'boolean', description: 'Optional focal accent highlight (e.g. Huawei Red top rule) for the primary column.' }
  }
};

export const calloutSchema = {
  anyOf: [
    { type: 'string', maxLength: 400 },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', maxLength: 100 },
        heading: { type: 'string', maxLength: 100 },
        label: { type: 'string', maxLength: 100 },
        body: { type: 'string', maxLength: 400 },
        text: { type: 'string', maxLength: 400 },
        detail: { type: 'string', maxLength: 400 },
        description: { type: 'string', maxLength: 400 },
        tone: { type: 'string', maxLength: 32 }
      }
    }
  ]
};

const DIAGRAM_TONE_HINT = 'Optional semantic tone (e.g. accent, primary, secondary, emerald, success, amber, warning, rose, danger, violet, neutral).';

export const toneSchema = {
  type: 'string',
  maxLength: 32,
  description: DIAGRAM_TONE_HINT
};

export const edgeSchema = {
  type: 'object',
  required: ['from', 'to'],
  additionalProperties: false,
  properties: {
    from: { type: 'string', minLength: 1, maxLength: 64 },
    to: { type: 'string', minLength: 1, maxLength: 64 },
    label: { type: 'string', maxLength: 100 },
    text: { type: 'string', maxLength: 100 },
    detail: { type: 'string', maxLength: 100 },
    note: { type: 'string', maxLength: 100 },
    condition: { type: 'string', maxLength: 32, description: 'Optional branch condition: yes, no, loop, or default.' },
    style: { type: 'string', maxLength: 32, description: 'Optional line style: solid, dashed, or dotted.' },
    type: { type: 'string', maxLength: 32 },
    dashed: { type: 'boolean' },
    tone: toneSchema,
    color: { type: 'string', maxLength: 16, description: 'Optional custom hex connector color (e.g. "#262626").' },
    width: { type: 'number', minimum: 0.5, maximum: 4.5 },
    arrow: { type: 'string', enum: ['end', 'both', 'start', 'none'] },
    fromPort: { type: 'string', enum: ['auto', 'top', 'bottom', 'left', 'right'] },
    toPort: { type: 'string', enum: ['auto', 'top', 'bottom', 'left', 'right'] },
    routing: { type: 'string', enum: ['orthogonal', 'straight'] },
    waypoints: {
      type: 'array',
      maxItems: 8,
      items: {
        type: 'object',
        required: ['x', 'y'],
        additionalProperties: false,
        properties: { x: { type: 'number' }, y: { type: 'number' } }
      }
    },
    points: {
      type: 'array',
      maxItems: 8,
      items: {
        type: 'object',
        required: ['x', 'y'],
        additionalProperties: false,
        properties: { x: { type: 'number' }, y: { type: 'number' } }
      }
    },
    bidirectional: { type: 'boolean' }
  }
};

export const freeformCanvasSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'Optional coordinate canvas size for layout="freeform" (defaults to 1000x560, or auto-detects 0..100 percentages).',
  properties: {
    width: { type: 'number', exclusiveMinimum: 0, maximum: 10000 },
    height: { type: 'number', exclusiveMinimum: 0, maximum: 10000 }
  }
};

export const freeformElementSchema = {
  type: 'object',
  required: ['x', 'y'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', maxLength: 48 },
    shape: { type: 'string', maxLength: 32, description: `Native editable PPT shape primitive: ${FREEFORM_SHAPE_KINDS.join(', ')}.` },
    kind: { type: 'string', maxLength: 32, description: 'Alias for shape.' },
    type: { type: 'string', maxLength: 32, description: 'Alias for shape.' },
    x: { type: 'number' },
    y: { type: 'number' },
    w: { type: 'number', exclusiveMinimum: 0 },
    width: { type: 'number', exclusiveMinimum: 0 },
    h: { type: 'number', exclusiveMinimum: 0 },
    height: { type: 'number', exclusiveMinimum: 0 },
    label: { type: 'string', maxLength: 120 },
    title: { type: 'string', maxLength: 120 },
    text: { type: 'string', maxLength: 120 },
    name: { type: 'string', maxLength: 120 },
    detail: { type: 'string', maxLength: 160 },
    subtitle: { type: 'string', maxLength: 160 },
    body: { type: 'string', maxLength: 160 },
    description: { type: 'string', maxLength: 160 },
    bullets: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 110 } },
    items: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 110 } },
    badge: { type: 'string', maxLength: 24 },
    tag: { type: 'string', maxLength: 24 },
    status: { type: 'string', maxLength: 18 },
    tone: toneSchema,
    fill: { type: 'string', maxLength: 16 },
    fillColor: { type: 'string', maxLength: 16 },
    stroke: { type: 'string', maxLength: 16 },
    borderColor: { type: 'string', maxLength: 16 },
    textColor: { type: 'string', maxLength: 16 },
    color: { type: 'string', maxLength: 16 },
    borderStyle: { type: 'string', enum: ['solid', 'dashed', 'dotted', 'none'] },
    borderWidth: { type: 'number', minimum: 0.4, maximum: 4 },
    align: { type: 'string', enum: ['left', 'center', 'right'] },
    fontSize: { type: 'number', minimum: 7, maximum: 28 },
    rotation: { type: 'number', minimum: -360, maximum: 360 },
    zIndex: { type: 'number', minimum: -100, maximum: 200 },
    emphasis: { type: 'boolean' },
    allowOverlap: { type: 'boolean' }
  }
};

const archNodeItemSchema = {
  anyOf: [
    { type: 'string', minLength: 1, maxLength: 120 },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', maxLength: 64 },
        label: { type: 'string', maxLength: 120 },
        title: { type: 'string', maxLength: 120 },
        name: { type: 'string', maxLength: 120 },
        detail: { type: 'string', maxLength: 180 },
        description: { type: 'string', maxLength: 180 },
        subtitle: { type: 'string', maxLength: 180 },
        role: { type: 'string', maxLength: 180 },
        tag: { type: 'string', maxLength: 32 },
        badge: { type: 'string', maxLength: 32 },
        status: { type: 'string', maxLength: 16, description: 'Optional short lifecycle/state chip (e.g. "新建", "升级", "核心", "已有", "规划").' },
        state: { type: 'string', maxLength: 16 },
        phase: { type: 'string', maxLength: 16 },
        kind: { type: 'string', maxLength: 32, description: 'Component kind: service, component, app, client, portal, channel, gateway, store, database, queue, mq, bus, external, ai, model, or agent.' },
        shape: { type: 'string', maxLength: 32, description: 'Alias for kind.' },
        type: { type: 'string', maxLength: 32, description: 'Alias for kind.' },
        tone: toneSchema,
        emphasis: { type: 'boolean' }
      }
    }
  ]
};

const archGroupSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', maxLength: 64 },
    title: { type: 'string', minLength: 1, maxLength: 80 },
    name: { type: 'string', maxLength: 80 },
    label: { type: 'string', maxLength: 80 },
    badge: { type: 'string', maxLength: 24 },
    tag: { type: 'string', maxLength: 24 },
    tone: toneSchema,
    emphasis: { type: 'boolean' },
    weight: { type: 'number', exclusiveMinimum: 0, maximum: 4, description: 'Optional relative horizontal width weight for this domain group.' },
    columns: { type: 'integer', minimum: 1, maximum: 4, description: 'Optional inner grid column count for nodes inside this group.' },
    nodes: { type: 'array', minItems: 1, maxItems: 8, items: archNodeItemSchema },
    items: { type: 'array', minItems: 1, maxItems: 8, items: archNodeItemSchema }
  }
};

const archSidebarItemSchema = {
  anyOf: [
    { type: 'string', minLength: 1, maxLength: 120 },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', maxLength: 64 },
        label: { type: 'string', maxLength: 120 },
        title: { type: 'string', maxLength: 120 },
        name: { type: 'string', maxLength: 120 },
        detail: { type: 'string', maxLength: 160 },
        description: { type: 'string', maxLength: 160 },
        subtitle: { type: 'string', maxLength: 160 },
        role: { type: 'string', maxLength: 160 },
        badge: { type: 'string', maxLength: 32 },
        tag: { type: 'string', maxLength: 32 },
        kind: { type: 'string', maxLength: 32 },
        shape: { type: 'string', maxLength: 32 },
        type: { type: 'string', maxLength: 32 },
        tone: toneSchema,
        emphasis: { type: 'boolean' }
      }
    }
  ]
};

export const archSidebarSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', maxLength: 64 },
    title: { type: 'string', minLength: 1, maxLength: 100 },
    label: { type: 'string', maxLength: 100 },
    name: { type: 'string', maxLength: 100 },
    subtitle: { type: 'string', maxLength: 160 },
    badge: { type: 'string', maxLength: 36 },
    tag: { type: 'string', maxLength: 36 },
    tone: toneSchema,
    items: { type: 'array', minItems: 1, maxItems: 6, items: archSidebarItemSchema },
    nodes: { type: 'array', minItems: 1, maxItems: 6, items: archSidebarItemSchema }
  }
};

const tableCellSchema = {
  anyOf: [
    { type: ['string', 'number', 'boolean'], maxLength: 420 },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', maxLength: 100 },
        text: { type: 'string', maxLength: 420 },
        body: { type: 'string', maxLength: 420 },
        bullets: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 140 } }
      }
    }
  ]
};

const topoNodeItemSchema = {
  anyOf: [
    { type: 'string', maxLength: 72 },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', maxLength: 48 },
        label: { type: 'string', maxLength: 72 },
        detail: { type: 'string', maxLength: 120 },
        bullets: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 110 } },
        badge: { type: 'string', maxLength: 24 },
        status: { type: 'string', maxLength: 18 },
        kind: { type: 'string', maxLength: 24 },
        tone: toneSchema,
        emphasis: { type: 'boolean' }
      }
    }
  ]
};

export const topoStageSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', maxLength: 48 },
    badge: { type: 'string', maxLength: 20 },
    title: { type: 'string', maxLength: 64 },
    subtitle: { type: 'string', maxLength: 80 },
    tone: toneSchema,
    borderStyle: { type: 'string', enum: ['dashed', 'solid'] },
    internalFlow: { type: 'string', maxLength: 16 },
    weight: { type: 'number', minimum: 0.5, maximum: 3.5 },
    columns: { type: 'integer', minimum: 1, maximum: 3 },
    internalFlow: { type: 'string', enum: ['down', 'vertical', 'right', 'none'] },
    nodes: { type: 'array', maxItems: 8, items: topoNodeItemSchema }
  }
};

export const topoBottomBarSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', maxLength: 48 },
    badge: { type: 'string', maxLength: 20 },
    title: { type: 'string', maxLength: 90 },
    detail: { type: 'string', maxLength: 160 },
    tone: toneSchema,
    borderStyle: { type: 'string', enum: ['dashed', 'solid'] },
    items: { type: 'array', maxItems: 6, items: topoNodeItemSchema },
    nodes: { type: 'array', maxItems: 6, items: topoNodeItemSchema }
  }
};

export const strictLegendItemSchema = {
  anyOf: [
    { type: 'string', maxLength: 36 },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        label: { type: 'string', maxLength: 36 },
        tone: toneSchema,
        style: { type: 'string', maxLength: 16 },
        dashed: { type: 'boolean' }
      }
    }
  ]
};

export const strictArchLayerSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', maxLength: 48 },
    title: { type: 'string', maxLength: 80 },
    subtitle: { type: 'string', maxLength: 60 },
    badge: { type: 'string', maxLength: 28 },
    tone: toneSchema,
    weight: { type: 'number', minimum: 0.5, maximum: 3.5 },
    columns: { type: 'integer', minimum: 1, maximum: 6 },
    groups: { type: 'array', maxItems: 5, items: archGroupSchema },
    nodes: { type: 'array', maxItems: 8, items: archNodeItemSchema }
  }
};

export const diagramGroupSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', maxLength: 48 },
    title: { type: 'string', minLength: 1, maxLength: 64 },
    label: { type: 'string', maxLength: 64 },
    name: { type: 'string', maxLength: 64 },
    badge: { type: 'string', maxLength: 24 },
    tag: { type: 'string', maxLength: 24 },
    tone: toneSchema,
    borderStyle: { type: 'string', enum: ['dashed', 'solid'] },
    nodes: { type: 'array', maxItems: 12, items: { anyOf: [{ type: 'string', maxLength: 64 }, { type: 'object', additionalProperties: false, properties: { id: { type: 'string', maxLength: 64 }, label: { type: 'string', maxLength: 64 } } }] } },
    nodeIds: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 64 } },
    actors: { type: 'array', maxItems: 6, items: { anyOf: [{ type: 'string', maxLength: 64 }, { type: 'object', additionalProperties: false, properties: { id: { type: 'string', maxLength: 64 }, label: { type: 'string', maxLength: 64 } } }] } },
    members: { type: 'array', maxItems: 12, items: { anyOf: [{ type: 'string', maxLength: 64 }, { type: 'object', additionalProperties: false, properties: { id: { type: 'string', maxLength: 64 }, label: { type: 'string', maxLength: 64 } } }] } }
  }
};

export const strictFlowNodeSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', maxLength: 64 },
    label: { type: 'string', maxLength: 120 },
    detail: { type: 'string', maxLength: 160 },
    kind: { type: 'string', maxLength: 32 },
    lane: { type: 'string', maxLength: 60 },
    group: { type: 'string', maxLength: 60 },
    tone: toneSchema,
    emphasis: { type: 'boolean' }
  }
};

export const strictSeqActorSchema = {
  anyOf: [
    { type: 'string', minLength: 1, maxLength: 120 },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', maxLength: 64 },
        label: { type: 'string', maxLength: 120 },
        detail: { type: 'string', maxLength: 160 },
        group: { type: 'string', maxLength: 60 },
        tone: toneSchema,
        emphasis: { type: 'boolean' }
      }
    }
  ]
};

export const strictSeqMessageSchema = {
  type: 'object',
  required: ['from', 'to'],
  additionalProperties: false,
  properties: {
    from: { type: 'string', minLength: 1, maxLength: 64 },
    to: { type: 'string', minLength: 1, maxLength: 64 },
    label: { type: 'string', maxLength: 160 },
    style: { type: 'string', maxLength: 32 },
    dashed: { type: 'boolean' },
    tone: toneSchema,
    bidirectional: { type: 'boolean' }
  }
};

const slideSchema = {
  type: 'object',
  required: ['title'],
  additionalProperties: false,
  properties: {
    layout: {
      type: 'string',
      enum: [...PRESENTATION_LAYOUTS],
      description: 'Slide layout (recommended to set explicitly; if omitted, inferred automatically from content fields such as layers, nodes, actors, svg, chart, columns/rows, pairs, metrics, left/right, cards, steps, takeaways, sources, items, or bullets).'
    },
    type: { type: 'string', maxLength: 32, description: 'Optional alias for layout.' },
    kind: { type: 'string', maxLength: 32, description: 'Optional alias for layout.' },
    template: { type: 'string', maxLength: 32, description: 'Optional alias for layout.' },
    slideType: { type: 'string', maxLength: 32, description: 'Optional alias for layout.' },
    title: { type: 'string', minLength: 1, maxLength: 200 },
    subtitle: { type: 'string', maxLength: 260 },
    tagline: { type: 'string', maxLength: 260, description: 'Optional alias for subtitle (e.g. cover tagline).' },
    kicker: { type: 'string', maxLength: 60 },
    eyebrow: { type: 'string', maxLength: 60, description: 'Optional alias for kicker.' },
    number: { type: 'string', maxLength: 16, description: 'For layout="section": optional large chapter numeral (e.g. "01", "02").' },
    badge: { type: 'string', maxLength: 60 },
    tag: { type: 'string', maxLength: 60 },
    tone: toneSchema,
    emphasis: { type: 'boolean' },
    takeaway: {
      anyOf: [
        { type: 'string', maxLength: 240 },
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            label: { type: 'string', maxLength: 40 },
            badge: { type: 'string', maxLength: 40 },
            title: { type: 'string', maxLength: 40 },
            heading: { type: 'string', maxLength: 40 },
            text: { type: 'string', maxLength: 240 },
            body: { type: 'string', maxLength: 240 },
            detail: { type: 'string', maxLength: 240 }
          }
        }
      ],
      description: 'Optional bottom key-conclusion/guardrail bar displayed above the footer on content slides (string like "**切换底线**：..." or {label, text}). Distinct from takeaways[] used by layout="summary".'
    },
    appendix: { type: 'boolean', description: 'Mark slide as a backup appendix slide (numbered "附录 1 / K" separately from main deck "X / M").' },
    isAppendix: { type: 'boolean' },
    backup: { type: 'boolean' },
    tableStyle: { type: 'string', enum: [...PRESENTATION_STYLE_OPTIONS.tableStyle], description: 'Optional per-slide table styling ("clean" Huawei light-header, "executive", or "striped").' },
    footer: { type: 'string', maxLength: 120 },
    notes: { type: 'string', maxLength: 2000 },
    author: { type: 'string', maxLength: 100 },
    date: { type: 'string', maxLength: 60 },
    tags: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 40 } },
    lead: { type: 'string', maxLength: 240 },
    body: { type: 'string', maxLength: 500, description: 'Main paragraph text for layout="bullets" (when bullets[] is omitted).' },
    bullets: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 240 }, description: 'Bullet list for layout="bullets" (or optional notes on metrics/chart/diagram).' },
    topBullets: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 220 }, description: 'Unboxed top key-point band displayed ABOVE the middle diagram/table/comparison (Huawei 3-band layout: 上要点 + 中图/表 + 下要点).' },
    topPoints: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 220 }, description: 'Alias for topBullets.' },
    bottomBullets: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 220 }, description: 'Unboxed bottom supporting/conclusion key-point band displayed BELOW the middle diagram/table/comparison.' },
    bottomPoints: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 220 }, description: 'Alias for bottomBullets.' },
    insights: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 200 }, description: 'Optional insight bullets for layout="chart" or layout="diagram".' },
    takeaways: {
      type: 'array',
      maxItems: 6,
      description: 'For layout="summary": required list of 1-6 key takeaway points (strings or {title, detail} objects).',
      items: {
        anyOf: [
          { type: 'string', maxLength: 220 },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              title: { type: 'string', maxLength: 100 },
              heading: { type: 'string', maxLength: 100 },
              label: { type: 'string', maxLength: 100 },
              name: { type: 'string', maxLength: 100 },
              subtitle: { type: 'string', maxLength: 180 },
              detail: { type: 'string', maxLength: 220 },
              body: { type: 'string', maxLength: 220 },
              description: { type: 'string', maxLength: 220 },
              text: { type: 'string', maxLength: 220 },
              note: { type: 'string', maxLength: 220 }
            }
          }
        ]
      }
    },
    summary: { type: 'string', maxLength: 260, description: 'Optional bottom summary bar for layout="table" (for layout="summary", put key points in takeaways[]).' },
    cta: { type: 'string', maxLength: 240, description: 'Optional next-step / call-to-action text shown in the right highlight panel on layout="summary".' },
    callout: calloutSchema,
    highlight: {
      type: 'object',
      additionalProperties: false,
      description: 'Optional right-side highlight/action panel for layout="summary". Prefer pairing body with 2-4 concrete bullets for executive action checklists.',
      properties: {
        title: { type: 'string', maxLength: 80 },
        heading: { type: 'string', maxLength: 80 },
        label: { type: 'string', maxLength: 80 },
        name: { type: 'string', maxLength: 80 },
        subtitle: { type: 'string', maxLength: 160 },
        badge: { type: 'string', maxLength: 32 },
        tag: { type: 'string', maxLength: 32 },
        tone: toneSchema,
        emphasis: { type: 'boolean' },
        body: { type: 'string', maxLength: 260 },
        text: { type: 'string', maxLength: 260 },
        detail: { type: 'string', maxLength: 260 },
        description: { type: 'string', maxLength: 260 },
        bullets: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 180 } },
        items: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 180 } }
      }
    },
    items: {
      type: 'array',
      maxItems: 8,
      description: 'For layout="agenda" or layout="qa-grid": list of agenda items or Q&A cards ({question/q, answer/a, badge?, tag?, tone?}).',
      items: {
        anyOf: [
          { type: 'string', maxLength: 240 },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              number: { type: 'string', maxLength: 12 },
              badge: { type: 'string', maxLength: 28 },
              tag: { type: 'string', maxLength: 48 },
              ref: { type: 'string', maxLength: 48 },
              pageRange: { type: 'string', maxLength: 32, description: 'For layout="agenda": optional right-aligned page range badge (e.g. "P3–P4").' },
              pages: { type: 'string', maxLength: 32 },
              source: { type: 'string', maxLength: 48 },
              tone: toneSchema,
              question: { type: 'string', maxLength: 120 },
              q: { type: 'string', maxLength: 120 },
              answer: { type: 'string', maxLength: 220 },
              a: { type: 'string', maxLength: 220 },
              title: { type: 'string', maxLength: 120 },
              heading: { type: 'string', maxLength: 120 },
              label: { type: 'string', maxLength: 120 },
              name: { type: 'string', maxLength: 120 },
              subtitle: { type: 'string', maxLength: 180 },
              detail: { type: 'string', maxLength: 220 },
              description: { type: 'string', maxLength: 220 },
              body: { type: 'string', maxLength: 220 },
              text: { type: 'string', maxLength: 220 },
              note: { type: 'string', maxLength: 220 }
            }
          }
        ]
      }
    },
    leftHeading: { type: 'string', maxLength: 60, description: 'For layout="comparison": left column header.' },
    rightHeading: { type: 'string', maxLength: 60, description: 'For layout="comparison": right column header.' },
    leftTone: toneSchema,
    rightTone: toneSchema,
    leftMark: { type: 'string', maxLength: 16, description: 'For layout="comparison": left icon/mark (default check/✓).' },
    rightMark: { type: 'string', maxLength: 16, description: 'For layout="comparison": right icon/mark (default x/✕).' },
    pairs: {
      type: 'array',
      minItems: 2,
      maxItems: 6,
      description: 'For layout="comparison": 2-6 paired comparison rows ({topic, left, leftDetail?, right, rightDetail?}).',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          topic: { type: 'string', maxLength: 40 },
          dimension: { type: 'string', maxLength: 40 },
          label: { type: 'string', maxLength: 40 },
          title: { type: 'string', maxLength: 40 },
          left: { type: 'string', maxLength: 110 },
          leftTitle: { type: 'string', maxLength: 110 },
          leftDetail: { type: 'string', maxLength: 120 },
          right: { type: 'string', maxLength: 110 },
          rightTitle: { type: 'string', maxLength: 110 },
          rightDetail: { type: 'string', maxLength: 120 },
          do: { type: 'string', maxLength: 110 },
          dont: { type: 'string', maxLength: 110 },
          pro: { type: 'string', maxLength: 110 },
          con: { type: 'string', maxLength: 110 }
        }
      }
    },
    metrics: {
      type: 'array',
      maxItems: 4,
      description: 'For layout="metrics": required list of 1-4 KPI cards ({value, label/title, detail?}).',
      items: {
        type: 'object',
        required: ['value'],
        additionalProperties: false,
        properties: {
          value: { type: ['string', 'number'], maxLength: 40 },
          unit: { type: 'string', maxLength: 24 },
          label: { type: 'string', maxLength: 100 },
          title: { type: 'string', maxLength: 100 },
          name: { type: 'string', maxLength: 100 },
          subtitle: { type: 'string', maxLength: 140 },
          badge: { type: 'string', maxLength: 32 },
          tag: { type: 'string', maxLength: 32 },
          icon: { type: 'string', maxLength: 24 },
          tone: toneSchema,
          detail: { type: 'string', maxLength: 180 },
          note: { type: 'string', maxLength: 180 },
          description: { type: 'string', maxLength: 180 },
          body: { type: 'string', maxLength: 180 },
          text: { type: 'string', maxLength: 180 },
          delta: { type: 'string', maxLength: 32, description: 'Optional delta/target indicator (e.g. "+35%", "30% -> 100%", "P95 <=60ms").' },
          trend: { type: 'string', enum: ['up', 'down', 'flat'], description: 'Optional trend direction for delta styling.' },
          emphasis: { type: 'boolean', description: 'Optional focal accent highlight for the most critical KPI card.' }
        }
      }
    },
    verdict: { type: 'string', maxLength: 280, description: 'For layout="executive-summary": top core conclusion / SCQA verdict banner.' },
    verdictLabel: { type: 'string', maxLength: 24, description: 'For layout="executive-summary": short pill label inside the top verdict banner (default "核心结论").' },
    decision: calloutSchema,
    pillars: {
      type: 'array',
      minItems: 2,
      maxItems: 4,
      description: 'For layout="executive-summary": 2-4 MECE supporting pillars ({badge?, title, metric?, detail?, bullets?, tone?, emphasis?}).',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          badge: { type: 'string', maxLength: 24 },
          number: { type: 'string', maxLength: 24 },
          tag: { type: 'string', maxLength: 24 },
          title: { type: 'string', maxLength: 90 },
          heading: { type: 'string', maxLength: 90 },
          label: { type: 'string', maxLength: 90 },
          name: { type: 'string', maxLength: 90 },
          metric: { type: 'string', maxLength: 36 },
          value: { type: 'string', maxLength: 36 },
          kpi: { type: 'string', maxLength: 36 },
          detail: { type: 'string', maxLength: 220 },
          body: { type: 'string', maxLength: 220 },
          description: { type: 'string', maxLength: 220 },
          subtitle: { type: 'string', maxLength: 220 },
          text: { type: 'string', maxLength: 220 },
          bullets: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 140 } },
          items: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 140 } },
          points: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 140 } },
          tone: toneSchema,
          emphasis: { type: 'boolean' }
        }
      }
    },
    phases: {
      type: 'array',
      minItems: 1,
      maxItems: 6,
      description: 'For layout="roadmap": 2-6 time phases / quarters (strings or {label, subtitle?}). For layout="sequence": optional stage bands ({title, fromStep, toStep, tone?}) grouping consecutive 1-based message steps.',
      items: {
        anyOf: [
          { type: 'string', maxLength: 40 },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              label: { type: 'string', maxLength: 40 },
              title: { type: 'string', maxLength: 48 },
              name: { type: 'string', maxLength: 40 },
              quarter: { type: 'string', maxLength: 40 },
              subtitle: { type: 'string', maxLength: 60 },
              detail: { type: 'string', maxLength: 60 },
              period: { type: 'string', maxLength: 60 },
              date: { type: 'string', maxLength: 60 },
              fromStep: { type: 'integer', minimum: 1, maximum: 10 },
              toStep: { type: 'integer', minimum: 1, maximum: 10 },
              tone: toneSchema
            }
          }
        ]
      }
    },
    tracks: {
      type: 'array',
      minItems: 2,
      maxItems: 6,
      description: 'For layout="roadmap": 2-6 workstream swimlanes ({name, owner?, tone?, items: [{label, start, end?, detail?, milestone?, tone?}]}).',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', maxLength: 52 },
          title: { type: 'string', maxLength: 52 },
          label: { type: 'string', maxLength: 52 },
          owner: { type: 'string', maxLength: 36 },
          lead: { type: 'string', maxLength: 36 },
          raci: { type: 'string', maxLength: 36 },
          team: { type: 'string', maxLength: 36 },
          tone: toneSchema,
          items: {
            type: 'array',
            minItems: 1,
            maxItems: 8,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                label: { type: 'string', maxLength: 72 },
                title: { type: 'string', maxLength: 72 },
                name: { type: 'string', maxLength: 72 },
                detail: { type: 'string', maxLength: 80 },
                deliverable: { type: 'string', maxLength: 80 },
                note: { type: 'string', maxLength: 80 },
                start: { type: 'integer', minimum: 1, maximum: 6 },
                end: { type: 'integer', minimum: 1, maximum: 6 },
                phase: { type: 'integer', minimum: 1, maximum: 6 },
                milestone: { type: 'boolean' },
                tone: toneSchema
              }
            }
          }
        }
      }
    },
    quadrants: {
      type: 'array',
      minItems: 4,
      maxItems: 4,
      description: 'For layout="matrix": 4 quadrants in [topLeft, topRight, bottomLeft, bottomRight] order ({title, badge?, body?, items?, tone?, emphasis?}).',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          badge: { type: 'string', maxLength: 24 },
          tag: { type: 'string', maxLength: 24 },
          priority: { type: 'string', maxLength: 24 },
          title: { type: 'string', maxLength: 72 },
          heading: { type: 'string', maxLength: 72 },
          label: { type: 'string', maxLength: 72 },
          name: { type: 'string', maxLength: 72 },
          subtitle: { type: 'string', maxLength: 90 },
          body: { type: 'string', maxLength: 180 },
          detail: { type: 'string', maxLength: 180 },
          description: { type: 'string', maxLength: 180 },
          items: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 130 } },
          bullets: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 130 } },
          points: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 130 } },
          tone: toneSchema,
          emphasis: { type: 'boolean' }
        }
      }
    },
    xAxis: {
      anyOf: [
        { type: 'string', maxLength: 48 },
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            label: { type: 'string', maxLength: 48 },
            title: { type: 'string', maxLength: 48 },
            low: { type: 'string', maxLength: 28 },
            high: { type: 'string', maxLength: 28 }
          }
        }
      ],
      description: 'For layout="matrix": horizontal axis label and low/high pole markers.'
    },
    yAxis: {
      anyOf: [
        { type: 'string', maxLength: 48 },
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            label: { type: 'string', maxLength: 48 },
            title: { type: 'string', maxLength: 48 },
            low: { type: 'string', maxLength: 28 },
            high: { type: 'string', maxLength: 28 }
          }
        }
      ],
      description: 'For layout="matrix": vertical axis label and low/high pole markers.'
    },
    left: { ...columnSchema, description: 'Left column content (required for layout="two-column").' },
    right: { ...columnSchema, description: 'Right column content (required for layout="two-column").' },
    cards: {
      type: 'array',
      minItems: 2,
      maxItems: 4,
      description: 'For layout="cards": required list of 2-4 content cards.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          badge: { type: 'string', maxLength: 28 },
          number: { type: 'string', maxLength: 28 },
          tag: { type: 'string', maxLength: 36 },
          icon: { type: 'string', maxLength: 24 },
          tone: toneSchema,
          title: { type: 'string', maxLength: 90 },
          heading: { type: 'string', maxLength: 90 },
          label: { type: 'string', maxLength: 90 },
          name: { type: 'string', maxLength: 90 },
          subtitle: { type: 'string', maxLength: 160 },
          body: { type: 'string', maxLength: 260 },
          text: { type: 'string', maxLength: 260 },
          detail: { type: 'string', maxLength: 260 },
          description: { type: 'string', maxLength: 260 },
          bullets: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 120 } },
          items: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 120 } },
          emphasis: { type: 'boolean', description: 'Optional focal accent highlight (use selectively on 1-2 key cards only).' }
        }
      }
    },
    steps: {
      type: 'array',
      minItems: 2,
      maxItems: 5,
      description: 'For layout="flow": required list of 2-5 sequential process steps.',
      items: {
        anyOf: [
          { type: 'string', maxLength: 180 },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              label: { type: 'string', maxLength: 24 },
              number: { type: 'string', maxLength: 24 },
              badge: { type: 'string', maxLength: 28 },
              tag: { type: 'string', maxLength: 28 },
              tone: toneSchema,
              emphasis: { type: 'boolean' },
              title: { type: 'string', maxLength: 120 },
              heading: { type: 'string', maxLength: 120 },
              name: { type: 'string', maxLength: 120 },
              subtitle: { type: 'string', maxLength: 180 },
              detail: { type: 'string', maxLength: 240 },
              body: { type: 'string', maxLength: 240 },
              text: { type: 'string', maxLength: 240 },
              description: { type: 'string', maxLength: 240 }
            }
          }
        ]
      }
    },
    layers: {
      type: 'array',
      minItems: 2,
      maxItems: MAX_ARCHITECTURE_LAYERS,
      description: `For layout="architecture": 2-${MAX_ARCHITECTURE_LAYERS} top-to-bottom architectural tiers. Each tier accepts either flat nodes[] (1-8 items, optional columns) OR domain-grouped groups[] (1-5 functional/business domain boxes, each with title + 1-8 nodes, ideal for 应用架构图). Layers with groups automatically receive proportionally taller height.`,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', maxLength: 64 },
          title: { type: 'string', minLength: 1, maxLength: 120 },
          name: { type: 'string', maxLength: 120 },
          label: { type: 'string', maxLength: 120 },
          subtitle: { type: 'string', maxLength: 80, description: 'Optional short role/responsibility subtitle under the tier title.' },
          description: { type: 'string', maxLength: 80 },
          role: { type: 'string', maxLength: 80 },
          badge: { type: 'string', maxLength: 36 },
          tone: toneSchema,
          weight: { type: 'number', exclusiveMinimum: 0, maximum: 3.5, description: 'Optional relative vertical height weight (auto-calculated from rows/groups when omitted).' },
          columns: { type: 'integer', minimum: 1, maximum: 6, description: 'Optional column count to wrap flat nodes into a clean multi-row grid.' },
          groups: {
            type: 'array',
            minItems: 1,
            maxItems: 5,
            description: 'Optional functional/business domain sub-containers inside this layer (e.g. 交易域/用户域/供应链域), each holding 1-8 application cards.',
            items: archGroupSchema
          },
          domains: {
            type: 'array',
            minItems: 1,
            maxItems: 5,
            description: 'Alias for groups.',
            items: archGroupSchema
          },
          nodes: {
            type: 'array',
            minItems: 1,
            maxItems: 8,
            items: archNodeItemSchema
          }
        }
      }
    },
    leftSidebar: {
      ...archSidebarSchema,
      description: 'Optional left vertical cross-cutting pillar (e.g. 集成与标准规范 / 研发效能体系) for dual-wing enterprise layout="architecture".'
    },
    sidebar: {
      ...archSidebarSchema,
      description: 'Optional right vertical cross-cutting pillar (e.g. 安全与合规 / 运维与可观测) for layout="architecture".'
    },
    rightSidebar: {
      ...archSidebarSchema,
      description: 'Alias for sidebar (right cross-cutting pillar).'
    },
    legend: {
      type: 'array',
      maxItems: 6,
      description: 'Optional top-right architecture legend items (e.g. [{label: "新建", tone: "rose"}, {label: "升级", tone: "amber"}, {label: "已有", tone: "emerald"}, {label: "异步事件", tone: "secondary", style: "dashed"}]).',
      items: {
        anyOf: [
          { type: 'string', minLength: 1, maxLength: 32 },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              label: { type: 'string', minLength: 1, maxLength: 32 },
              title: { type: 'string', maxLength: 32 },
              name: { type: 'string', maxLength: 32 },
              tone: toneSchema,
              style: { type: 'string', maxLength: 16, description: 'solid (color swatch) or dashed (async arrow swatch).' },
              type: { type: 'string', maxLength: 16 },
              dashed: { type: 'boolean' }
            }
          }
        ]
      }
    },
    flowDirection: {
      type: 'string',
      enum: ['down', 'up', 'bidirectional', 'none'],
      description: 'For layout="architecture" when edges[] is omitted: direction of subtle inter-layer flow connectors (default "down"; set "none" to hide).'
    },
    direction: {
      type: 'string',
      maxLength: 16,
      description: 'Flow direction for layout="flowchart": LR (left-to-right, default) or TB (top-to-bottom).'
    },
    lanes: {
      type: 'array',
      maxItems: 4,
      items: { type: 'string', maxLength: 60 },
      description: 'Optional swimlane labels for layout="flowchart".'
    },
    groups: {
      type: 'array',
      maxItems: 6,
      description: 'Outer container boxes wrapping related inner step/decision nodes in layout="flowchart" (or actor domain alias in layout="sequence").',
      items: diagramGroupSchema
    },
    actorGroups: {
      type: 'array',
      maxItems: 4,
      description: 'Outer domain/subsystem container boxes wrapping related participant actors in layout="sequence".',
      items: diagramGroupSchema
    },
    nodes: {
      type: 'array',
      minItems: 2,
      maxItems: 12,
      description: 'For layout="flowchart": typed nodes (start, process, decision diamond, io/data, end).',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', maxLength: 64 },
          label: { type: 'string', maxLength: 120 },
          title: { type: 'string', maxLength: 120 },
          name: { type: 'string', maxLength: 120 },
          detail: { type: 'string', maxLength: 160 },
          description: { type: 'string', maxLength: 160 },
          subtitle: { type: 'string', maxLength: 160 },
          role: { type: 'string', maxLength: 160 },
          kind: { type: 'string', maxLength: 32, description: 'Flow node kind: start, end, process, decision, io, or data.' },
          shape: { type: 'string', maxLength: 32, description: 'Alias for kind.' },
          type: { type: 'string', maxLength: 32, description: 'Alias for kind.' },
          badge: { type: 'string', maxLength: 32 },
          tag: { type: 'string', maxLength: 32 },
          lane: { type: 'string', maxLength: 60 },
          group: { type: 'string', maxLength: 60, description: 'Optional outer container group name for hierarchical flowchart grouping.' },
          stage: { type: 'string', maxLength: 60 },
          domain: { type: 'string', maxLength: 60 },
          phase: { type: 'string', maxLength: 60 },
          tone: toneSchema,
          emphasis: { type: 'boolean' }
        }
      }
    },
    edges: {
      type: 'array',
      maxItems: 18,
      description: 'Directed connectors between node/layer/sidebar ids for layout="architecture" or layout="flowchart".',
      items: edgeSchema
    },
    actors: {
      type: 'array',
      minItems: 2,
      maxItems: 6,
      description: 'For layout="sequence": participants/lifelines (string or object with label/name/title, optional id, detail/role/description, group, tone).',
      items: {
        anyOf: [
          { type: 'string', minLength: 1, maxLength: 120 },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', maxLength: 64 },
              label: { type: 'string', maxLength: 120 },
              name: { type: 'string', maxLength: 120 },
              title: { type: 'string', maxLength: 120 },
              detail: { type: 'string', maxLength: 160 },
              role: { type: 'string', maxLength: 160 },
              description: { type: 'string', maxLength: 160 },
              subtitle: { type: 'string', maxLength: 160 },
              group: { type: 'string', maxLength: 60, description: 'Optional outer domain/subsystem container name wrapping related actors.' },
              domain: { type: 'string', maxLength: 60 },
              subsystem: { type: 'string', maxLength: 60 },
              kind: { type: 'string', maxLength: 32 },
              shape: { type: 'string', maxLength: 32 },
              type: { type: 'string', maxLength: 32 },
              badge: { type: 'string', maxLength: 32 },
              tag: { type: 'string', maxLength: 32 },
              tone: toneSchema,
              emphasis: { type: 'boolean' }
            }
          }
        ]
      }
    },
    messages: {
      type: 'array',
      minItems: 1,
      maxItems: 10,
      description: 'For layout="sequence": ordered numbered interaction arrows between actors.',
      items: {
        type: 'object',
        required: ['from', 'to'],
        additionalProperties: false,
        properties: {
          from: { type: 'string', minLength: 1, maxLength: 64 },
          to: { type: 'string', minLength: 1, maxLength: 64 },
          label: { type: 'string', maxLength: 160 },
          text: { type: 'string', maxLength: 160 },
          detail: { type: 'string', maxLength: 160 },
          note: { type: 'string', maxLength: 160 },
          style: { type: 'string', maxLength: 32, description: 'Optional arrow style: solid or dashed.' },
          type: { type: 'string', maxLength: 32, description: 'Optional alias for arrow style (e.g. dashed, async).' },
          dashed: { type: 'boolean' },
          async: { type: 'boolean' },
          tone: toneSchema,
          bidirectional: { type: 'boolean' }
        }
      }
    },
    svg: {
      type: 'string',
      maxLength: 65536,
      description: 'For layout="diagram": self-contained offline <svg>...</svg> markup (no scripts/external URLs) rasterized at 2x DPI into PPTX.'
    },
    canvas: freeformCanvasSchema,
    elements: {
      type: 'array',
      minItems: 1,
      maxItems: 36,
      description: 'For layout="freeform": 100% native editable 2D PPT shapes, containers, text labels, and connectors (preferred for Sketch-to-PPT reproduction).',
      items: freeformElementSchema
    },
    caption: {
      type: 'string',
      maxLength: 140,
      description: 'Optional caption beneath the diagram for layout="diagram".'
    },
    columns: { type: 'array', minItems: 2, maxItems: 8, items: { type: 'string', maxLength: 60 }, description: 'For layout="table": required list of >=2 column headers.' },
    colWidths: { type: 'array', minItems: 2, maxItems: 8, items: { type: 'number', exclusiveMinimum: 0 }, description: 'Optional relative column width weights for layout="table" (must match columns.length).' },
    rows: {
      type: 'array',
      minItems: 1,
      maxItems: 12,
      description: 'For layout="table": required list of >=1 data rows matching columns. Cells accept multi-line strings ("**标题**\\n• 要点") or {title?, text?, bullets?} objects.',
      items: {
        type: 'array',
        maxItems: 8,
        items: tableCellSchema
      }
    },
    stages: {
      type: 'array',
      minItems: 2,
      maxItems: 5,
      description: 'For layout="topology": 2-5 left-to-right horizontal domain containers ({id?, badge?, title, subtitle?, tone?, borderStyle?, weight?, columns?, nodes[]}).',
      items: topoStageSchema
    },
    bottomBar: {
      ...topoBottomBarSchema,
      description: 'Optional cross-cutting bottom bar under stages in layout="topology" (e.g. cryptographic verification layer).'
    },
    chart: {
      type: 'object',
      required: ['categories', 'series'],
      additionalProperties: false,
      description: 'For layout="chart": required chart config ({type, title?, categories, series}). Use ONLY when numeric data proves a real comparison, trend, or distribution—avoid vanity directory/file-count bar charts or extreme-skew (>6x) single-series charts that flatten smaller bars (use architecture, custom SVG diagram, or table instead). Pair with 3+ concise insights and a callout.',
      properties: {
        type: { type: 'string', enum: ['bar', 'horizontal-bar', 'stacked-bar', 'line', 'pie', 'doughnut'] },
        title: { type: 'string', maxLength: 80 },
        unit: { type: 'string', maxLength: 20, description: 'Optional unit suffix shown in chart title/doughnut center (e.g. "亿元", "%", "ms").' },
        categories: { type: 'array', minItems: 2, maxItems: 12, items: { type: 'string', maxLength: 48 } },
        series: {
          type: 'array',
          minItems: 1,
          maxItems: 4,
          items: {
            type: 'object',
            required: ['values'],
            additionalProperties: false,
            properties: {
              name: { type: 'string', maxLength: 48 },
              values: { type: 'array', minItems: 2, maxItems: 12, items: { type: 'number' } }
            }
          }
        }
      }
    },
    sources: {
      type: 'array',
      minItems: 1,
      maxItems: MAX_SOURCES,
      description: `For layout="sources": required list of 1-${MAX_SOURCES} reference sources (strings or {label/title, ref/path/url, note?}; >8 auto-formats into 2 columns; split across two sources slides if >${MAX_SOURCES}).`,
      items: {
        anyOf: [
          { type: 'string', maxLength: 260 },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              label: { type: 'string', maxLength: 140 },
              title: { type: 'string', maxLength: 140 },
              heading: { type: 'string', maxLength: 140 },
              name: { type: 'string', maxLength: 140 },
              ref: { type: 'string', maxLength: 260 },
              path: { type: 'string', maxLength: 260 },
              url: { type: 'string', maxLength: 260 },
              note: { type: 'string', maxLength: 180 },
              description: { type: 'string', maxLength: 180 },
              detail: { type: 'string', maxLength: 180 },
              body: { type: 'string', maxLength: 180 },
              date: { type: 'string', maxLength: 60 },
              type: { type: 'string', maxLength: 40 }
            }
          }
        ]
      }
    },
    grid: {
      type: 'object',
      additionalProperties: false,
      description: 'Optional grid options for layout="composite" (12-column grid, 1-4 rows).',
      properties: {
        cols: { type: 'integer', minimum: 12, maximum: 12 },
        rowWeights: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'number', exclusiveMinimum: 0 } },
        rowHeights: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'number', exclusiveMinimum: 0 } }
      }
    },
    zones: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      description: 'For layout="composite": 1-8 grid zones on a 12-column canvas (row 1..4, col 1..12, colSpan 1..12, rowSpan 1..3). Supported kinds: kpi-strip (metrics[]), topology (stages[], bottomBar?, edges?), architecture (layers[], edges?), flowchart (nodes[], edges[]), sequence (actors[], messages[]), layers (layers[]), table (columns/rows), chart (chart), svg (svg), steps (steps[]), bullets (body/bullets[]), callout (body/badge).',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', maxLength: 40 },
          kind: { type: 'string', maxLength: 24 },
          type: { type: 'string', maxLength: 24 },
          row: { type: 'integer', minimum: 1, maximum: 4 },
          col: { type: 'integer', minimum: 1, maximum: 12 },
          colSpan: { type: 'integer', minimum: 1, maximum: 12 },
          span: { type: 'integer', minimum: 1, maximum: 12 },
          rowSpan: { type: 'integer', minimum: 1, maximum: 3 },
          title: { type: 'string', maxLength: 100 },
          heading: { type: 'string', maxLength: 100 },
          subtitle: { type: 'string', maxLength: 140 },
          badge: { type: 'string', maxLength: 32 },
          tag: { type: 'string', maxLength: 32 },
          tone: toneSchema,
          emphasis: { type: 'boolean' },
          framed: { type: 'boolean', description: 'Opt-in outer border frame on huaweiClean bullets zones (default false — unboxed clean text).' },
          body: { type: 'string', maxLength: 320 },
          text: { type: 'string', maxLength: 320 },
          detail: { type: 'string', maxLength: 320 },
          bullets: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 200 } },
          items: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 200 } },
          metrics: {
            type: 'array',
            minItems: 1,
            maxItems: 4,
            items: {
              type: 'object',
              required: ['value'],
              additionalProperties: false,
              properties: {
                value: { type: ['string', 'number'], maxLength: 40 },
                unit: { type: 'string', maxLength: 16 },
                label: { type: 'string', maxLength: 80 },
                title: { type: 'string', maxLength: 80 },
                detail: { type: 'string', maxLength: 100 },
                delta: { type: 'string', maxLength: 28 },
                trend: { type: 'string', enum: ['up', 'down', 'flat'] },
                badge: { type: 'string', maxLength: 24 },
                tone: toneSchema,
                emphasis: { type: 'boolean' }
              }
            }
          },
          columns: { type: 'array', minItems: 2, maxItems: 7, items: { type: 'string', maxLength: 50 } },
          colWidths: { type: 'array', minItems: 2, maxItems: 7, items: { type: 'number', exclusiveMinimum: 0 } },
          tableStyle: { type: 'string', enum: [...PRESENTATION_STYLE_OPTIONS.tableStyle] },
          rows: {
            type: 'array',
            minItems: 1,
            maxItems: 8,
            items: {
              type: 'array',
              maxItems: 7,
              items: tableCellSchema
            }
          },
          stages: { type: 'array', minItems: 2, maxItems: 5, items: topoStageSchema },
          bottomBar: topoBottomBarSchema,
          legend: { type: 'array', maxItems: 6, items: strictLegendItemSchema },
          leftSidebar: archSidebarSchema,
          sidebar: archSidebarSchema,
          flowDirection: { type: 'string', maxLength: 16 },
          direction: { type: 'string', enum: ['LR', 'TB'] },
          lanes: { type: 'array', maxItems: 4, items: { type: 'string', maxLength: 60 } },
          groups: { type: 'array', maxItems: 6, items: diagramGroupSchema },
          actorGroups: { type: 'array', maxItems: 4, items: diagramGroupSchema },
          nodes: { type: 'array', minItems: 2, maxItems: 12, items: strictFlowNodeSchema },
          edges: { type: 'array', maxItems: 18, items: edgeSchema },
          actors: { type: 'array', minItems: 2, maxItems: 6, items: strictSeqActorSchema },
          messages: { type: 'array', minItems: 1, maxItems: 10, items: strictSeqMessageSchema },
          phases: {
            type: 'array',
            maxItems: 6,
            items: {
              type: 'object',
              required: ['title', 'fromStep', 'toStep'],
              additionalProperties: false,
              properties: {
                title: { type: 'string', minLength: 1, maxLength: 48 },
                fromStep: { type: 'integer', minimum: 1, maximum: 10 },
                toStep: { type: 'integer', minimum: 1, maximum: 10 },
                tone: toneSchema
              }
            }
          },
          layers: {
            type: 'array',
            minItems: 2,
            maxItems: 7,
            items: strictArchLayerSchema
          },
          svg: { type: 'string', maxLength: 65536 },
          canvas: freeformCanvasSchema,
          elements: { type: 'array', minItems: 1, maxItems: 36, items: freeformElementSchema },
          caption: { type: 'string', maxLength: 100 },
          chart: {
            type: 'object',
            required: ['categories', 'series'],
            additionalProperties: false,
            properties: {
              type: { type: 'string', enum: ['bar', 'horizontal-bar', 'stacked-bar', 'line', 'pie', 'doughnut'] },
              title: { type: 'string', maxLength: 70 },
              unit: { type: 'string', maxLength: 20 },
              categories: { type: 'array', minItems: 2, maxItems: 10, items: { type: 'string', maxLength: 40 } },
              series: {
                type: 'array',
                minItems: 1,
                maxItems: 4,
                items: {
                  type: 'object',
                  required: ['values'],
                  additionalProperties: false,
                  properties: {
                    name: { type: 'string', maxLength: 40 },
                    values: { type: 'array', minItems: 2, maxItems: 10, items: { type: 'number' } }
                  }
                }
              }
            }
          },
          steps: {
            type: 'array',
            minItems: 2,
            maxItems: 5,
            items: {
              anyOf: [
                { type: 'string', maxLength: 90 },
                {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    label: { type: 'string', maxLength: 16 },
                    title: { type: 'string', maxLength: 80 },
                    detail: { type: 'string', maxLength: 120 },
                    tone: toneSchema,
                    emphasis: { type: 'boolean' }
                  }
                }
              ]
            }
          }
        }
      }
    }
  }
};

const hexColorSchema = { type: 'string', pattern: '^#?[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?$', maxLength: 7 };

export const customThemeSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'Custom brand or reference-file palette and typography (hex colors, optional distinct cover palette, and CJK/Latin font faces).',
  properties: {
    id: { type: 'string', maxLength: 48 },
    name: { type: 'string', maxLength: 80 },
    bg: hexColorSchema,
    surface: hexColorSchema,
    surfaceAlt: hexColorSchema,
    border: hexColorSchema,
    title: hexColorSchema,
    body: hexColorSchema,
    muted: hexColorSchema,
    accent: hexColorSchema,
    accentSecondary: hexColorSchema,
    accentSoft: hexColorSchema,
    tableHeaderBg: hexColorSchema,
    diagramEdgeColor: hexColorSchema,
    coverBg: hexColorSchema,
    coverSurface: hexColorSchema,
    coverBorder: hexColorSchema,
    coverTitle: hexColorSchema,
    coverBody: hexColorSchema,
    coverMuted: hexColorSchema,
    coverAccent: hexColorSchema,
    chartColors: { type: 'array', minItems: 1, maxItems: 6, items: hexColorSchema },
    isDark: { type: 'boolean' },
    fontCjk: { type: 'string', maxLength: 64 },
    fontLatin: { type: 'string', maxLength: 64 }
  }
};

const styleSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'Visual chrome, corner geometry, header/cover pattern, card border style, and information density.',
  properties: {
    cornerStyle: { type: 'string', enum: [...PRESENTATION_STYLE_OPTIONS.cornerStyle] },
    headerStyle: { type: 'string', enum: [...PRESENTATION_STYLE_OPTIONS.headerStyle] },
    coverStyle: { type: 'string', enum: [...PRESENTATION_STYLE_OPTIONS.coverStyle] },
    cardStyle: { type: 'string', enum: [...PRESENTATION_STYLE_OPTIONS.cardStyle] },
    density: { type: 'string', enum: [...PRESENTATION_STYLE_OPTIONS.density] },
    tableStyle: { type: 'string', enum: [...PRESENTATION_STYLE_OPTIONS.tableStyle] },
    footerRule: { type: 'boolean' },
    showPageNumber: { type: 'boolean' }
  }
};

const inspectSketchInputSchema = {
  type: 'object',
  required: ['path'],
  additionalProperties: false,
  properties: {
    path: {
      type: 'string',
      minLength: 1,
      maxLength: 512,
      description: 'Workspace or authorized path to a sketch/whiteboard/wireframe image (.png, .jpg, .jpeg, .webp, .gif).'
    },
    focus: {
      type: 'string',
      maxLength: 600,
      description: 'Optional user instructions or domain hints to guide shape/label/arrow extraction.'
    }
  }
};

const inspectStyleInputSchema = {
  type: 'object',
  required: ['path'],
  additionalProperties: false,
  properties: {
    path: {
      type: 'string',
      minLength: 1,
      maxLength: 512,
      description: 'Path to a reference file (.pptx, .potx, .html, .css, .json, .md, .txt, .js, .mjs) whose visual style, palette, fonts, chrome, and sample structure should be extracted.'
    }
  }
};

const themeNameSchema = {
  type: 'string',
  enum: [...Object.keys(PRESENTATION_THEMES), ...Object.keys(PRESENTATION_THEME_ALIASES)]
};

const buildInputSchema = {
  type: 'object',
  required: ['path', 'deck'],
  additionalProperties: false,
  properties: {
    path: {
      type: 'string',
      minLength: 6,
      maxLength: 512,
      description: 'Workspace-relative output path ending with .pptx (e.g. "overview.pptx", or inside an existing workspace directory such as "docs/overview.pptx"). When this file already exists before the current run and overwrite is not true, a new versioned file (e.g. "overview-v2.pptx") is automatically created instead of replacing the original.'
    },
    referenceStylePath: {
      type: 'string',
      minLength: 1,
      maxLength: 512,
      description: 'Optional path to a reference file (.pptx, .potx, .html, .css, .json, .md, .txt, .js, .mjs) whose extracted palette, typography, and chrome style are automatically applied as the base style (explicit deck.customTheme / deck.style fields override it).'
    },
    theme: {
      ...themeNameSchema,
      description: `Optional top-level alias for deck.theme (defaults to "${DEFAULT_THEME}" Huawei executive style when omitted; deck.theme takes precedence if both are provided).`
    },
    customTheme: customThemeSchema,
    style: styleSchema,
    deck: {
      type: 'object',
      required: ['title', 'slides'],
      additionalProperties: false,
      description: 'Structured Deck Spec JSON.',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 180 },
        subtitle: { type: 'string', maxLength: 240 },
        tagline: { type: 'string', maxLength: 240, description: 'Optional alias for deck.subtitle.' },
        theme: {
          ...themeNameSchema,
          description: `Optional built-in theme name or alias (defaults to "${DEFAULT_THEME}" Huawei executive style unless another theme, customTheme, or referenceStylePath is specified).`
        },
        customTheme: customThemeSchema,
        style: styleSchema,
        author: { type: 'string', maxLength: 100 },
        date: { type: 'string', maxLength: 60 },
        footer: { type: 'string', maxLength: 120 },
        classification: { type: 'string', maxLength: 32, description: 'Optional document security classification (e.g. "内部公开", "秘密") shown on cover and footer prefix.' },
        securityLevel: { type: 'string', maxLength: 32 },
        confidentiality: { type: 'string', maxLength: 32 },
        proposalType: { type: 'string', enum: [...PROPOSAL_TYPES], description: 'Proposal archetype used by the anti-rudimentary depth gate (technical, sp-bp, client-solution, review-plan, general).' },
        allowSimpleDraft: { type: 'boolean', description: 'Explicit opt-in when the user deliberately instructs skipping detail excavation and generating a simplified draft anyway.' },
        allowImplementationPlan: { type: 'boolean', description: 'Set true when an annual work plan or schedule slide is explicitly required on Huawei themes.' },
        slides: { type: 'array', minItems: 1, maxItems: 40, items: slideSchema }
      }
    },
    previewHtmlPath: {
      type: 'string',
      minLength: 6,
      maxLength: 512,
      description: 'Optional workspace-relative .html path to save the 16:9 HTML preview alongside the .pptx.'
    },
    checkLayout: {
      type: 'boolean',
      description: 'Run static layout audit and Playwright 16:9 DOM overflow/overlap check (default: true).'
    },
    overwrite: {
      type: 'boolean',
      description: 'Default false: preserve any pre-existing file by automatically creating a new versioned filename (e.g. name-v2.pptx, name-v3.pptx). Set true ONLY when the user explicitly asks to overwrite/replace the original file in place.'
    }
  }
};

const slidePatchFieldsSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...slideSchema.properties
  }
};

const deckMetaPatchSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 180 },
    subtitle: { type: 'string', maxLength: 240 },
    tagline: { type: 'string', maxLength: 240 },
    theme: themeNameSchema,
    customTheme: customThemeSchema,
    style: styleSchema,
    author: { type: 'string', maxLength: 100 },
    date: { type: 'string', maxLength: 60 },
    footer: { type: 'string', maxLength: 120 },
    classification: { type: 'string', maxLength: 32 },
    securityLevel: { type: 'string', maxLength: 32 },
    confidentiality: { type: 'string', maxLength: 32 },
    proposalType: { type: 'string', enum: [...PROPOSAL_TYPES] },
    allowSimpleDraft: { type: 'boolean' },
    allowImplementationPlan: { type: 'boolean' }
  }
};

const edgeSelectorSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    index: { type: 'integer', minimum: 0, maximum: 64, description: '0-based edge index (matching diagramSummary.edges[].index).' },
    from: { type: 'string', minLength: 1, maxLength: 120, description: 'Source node id or label.' },
    to: { type: 'string', minLength: 1, maxLength: 120, description: 'Target node id or label.' },
    label: { type: 'string', maxLength: 120 }
  }
};

const messageSelectorSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    step: { type: 'integer', minimum: 1, maximum: 64, description: '1-based sequence step number (matching diagramSummary.messages[].step).' },
    index: { type: 'integer', minimum: 0, maximum: 64, description: '0-based message index.' },
    from: { type: 'string', minLength: 1, maxLength: 120 },
    to: { type: 'string', minLength: 1, maxLength: 120 },
    label: { type: 'string', maxLength: 160 }
  }
};

export const diagramPatchSchema = {
  type: 'object',
  additionalProperties: false,
  description: 'Surgical diagram edits for architecture, topology, flowchart, sequence, custom SVG diagram slides, or embedded diagram zones inside layout="composite".',
  properties: {
    zoneId: { type: 'string', maxLength: 40, description: 'Optional target zone id when patching a diagram zone inside layout="composite".' },
    direction: { type: 'string', enum: ['LR', 'TB'], description: 'Update flowchart direction.' },
    groups: { type: 'array', maxItems: 6, items: diagramGroupSchema, description: 'Replace flowchart outer container boxes wrapping inner nodes.' },
    actorGroups: { type: 'array', maxItems: 4, items: diagramGroupSchema, description: 'Replace sequence outer domain container boxes wrapping inner actors.' },
    updateNodes: {
      type: 'array',
      maxItems: 24,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', maxLength: 64, description: 'Target node id (or match by matchLabel).' },
          matchLabel: { type: 'string', maxLength: 120, description: 'Match existing node by its current label when id is omitted.' },
          newId: { type: 'string', maxLength: 64 },
          label: { type: 'string', maxLength: 120 },
          detail: { type: 'string', maxLength: 180 },
          kind: { type: 'string', maxLength: 32 },
          tone: toneSchema,
          lane: { type: 'string', maxLength: 60 },
          group: { type: 'string', maxLength: 60 },
          emphasis: { type: 'boolean' },
          tag: { type: 'string', maxLength: 32 },
          status: { type: 'string', maxLength: 18 },
          bullets: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 110 } },
          shape: { type: 'string', maxLength: 32, description: 'Freeform only: native PPT shape primitive.' },
          x: { type: 'number', description: 'Freeform only: canvas X coordinate.' },
          y: { type: 'number', description: 'Freeform only: canvas Y coordinate.' },
          w: { type: 'number', exclusiveMinimum: 0, description: 'Freeform only: canvas width.' },
          h: { type: 'number', exclusiveMinimum: 0, description: 'Freeform only: canvas height.' },
          fill: { type: 'string', maxLength: 16 },
          stroke: { type: 'string', maxLength: 16 },
          textColor: { type: 'string', maxLength: 16 },
          borderStyle: { type: 'string', enum: ['solid', 'dashed', 'dotted', 'none'] },
          borderWidth: { type: 'number', minimum: 0.4, maximum: 4 },
          align: { type: 'string', enum: ['left', 'center', 'right'] },
          fontSize: { type: 'number', minimum: 7, maximum: 28 },
          rotation: { type: 'number', minimum: -360, maximum: 360 },
          zIndex: { type: 'number', minimum: -100, maximum: 200 },
          layerIndex: { type: 'integer', minimum: 0, maximum: 10, description: 'Architecture only: move node to this 0-based layer index.' },
          layerId: { type: 'string', maxLength: 64, description: 'Architecture only: move node to layer matching this id or title.' },
          stageIndex: { type: 'integer', minimum: 0, maximum: 4, description: 'Topology only: move node to this 0-based stage index.' },
          stageId: { type: 'string', maxLength: 64, description: 'Topology only: move node to stage matching this id or title.' }
        }
      }
    },
    addNodes: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', maxLength: 64 },
          label: { type: 'string', minLength: 1, maxLength: 120 },
          detail: { type: 'string', maxLength: 180 },
          kind: { type: 'string', maxLength: 32 },
          tone: toneSchema,
          lane: { type: 'string', maxLength: 60 },
          group: { type: 'string', maxLength: 60 },
          emphasis: { type: 'boolean' },
          tag: { type: 'string', maxLength: 32 },
          status: { type: 'string', maxLength: 18 },
          bullets: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 110 } },
          shape: { type: 'string', maxLength: 32 },
          x: { type: 'number' },
          y: { type: 'number' },
          w: { type: 'number', exclusiveMinimum: 0 },
          h: { type: 'number', exclusiveMinimum: 0 },
          fill: { type: 'string', maxLength: 16 },
          stroke: { type: 'string', maxLength: 16 },
          textColor: { type: 'string', maxLength: 16 },
          borderStyle: { type: 'string', enum: ['solid', 'dashed', 'dotted', 'none'] },
          borderWidth: { type: 'number', minimum: 0.4, maximum: 4 },
          align: { type: 'string', enum: ['left', 'center', 'right'] },
          fontSize: { type: 'number', minimum: 7, maximum: 28 },
          rotation: { type: 'number', minimum: -360, maximum: 360 },
          zIndex: { type: 'number', minimum: -100, maximum: 200 },
          layerIndex: { type: 'integer', minimum: 0, maximum: 10 },
          layerId: { type: 'string', maxLength: 64 },
          stageIndex: { type: 'integer', minimum: 0, maximum: 4 },
          stageId: { type: 'string', maxLength: 64 },
          insertIndex: { type: 'integer', minimum: 0, maximum: 24 }
        }
      }
    },
    removeNodes: {
      type: 'array',
      maxItems: 12,
      items: { type: 'string', minLength: 1, maxLength: 120 },
      description: 'Node ids or labels to remove (dangling edges referencing removed nodes are automatically cleaned up).'
    },
    updateEdges: {
      type: 'array',
      maxItems: 24,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          index: { type: 'integer', minimum: 0, maximum: 64 },
          from: { type: 'string', maxLength: 120 },
          to: { type: 'string', maxLength: 120 },
          newFrom: { type: 'string', maxLength: 64 },
          newTo: { type: 'string', maxLength: 64 },
          label: { type: 'string', maxLength: 100 },
          condition: { type: 'string', maxLength: 32 },
          style: { type: 'string', maxLength: 32 },
          dashed: { type: 'boolean' },
          tone: toneSchema,
          color: { type: 'string', maxLength: 16 },
          width: { type: 'number', minimum: 0.5, maximum: 4.5 },
          arrow: { type: 'string', enum: ['end', 'both', 'start', 'none'] },
          fromPort: { type: 'string', enum: ['auto', 'top', 'bottom', 'left', 'right'] },
          toPort: { type: 'string', enum: ['auto', 'top', 'bottom', 'left', 'right'] },
          routing: { type: 'string', enum: ['orthogonal', 'straight'] },
          waypoints: {
            type: 'array',
            maxItems: 8,
            items: {
              type: 'object',
              required: ['x', 'y'],
              additionalProperties: false,
              properties: { x: { type: 'number' }, y: { type: 'number' } }
            }
          },
          bidirectional: { type: 'boolean' }
        }
      }
    },
    addEdges: {
      type: 'array',
      maxItems: 18,
      items: edgeSchema
    },
    removeEdges: {
      type: 'array',
      maxItems: 18,
      items: edgeSelectorSchema
    },
    reverseEdges: {
      type: 'array',
      maxItems: 18,
      items: edgeSelectorSchema,
      description: 'Swap from <-> to direction on matching edges in architecture or flowchart slides.'
    },
    updateActors: {
      type: 'array',
      maxItems: 8,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', maxLength: 64 },
          matchLabel: { type: 'string', maxLength: 120 },
          label: { type: 'string', maxLength: 120 },
          detail: { type: 'string', maxLength: 160 },
          group: { type: 'string', maxLength: 60 },
          tone: toneSchema,
          emphasis: { type: 'boolean' }
        }
      }
    },
    addActors: {
      type: 'array',
      maxItems: 6,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', maxLength: 64 },
          label: { type: 'string', minLength: 1, maxLength: 120 },
          detail: { type: 'string', maxLength: 160 },
          group: { type: 'string', maxLength: 60 },
          tone: toneSchema,
          emphasis: { type: 'boolean' },
          insertIndex: { type: 'integer', minimum: 0, maximum: 10 }
        }
      }
    },
    removeActors: {
      type: 'array',
      maxItems: 6,
      items: { type: 'string', minLength: 1, maxLength: 120 }
    },
    updateMessages: {
      type: 'array',
      maxItems: 16,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          step: { type: 'integer', minimum: 1, maximum: 64 },
          index: { type: 'integer', minimum: 0, maximum: 64 },
          from: { type: 'string', maxLength: 120 },
          to: { type: 'string', maxLength: 120 },
          newFrom: { type: 'string', maxLength: 64 },
          newTo: { type: 'string', maxLength: 64 },
          label: { type: 'string', maxLength: 160 },
          style: { type: 'string', maxLength: 32 },
          dashed: { type: 'boolean' },
          tone: toneSchema,
          color: { type: 'string', maxLength: 16 },
          width: { type: 'number', minimum: 0.5, maximum: 4.5 },
          arrow: { type: 'string', enum: ['end', 'both', 'start', 'none'] },
          fromPort: { type: 'string', enum: ['auto', 'top', 'bottom', 'left', 'right'] },
          toPort: { type: 'string', enum: ['auto', 'top', 'bottom', 'left', 'right'] },
          routing: { type: 'string', enum: ['orthogonal', 'straight'] },
          waypoints: {
            type: 'array',
            maxItems: 8,
            items: {
              type: 'object',
              required: ['x', 'y'],
              additionalProperties: false,
              properties: { x: { type: 'number' }, y: { type: 'number' } }
            }
          },
          bidirectional: { type: 'boolean' }
        }
      }
    },
    addMessages: {
      type: 'array',
      maxItems: 10,
      items: {
        type: 'object',
        required: ['from', 'to'],
        additionalProperties: false,
        properties: {
          from: { type: 'string', minLength: 1, maxLength: 64 },
          to: { type: 'string', minLength: 1, maxLength: 64 },
          label: { type: 'string', maxLength: 160 },
          style: { type: 'string', maxLength: 32 },
          dashed: { type: 'boolean' },
          tone: toneSchema,
          color: { type: 'string', maxLength: 16 },
          width: { type: 'number', minimum: 0.5, maximum: 4.5 },
          arrow: { type: 'string', enum: ['end', 'both', 'start', 'none'] },
          fromPort: { type: 'string', enum: ['auto', 'top', 'bottom', 'left', 'right'] },
          toPort: { type: 'string', enum: ['auto', 'top', 'bottom', 'left', 'right'] },
          routing: { type: 'string', enum: ['orthogonal', 'straight'] },
          waypoints: {
            type: 'array',
            maxItems: 8,
            items: {
              type: 'object',
              required: ['x', 'y'],
              additionalProperties: false,
              properties: { x: { type: 'number' }, y: { type: 'number' } }
            }
          },
          bidirectional: { type: 'boolean' },
          insertIndex: { type: 'integer', minimum: 0, maximum: 20 }
        }
      }
    },
    removeMessages: {
      type: 'array',
      maxItems: 10,
      items: messageSelectorSchema
    },
    reverseMessages: {
      type: 'array',
      maxItems: 10,
      items: messageSelectorSchema,
      description: 'Swap from <-> to direction on matching messages in sequence slides.'
    },
    svgReplacements: {
      type: 'array',
      maxItems: 20,
      description: 'Exact substring replacements inside slide.svg for layout="diagram" (no need to resend the entire SVG string).',
      items: {
        type: 'object',
        required: ['oldText', 'newText'],
        additionalProperties: false,
        properties: {
          oldText: { type: 'string', minLength: 1, maxLength: 4000 },
          newText: { type: 'string', maxLength: 4000 },
          replaceAll: { type: 'boolean' }
        }
      }
    }
  }
};

const inspectInputSchema = {
  type: 'object',
  required: ['path'],
  additionalProperties: false,
  properties: {
    path: {
      type: 'string',
      minLength: 6,
      maxLength: 512,
      description: 'Workspace-relative path to an existing .pptx file (built in this run or a previous turn).'
    },
    slideIndex: {
      type: 'integer',
      minimum: 1,
      maximum: 40,
      description: 'Optional 1-based slide index to inspect in full detail (returns exact editable spec, diagramSummary with node IDs/spatial regions/edges, and optional rendered screenshot).'
    },
    slides: {
      type: 'array',
      minItems: 1,
      maxItems: 6,
      items: { type: 'integer', minimum: 1, maximum: 40 },
      description: 'Optional list of 1-based slide indices to inspect in detail (max 6).'
    },
    includeSvg: {
      type: 'boolean',
      description: 'Include full raw slide.svg string on diagram slides (default true when inspecting specific slides).'
    },
    renderImages: {
      type: 'boolean',
      description: 'Capture 1280x720 PNG screenshot(s) of inspected slides via Playwright so multimodal models can visually see the exact diagram (defaults to true when slideIndex/slides is specified, false for deck outline).'
    }
  }
};

const patchOpSchema = {
  type: 'object',
  required: ['op'],
  additionalProperties: false,
  properties: {
    op: {
      type: 'string',
      enum: ['update_slide', 'replace_slide', 'insert_slide', 'remove_slide', 'move_slide', 'update_meta', 'patch_diagram'],
      description: 'Incremental deck edit operation. Slide indices are 1-based (matching layoutAudit.warnings[].slide, presentation.inspect, and visualCheck slide numbers). Use patch_diagram for surgical diagram edits (nodes, edges, reverseEdges, sequence messages, or SVG replacements).'
    },
    slideIndex: {
      type: 'integer',
      minimum: 1,
      maximum: 41,
      description: '1-based target slide index for update_slide, replace_slide, patch_diagram, insert_slide (defaults to append at end), or remove_slide.'
    },
    fromIndex: {
      type: 'integer',
      minimum: 1,
      maximum: 40,
      description: '1-based source slide index for move_slide.'
    },
    toIndex: {
      type: 'integer',
      minimum: 1,
      maximum: 40,
      description: '1-based destination slide index for move_slide.'
    },
    slide: {
      ...slidePatchFieldsSchema,
      description: 'Slide object for replace_slide or insert_slide (title required), or partial slide fields to merge for update_slide (alias: set).'
    },
    diagramPatch: diagramPatchSchema,
    meta: {
      ...deckMetaPatchSchema,
      description: 'Partial deck metadata fields to merge for update_meta (alias: set).'
    },
    unset: {
      type: 'array',
      maxItems: 20,
      items: { type: 'string', minLength: 1, maxLength: 48 },
      description: 'Field names to delete from the slide (update_slide, e.g. ["takeaway"]) or deck metadata (update_meta).'
    }
  }
};

const canonicalizeFreeformSlideAliases = (rawSlide) => {
  if (!rawSlide || typeof rawSlide !== 'object' || Array.isArray(rawSlide)) return rawSlide;
  let next = rawSlide;
  const ensureCopy = () => { if (next === rawSlide) next = { ...rawSlide }; return next; };
  if (typeof rawSlide.layout === 'string' && rawSlide.layout.trim()) {
    const token = rawSlide.layout.trim().toLowerCase();
    const hyph = token.replace(/[\s_]+/gu, '-');
    const resolved = PRESENTATION_LAYOUT_ALIASES[token] ?? PRESENTATION_LAYOUT_ALIASES[hyph];
    if (resolved === 'freeform') {
      ensureCopy().layout = 'freeform';
    } else if (resolved === 'composite' && !Array.isArray(rawSlide.zones) && (Array.isArray(rawSlide.elements) || Array.isArray(rawSlide.shapes))) {
      ensureCopy().layout = 'freeform';
    }
  }
  if (Array.isArray(rawSlide.shapes) && rawSlide.elements === undefined) {
    ensureCopy().elements = rawSlide.shapes;
    delete next.shapes;
  }
  if (Array.isArray(rawSlide.connectors) && rawSlide.edges === undefined) {
    ensureCopy().edges = rawSlide.connectors;
    delete next.connectors;
  }
  if (Array.isArray(next.zones)) {
    const nextZones = next.zones.map((z) => {
      if (!z || typeof z !== 'object' || Array.isArray(z)) return z;
      let zc = z;
      if (Array.isArray(z.shapes) && z.elements === undefined) {
        zc = { ...zc, elements: z.shapes };
        delete zc.shapes;
      }
      if (Array.isArray(z.connectors) && z.edges === undefined) {
        zc = { ...zc, edges: z.connectors };
        delete zc.connectors;
      }
      return zc;
    });
    if (nextZones.some((z, i) => z !== next.zones[i])) {
      ensureCopy().zones = nextZones;
    }
  }
  return next;
};

export function normalizePresentationPatchInput(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return rawInput;
  if (!Array.isArray(rawInput.ops)) return rawInput;
  let changed = false;
  const ops = rawInput.ops.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const nextOp = { ...item };
    let itemChanged = false;
    if (nextOp.slide && typeof nextOp.slide === 'object') {
      const normalizedSlide = canonicalizeFreeformSlideAliases(nextOp.slide);
      if (normalizedSlide !== nextOp.slide) {
        nextOp.slide = normalizedSlide;
        itemChanged = true;
      }
    }
    if (nextOp.set !== undefined) {
      if (nextOp.op === 'update_meta') {
        if (nextOp.meta === undefined) nextOp.meta = nextOp.set;
        delete nextOp.set;
        itemChanged = true;
      } else if (nextOp.op === 'update_slide') {
        if (nextOp.slide === undefined) nextOp.slide = nextOp.set;
        delete nextOp.set;
        itemChanged = true;
      } else if (nextOp.op === 'patch_diagram') {
        if (nextOp.diagramPatch === undefined) nextOp.diagramPatch = nextOp.set;
        delete nextOp.set;
        itemChanged = true;
      }
    }
    if (nextOp.op === 'patch_diagram' && nextOp.diagramPatch === undefined) {
      if (nextOp.patch !== undefined) {
        nextOp.diagramPatch = nextOp.patch;
        delete nextOp.patch;
        itemChanged = true;
      } else if (nextOp.diagram !== undefined) {
        nextOp.diagramPatch = nextOp.diagram;
        delete nextOp.diagram;
        itemChanged = true;
      }
    }
    if (itemChanged) changed = true;
    return itemChanged ? nextOp : item;
  });
  return changed ? { ...rawInput, ops } : rawInput;
}

const patchInputSchema = {
  type: 'object',
  required: ['path', 'ops'],
  additionalProperties: false,
  properties: {
    path: {
      type: 'string',
      minLength: 6,
      maxLength: 512,
      description: 'Workspace-relative .pptx path built in this run or a previous turn (any DDA-generated .pptx with embedded deck spec).'
    },
    ops: {
      type: 'array',
      minItems: 1,
      maxItems: 32,
      items: patchOpSchema,
      description: 'Ordered list of targeted slide/diagram/metadata patch operations applied sequentially before re-compiling and re-verifying the deck.'
    },
    previewHtmlPath: {
      type: 'string',
      minLength: 6,
      maxLength: 512,
      description: 'Optional workspace-relative .html path to update alongside the .pptx (defaults to the previewHtmlPath from the previous build, if any).'
    },
    checkLayout: {
      type: 'boolean',
      description: 'Run static layout audit and Playwright 16:9 DOM overflow/overlap/edge-label/SVG check (default: true).'
    },
    overwrite: {
      type: 'boolean',
      description: 'Default false: updates files created in THIS run in place, and creates a new versioned file (e.g. name-v2.pptx) when patching a pre-existing .pptx from a previous turn. Set true ONLY when explicitly asked to overwrite a prior-turn .pptx in place.'
    }
  }
};

// Concise LLM-facing schema for presentation.build. Strict full validation still
// runs against buildInputSchema inside ToolRegistry.invoke.
const buildPromptSchema = {
  type: 'object',
  required: ['path', 'deck'],
  additionalProperties: false,
  properties: {
    path: {
      type: 'string',
      description: 'Workspace-relative .pptx path (auto-versioned to -v2.pptx if pre-existing unless overwrite=true).'
    },
    referenceStylePath: {
      type: 'string',
      description: 'Optional reference file (.pptx/.potx/.html/.css/.json) to extract palette, typography, and chrome style.'
    },
    theme: {
      ...themeNameSchema,
      description: `Optional top-level alias for deck.theme (defaults to "${DEFAULT_THEME}").`
    },
    customTheme: {
      type: 'object',
      additionalProperties: true,
      description: 'Optional color/font overrides (primary, secondary, accent, bg, surface, ink, muted, border, fontSans, fontHeading).'
    },
    style: {
      type: 'object',
      additionalProperties: true,
      description: 'Optional layout chrome overrides (density, headerStyle, cardRadius, showSlideNumbers, footerStyle).'
    },
    deck: {
      type: 'object',
      required: ['title', 'slides'],
      additionalProperties: false,
      description: 'Structured Deck Spec JSON.',
      properties: {
        title: { type: 'string' },
        subtitle: { type: 'string' },
        tagline: { type: 'string' },
        theme: themeNameSchema,
        customTheme: { type: 'object', additionalProperties: true },
        style: { type: 'object', additionalProperties: true },
        author: { type: 'string' },
        date: { type: 'string' },
        footer: { type: 'string' },
        classification: { type: 'string' },
        proposalType: { type: 'string', enum: [...PROPOSAL_TYPES] },
        allowSimpleDraft: { type: 'boolean' },
        allowImplementationPlan: { type: 'boolean' },
        slides: {
          type: 'array',
          minItems: 1,
          maxItems: 40,
          description: 'Array of slide specs. Common fields: layout, title, subtitle, kicker, topBullets/bottomBullets (unboxed 3-band points above & below middle diagram/table), takeaway (string or {label,text}), appendix, tableStyle, footer, notes, tone. Layout fields: bullets/items, cards, metrics, pillars, phases, tracks, quadrants, left/right, steps, stages/domains/bottomBar (topology), layers/groups/leftSidebar/rightSidebar/zones/legend (architecture), groups/nodes/edges (flowchart), actorGroups/actors/messages/phases (sequence/interaction), svg, chart, columns/rows (multi-line string or {title,text,bullets}), pairs, takeaways, sources. Only solution diagrams use outer-box-wrapping-inner-boxes; keep top/bottom text unboxed.',
          items: {
            type: 'object',
            required: ['title'],
            additionalProperties: true,
            properties: {
              layout: { type: 'string', enum: [...PRESENTATION_LAYOUTS] },
              title: { type: 'string' },
              subtitle: { type: 'string' },
              kicker: { type: 'string' },
              appendix: { type: 'boolean' },
              tableStyle: { type: 'string', enum: [...PRESENTATION_STYLE_OPTIONS.tableStyle] },
              takeaway: { anyOf: [{ type: 'string' }, { type: 'object', additionalProperties: true }] },
              notes: { type: 'string' }
            }
          }
        }
      }
    },
    previewHtmlPath: { type: 'string', description: 'Optional workspace-relative .html preview output path.' },
    checkLayout: { type: 'boolean', description: 'Run static layout audit and Playwright 16:9 DOM check (default true).' },
    overwrite: { type: 'boolean', description: 'Default false (auto-version). Set true only when explicitly asked to overwrite.' }
  }
};

const patchPromptSchema = {
  type: 'object',
  required: ['path', 'ops'],
  additionalProperties: false,
  properties: {
    path: {
      type: 'string',
      description: 'Workspace-relative .pptx path built in this run or a prior DDA deck with embedded spec.'
    },
    ops: {
      type: 'array',
      minItems: 1,
      maxItems: 32,
      description: 'Ordered incremental deck patch ops (1-based slideIndex).',
      items: {
        type: 'object',
        required: ['op'],
        additionalProperties: false,
        properties: {
          op: {
            type: 'string',
            enum: ['update_slide', 'replace_slide', 'insert_slide', 'remove_slide', 'move_slide', 'update_meta', 'patch_diagram']
          },
          slideIndex: { type: 'integer', minimum: 1, maximum: 41 },
          fromIndex: { type: 'integer', minimum: 1, maximum: 40 },
          toIndex: { type: 'integer', minimum: 1, maximum: 40 },
          slide: {
            type: 'object',
            additionalProperties: true,
            description: 'Slide spec for replace_slide/insert_slide (title required), or partial fields to merge for update_slide.'
          },
          diagramPatch: {
            type: 'object',
            additionalProperties: true,
            description: 'Surgical diagram edits: updateNodes/addNodes/removeNodes/updateEdges/addEdges/removeEdges/updateReverseEdges/addReverseEdges/removeReverseEdges/updateMessages/addMessages/removeMessages/replaceSvg.'
          },
          meta: {
            type: 'object',
            additionalProperties: true,
            description: 'Partial deck metadata (title, subtitle, theme, customTheme, style, author, date, footer) for update_meta.'
          },
          unset: {
            type: 'array',
            items: { type: 'string' },
            description: 'Field names to delete on update_slide or update_meta.'
          }
        }
      }
    },
    previewHtmlPath: { type: 'string' },
    checkLayout: { type: 'boolean' },
    overwrite: { type: 'boolean' }
  }
};

const normToken = (value) => String(value ?? '').trim().toLowerCase();

const nodeLabelOf = (entry) => {
  if (typeof entry === 'string') return entry.trim();
  if (!entry || typeof entry !== 'object') return '';
  return String(entry.label ?? entry.title ?? entry.name ?? entry.id ?? '').trim();
};

const nodeIdOf = (entry) => {
  if (typeof entry === 'string') return entry.trim();
  if (!entry || typeof entry !== 'object') return '';
  return String(entry.id ?? entry.label ?? entry.title ?? entry.name ?? '').trim();
};

const ensureNodeObject = (entry) => (
  typeof entry === 'string'
    ? { id: entry.trim(), label: entry.trim() }
    : structuredClone(entry)
);

const matchesNodeIdentifier = (entry, idOrLabel) => {
  const needle = normToken(idOrLabel);
  if (!needle) return false;
  const id = normToken(nodeIdOf(entry));
  const label = normToken(nodeLabelOf(entry));
  return id === needle || label === needle;
};

const findEdgeMatchIndex = (list, selector, { oneBasedStep = false } = {}) => {
  if (!Array.isArray(list) || !selector || typeof selector !== 'object') return -1;
  if (oneBasedStep && Number.isInteger(selector.step)) {
    const idx = selector.step - 1;
    return idx >= 0 && idx < list.length ? idx : -1;
  }
  if (Number.isInteger(selector.index)) {
    return selector.index >= 0 && selector.index < list.length ? selector.index : -1;
  }
  const wantFrom = normToken(selector.from);
  const wantTo = normToken(selector.to);
  const wantLabel = normToken(selector.label);
  return list.findIndex((edge) => {
    if (!edge || typeof edge !== 'object') return false;
    if (wantFrom && normToken(edge.from) !== wantFrom) return false;
    if (wantTo && normToken(edge.to) !== wantTo) return false;
    if (wantLabel && normToken(edge.label ?? edge.text ?? edge.detail ?? edge.note) !== wantLabel) return false;
    return Boolean(wantFrom || wantTo || wantLabel);
  });
};

export class PresentationToolError extends Error {
  constructor(code, message = '') {
    super(message ? `${code}:${message}` : code);
    this.name = 'PresentationToolError';
    this.code = code;
  }
}

export function applyDiagramPatchToSlide(slide, patch, prefix) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: diagramPatch object is required`);
  }
  const target = structuredClone(slide);
  const rawLayoutToken = normToken(target.layout);
  const hyphenatedLayout = rawLayoutToken.replace(/[\s_]+/gu, '-');
  const resolvedLayout = PRESENTATION_LAYOUT_ALIASES[rawLayoutToken]
    ?? PRESENTATION_LAYOUT_ALIASES[hyphenatedLayout]
    ?? (PRESENTATION_LAYOUTS.includes(hyphenatedLayout)
      ? hyphenatedLayout
      : (PRESENTATION_LAYOUTS.includes(rawLayoutToken) ? rawLayoutToken : ''));
  if (resolvedLayout === 'composite' || (!resolvedLayout && Array.isArray(target.zones))) {
    const zones = Array.isArray(target.zones) ? target.zones : [];
    const diagKinds = new Set(['topology', 'architecture', 'flowchart', 'sequence', 'freeform', 'svg']);
    const zIdx = patch.zoneId
      ? zones.findIndex((z, idx) => normToken(z?.id || `zone-${idx + 1}`) === normToken(patch.zoneId))
      : zones.findIndex((z) => diagKinds.has(normToken(z?.kind || z?.type))
        || Array.isArray(z?.stages)
        || Array.isArray(z?.domains)
        || Array.isArray(z?.layers)
        || Array.isArray(z?.elements)
        || Array.isArray(z?.shapes)
        || Array.isArray(z?.nodes)
        || Array.isArray(z?.actors)
        || Array.isArray(z?.messages)
        || (typeof z?.svg === 'string' && z.svg.trim().length > 0));
    if (zIdx < 0) {
      const availableZones = zones
        .map((z, idx) => `${z?.id || `zone-${idx + 1}`}:${z?.kind || z?.type || 'auto'}`)
        .join(', ');
      throw new PresentationToolError(
        'PRESENTATION_ZONE_NOT_FOUND',
        `${prefix}: no matching diagram zone found inside composite slide${patch.zoneId ? ` for zoneId="${patch.zoneId}"` : ''} (available zones: ${availableZones || 'none'})`
      );
    }
    const zone = zones[zIdx];
    const syntheticKind = zone.kind || zone.type || (Array.isArray(zone.stages) || Array.isArray(zone.domains) ? 'topology' : (Array.isArray(zone.layers) ? 'architecture' : (Array.isArray(zone.elements) || Array.isArray(zone.shapes) ? 'freeform' : (Array.isArray(zone.actors) ? 'sequence' : (typeof zone.svg === 'string' ? 'svg' : 'flowchart')))));
    const patchedSynthetic = applyDiagramPatchToSlide(
      { ...zone, layout: syntheticKind === 'svg' ? 'diagram' : syntheticKind },
      { ...patch, zoneId: undefined },
      `${prefix} zone "${zone.id || `zone-${zIdx + 1}`}"`
    );
    delete patchedSynthetic.layout;
    target.zones[zIdx] = { ...patchedSynthetic, kind: zone.kind || syntheticKind };
    return target;
  }
  const inferred = resolvedLayout
    || (Array.isArray(target.stages) || Array.isArray(target.domains) || Array.isArray(target.zones) ? 'topology'
      : Array.isArray(target.layers) ? 'architecture'
        : (Array.isArray(target.elements) || Array.isArray(target.shapes)) ? 'freeform'
          : Array.isArray(target.nodes) ? 'flowchart'
            : (Array.isArray(target.actors) || Array.isArray(target.messages)) ? 'sequence'
              : typeof target.svg === 'string' ? 'diagram' : '');

  if (patch.direction) {
    target.direction = patch.direction;
  }

  // 1. Custom SVG replacements (layout="diagram")
  if (Array.isArray(patch.svgReplacements) && patch.svgReplacements.length > 0) {
    if (typeof target.svg !== 'string' || !target.svg.trim()) {
      throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: slide has no svg field for svgReplacements`);
    }
    let svgText = target.svg;
    for (let rIdx = 0; rIdx < patch.svgReplacements.length; rIdx += 1) {
      const rep = patch.svgReplacements[rIdx];
      if (!rep || typeof rep.oldText !== 'string' || !rep.oldText) {
        throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: svgReplacements[${rIdx}].oldText is required`);
      }
      if (!svgText.includes(rep.oldText)) {
        throw new PresentationToolError(
          'PRESENTATION_PATCH_INVALID',
          `${prefix}: svgReplacements[${rIdx}].oldText not found in slide.svg (call presentation.inspect with includeSvg: true first)`
        );
      }
      svgText = rep.replaceAll
        ? svgText.replaceAll(rep.oldText, String(rep.newText ?? ''))
        : svgText.replace(rep.oldText, String(rep.newText ?? ''));
    }
    target.svg = svgText;
  }

  // 2. Architecture / Flowchart node updates
  if (inferred === 'topology' && (Array.isArray(target.stages) || Array.isArray(target.domains) || Array.isArray(target.zones))) {
    const stageKey = Array.isArray(target.stages) ? 'stages' : (Array.isArray(target.domains) ? 'domains' : 'zones');
    const stages = target[stageKey];
    const findStageIndex = ({ stageIndex, stageId }) => {
      if (Number.isInteger(stageIndex) && stageIndex >= 0 && stageIndex < stages.length) return stageIndex;
      if (typeof stageId === 'string' && stageId.trim()) {
        const needle = normToken(stageId);
        return stages.findIndex((st) => normToken(st?.id) === needle || normToken(st?.title ?? st?.name ?? st?.label) === needle);
      }
      return -1;
    };
    if (Array.isArray(patch.updateNodes)) {
      for (const upd of patch.updateNodes) {
        const needle = upd?.id || upd?.matchLabel;
        if (!needle) continue;
        let foundStage = -1;
        let foundPos = -1;
        let arrKey = 'nodes';
        for (let si = 0; si < stages.length; si += 1) {
          const st = stages[si];
          const k = Array.isArray(st?.nodes) ? 'nodes' : 'items';
          const arr = Array.isArray(st?.[k]) ? st[k] : [];
          const ni = arr.findIndex((n) => matchesNodeIdentifier(n, needle));
          if (ni >= 0) { foundStage = si; foundPos = ni; arrKey = k; break; }
        }
        if (foundStage < 0 && target.bottomBar && Array.isArray(target.bottomBar.nodes)) {
          const ni = target.bottomBar.nodes.findIndex((n) => matchesNodeIdentifier(n, needle));
          if (ni >= 0) {
            const obj = ensureNodeObject(target.bottomBar.nodes[ni]);
            for (const field of ['label', 'detail', 'bullets', 'status', 'tag', 'tone', 'emphasis']) {
              if (upd[field] !== undefined) obj[field] = upd[field];
            }
            target.bottomBar.nodes[ni] = obj;
            continue;
          }
        }
        if (foundStage < 0) {
          throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: node "${needle}" not found in topology stages`);
        }
        const obj = ensureNodeObject(stages[foundStage][arrKey][foundPos]);
        const oldId = nodeIdOf(obj);
        if (upd.newId !== undefined) obj.id = upd.newId;
        for (const field of ['label', 'detail', 'bullets', 'kind', 'tone', 'emphasis', 'tag', 'status']) {
          if (upd[field] !== undefined) obj[field] = upd[field];
        }
        const destStage = findStageIndex({ stageIndex: upd.stageIndex, stageId: upd.stageId });
        if (destStage >= 0 && destStage !== foundStage) {
          stages[foundStage][arrKey].splice(foundPos, 1);
          stages[destStage].nodes = Array.isArray(stages[destStage].nodes) ? stages[destStage].nodes : [];
          stages[destStage].nodes.push(obj);
        } else {
          stages[foundStage][arrKey][foundPos] = obj;
        }
        if (upd.newId && oldId && upd.newId !== oldId && Array.isArray(target.edges)) {
          for (const edge of target.edges) {
            if (normToken(edge.from) === normToken(oldId)) edge.from = upd.newId;
            if (normToken(edge.to) === normToken(oldId)) edge.to = upd.newId;
          }
        }
      }
    }
    if (Array.isArray(patch.addNodes)) {
      for (const added of patch.addNodes) {
        const destStage = findStageIndex({ stageIndex: added.stageIndex, stageId: added.stageId });
        const si = destStage >= 0 ? destStage : stages.length - 1;
        stages[si].nodes = Array.isArray(stages[si].nodes) ? stages[si].nodes : [];
        const nodeObj = {
          ...(added.id ? { id: added.id } : {}),
          label: added.label,
          ...(added.detail !== undefined ? { detail: added.detail } : {}),
          ...(added.bullets !== undefined ? { bullets: added.bullets } : {}),
          ...(added.status !== undefined ? { status: added.status } : {}),
          ...(added.tag !== undefined ? { tag: added.tag } : {}),
          ...(added.tone !== undefined ? { tone: added.tone } : {}),
          ...(added.emphasis !== undefined ? { emphasis: added.emphasis } : {})
        };
        if (Number.isInteger(added.insertIndex)) {
          const pos = Math.max(0, Math.min(stages[si].nodes.length, added.insertIndex));
          stages[si].nodes.splice(pos, 0, nodeObj);
        } else {
          stages[si].nodes.push(nodeObj);
        }
      }
    }
    if (Array.isArray(patch.removeNodes) && patch.removeNodes.length > 0) {
      const removedIds = new Set();
      for (const needle of patch.removeNodes) {
        for (const st of stages) {
          const k = Array.isArray(st.nodes) ? 'nodes' : (Array.isArray(st.items) ? 'items' : null);
          if (!k) continue;
          st[k] = st[k].filter((n) => {
            if (matchesNodeIdentifier(n, needle)) {
              removedIds.add(normToken(nodeIdOf(n)));
              removedIds.add(normToken(nodeLabelOf(n)));
              return false;
            }
            return true;
          });
        }
      }
      if (removedIds.size > 0 && Array.isArray(target.edges)) {
        target.edges = target.edges.filter((e) => !removedIds.has(normToken(e.from)) && !removedIds.has(normToken(e.to)));
      }
    }
  } else if (inferred === 'architecture' && Array.isArray(target.layers)) {
    const findLayerIndex = ({ layerIndex, layerId }) => {
      if (Number.isInteger(layerIndex) && layerIndex >= 0 && layerIndex < target.layers.length) return layerIndex;
      if (typeof layerId === 'string' && layerId.trim()) {
        const needle = normToken(layerId);
        const found = target.layers.findIndex((l) => normToken(l?.id) === needle || normToken(l?.title ?? l?.name ?? l?.label) === needle);
        if (found >= 0) return found;
      }
      return -1;
    };

    if (Array.isArray(patch.updateNodes)) {
      for (const upd of patch.updateNodes) {
        const needle = upd?.id || upd?.matchLabel;
        if (!needle) continue;
        let foundLayer = -1;
        let foundGroup = -1;
        let foundPos = -1;
        for (let li = 0; li < target.layers.length; li += 1) {
          const layer = target.layers[li];
          const groups = Array.isArray(layer?.groups) ? layer.groups : (Array.isArray(layer?.domains) ? layer.domains : []);
          if (groups.length > 0) {
            for (let gi = 0; gi < groups.length; gi += 1) {
              const gNodes = Array.isArray(groups[gi]?.nodes) ? groups[gi].nodes : (Array.isArray(groups[gi]?.items) ? groups[gi].items : []);
              const ni = gNodes.findIndex((n) => matchesNodeIdentifier(n, needle));
              if (ni >= 0) {
                foundLayer = li;
                foundGroup = gi;
                foundPos = ni;
                break;
              }
            }
            if (foundLayer >= 0) break;
          }
          const nodes = Array.isArray(layer?.nodes) ? layer.nodes : [];
          const ni = nodes.findIndex((n) => matchesNodeIdentifier(n, needle));
          if (ni >= 0) {
            foundLayer = li;
            foundPos = ni;
            break;
          }
        }
        if (foundLayer < 0) {
          const availableIds = target.layers.flatMap((l) => {
            const gList = Array.isArray(l?.groups) ? l.groups : (Array.isArray(l?.domains) ? l.domains : []);
            const all = gList.length > 0
              ? gList.flatMap((g) => (Array.isArray(g?.nodes) ? g.nodes : (Array.isArray(g?.items) ? g.items : [])))
              : (l.nodes || []);
            return all.map((n) => `${nodeIdOf(n)}(${nodeLabelOf(n)})`);
          });
          throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: node "${needle}" not found in architecture layers (available: ${availableIds.join(', ')})`);
        }
        const sourceList = foundGroup >= 0
          ? (Array.isArray(target.layers[foundLayer].groups) ? target.layers[foundLayer].groups[foundGroup] : target.layers[foundLayer].domains[foundGroup])
          : target.layers[foundLayer];
        const sourceArr = Array.isArray(sourceList.nodes) ? sourceList.nodes : sourceList.items;
        const obj = ensureNodeObject(sourceArr[foundPos]);
        const oldId = nodeIdOf(obj);
        if (upd.newId !== undefined) obj.id = upd.newId;
        for (const field of ['label', 'detail', 'kind', 'tone', 'emphasis', 'tag', 'status']) {
          if (upd[field] !== undefined) obj[field] = upd[field];
        }
        const destLayer = findLayerIndex({ layerIndex: upd.layerIndex, layerId: upd.layerId });
        if (destLayer >= 0 && destLayer !== foundLayer && foundGroup < 0) {
          sourceArr.splice(foundPos, 1);
          target.layers[destLayer].nodes = Array.isArray(target.layers[destLayer].nodes) ? target.layers[destLayer].nodes : [];
          target.layers[destLayer].nodes.push(obj);
        } else {
          sourceArr[foundPos] = obj;
        }
        if (upd.newId && oldId && upd.newId !== oldId && Array.isArray(target.edges)) {
          for (const edge of target.edges) {
            if (normToken(edge.from) === normToken(oldId)) edge.from = upd.newId;
            if (normToken(edge.to) === normToken(oldId)) edge.to = upd.newId;
          }
        }
      }
    }

    if (Array.isArray(patch.addNodes)) {
      for (const added of patch.addNodes) {
        const destLayer = findLayerIndex({ layerIndex: added.layerIndex, layerId: added.layerId });
        const li = destLayer >= 0 ? destLayer : target.layers.length - 1;
        target.layers[li].nodes = Array.isArray(target.layers[li].nodes) ? target.layers[li].nodes : [];
        const nodeObj = {
          ...(added.id ? { id: added.id } : {}),
          label: added.label,
          ...(added.detail !== undefined ? { detail: added.detail } : {}),
          ...(added.kind !== undefined ? { kind: added.kind } : {}),
          ...(added.tone !== undefined ? { tone: added.tone } : {}),
          ...(added.emphasis !== undefined ? { emphasis: added.emphasis } : {}),
          ...(added.tag !== undefined ? { tag: added.tag } : {}),
          ...(added.status !== undefined ? { status: added.status } : {})
        };
        if (Number.isInteger(added.insertIndex)) {
          const pos = Math.max(0, Math.min(target.layers[li].nodes.length, added.insertIndex));
          target.layers[li].nodes.splice(pos, 0, nodeObj);
        } else {
          target.layers[li].nodes.push(nodeObj);
        }
      }
    }

    if (Array.isArray(patch.removeNodes) && patch.removeNodes.length > 0) {
      const removedIds = new Set();
      for (const needle of patch.removeNodes) {
        for (const layer of target.layers) {
          const groups = Array.isArray(layer.groups) ? layer.groups : (Array.isArray(layer.domains) ? layer.domains : []);
          for (const g of groups) {
            const key = Array.isArray(g.nodes) ? 'nodes' : (Array.isArray(g.items) ? 'items' : null);
            if (!key) continue;
            g[key] = g[key].filter((n) => {
              if (matchesNodeIdentifier(n, needle)) {
                removedIds.add(normToken(nodeIdOf(n)));
                removedIds.add(normToken(nodeLabelOf(n)));
                return false;
              }
              return true;
            });
          }
          if (!Array.isArray(layer.nodes)) continue;
          layer.nodes = layer.nodes.filter((n) => {
            if (matchesNodeIdentifier(n, needle)) {
              removedIds.add(normToken(nodeIdOf(n)));
              removedIds.add(normToken(nodeLabelOf(n)));
              return false;
            }
            return true;
          });
        }
      }
      if (removedIds.size > 0 && Array.isArray(target.edges)) {
        target.edges = target.edges.filter((e) => !removedIds.has(normToken(e.from)) && !removedIds.has(normToken(e.to)));
      }
    }
  } else if (inferred === 'freeform' && (Array.isArray(target.elements) || Array.isArray(target.shapes))) {
    const elKey = Array.isArray(target.elements) ? 'elements' : 'shapes';
    const elements = target[elKey];
    const FREEFORM_FIELDS = ['label', 'detail', 'bullets', 'shape', 'x', 'y', 'w', 'h', 'kind', 'tone', 'fill', 'stroke', 'textColor', 'borderStyle', 'borderWidth', 'align', 'fontSize', 'rotation', 'zIndex', 'emphasis', 'tag', 'status'];
    if (Array.isArray(patch.updateNodes)) {
      for (const upd of patch.updateNodes) {
        const needle = upd?.id || upd?.matchLabel;
        if (!needle) continue;
        const idx = elements.findIndex((n) => matchesNodeIdentifier(n, needle));
        if (idx < 0) {
          const availableIds = elements.map((n) => `${nodeIdOf(n)}(${nodeLabelOf(n)})`);
          throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: element "${needle}" not found in freeform slide (available: ${availableIds.join(', ')})`);
        }
        const obj = ensureNodeObject(elements[idx]);
        const oldId = nodeIdOf(obj);
        if (upd.newId !== undefined) obj.id = upd.newId;
        for (const field of FREEFORM_FIELDS) {
          if (upd[field] !== undefined) {
            if (field === 'kind' && upd.shape === undefined) obj.shape = upd.kind;
            else obj[field] = upd[field];
          }
        }
        elements[idx] = obj;
        if (upd.newId && oldId && upd.newId !== oldId && Array.isArray(target.edges)) {
          for (const edge of target.edges) {
            if (normToken(edge.from) === normToken(oldId)) edge.from = upd.newId;
            if (normToken(edge.to) === normToken(oldId)) edge.to = upd.newId;
          }
        }
      }
    }
    if (Array.isArray(patch.addNodes)) {
      for (const added of patch.addNodes) {
        const obj = {
          id: added.id || `el_${elements.length + 1}`,
          shape: added.shape || added.kind || 'roundRect',
          x: Number.isFinite(Number(added.x)) ? Number(added.x) : 80,
          y: Number.isFinite(Number(added.y)) ? Number(added.y) : 80,
          w: Number.isFinite(Number(added.w)) ? Number(added.w) : 160,
          h: Number.isFinite(Number(added.h)) ? Number(added.h) : 70,
          ...(added.label !== undefined ? { label: added.label } : {})
        };
        for (const field of FREEFORM_FIELDS) {
          if (field === 'label' || field === 'shape' || field === 'kind' || field === 'x' || field === 'y' || field === 'w' || field === 'h') continue;
          if (added[field] !== undefined) obj[field] = added[field];
        }
        if (Number.isInteger(added.insertIndex)) {
          const pos = Math.max(0, Math.min(elements.length, added.insertIndex));
          elements.splice(pos, 0, obj);
        } else {
          elements.push(obj);
        }
      }
    }
    if (Array.isArray(patch.removeNodes) && patch.removeNodes.length > 0) {
      const removedIds = new Set();
      target[elKey] = elements.filter((n) => {
        if (patch.removeNodes.some((needle) => matchesNodeIdentifier(n, needle))) {
          removedIds.add(normToken(nodeIdOf(n)));
          removedIds.add(normToken(nodeLabelOf(n)));
          return false;
        }
        return true;
      });
      if (removedIds.size > 0 && Array.isArray(target.edges)) {
        target.edges = target.edges.filter((e) => !removedIds.has(normToken(e.from)) && !removedIds.has(normToken(e.to)));
      }
    }
  } else if (inferred === 'flowchart' && Array.isArray(target.nodes)) {
    if (Array.isArray(patch.groups)) {
      target.groups = structuredClone(patch.groups);
    }
    if (Array.isArray(patch.updateNodes)) {
      for (const upd of patch.updateNodes) {
        const needle = upd?.id || upd?.matchLabel;
        if (!needle) continue;
        const ni = target.nodes.findIndex((n) => matchesNodeIdentifier(n, needle));
        if (ni < 0) {
          const availableIds = target.nodes.map((n) => `${nodeIdOf(n)}(${nodeLabelOf(n)})`);
          throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: node "${needle}" not found in flowchart (available: ${availableIds.join(', ')})`);
        }
        const obj = ensureNodeObject(target.nodes[ni]);
        const oldId = nodeIdOf(obj);
        if (upd.newId !== undefined) obj.id = upd.newId;
        for (const field of ['label', 'detail', 'kind', 'tone', 'lane', 'group', 'emphasis', 'tag']) {
          if (upd[field] !== undefined) obj[field] = upd[field];
        }
        target.nodes[ni] = obj;
        if (upd.newId && oldId && upd.newId !== oldId && Array.isArray(target.edges)) {
          for (const edge of target.edges) {
            if (normToken(edge.from) === normToken(oldId)) edge.from = upd.newId;
            if (normToken(edge.to) === normToken(oldId)) edge.to = upd.newId;
          }
        }
      }
    }

    if (Array.isArray(patch.addNodes)) {
      for (const added of patch.addNodes) {
        const nodeObj = {
          id: added.id || `node_${target.nodes.length + 1}`,
          label: added.label,
          ...(added.detail !== undefined ? { detail: added.detail } : {}),
          ...(added.kind !== undefined ? { kind: added.kind } : {}),
          ...(added.tone !== undefined ? { tone: added.tone } : {}),
          ...(added.lane !== undefined ? { lane: added.lane } : {}),
          ...(added.group !== undefined ? { group: added.group } : {}),
          ...(added.emphasis !== undefined ? { emphasis: added.emphasis } : {}),
          ...(added.tag !== undefined ? { tag: added.tag } : {})
        };
        if (Number.isInteger(added.insertIndex)) {
          const pos = Math.max(0, Math.min(target.nodes.length, added.insertIndex));
          target.nodes.splice(pos, 0, nodeObj);
        } else {
          target.nodes.push(nodeObj);
        }
      }
    }

    if (Array.isArray(patch.removeNodes) && patch.removeNodes.length > 0) {
      const removedIds = new Set();
      target.nodes = target.nodes.filter((n) => {
        if (patch.removeNodes.some((needle) => matchesNodeIdentifier(n, needle))) {
          removedIds.add(normToken(nodeIdOf(n)));
          removedIds.add(normToken(nodeLabelOf(n)));
          return false;
        }
        return true;
      });
      if (removedIds.size > 0 && Array.isArray(target.edges)) {
        target.edges = target.edges.filter((e) => !removedIds.has(normToken(e.from)) && !removedIds.has(normToken(e.to)));
      }
    }
  }

  // 3. Architecture / Flowchart edge operations
  const hasEdgeOps = [patch.updateEdges, patch.reverseEdges, patch.removeEdges, patch.addEdges]
    .some((arr) => Array.isArray(arr) && arr.length > 0);
  if (hasEdgeOps) {
    target.edges = Array.isArray(target.edges) ? target.edges : [];
    const describeEdges = () => target.edges.map((e, idx) => `[${idx}] ${e.from}->${e.to}${e.label ? `(${e.label})` : ''}`).join(', ');

    if (Array.isArray(patch.updateEdges)) {
      for (const upd of patch.updateEdges) {
        const idx = findEdgeMatchIndex(target.edges, upd);
        if (idx < 0) {
          throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: edge not found for updateEdges (available: ${describeEdges() || 'none'})`);
        }
        const edge = { ...target.edges[idx] };
        if (upd.newFrom !== undefined) edge.from = upd.newFrom;
        if (upd.newTo !== undefined) edge.to = upd.newTo;
        for (const field of ['label', 'condition', 'style', 'dashed', 'tone', 'color', 'width', 'arrow', 'fromPort', 'toPort', 'routing', 'waypoints', 'bidirectional']) {
          if (upd[field] !== undefined) edge[field] = upd[field];
        }
        target.edges[idx] = edge;
      }
    }

    if (Array.isArray(patch.reverseEdges)) {
      for (const sel of patch.reverseEdges) {
        const idx = findEdgeMatchIndex(target.edges, sel);
        if (idx < 0) {
          throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: edge not found for reverseEdges (available: ${describeEdges() || 'none'})`);
        }
        const edge = { ...target.edges[idx] };
        const prevFrom = edge.from;
        edge.from = edge.to;
        edge.to = prevFrom;
        if (edge.fromPort !== undefined || edge.toPort !== undefined) {
          const prevPort = edge.fromPort;
          if (edge.toPort !== undefined) edge.fromPort = edge.toPort;
          else delete edge.fromPort;
          if (prevPort !== undefined) edge.toPort = prevPort;
          else delete edge.toPort;
        }
        if (Array.isArray(edge.waypoints) && edge.waypoints.length > 1) {
          edge.waypoints = [...edge.waypoints].reverse();
        }
        target.edges[idx] = edge;
      }
    }

    if (Array.isArray(patch.removeEdges)) {
      const toRemove = new Set();
      for (const sel of patch.removeEdges) {
        const idx = findEdgeMatchIndex(target.edges, sel);
        if (idx < 0) {
          throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: edge not found for removeEdges (available: ${describeEdges() || 'none'})`);
        }
        toRemove.add(idx);
      }
      target.edges = target.edges.filter((_, idx) => !toRemove.has(idx));
    }

    if (Array.isArray(patch.addEdges)) {
      for (const edge of patch.addEdges) {
        target.edges.push(structuredClone(edge));
      }
    }
  }

  // 4. Sequence diagram actors & messages
  if (inferred === 'sequence') {
    if (Array.isArray(patch.actorGroups)) {
      target.actorGroups = structuredClone(patch.actorGroups);
    }
    if (Array.isArray(patch.updateActors) && Array.isArray(target.actors)) {
      for (const upd of patch.updateActors) {
        const needle = upd?.id || upd?.matchLabel;
        if (!needle) continue;
        const ai = target.actors.findIndex((a) => matchesNodeIdentifier(a, needle));
        if (ai < 0) {
          const avail = target.actors.map((a) => `${nodeIdOf(a)}(${nodeLabelOf(a)})`);
          throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: actor "${needle}" not found (available: ${avail.join(', ')})`);
        }
        const obj = ensureNodeObject(target.actors[ai]);
        for (const field of ['label', 'detail', 'group', 'tone', 'emphasis']) {
          if (upd[field] !== undefined) obj[field] = upd[field];
        }
        target.actors[ai] = obj;
      }
    }
    if (Array.isArray(patch.addActors)) {
      target.actors = Array.isArray(target.actors) ? target.actors : [];
      for (const added of patch.addActors) {
        const obj = {
          ...(added.id ? { id: added.id } : {}),
          label: added.label,
          ...(added.detail !== undefined ? { detail: added.detail } : {}),
          ...(added.group !== undefined ? { group: added.group } : {}),
          ...(added.tone !== undefined ? { tone: added.tone } : {}),
          ...(added.emphasis !== undefined ? { emphasis: added.emphasis } : {})
        };
        if (Number.isInteger(added.insertIndex)) {
          const pos = Math.max(0, Math.min(target.actors.length, added.insertIndex));
          target.actors.splice(pos, 0, obj);
        } else {
          target.actors.push(obj);
        }
      }
    }
    if (Array.isArray(patch.removeActors) && patch.removeActors.length > 0 && Array.isArray(target.actors)) {
      const removed = new Set();
      target.actors = target.actors.filter((a) => {
        if (patch.removeActors.some((needle) => matchesNodeIdentifier(a, needle))) {
          removed.add(normToken(nodeIdOf(a)));
          removed.add(normToken(nodeLabelOf(a)));
          return false;
        }
        return true;
      });
      if (removed.size > 0 && Array.isArray(target.messages)) {
        target.messages = target.messages.filter((m) => !removed.has(normToken(m.from)) && !removed.has(normToken(m.to)));
      }
    }

    const hasMsgOps = [patch.updateMessages, patch.reverseMessages, patch.removeMessages, patch.addMessages]
      .some((arr) => Array.isArray(arr) && arr.length > 0);
    if (hasMsgOps) {
      target.messages = Array.isArray(target.messages) ? target.messages : [];
      const describeMsgs = () => target.messages.map((m, idx) => `step ${idx + 1}: ${m.from}->${m.to}${m.label ? `(${m.label})` : ''}`).join(', ');

      if (Array.isArray(patch.updateMessages)) {
        for (const upd of patch.updateMessages) {
          const idx = findEdgeMatchIndex(target.messages, upd, { oneBasedStep: true });
          if (idx < 0) {
            throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: message not found for updateMessages (available: ${describeMsgs() || 'none'})`);
          }
          const msg = { ...target.messages[idx] };
          if (upd.newFrom !== undefined) msg.from = upd.newFrom;
          if (upd.newTo !== undefined) msg.to = upd.newTo;
          for (const field of ['label', 'style', 'dashed', 'tone', 'bidirectional']) {
            if (upd[field] !== undefined) msg[field] = upd[field];
          }
          target.messages[idx] = msg;
        }
      }

      if (Array.isArray(patch.reverseMessages)) {
        for (const sel of patch.reverseMessages) {
          const idx = findEdgeMatchIndex(target.messages, sel, { oneBasedStep: true });
          if (idx < 0) {
            throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: message not found for reverseMessages (available: ${describeMsgs() || 'none'})`);
          }
          const msg = { ...target.messages[idx] };
          const prevFrom = msg.from;
          msg.from = msg.to;
          msg.to = prevFrom;
          target.messages[idx] = msg;
        }
      }

      if (Array.isArray(patch.removeMessages)) {
        const toRemove = new Set();
        for (const sel of patch.removeMessages) {
          const idx = findEdgeMatchIndex(target.messages, sel, { oneBasedStep: true });
          if (idx < 0) {
            throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: message not found for removeMessages (available: ${describeMsgs() || 'none'})`);
          }
          toRemove.add(idx);
        }
        target.messages = target.messages.filter((_, idx) => !toRemove.has(idx));
      }

      if (Array.isArray(patch.addMessages)) {
        for (const added of patch.addMessages) {
          const msgObj = {
            from: added.from,
            to: added.to,
            ...(added.label !== undefined ? { label: added.label } : {}),
            ...(added.style !== undefined ? { style: added.style } : {}),
            ...(added.dashed !== undefined ? { dashed: added.dashed } : {}),
            ...(added.tone !== undefined ? { tone: added.tone } : {}),
            ...(added.bidirectional !== undefined ? { bidirectional: added.bidirectional } : {})
          };
          if (Number.isInteger(added.insertIndex)) {
            const pos = Math.max(0, Math.min(target.messages.length, added.insertIndex));
            target.messages.splice(pos, 0, msgObj);
          } else {
            target.messages.push(msgObj);
          }
        }
      }
    }
  }

  return target;
}

export function applyPresentationPatchOps(rawDeck, ops) {
  if (!rawDeck || typeof rawDeck !== 'object' || !Array.isArray(rawDeck.slides)) {
    throw new PresentationToolError('PRESENTATION_SPEC_INVALID', 'cached presentation spec is invalid');
  }
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new PresentationToolError('PRESENTATION_PATCH_INVALID', 'presentation.patch ops must be a non-empty array');
  }
  const next = structuredClone(rawDeck);
  const slides = next.slides;
  const ALLOWED_META_KEYS = new Set(['title', 'subtitle', 'tagline', 'theme', 'customTheme', 'style', 'author', 'date', 'footer', 'classification', 'securityLevel', 'confidentiality', 'proposalType', 'allowSimpleDraft', 'allowImplementationPlan']);

  for (let i = 0; i < ops.length; i += 1) {
    const item = ops[i];
    const op = item?.op;
    const prefix = `ops[${i}] (${op || 'unknown'})`;
    if (op === 'update_slide') {
      const idx = item.slideIndex;
      if (!Number.isInteger(idx) || idx < 1 || idx > slides.length) {
        throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: slideIndex ${idx} out of range 1..${slides.length}`);
      }
      const target = { ...slides[idx - 1] };
      const patchFields = item.slide ?? item.set;
      if (patchFields && typeof patchFields === 'object' && !Array.isArray(patchFields)) {
        for (const [k, v] of Object.entries(patchFields)) {
          target[k] = structuredClone(v);
        }
      }
      if (Array.isArray(item.unset)) {
        for (const key of item.unset) {
          delete target[key];
        }
      }
      slides[idx - 1] = target;
    } else if (op === 'patch_diagram') {
      const idx = item.slideIndex;
      if (!Number.isInteger(idx) || idx < 1 || idx > slides.length) {
        throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: slideIndex ${idx} out of range 1..${slides.length}`);
      }
      slides[idx - 1] = applyDiagramPatchToSlide(slides[idx - 1], item.diagramPatch ?? item.patch ?? item.diagram ?? item.set, prefix);
    } else if (op === 'replace_slide') {
      const idx = item.slideIndex;
      if (!Number.isInteger(idx) || idx < 1 || idx > slides.length) {
        throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: slideIndex ${idx} out of range 1..${slides.length}`);
      }
      if (!item.slide || typeof item.slide !== 'object' || typeof item.slide.title !== 'string' || !item.slide.title.trim()) {
        throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: slide object with title is required`);
      }
      slides[idx - 1] = structuredClone(item.slide);
    } else if (op === 'insert_slide') {
      if (!item.slide || typeof item.slide !== 'object' || typeof item.slide.title !== 'string' || !item.slide.title.trim()) {
        throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: slide object with title is required`);
      }
      if (slides.length >= 40) {
        throw new SafetyError(SAFETY_ERROR_CODES.CONTENT_TOO_LARGE, `${prefix}: deck already has maximum 40 slides`);
      }
      const idx = item.slideIndex === undefined ? slides.length + 1 : item.slideIndex;
      if (!Number.isInteger(idx) || idx < 1 || idx > slides.length + 1) {
        throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: slideIndex ${idx} out of range 1..${slides.length + 1}`);
      }
      slides.splice(idx - 1, 0, structuredClone(item.slide));
    } else if (op === 'remove_slide') {
      const idx = item.slideIndex;
      if (slides.length <= 1) {
        throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: cannot remove the last remaining slide`);
      }
      if (!Number.isInteger(idx) || idx < 1 || idx > slides.length) {
        throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: slideIndex ${idx} out of range 1..${slides.length}`);
      }
      slides.splice(idx - 1, 1);
    } else if (op === 'move_slide') {
      const from = item.fromIndex;
      const to = item.toIndex;
      if (!Number.isInteger(from) || from < 1 || from > slides.length || !Number.isInteger(to) || to < 1 || to > slides.length) {
        throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: fromIndex/toIndex must be within 1..${slides.length}`);
      }
      const [moved] = slides.splice(from - 1, 1);
      slides.splice(to - 1, 0, moved);
    } else if (op === 'update_meta') {
      const metaFields = item.meta ?? item.set;
      if (metaFields && typeof metaFields === 'object' && !Array.isArray(metaFields)) {
        for (const [k, v] of Object.entries(metaFields)) {
          if (!ALLOWED_META_KEYS.has(k)) {
            throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: metadata key "${k}" is not allowed`);
          }
          if ((k === 'customTheme' || k === 'style') && v && typeof v === 'object' && !Array.isArray(v) && next[k] && typeof next[k] === 'object') {
            next[k] = { ...next[k], ...structuredClone(v) };
          } else {
            next[k] = structuredClone(v);
          }
        }
      }
      if (Array.isArray(item.unset)) {
        for (const key of item.unset) {
          if (ALLOWED_META_KEYS.has(key) && key !== 'title') delete next[key];
        }
      }
    } else {
      throw new PresentationToolError('PRESENTATION_PATCH_INVALID', `${prefix}: unsupported op`);
    }
  }
  return next;
}

const TOP_LEVEL_DECK_ALIAS_KEYS = ['title', 'subtitle', 'tagline', 'theme', 'customTheme', 'style', 'author', 'date', 'footer', 'classification', 'securityLevel', 'confidentiality', 'proposalType', 'allowSimpleDraft', 'allowImplementationPlan', 'slides'];

export function normalizePresentationBuildInput(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return rawInput;
  let next = rawInput;
  const hasTopDeckField = TOP_LEVEL_DECK_ALIAS_KEYS.some((key) => rawInput[key] !== undefined);
  if (hasTopDeckField) {
    next = { ...rawInput };
    const existingDeck = next.deck && typeof next.deck === 'object' && !Array.isArray(next.deck)
      ? { ...next.deck }
      : (next.deck === undefined ? {} : null);
    if (!existingDeck) return rawInput;
    for (const key of TOP_LEVEL_DECK_ALIAS_KEYS) {
      if (next[key] === undefined) continue;
      if ((key === 'customTheme' || key === 'style') && next[key] && typeof next[key] === 'object' && !Array.isArray(next[key])) {
        const deckObj = existingDeck[key] && typeof existingDeck[key] === 'object' && !Array.isArray(existingDeck[key])
          ? existingDeck[key]
          : {};
        existingDeck[key] = { ...next[key], ...deckObj };
      } else if (existingDeck[key] === undefined) {
        existingDeck[key] = next[key];
      }
      delete next[key];
    }
    next.deck = existingDeck;
  }
  if (next.deck && typeof next.deck === 'object' && Array.isArray(next.deck.slides)) {
    const nextSlides = next.deck.slides.map(canonicalizeFreeformSlideAliases);
    if (nextSlides.some((s, i) => s !== next.deck.slides[i])) {
      next = { ...next, deck: { ...next.deck, slides: nextSlides } };
    }
  }
  return next;
}

const mergeReferenceStyleIntoDeck = (rawDeck, extracted) => {
  if (!extracted?.recommendedStyle) return rawDeck;
  const recTheme = extracted.recommendedStyle.customTheme || {};
  const recStyle = extracted.recommendedStyle.style || {};
  return {
    ...rawDeck,
    customTheme: {
      ...recTheme,
      ...(rawDeck?.customTheme && typeof rawDeck.customTheme === 'object' ? rawDeck.customTheme : {})
    },
    style: {
      ...recStyle,
      ...(rawDeck?.style && typeof rawDeck.style === 'object' ? rawDeck.style : {})
    }
  };
};

const MAX_VERSION_ATTEMPTS = 999;

const normalizePathKey = (value) => (process.platform === 'win32' ? String(value).toLowerCase() : String(value));

export function parseVersionedPresentationPath(filePath) {
  const ext = extname(filePath);
  const withoutExt = ext ? filePath.slice(0, filePath.length - ext.length) : filePath;
  const match = /^(.*?)([-_])v(\d+)$/iu.exec(withoutExt);
  if (match && match[1] && !/[\\/]$/u.test(match[1])) {
    return {
      stem: match[1],
      separator: match[2],
      version: Math.max(1, Number.parseInt(match[3], 10)),
      ext
    };
  }
  return {
    stem: withoutExt,
    separator: '-',
    version: 1,
    ext
  };
}

export function formatVersionedPresentationPath(parsed, version) {
  return `${parsed.stem}${parsed.separator}v${version}${parsed.ext}`;
}

async function resolveNextVersionedMonitorTarget(monitor, requestedPath, { allowOverwrite = false, createdPathsThisRun } = {}) {
  let initial;
  try {
    initial = await monitor.canonicalPath(requestedPath, { forWrite: true });
  } catch (error) {
    if (error?.code === SAFETY_ERROR_CODES.WORKSPACE_PARENT_NOT_FOUND) {
      const leaf = String(requestedPath).split(/[\\/]/u).filter(Boolean).pop() || 'presentation.pptx';
      throw new SafetyError(
        SAFETY_ERROR_CODES.WORKSPACE_PARENT_NOT_FOUND,
        `parent directory does not exist for "${requestedPath}"; write to the workspace root (e.g. "${leaf}") or an existing workspace directory`
      );
    }
    throw error;
  }
  if (initial.exists && initial.metadata?.isDirectory()) {
    throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'target is a directory');
  }
  const initialKey = normalizePathKey(initial.absolutePath);
  const createdInThisRun = Boolean(createdPathsThisRun?.has(initialKey));
  if (!initial.exists || allowOverwrite || createdInThisRun) {
    return {
      requestedPath: initial.path,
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
        requestedPath: initial.path,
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

async function resolveNextVersionedCliPath(outputPath, { overwrite = false } = {}) {
  const absoluteInitial = resolve(outputPath);
  const existing = await stat(absoluteInitial).catch(() => null);
  if (existing?.isDirectory()) {
    throw new Error('PRESENTATION_OUTPUT_IS_DIRECTORY');
  }
  if (!existing || overwrite) {
    return {
      outputPath: absoluteInitial,
      versioned: false,
      exclusive: !existing && !overwrite
    };
  }
  const parsed = parseVersionedPresentationPath(absoluteInitial);
  for (let nextVersion = parsed.version + 1; nextVersion <= parsed.version + MAX_VERSION_ATTEMPTS; nextVersion += 1) {
    const candidate = formatVersionedPresentationPath(parsed, nextVersion);
    const candidateStat = await stat(candidate).catch(() => null);
    if (!candidateStat) {
      return {
        outputPath: candidate,
        versioned: true,
        version: nextVersion,
        versionedFrom: absoluteInitial,
        exclusive: true
      };
    }
  }
  throw new Error(`PRESENTATION_VERSION_EXHAUSTED:${absoluteInitial}`);
}

async function atomicWriteBytes(targetAbsolutePath, data, { exclusive = false } = {}) {
  await mkdir(dirname(targetAbsolutePath), { recursive: true });
  if (exclusive) {
    try {
      await writeFile(targetAbsolutePath, data, { flag: 'wx', mode: 0o600 });
      return;
    } catch (error) {
      if (error?.code === 'EEXIST') {
        throw new SafetyError('EXECUTOR_WRITE_TARGET_EXISTS', 'target file already exists');
      }
      throw new SafetyError('EXECUTOR_WRITE_FAILED');
    }
  }
  const tempPath = `${targetAbsolutePath}.dda-${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, data, { flag: 'wx', mode: 0o600 });
    await rename(tempPath, targetAbsolutePath);
  } catch (error) {
    if (error?.code === 'EEXIST' || error?.code === 'EPERM' || error?.code === 'EXDEV') {
      await writeFile(targetAbsolutePath, data, { mode: 0o600 });
    } else {
      throw new SafetyError('EXECUTOR_WRITE_FAILED');
    }
  } finally {
    await unlink(tempPath).catch(() => {});
  }
}

const PROPOSAL_TITLE_DEPTH_RE = /(?:设计方案|技术方案|架构方案|解决方案|建设方案|改造方案|治理方案|立项方案|详细设计|总体设计)/iu;
const STRUCTURED_DIAGRAM_LAYOUTS_FOR_GATE = new Set(['architecture', 'topology', 'flowchart', 'sequence', 'freeform', 'diagram']);
const COMPOSITE_DIAGRAM_ZONE_KINDS = new Set(['architecture', 'topology', 'flowchart', 'sequence', 'freeform', 'layers', 'svg']);

export function assessProposalDepthGate({ effectiveRawDeck, deck, audit, latestStorylinePlan, checkLayout } = {}) {
  if (checkLayout === false) return;
  if (effectiveRawDeck?.allowSimpleDraft === true) return;
  const slides = Array.isArray(deck?.slides) ? deck.slides : [];
  if (slides.length <= 2 && slides.every((s) => s.layout === 'freeform')) return;

  const proposalType = String(effectiveRawDeck?.proposalType ?? '').trim().toLowerCase();
  const isProposalDeck = ['technical', 'sp-bp', 'client-solution', 'review-plan'].includes(proposalType)
    || PROPOSAL_TITLE_DEPTH_RE.test(`${deck?.title || ''} ${deck?.subtitle || ''}`)
    || latestStorylinePlan?.needsDetailUnpacking === true;
  if (!isProposalDeck) return;

  const warnings = Array.isArray(audit?.warnings) ? audit.warnings : [];
  const hasPlaceholder = warnings.some((w) => w?.code === 'SLIDE_PLACEHOLDER_CONTENT');
  const tooFewSlides = slides.length < 5;
  const hasStructuredVisualOrTable = slides.some((s) => {
    if (STRUCTURED_DIAGRAM_LAYOUTS_FOR_GATE.has(s.layout)) return true;
    if (s.layout === 'table' || s.layout === 'comparison') return true;
    if (s.layout === 'composite' && Array.isArray(s.zones)) {
      return s.zones.some((z) => COMPOSITE_DIAGRAM_ZONE_KINDS.has(String(z?.kind || z?.type || '').toLowerCase()) || z?.kind === 'table');
    }
    return false;
  });
  const lacksGranularity = warnings.some((w) => w?.code === 'HIGH_LEVEL_DECK_LACKS_GRANULARITY');

  const reasons = [];
  if (hasPlaceholder) reasons.push('存在未补齐占位符（SLIDE_PLACEHOLDER_CONTENT）');
  if (tooFewSlides) reasons.push(`方案胶片页数过少（当前 ${slides.length} 页，至少 5 页）`);
  if (!hasStructuredVisualOrTable) reasons.push('缺少结构化方案图（架构图/拓扑图/流程图/交互图）或对比/参数表格');
  if (lacksGranularity) reasons.push('多页内容过于抽象/缺少具体机制与量化锚点（HIGH_LEVEL_DECK_LACKS_GRANULARITY）');
  if (reasons.length === 0) return;

  throw new PresentationToolError(
    'PRESENTATION_DETAIL_INSUFFICIENT',
    `当前输入信息或胶片内容过于简陋，达不到华为设计方案胶片的层次与丰富度要求（未写入任何 .pptx 文件）。触发原因：${reasons.join('；')}。请不要输出简化版或敷衍版本：请调用 user.clarify 向用户继续追问缺失的架构分层与子模块、核心流程与异常分支、组件交互链路、对比表格维度及量化指标，直到挖出所有细节后再生成；若当前无法向用户追问或用户暂未提供足够细节，请直接停止并清晰列出所需补充的信息，宁缺毋滥。`
  );
}

export function registerPresentationTools(registry, {
  leaseProvider,
  monitor,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed,
  visionReviewer,
  contentReviewer,
  getTurnReferenceImages
} = {}) {
  const getLease = typeof leaseProvider === 'function' ? leaseProvider : () => undefined;
  const available = typeof leaseProvider?.canLease === 'function'
    ? leaseProvider.canLease(CAPABILITIES.WRITE_FILE)
    : true;
  // Track canonical absolute paths created during this run so layout-fix retries
  // can update the run's own new version without clobbering any pre-existing file,
  // and cache the latest effective raw Deck Spec per built path so presentation.patch
  // can apply targeted slide/field edits without resending the full deck JSON.
  const createdPathsThisRun = new Set();
  const builtDecksThisRun = new Map();
  let latestStorylinePlan = null;

  const PRESENTATION_TOOL_OUTPUT_BUDGET = Math.floor(MAX_BOUNDED_OUTPUT * 0.85);
  const VISUAL_ATTACHMENT_OVERHEAD_RESERVE = 2048;

  const jsonUtf8Bytes = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8');

  const buildVisualAttachments = (deck, images = [], { maxCount = 4, maxTotalBytes = PRESENTATION_TOOL_OUTPUT_BUDGET } = {}) => {
    const candidates = Array.isArray(images) ? images.slice(0, maxCount) : [];
    const attachments = [];
    let usedBytes = 0;
    let omittedCount = 0;
    for (const img of candidates) {
      if (!img || typeof img.dataBase64 !== 'string' || !img.dataBase64) continue;
      const s = deck?.slides?.[img.slide - 1];
      const entry = {
        slide: img.slide,
        mimeType: img.mimeType || 'image/png',
        dataBase64: img.dataBase64,
        caption: `Slide ${img.slide} (${s?.layout || 'slide'}): ${s?.title || '(untitled)'}`
      };
      const entryBytes = jsonUtf8Bytes(entry) + 4;
      if (usedBytes + entryBytes > maxTotalBytes) {
        omittedCount += 1;
        continue;
      }
      attachments.push(entry);
      usedBytes += entryBytes;
    }
    return { attachments, omittedCount };
  };

  const fitDiagramSummariesToBudget = (basePayload, summaries, maxBytes) => {
    if (!Array.isArray(summaries) || summaries.length === 0) {
      return { diagramSummaries: [], truncated: false };
    }
    const withFull = { ...basePayload, diagramSummaries: summaries };
    if (jsonUtf8Bytes(withFull) <= maxBytes) {
      return { diagramSummaries: summaries, truncated: false };
    }
    const kept = [];
    for (const item of summaries) {
      const next = [...kept, item];
      if (jsonUtf8Bytes({ ...basePayload, diagramSummaries: next, diagramSummariesTruncated: true }) <= maxBytes) {
        kept.push(item);
      } else {
        const compactItem = {
          slide: item.slide,
          diagramSummary: {
            layout: item.diagramSummary?.layout ?? 'diagram',
            ...(Array.isArray(item.diagramSummary?.layers) ? { layerCount: item.diagramSummary.layers.length } : {}),
            ...(Array.isArray(item.diagramSummary?.nodes) ? { nodeCount: item.diagramSummary.nodes.length } : {}),
            ...(Array.isArray(item.diagramSummary?.edges) ? { edgeCount: item.diagramSummary.edges.length } : {}),
            ...(Array.isArray(item.diagramSummary?.actors) ? { actorCount: item.diagramSummary.actors.length } : {}),
            ...(Array.isArray(item.diagramSummary?.messages) ? { messageCount: item.diagramSummary.messages.length } : {}),
            ...(Array.isArray(item.diagramSummary?.texts) ? { textCount: item.diagramSummary.texts.length } : {}),
            truncated: true
          }
        };
        if (jsonUtf8Bytes({ ...basePayload, diagramSummaries: [...kept, compactItem], diagramSummariesTruncated: true }) <= maxBytes) {
          kept.push(compactItem);
        } else {
          break;
        }
      }
    }
    return { diagramSummaries: kept, truncated: true };
  };

  const loadPresentationState = async (canonical, { allowMissingSpec = false } = {}) => {
    const targetKey = normalizePathKey(canonical.absolutePath);
    const cached = builtDecksThisRun.get(targetKey);
    if (cached) {
      return { ...cached, source: 'run_cache' };
    }
    if (!canonical.exists || canonical.metadata?.isDirectory()) {
      return null;
    }
    if (canonical.metadata?.size > MAX_PPTX_BYTES) {
      throw new SafetyError(SAFETY_ERROR_CODES.CONTENT_TOO_LARGE, `pptx exceeds ${MAX_PPTX_BYTES} bytes`);
    }
    const bytes = await readFile(canonical.absolutePath);
    const extracted = await extractDeckSpecFromPptx(bytes);
    if (extracted?.rawDeck) {
      const deck = normalizeDeckSpec(extracted.rawDeck);
      const audit = auditDeckSpec(deck);
      const previewHtml = renderDeckPreviewHtml(deck);
      const loaded = {
        source: 'embedded_pptx',
        rawDeck: extracted.rawDeck,
        deck,
        previewHtml,
        audit,
        visualCheck: null,
        previewHtmlPath: extracted.previewHtmlPath,
        referenceStylePath: extracted.referenceStylePath
      };
      builtDecksThisRun.set(targetKey, loaded);
      return loaded;
    }
    if (allowMissingSpec) {
      const ooxml = await readPptxMetadata(bytes, { includeSlideText: true, includeSourceLinks: true });
      return { source: 'ooxml_only', ooxml };
    }
    return null;
  };

  const compileAndWritePresentation = async ({
    actionName,
    targetPath,
    previewHtmlPath,
    allowOverwrite,
    effectiveRawDeck,
    resolvedRefStylePath,
    checkLayout,
    context
  }) => {
    const signal = context?.signal;
    const resolvedTarget = await resolveNextVersionedMonitorTarget(monitor, targetPath, {
      allowOverwrite,
      createdPathsThisRun
    });
    const resolvedPreview = previewHtmlPath
      ? await resolveNextVersionedMonitorTarget(monitor, previewHtmlPath, {
          allowOverwrite,
          createdPathsThisRun
        })
      : undefined;

    const browserSession = createHeadlessBrowserSession({ signal });
    let deck;
    let buffer;
    let audit;
    let ooxml;
    let previewHtml;
    let visualCheck;
    try {
      ({ deck, buffer, audit } = await buildPresentationBuffer(effectiveRawDeck, {
        browserSession,
        signal,
        embeddedMeta: {
          ...(resolvedPreview ? { previewHtmlPath: resolvedPreview.targetPath } : {}),
          ...(resolvedRefStylePath ? { referenceStylePath: resolvedRefStylePath } : {})
        }
      }));
      if (buffer.byteLength > MAX_PPTX_BYTES) {
        throw new SafetyError(SAFETY_ERROR_CODES.CONTENT_TOO_LARGE, `pptx exceeds ${MAX_PPTX_BYTES} bytes`);
      }
      assessProposalDepthGate({ effectiveRawDeck, deck, audit, latestStorylinePlan, checkLayout });
      ooxml = await readPptxMetadata(buffer, { includeSlideText: true, includeSourceLinks: true });
      previewHtml = renderDeckPreviewHtml(deck);
      visualCheck = checkLayout === false
        ? { status: 'SKIPPED', engine: 'skipped', checkedSlides: 0, overflows: [], overlaps: [], outOfBounds: [], edgeLabelIssues: [], svgIssues: [], screenshots: [] }
        : await checkDeckPreviewLayout(previewHtml, { browserSession, signal });
    } finally {
      await browserSession.close();
    }

    const leaseRequest = {
      path: resolvedTarget.targetPath,
      slideCount: deck.slides.length,
      theme: deck.themeId,
      bytes: buffer.byteLength,
      ...(resolvedPreview ? { previewHtmlPath: resolvedPreview.targetPath } : {})
    };
    let lease;
    let effectStarted = false;
    try {
      lease = await getLease({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, context });
      if (typeof leaseProvider === 'function' && !lease) throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED);
      await onLeaseStarted?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, context });
      effectStarted = true;

      const authorization = await monitor.authorize(ACTIONS.WRITE_FILE, { path: resolvedTarget.targetPath, content: '' }, lease);
      if (authorization.path.exists && authorization.path.metadata?.isDirectory()) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'target is a directory');
      }
      const refreshed = await monitor.canonicalPath(resolvedTarget.targetPath, { forWrite: true });
      if (refreshed.absolutePath !== authorization.path.absolutePath) {
        throw new SafetyError('EXECUTOR_WRITE_TARGET_CHANGED');
      }
      let previewTarget;
      if (resolvedPreview) {
        previewTarget = await monitor.canonicalPath(resolvedPreview.targetPath, { forWrite: true });
        if (previewTarget.exists && previewTarget.metadata?.isDirectory()) {
          throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'previewHtmlPath is a directory');
        }
        if (previewTarget.absolutePath !== resolvedPreview.canonical.absolutePath) {
          throw new SafetyError('EXECUTOR_WRITE_TARGET_CHANGED');
        }
      }
      await atomicWriteBytes(authorization.path.absolutePath, buffer, { exclusive: resolvedTarget.exclusive });
      const targetKey = normalizePathKey(authorization.path.absolutePath);
      createdPathsThisRun.add(targetKey);

      let writtenPreviewPath;
      let writtenPreviewDigest;
      if (previewTarget) {
        const previewBuffer = Buffer.from(previewHtml, 'utf8');
        await atomicWriteBytes(previewTarget.absolutePath, previewBuffer, { exclusive: resolvedPreview.exclusive });
        createdPathsThisRun.add(normalizePathKey(previewTarget.absolutePath));
        writtenPreviewPath = previewTarget.path;
        writtenPreviewDigest = sha256(previewBuffer);
      }

      builtDecksThisRun.set(targetKey, {
        rawDeck: structuredClone(effectiveRawDeck),
        deck,
        previewHtml,
        audit,
        visualCheck,
        previewHtmlPath: writtenPreviewPath,
        referenceStylePath: resolvedRefStylePath
      });

      const edgeLabelIssues = Array.isArray(visualCheck?.edgeLabelIssues) ? visualCheck.edgeLabelIssues : [];
      const svgIssues = Array.isArray(visualCheck?.svgIssues) ? visualCheck.svgIssues : [];
      const auditWarnings = Array.isArray(audit?.warnings) ? audit.warnings : [];
      const blockingAuditCount = Number.isInteger(audit?.blockingWarningCount)
        ? audit.blockingWarningCount
        : auditWarnings.filter((w) => w?.severity !== 'advisory').length;
      const advisoryAuditCount = Math.max(0, auditWarnings.length - blockingAuditCount);
      const hasDomIssues = (Array.isArray(visualCheck?.overflows) && visualCheck.overflows.length > 0)
        || (Array.isArray(visualCheck?.overlaps) && visualCheck.overlaps.length > 0)
        || (Array.isArray(visualCheck?.outOfBounds) && visualCheck.outOfBounds.length > 0)
        || edgeLabelIssues.length > 0
        || svgIssues.length > 0;
      const hasRefineIssues = blockingAuditCount > 0 || hasDomIssues;
      const visionAvailability = typeof visionReviewer?.checkAvailability === 'function'
        ? visionReviewer.checkAvailability()
        : { available: typeof visionReviewer === 'function' };
      const visualReviewAvailable = visionAvailability?.available === true;
      const contentAvailability = typeof contentReviewer?.checkAvailability === 'function'
        ? contentReviewer.checkAvailability()
        : { available: typeof contentReviewer === 'function' };
      const contentReviewAvailable = contentAvailability?.available === true;
      const hasPlaceholderOrAbstract = auditWarnings.some((w) => ['SLIDE_PLACEHOLDER_CONTENT', 'HIGH_LEVEL_ABSTRACT_SLIDE', 'HIGH_LEVEL_DECK_LACKS_GRANULARITY'].includes(w?.code));
      const isSketchDeck = deck.slides.length <= 2 && deck.slides.every((s) => s.layout === 'freeform');
      const result = {
        ok: true,
        action: actionName,
        path: authorization.path.path,
        absolutePath: authorization.path.absolutePath,
        ...(resolvedTarget.versioned ? {
          versioned: true,
          version: resolvedTarget.version,
          versionedFrom: resolvedTarget.requestedPath
        } : {}),
        ...(hasRefineIssues ? {
          refineInPlacePath: authorization.path.path,
          refineHint: `To fix blocking layout/visual warnings (${blockingAuditCount} blocking${advisoryAuditCount > 0 ? `, ${advisoryAuditCount} advisory` : ''}) in place without resending the full deck JSON, call presentation.patch({ path: "${authorization.path.path}", ops: [...] })${writtenPreviewPath ? ` (preview "${writtenPreviewPath}" updates automatically)` : ''}.${hasPlaceholderOrAbstract ? ' Unresolved "(待补充)" placeholders or overly high-level claims should be unpacked with the user via user.clarify instead of guessing.' : ''} Do NOT pad filler prose just to clear advisory warnings.`
        } : {}),
        ...(!latestStorylinePlan && deck.slides.length >= 6 && !isSketchDeck ? {
          storylineProcessHint: 'Note: presentation.build ran without calling presentation.plan_storyline first. Run presentation.content_review now to verify executive depth, and call presentation.plan_storyline before building future >=6-slide decks.'
        } : {}),
        visualReviewAvailable,
        contentReviewAvailable,
        ...(!hasRefineIssues && checkLayout !== false && deck.slides.length >= 5 ? {
          contentReviewHint: `Structural and DOM checks passed. Call presentation.content_review({ path: "${authorization.path.path}" }) once to run an independent executive red-team audit of storyline logic, option rigor, evidence grounding, tradeoffs, and executive pushback Q&A (works on text-only and vision models).`
        } : {}),
        ...(!hasRefineIssues && checkLayout !== false && visualReviewAvailable ? {
          visualReviewHint: `Structural and DOM checks passed. Call presentation.visual_review({ path: "${authorization.path.path}" }) once to visually audit rendered 16:9 slide screenshots with the VLM before final delivery, and apply presentation.patch if any high-severity visual findings are reported.`
        } : {}),
        bytesWritten: buffer.byteLength,
        contentDigest: sha256(buffer),
        slideCount: ooxml.slideCount,
        entryCount: ooxml.entryCount,
        theme: deck.themeId,
        style: deck.style,
        ...(resolvedRefStylePath ? { referenceStylePath: resolvedRefStylePath } : {}),
        layouts: deck.slides.map((s) => s.layout),
        layoutAudit: audit,
        visualCheck: {
          status: visualCheck.status,
          engine: visualCheck.engine,
          checkedSlides: visualCheck.checkedSlides,
          overflows: visualCheck.overflows,
          overlaps: visualCheck.overlaps,
          outOfBounds: visualCheck.outOfBounds,
          edgeLabelIssues,
          svgIssues,
          ...(visualCheck.note ? { note: visualCheck.note } : {})
        },
        ...(writtenPreviewPath ? { previewHtmlPath: writtenPreviewPath, previewHtmlAbsolutePath: previewTarget.absolutePath, previewHtmlContentDigest: writtenPreviewDigest } : {}),
        lease: authorization.lease?.id ?? null,
        state: 'OBSERVED'
      };
      await onLeaseConsumed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, result, context });
      return result;
    } catch (error) {
      try {
        await onLeaseFailed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, error, context });
      } catch {
        // Preserve original error
      }
      if (!effectStarted && !error?.code) throw new Error('Lease preparation failed', { cause: error });
      throw error;
    }
  };

  registry.register({
    name: 'presentation.inspect_style',
    description: [
      'Read-only inspection of a reference file (.pptx, .potx, .html, .css, .json, .md, .txt, .js, .mjs) to extract its real visual style: theme/slide colors, cover vs. body polarity, CJK/Latin font faces, corner geometry (sharp/subtle/rounded), header/cover/card chrome, density, sample slide structure, and a ready-to-use recommendedStyle ({ customTheme, style }) for presentation.build.',
      'Always call this tool first whenever the user asks to match the style or template of a specific reference file.'
    ].join(' '),
    inputSchema: inspectStyleInputSchema,
    readOnly: true,
    metadata: {
      actionClass: 'OBSERVE'
    },
    handler: async (input) => {
      const refPath = typeof input?.path === 'string' ? input.path.trim() : '';
      if (!refPath) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_REQUIRED, 'presentation.inspect_style path is required');
      }
      const canonical = await monitor.canonicalPath(refPath, { forWrite: false });
      if (!canonical.exists || canonical.metadata?.isDirectory()) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'reference style path must be an existing file');
      }
      return inspectReferenceStyleFile(canonical.absolutePath, { displayPath: canonical.path });
    }
  });

  registry.register({
    name: 'presentation.inspect_sketch',
    description: [
      'Read-only sketch/whiteboard/wireframe analyzer for Sketch-to-Native-PPT authoring.',
      'Extracts containers, native editable PPT shape primitives (roundRect, cylinder, cloud, diamond, chevron, ellipse, arrow, brace, callout, text), normalized 1000x560 coordinates, verbatim labels, colors, and directional connector edges so you can call presentation.build (layout="freeform") with 100% native editable PPT elements.',
      'Automatically falls back to local OCR bounding boxes when a vision model is unavailable or rejects images.'
    ].join(' '),
    inputSchema: inspectSketchInputSchema,
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async (input, context) => {
      const rawPath = typeof input?.path === 'string' ? input.path.trim() : '';
      if (!rawPath) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_REQUIRED, 'presentation.inspect_sketch path is required');
      }
      const canonical = await monitor.canonicalPath(rawPath, { forWrite: false });
      if (!canonical.exists || canonical.metadata?.isDirectory()) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'sketch image path must be an existing file');
      }
      if (canonical.metadata?.size > MAX_INPUT_IMAGE_BYTES) {
        throw new SafetyError(SAFETY_ERROR_CODES.CONTENT_TOO_LARGE, `sketch image exceeds ${MAX_INPUT_IMAGE_BYTES} bytes`);
      }
      const bytes = await readFile(canonical.absolutePath);
      const imgInfo = detectImageFormat(bytes);
      const mimeByFormat = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
      const mimeType = imgInfo ? mimeByFormat[imgInfo.format] : undefined;
      if (!mimeType) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'sketch image must be a valid PNG, JPEG, WebP, or GIF image');
      }
      const ocrFallback = async () => {
        const extractor = createOcrExtractor({
          workspaceRoot: monitor.workspaceRoot,
          getAccessMode: () => monitor.accessMode
        });
        return extractor.extractText({ path: canonical.path, includeBoxes: true });
      };
      const result = await inspectSketchForPresentation({
        imageBytes: bytes,
        mimeType,
        fileName: canonical.path,
        focus: input?.focus,
        visionReviewer,
        ocrFallback,
        signal: context?.signal
      });
      const { imageDataBase64, imageMimeType, ...publicResult } = result;
      const basePayload = {
        ok: true,
        path: canonical.path,
        ...publicResult
      };
      let _visualAttachments;
      if (publicResult.status === 'EXTRACTED' && !publicResult.visionUnsupported && imageDataBase64) {
        const remaining = Math.max(0, PRESENTATION_TOOL_OUTPUT_BUDGET - jsonUtf8Bytes(basePayload) - VISUAL_ATTACHMENT_OVERHEAD_RESERVE);
        const att = {
          mimeType: imageMimeType || mimeType,
          dataBase64: imageDataBase64,
          caption: `Reference sketch: ${canonical.path}`
        };
        if (jsonUtf8Bytes(att) + 8 <= remaining) {
          _visualAttachments = [att];
        }
      }
      return {
        ...basePayload,
        ...(_visualAttachments?.length ? { _visualAttachments } : {})
      };
    }
  });

  registry.register({
    name: 'presentation.build',
    description: [
      'Compile Deck Spec JSON into a native editable 16:9 .pptx with themes, referenceStylePath matching, native vector diagrams, freeform native PPT shapes, SVG, charts, OOXML & Playwright checks.',
      `Default theme: ${DEFAULT_THEME} (White/Gray #FFFFFF/#F5F5F5 + Carbon #191919/#262626 + Huawei Red #C7000B, sharp industrial corners & clean grid tables). Themes: ${Object.keys(PRESENTATION_THEMES).join(', ')}.`,
      `Layouts: ${PRESENTATION_LAYOUTS.join(', ')}.`,
      `Key fields: section(number/tags), agenda(items w/ pageRange?), executive-summary(verdict, pillars[2-4], decision?), metrics(delta/trend), two-column(left, right), comparison(pairs), cards(cards), qa-grid(items), flow(steps), roadmap(phases[2-6], tracks[2-6]), matrix(quadrants[4]), architecture(layers: 2-${MAX_ARCHITECTURE_LAYERS}, groups[], leftSidebar/sidebar, kind/status/legend[]), topology(stages[2-5], node bullets[], bottomBar?, legend[], edges[]), flowchart(nodes, edges), sequence(actors, messages), freeform(canvas?, elements[]: 100% native editable 2D PPT shapes/containers/text + edges[] connectors w/ ports & routing — PREFERRED for Sketch-to-PPT!), diagram(svg), table(columns, rows: multi-line "**标题**\\n• 要点" or {title,text,bullets}, tableStyle="clean"?), chart(bar/horizontal-bar/stacked-bar/line/pie/doughnut), composite(zones[1-8] 12-col: kpi-strip/topology/architecture/flowchart/sequence/freeform/layers/table/chart/svg/steps/bullets/callout), bullets, summary(takeaways, highlight/cta), sources(1-${MAX_SOURCES}).`,
      'When converting a sketch/whiteboard image to native PPT elements, ALWAYS use layout="freeform" (or architecture/topology/flowchart/sequence if strictly matching those grids) — NEVER use layout="diagram" (<svg> rasterizes to PNG). Fix FREEFORM_NODE_OVERLAP/DANGLING_EDGE via presentation.patch (op="patch_diagram"); call presentation.visual_review({ path, referenceImagePath? }) for side-by-side fidelity check. Default overwrite=false auto-versions pre-existing files.'
    ].join(' '),
    inputSchema: buildInputSchema,
    promptSchema: buildPromptSchema,
    normalizeInput: normalizePresentationBuildInput,
    readOnly: false,
    metadata: {
      actionClass: 'SIDE_EFFECT',
      capability: CAPABILITIES.WRITE_FILE,
      available
    },
    handler: async (input, context) => {
      const targetPath = typeof input?.path === 'string' ? input.path.trim() : '';
      if (!targetPath || extname(targetPath).toLowerCase() !== '.pptx') {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'presentation.build path must end with .pptx');
      }
      const previewHtmlPath = typeof input?.previewHtmlPath === 'string' && input.previewHtmlPath.trim()
        ? input.previewHtmlPath.trim()
        : undefined;
      if (previewHtmlPath && extname(previewHtmlPath).toLowerCase() !== '.html') {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'previewHtmlPath must end with .html');
      }
      const referenceStylePath = typeof input?.referenceStylePath === 'string' && input.referenceStylePath.trim()
        ? input.referenceStylePath.trim()
        : undefined;
      const allowOverwrite = input?.overwrite === true;

      // Normalize top-level theme/customTheme/style aliases into deck (deck.* takes precedence),
      // then apply optional reference-file style extraction (authorized read path via SafetyMonitor).
      const mergedTopCustomTheme = (input.customTheme && typeof input.customTheme === 'object') || (input.deck?.customTheme && typeof input.deck.customTheme === 'object')
        ? {
            ...(input.customTheme && typeof input.customTheme === 'object' ? input.customTheme : {}),
            ...(input.deck?.customTheme && typeof input.deck.customTheme === 'object' ? input.deck.customTheme : {})
          }
        : undefined;
      const mergedTopStyle = (input.style && typeof input.style === 'object') || (input.deck?.style && typeof input.deck.style === 'object')
        ? {
            ...(input.style && typeof input.style === 'object' ? input.style : {}),
            ...(input.deck?.style && typeof input.deck.style === 'object' ? input.deck.style : {})
          }
        : undefined;
      let effectiveRawDeck = {
        ...(input.theme !== undefined ? { theme: input.theme } : {}),
        ...input.deck,
        ...(mergedTopCustomTheme ? { customTheme: mergedTopCustomTheme } : {}),
        ...(mergedTopStyle ? { style: mergedTopStyle } : {})
      };
      let resolvedRefStylePath;
      if (referenceStylePath) {
        const canonicalRef = await monitor.canonicalPath(referenceStylePath, { forWrite: false });
        if (!canonicalRef.exists || canonicalRef.metadata?.isDirectory()) {
          throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'referenceStylePath must be an existing file');
        }
        const extracted = await inspectReferenceStyleFile(canonicalRef.absolutePath, { displayPath: canonicalRef.path });
        effectiveRawDeck = mergeReferenceStyleIntoDeck(effectiveRawDeck, extracted);
        resolvedRefStylePath = canonicalRef.path;
      }

      return compileAndWritePresentation({
        actionName: 'build_presentation',
        targetPath,
        previewHtmlPath,
        allowOverwrite,
        effectiveRawDeck,
        resolvedRefStylePath,
        checkLayout: input?.checkLayout,
        context
      });
    }
  });

  registry.register({
    name: 'presentation.inspect',
    description: [
      'Read-only inspection of an existing .pptx deck (built in this run OR in a prior turn via embedded Deck Spec).',
      'Without slideIndex/slides, returns the full slide outline (1-based slide index, layout, title, and diagram hints) so you can locate the exact slide to edit.',
      'With slideIndex or slides[], returns each slide\'s exact editable spec, a deterministic diagramSummary (spatial regions like 左上/右下, exact node IDs, edge indices & arrow directions, sequence steps, or SVG text coordinates), layout warnings, and (by default) rendered 1280x720 PNG screenshot(s) so you can see the diagram before calling presentation.patch (op="patch_diagram" or "update_slide").',
      'ALWAYS call presentation.inspect before editing or fixing a diagram on an existing .pptx.'
    ].join(' '),
    inputSchema: inspectInputSchema,
    readOnly: true,
    metadata: {
      actionClass: 'OBSERVE'
    },
    handler: async (input, context) => {
      const targetPath = typeof input?.path === 'string' ? input.path.trim() : '';
      if (!targetPath || extname(targetPath).toLowerCase() !== '.pptx') {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'presentation.inspect path must end with .pptx');
      }
      const canonical = await monitor.canonicalPath(targetPath, { forWrite: false });
      const state = await loadPresentationState(canonical, { allowMissingSpec: true });
      if (!state) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, `presentation file not found: "${targetPath}"`);
      }
      if (state.source === 'ooxml_only') {
        return {
          ok: true,
          path: canonical.path,
          source: 'ooxml_only',
          editable: false,
          slideCount: state.ooxml.slideCount,
          outline: (state.ooxml.excerpts ?? []).map((excerpt, idx) => ({
            slide: idx + 1,
            excerpt: String(excerpt ?? '').slice(0, 260)
          })),
          note: 'External .pptx without embedded DDA deck spec; readable for text reference, use presentation.inspect_style + presentation.build to redesign.'
        };
      }

      const { deck, rawDeck, audit, previewHtml, source } = state;
      const requestedIndices = [];
      if (Number.isInteger(input?.slideIndex)) requestedIndices.push(input.slideIndex);
      if (Array.isArray(input?.slides)) requestedIndices.push(...input.slides);
      const uniqueIndices = [...new Set(requestedIndices.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= deck.slides.length))].slice(0, 6);

      if (uniqueIndices.length === 0) {
        return {
          ok: true,
          path: canonical.path,
          source,
          editable: true,
          title: deck.title,
          theme: deck.themeId,
          slideCount: deck.slides.length,
          ...(state.previewHtmlPath ? { previewHtmlPath: state.previewHtmlPath } : {}),
          layoutAuditWarningsCount: audit?.warnings?.length ?? 0,
          outline: deck.slides.map((slide, idx) => {
            const geom = describeSlideDiagramGeometry(slide);
            return {
              slide: idx + 1,
              layout: slide.layout,
              title: slide.title,
              ...(slide.subtitle ? { subtitle: slide.subtitle } : {}),
              ...(geom ? {
                diagramHint: geom.layout === 'architecture'
                  ? `${geom.layers.length} layers, ${geom.edges.length} edges`
                  : geom.layout === 'topology'
                    ? `${geom.stages.length} stages, ${geom.stages.reduce((n, st) => n + st.nodes.length, 0)} nodes, ${geom.edges.length} edges`
                    : geom.layout === 'composite'
                      ? `composite (${geom.zones.map((z) => `${z.zoneId || z.kind}:${z.kind}`).join(', ')})`
                      : geom.layout === 'flowchart'
                        ? `${geom.direction}, ${geom.nodes.length} nodes, ${geom.edges.length} edges`
                        : geom.layout === 'freeform'
                          ? `freeform (${geom.containers.length} containers, ${geom.elements.length} shapes, ${geom.edges.length} connectors)`
                          : geom.layout === 'sequence'
                          ? `${geom.actors.length} actors, ${geom.messages.length} messages`
                          : `custom SVG (${geom.svgChars} chars, ${geom.texts.length} text labels)`
              } : {})
            };
          }),
          hint: 'Pass slideIndex (or slides: [...]) to inspect a specific diagram\'s exact node IDs, edge directions, spatial layout, and rendered screenshot before calling presentation.patch.'
        };
      }

      const includeSvg = input?.includeSvg !== false;
      const inspectedSlides = uniqueIndices.map((slideNum) => {
        const normSlide = deck.slides[slideNum - 1];
        const rawSlide = structuredClone(rawDeck.slides[slideNum - 1] ?? {});
        if (!includeSvg && typeof rawSlide.svg === 'string') {
          rawSlide.svg = `[omitted ${rawSlide.svg.length} chars; pass includeSvg: true to view full SVG]`;
        }
        const diagramSummary = describeSlideDiagramGeometry(normSlide);
        const warnings = (audit?.warnings ?? []).filter((w) => w.slide === slideNum);
        return {
          slide: slideNum,
          layout: normSlide.layout,
          title: normSlide.title,
          ...(normSlide.subtitle ? { subtitle: normSlide.subtitle } : {}),
          ...(diagramSummary ? { diagramSummary } : {}),
          ...(warnings.length ? { warnings } : {}),
          rawSpec: rawSlide
        };
      });

      const shouldRender = input?.renderImages !== false;
      let renderedImages = [];
      let capturedForAttach = [];
      if (shouldRender && previewHtml) {
        const capture = await captureSlideReviewImages(previewHtml, {
          slideIndices: uniqueIndices.slice(0, 4),
          signal: context?.signal
        });
        if (capture.status === 'CAPTURED' && capture.images.length > 0) {
          renderedImages = capture.images.map((img) => ({
            slide: img.slide,
            mimeType: img.mimeType,
            bytes: img.bytes,
            width: 1280,
            height: 720
          }));
          capturedForAttach = capture.images;
        }
      }

      const inspectBase = {
        ok: true,
        path: canonical.path,
        source,
        editable: true,
        title: deck.title,
        theme: deck.themeId,
        slideCount: deck.slides.length,
        inspectedSlides,
        ...(renderedImages.length ? { renderedImages } : {}),
        hint: 'Use presentation.patch with op="patch_diagram" (reverseEdges / updateEdges / updateNodes / removeNodes / addNodes / updateMessages / reverseMessages / svgReplacements) or op="update_slide" to apply exact fixes.'
      };
      let _visualAttachments;
      let omittedVisualAttachmentCount = 0;
      if (capturedForAttach.length > 0) {
        const remainingBytes = Math.max(
          0,
          PRESENTATION_TOOL_OUTPUT_BUDGET - jsonUtf8Bytes(inspectBase) - VISUAL_ATTACHMENT_OVERHEAD_RESERVE
        );
        const packed = buildVisualAttachments(deck, capturedForAttach, { maxCount: 4, maxTotalBytes: remainingBytes });
        _visualAttachments = packed.attachments.length ? packed.attachments : undefined;
        omittedVisualAttachmentCount = packed.omittedCount;
      }

      return {
        ...inspectBase,
        ...(omittedVisualAttachmentCount > 0 ? { attachmentsTruncated: true, omittedVisualAttachmentCount } : {}),
        ...(_visualAttachments?.length ? { _visualAttachments } : {})
      };
    }
  });

  registry.register({
    name: 'presentation.patch',
    description: [
      'Apply targeted incremental edits (patch_diagram, update_slide, replace_slide, insert_slide, remove_slide, move_slide, update_meta) to a .pptx deck built in this run OR in a prior turn (via embedded DDA deck spec), then re-compile, re-verify OOXML + Playwright layout/edge-label/SVG checks, and write the updated .pptx without resending the full deck JSON.',
      'Slide indices in ops[] are 1-based, matching presentation.inspect, layoutAudit.warnings[].slide, and visualCheck slide numbers. For diagram fixes (wrong arrow direction, node text/position, missing edge, SVG tweak), ALWAYS call presentation.inspect first and prefer op="patch_diagram" (reverseEdges, updateEdges, addEdges, removeEdges, updateNodes, addNodes, removeNodes, reverseMessages, updateMessages, svgReplacements).',
      'Files created in THIS run are updated in place; patching a pre-existing .pptx from a previous turn auto-versions (e.g. name-v2.pptx) unless overwrite=true.',
      'Keep each call compact (1-3 ops per call, or 1-2 ops when inserting/replacing slides with tables or inline <svg>; set checkLayout: false on intermediate calls). For inline <svg> strings, prefer single quotes on XML attributes (e.g. viewBox=\'0 0 740 480\') to avoid JSON escaping errors.'
    ].join(' '),
    inputSchema: patchInputSchema,
    promptSchema: patchPromptSchema,
    normalizeInput: normalizePresentationPatchInput,
    readOnly: false,
    metadata: {
      actionClass: 'SIDE_EFFECT',
      capability: CAPABILITIES.WRITE_FILE,
      available
    },
    handler: async (input, context) => {
      const targetPath = typeof input?.path === 'string' ? input.path.trim() : '';
      if (!targetPath || extname(targetPath).toLowerCase() !== '.pptx') {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'presentation.patch path must end with .pptx');
      }
      const explicitPreviewHtmlPath = typeof input?.previewHtmlPath === 'string' && input.previewHtmlPath.trim()
        ? input.previewHtmlPath.trim()
        : undefined;
      if (explicitPreviewHtmlPath && extname(explicitPreviewHtmlPath).toLowerCase() !== '.html') {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'previewHtmlPath must end with .html');
      }
      const canonical = await monitor.canonicalPath(targetPath, { forWrite: true });
      const loaded = await loadPresentationState(canonical, { allowMissingSpec: false });
      if (!loaded) {
        throw new SafetyError(
          SAFETY_ERROR_CODES.PATH_INVALID,
          `presentation.patch requires a .pptx built earlier in this run via presentation.build or containing an embedded DDA deck spec (no cached or embedded spec for "${targetPath}")`
        );
      }
      const patchedRawDeck = applyPresentationPatchOps(loaded.rawDeck, input.ops);
      return compileAndWritePresentation({
        actionName: 'patch_presentation',
        targetPath: canonical.path,
        previewHtmlPath: explicitPreviewHtmlPath ?? loaded.previewHtmlPath,
        allowOverwrite: input?.overwrite === true,
        effectiveRawDeck: patchedRawDeck,
        resolvedRefStylePath: loaded.referenceStylePath,
        checkLayout: input?.checkLayout,
        context
      });
    }
  });

  registry.register({
    name: 'presentation.visual_review',
    description: 'Read-only multimodal visual self-check for a .pptx built in this run or a prior turn (via embedded DDA deck spec). Renders key or requested slides to 1280x720 PNG via Playwright, pairs them with exact diagram topology (node IDs, edges, spatial regions, SVG labels), runs VLM review when a vision model is configured, and attaches slide screenshots directly for multimodal inspection.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          minLength: 6,
          maxLength: 512,
          description: 'Workspace-relative .pptx path built in this run or a previous turn.'
        },
        slides: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          items: { type: 'integer', minimum: 1, maximum: 40 },
          description: 'Optional 1-based slide indices to visually inspect (auto-selects key slides if omitted).'
        },
        focus: {
          type: 'string',
          maxLength: 600,
          description: 'Optional user feedback or specific diagram concern to verify against the rendered screenshot (e.g. "Check whether the arrow between Gateway and Auth points left-to-right").'
        },
        referenceImagePath: {
          type: 'string',
          minLength: 1,
          maxLength: 512,
          description: 'Optional path to a reference sketch/whiteboard image (.png/.jpg/.jpeg/.webp/.gif) for side-by-side Sketch-vs-PPT fidelity audit.'
        },
        compareWithUserImages: {
          type: 'boolean',
          description: 'When true, include image(s) attached to the current turn as reference sketches for side-by-side comparison.'
        },
        maxSlides: {
          type: 'integer',
          minimum: 1,
          maximum: 12,
          description: 'Maximum slides to capture and inspect (default 6).'
        }
      }
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async (input, context) => {
      const targetPath = typeof input?.path === 'string' ? input.path.trim() : '';
      if (!targetPath || extname(targetPath).toLowerCase() !== '.pptx') {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'presentation.visual_review path must end with .pptx');
      }
      const canonical = await monitor.canonicalPath(targetPath, { forWrite: false });
      const loaded = await loadPresentationState(canonical, { allowMissingSpec: false });
      if (!loaded?.previewHtml) {
        throw new SafetyError(
          SAFETY_ERROR_CODES.PATH_INVALID,
          `presentation.visual_review requires a .pptx built earlier in this run via presentation.build or containing an embedded DDA deck spec (no cached or embedded preview for "${targetPath}")`
        );
      }
      const diagramSummaries = new Map();
      loaded.deck.slides.forEach((slide, idx) => {
        const summary = describeSlideDiagramGeometry(slide);
        if (summary) diagramSummaries.set(idx + 1, summary);
      });
      const referenceImages = [];
      const refPath = typeof input?.referenceImagePath === 'string' && input.referenceImagePath.trim()
        ? input.referenceImagePath.trim()
        : undefined;
      if (refPath) {
        const canonicalRef = await monitor.canonicalPath(refPath, { forWrite: false });
        if (!canonicalRef.exists || canonicalRef.metadata?.isDirectory()) {
          throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'referenceImagePath must be an existing image file');
        }
        if (canonicalRef.metadata?.size > MAX_INPUT_IMAGE_BYTES) {
          throw new SafetyError(SAFETY_ERROR_CODES.CONTENT_TOO_LARGE, `referenceImagePath exceeds ${MAX_INPUT_IMAGE_BYTES} bytes`);
        }
        const refBytes = await readFile(canonicalRef.absolutePath);
        const refFmt = detectImageFormat(refBytes);
        const mimeByFormat = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
        const mimeType = refFmt ? mimeByFormat[refFmt.format] : undefined;
        if (!mimeType) {
          throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'referenceImagePath must be a valid PNG, JPEG, WebP, or GIF image');
        }
        referenceImages.push({ name: canonicalRef.path, mimeType, dataBase64: refBytes.toString('base64') });
      }
      if (input?.compareWithUserImages === true && typeof getTurnReferenceImages === 'function') {
        const turnRefs = await getTurnReferenceImages();
        if (Array.isArray(turnRefs)) {
          for (const tr of turnRefs.slice(0, 2)) {
            if (tr?.dataBase64) referenceImages.push(tr);
          }
        }
      }
      const review = await reviewPresentationVisuals({
        deck: loaded.deck,
        previewHtml: loaded.previewHtml,
        layoutAudit: loaded.audit,
        visualCheck: loaded.visualCheck,
        visionReviewer,
        diagramSummaries,
        referenceImages,
        focus: input?.focus,
        includeCapturedImages: true,
        explicitSlides: input?.slides,
        maxSlides: input?.maxSlides,
        signal: context?.signal
      });
      const { capturedImages, ...reviewPublic } = review;
      const selectedDiagramSummaries = (reviewPublic.selectedSlides ?? [])
        .filter((n) => diagramSummaries.has(n))
        .map((n) => ({ slide: n, diagramSummary: diagramSummaries.get(n) }));

      const allowAttachments = (reviewPublic.status === 'PASS' || reviewPublic.status === 'REVISE')
        && !reviewPublic.visionUnsupported
        && Array.isArray(capturedImages)
        && capturedImages.length > 0;
      const baseReviewPayload = {
        ok: true,
        path: canonical.path,
        ...reviewPublic
      };
      const summaryBudget = allowAttachments
        ? Math.floor(PRESENTATION_TOOL_OUTPUT_BUDGET * 0.45)
        : PRESENTATION_TOOL_OUTPUT_BUDGET - VISUAL_ATTACHMENT_OVERHEAD_RESERVE;
      const fittedSummaries = fitDiagramSummariesToBudget(baseReviewPayload, selectedDiagramSummaries, summaryBudget);
      const reviewPayload = {
        ...baseReviewPayload,
        ...(fittedSummaries.diagramSummaries.length ? { diagramSummaries: fittedSummaries.diagramSummaries } : {}),
        ...(fittedSummaries.truncated ? { diagramSummariesTruncated: true } : {})
      };

      let _visualAttachments;
      let omittedVisualAttachmentCount = 0;
      if (allowAttachments) {
        const remainingBytes = Math.max(
          0,
          PRESENTATION_TOOL_OUTPUT_BUDGET - jsonUtf8Bytes(reviewPayload) - VISUAL_ATTACHMENT_OVERHEAD_RESERVE
        );
        const packed = buildVisualAttachments(loaded.deck, capturedImages, { maxCount: 4, maxTotalBytes: remainingBytes });
        _visualAttachments = packed.attachments.length ? packed.attachments : undefined;
        omittedVisualAttachmentCount = packed.omittedCount;
      }

      return {
        ...reviewPayload,
        ...(omittedVisualAttachmentCount > 0 ? { attachmentsTruncated: true, omittedVisualAttachmentCount } : {}),
        ...(_visualAttachments?.length ? { _visualAttachments } : {})
      };
    }
  });

  registry.register({
    name: 'presentation.plan_storyline',
    description: [
      'Stage 1 read-only Storyline Blueprint planner, granularity linter, and interactive detail-unpacking generator for proposal/planning PPTs.',
      'Two modes: (1) Brief-unpacking mode (omit slides[] or pass a rough outline plus userBrief & openQuestions[]) to diagnose what is too high-level and generate ready-to-ask interactiveClarification questions/options for user.clarify BEFORE guessing slides; (2) Blueprint gate mode (full slides[]) to validate coreTension, audience, decisionAsk, >=2 genuine competing optionsCompared, nonGoals, risks (trigger + concrete fallback), placeholders, high-level vague claims, and horizontal Action Title arc.',
      'Returns deterministic lint issues, score, granularityScore, needsDetailUnpacking, detailGaps, interactiveClarification, horizontalNarrative, and blueprintMarkdown.'
    ].join(' '),
    inputSchema: {
      type: 'object',
      required: ['title'],
      additionalProperties: false,
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 180 },
        proposalType: {
          type: 'string',
          enum: [...PROPOSAL_TYPES],
          description: 'Proposal archetype: technical (技术/架构方案), sp-bp (立项/SP-BP规划), client-solution (客户/售前解决方案), review-plan (复盘与演进), or general.'
        },
        theme: {
          type: 'string',
          maxLength: 48,
          description: 'Optional target theme (e.g. huawei-exec, huawei-cloud, huawei-keynote). Huawei-style decks omit implementation-plan slides.'
        },
        allowImplementationPlan: {
          type: 'boolean',
          description: 'Set true only when an annual work plan explicitly asks for a quarterly implementation schedule.'
        },
        userBrief: {
          type: 'string',
          maxLength: 1200,
          description: 'Raw user request or summarized known facts so brief-unpacking mode can assess missing executive detail.'
        },
        openQuestions: {
          type: 'array',
          maxItems: 6,
          description: 'Optional specific unknown facts or trade-offs discovered during grounding to weave into interactiveClarification.',
          items: {
            anyOf: [
              { type: 'string', maxLength: 220 },
              {
                type: 'object',
                required: ['topic'],
                additionalProperties: false,
                properties: {
                  topic: { type: 'string', maxLength: 220 },
                  whyItMatters: { type: 'string', maxLength: 160 },
                  hypothesis: { type: 'string', maxLength: 180 }
                }
              }
            ]
          }
        },
        audience: { type: 'string', maxLength: 160, description: 'Target decision-maker(s) and perspective (e.g. CTO, Architecture Review Board, Client CIO).' },
        decisionAsk: { type: 'string', maxLength: 260, description: 'Exact decision requested from the audience (approve option, budget/HC, pilot scope, or boundary).' },
        coreTension: { type: 'string', maxLength: 320, description: 'Root structural contradiction and cost of inaction (not a flat background summary).' },
        optionsCompared: {
          type: 'array',
          maxItems: 6,
          description: 'At least 2 genuinely competing candidate options/paths (e.g. Option A vs Option B vs Option C) with honest pros and hard costs.',
          items: {
            type: 'object',
            required: ['name'],
            additionalProperties: false,
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 100 },
              summary: { type: 'string', maxLength: 220 },
              pros: { type: 'string', maxLength: 200 },
              cons: { type: 'string', maxLength: 200 },
              selected: { type: 'boolean' }
            }
          }
        },
        nonGoals: {
          type: 'array',
          maxItems: 8,
          items: { type: 'string', maxLength: 180 },
          description: 'Explicit scope boundaries ("明确不做") to prevent scope creep.'
        },
        risks: {
          type: 'array',
          maxItems: 8,
          items: {
            type: 'object',
            required: ['risk'],
            additionalProperties: false,
            properties: {
              risk: { type: 'string', minLength: 1, maxLength: 160 },
              trigger: { type: 'string', maxLength: 160 },
              fallback: { type: 'string', maxLength: 200 }
            }
          }
        },
        evidenceLedger: {
          type: 'array',
          maxItems: 16,
          items: {
            type: 'object',
            required: ['claim'],
            additionalProperties: false,
            properties: {
              claim: { type: 'string', minLength: 1, maxLength: 160 },
              value: { type: 'string', maxLength: 80 },
              sourceType: { type: 'string', enum: [...EVIDENCE_SOURCE_TYPES] },
              sourceRef: { type: 'string', maxLength: 200 }
            }
          }
        },
        slides: {
          type: 'array',
          minItems: 0,
          maxItems: 40,
          items: {
            type: 'object',
            required: ['actionTitle'],
            additionalProperties: false,
            properties: {
              kicker: { type: 'string', maxLength: 48 },
              actionTitle: { type: 'string', minLength: 1, maxLength: 160 },
              claim: { type: 'string', maxLength: 240 },
              proof: { type: 'string', maxLength: 200 },
              layout: { type: 'string', maxLength: 32 },
              role: { type: 'string', maxLength: 32 }
            }
          }
        }
      }
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async (input) => {
      const plan = planPresentationStoryline(input);
      latestStorylinePlan = {
        title: plan.normalizedPlan.title,
        status: plan.status,
        needsDetailUnpacking: plan.needsDetailUnpacking,
        blockingCount: plan.blockingCount,
        granularityScore: plan.granularityScore
      };
      return {
        ok: true,
        ...plan
      };
    }
  });

  registry.register({
    name: 'presentation.content_review',
    description: [
      'Read-only Executive & Red-Team Content Critic for a .pptx built via presentation.build (or containing an embedded DDA spec). Works on ALL text-only and multimodal models.',
      'Audits horizontal storyline logic, genuine option rigor vs strawman contrast, evidence/number grounding, Non-Goals & risk fallbacks, hollow buzzwords, cross-slide redundancy, and decision clarity.',
      'Returns slide-indexed findings directly patchable via presentation.patch plus 3-5 sharp executivePushbackQA entries ready to paste into slide.notes.'
    ].join(' '),
    inputSchema: {
      type: 'object',
      required: ['path'],
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          minLength: 6,
          maxLength: 512,
          description: 'Exact workspace-relative .pptx path built via presentation.build or containing an embedded DDA spec.'
        },
        proposalType: {
          type: 'string',
          enum: [...PROPOSAL_TYPES],
          description: 'Optional proposal archetype hint (technical, sp-bp, client-solution, review-plan, general).'
        },
        focus: {
          type: 'string',
          maxLength: 600,
          description: 'Optional specific argument, decision ask, or audience concern to stress-test.'
        }
      }
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async (input, context) => {
      const targetPath = typeof input?.path === 'string' ? input.path.trim() : '';
      if (!targetPath || extname(targetPath).toLowerCase() !== '.pptx') {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'presentation.content_review path must end with .pptx');
      }
      const canonical = await monitor.canonicalPath(targetPath, { forWrite: false });
      const loaded = await loadPresentationState(canonical, { allowMissingSpec: false });
      if (!loaded?.deck) {
        throw new SafetyError(
          SAFETY_ERROR_CODES.PATH_INVALID,
          `presentation.content_review requires a .pptx built earlier in this run via presentation.build or containing an embedded DDA deck spec (no cached or embedded spec for "${targetPath}")`
        );
      }
      const review = await reviewPresentationContent({
        deck: loaded.deck,
        layoutAudit: loaded.audit,
        contentReviewer,
        proposalType: input?.proposalType,
        focus: input?.focus,
        signal: context?.signal
      });
      return {
        ok: true,
        path: canonical.path,
        ...review
      };
    }
  });
}

export async function runPresentationCommand() {
  const operation = positionalOperation('themes');
  if (operation === 'themes') {
    return {
      ok: true,
      defaultTheme: DEFAULT_THEME,
      themes: Object.values(PRESENTATION_THEMES).map(({ id, name, isDark, accent, bg, coverBg, defaultStyle }) => ({
        id,
        name,
        isDark,
        accent,
        bg,
        ...(coverBg ? { coverBg } : {}),
        ...(defaultStyle ? { defaultStyle } : {})
      })),
      themeAliases: PRESENTATION_THEME_ALIASES,
      layouts: [...PRESENTATION_LAYOUTS],
      styleOptions: PRESENTATION_STYLE_OPTIONS
    };
  }

  if (operation === 'inspect-style') {
    const filePath = argValue('--file') || argValue('--path');
    if (!filePath) throw new Error('PRESENTATION_STYLE_FILE_REQUIRED');
    return inspectReferenceStyleFile(resolve(filePath), { displayPath: filePath });
  }

  const specPath = argValue('--spec');
  if (!specPath) throw new Error('PRESENTATION_SPEC_REQUIRED');
  let rawSpec;
  try {
    rawSpec = JSON.parse(await readFile(resolve(specPath), 'utf8'));
  } catch (error) {
    throw new Error(`PRESENTATION_SPEC_READ_FAILED:${error instanceof Error ? error.message : String(error)}`);
  }

  const referenceStyleArg = argValue('--reference-style');
  let appliedReferenceStyle;
  if (referenceStyleArg) {
    const extracted = await inspectReferenceStyleFile(resolve(referenceStyleArg), { displayPath: referenceStyleArg });
    rawSpec = mergeReferenceStyleIntoDeck(rawSpec, extracted);
    appliedReferenceStyle = resolve(referenceStyleArg);
  }

  if (operation === 'validate') {
    const deck = normalizeDeckSpec(rawSpec);
    const audit = auditDeckSpec(deck);
    const checkVisual = hasFlag('--check-visual');
    const visualCheck = checkVisual
      ? await checkDeckPreviewLayout(renderDeckPreviewHtml(deck))
      : undefined;
    return {
      ok: audit.ok && (!visualCheck || visualCheck.status !== 'ISSUES_FOUND'),
      title: deck.title,
      theme: deck.themeId,
      style: deck.style,
      ...(appliedReferenceStyle ? { referenceStylePath: appliedReferenceStyle } : {}),
      slideCount: deck.slides.length,
      layoutAudit: audit,
      ...(visualCheck ? { visualCheck } : {})
    };
  }

  if (operation === 'build') {
    const outputPath = argValue('--output');
    if (!outputPath) throw new Error('PRESENTATION_OUTPUT_REQUIRED');
    if (extname(outputPath).toLowerCase() !== '.pptx') throw new Error('PRESENTATION_OUTPUT_MUST_BE_PPTX');
    const overwrite = hasFlag('--overwrite');

    const browserSession = createHeadlessBrowserSession();
    let deck;
    let buffer;
    let audit;
    let ooxml;
    let resolvedOut;
    let previewHtml;
    let previewHtmlPath;
    let visualCheck;
    try {
      ({ deck, buffer, audit } = await buildPresentationBuffer(rawSpec, { browserSession }));
      ooxml = await readPptxMetadata(buffer, { includeSlideText: true, includeSourceLinks: true });
      resolvedOut = await resolveNextVersionedCliPath(outputPath, { overwrite });
      await atomicWriteBytes(resolvedOut.outputPath, buffer, { exclusive: resolvedOut.exclusive });

      previewHtml = renderDeckPreviewHtml(deck);
      const previewHtmlArg = argValue('--preview-html');
      if (previewHtmlArg) {
        const resolvedPreview = await resolveNextVersionedCliPath(previewHtmlArg, { overwrite });
        previewHtmlPath = resolvedPreview.outputPath;
        await atomicWriteBytes(previewHtmlPath, Buffer.from(previewHtml, 'utf8'), { exclusive: resolvedPreview.exclusive });
      }

      const screenshotDirArg = argValue('--screenshot-dir');
      const skipVisual = hasFlag('--no-visual-check');
      visualCheck = skipVisual
        ? { status: 'SKIPPED', engine: 'skipped', checkedSlides: 0, overflows: [], overlaps: [], outOfBounds: [], screenshots: [] }
        : await checkDeckPreviewLayout(previewHtml, {
            browserSession,
            ...(screenshotDirArg ? { screenshotDir: resolve(screenshotDirArg) } : {})
          });
    } finally {
      await browserSession.close();
    }

    return {
      ok: true,
      output: resolvedOut.outputPath,
      ...(resolvedOut.versioned ? {
        versioned: true,
        version: resolvedOut.version,
        versionedFrom: resolvedOut.versionedFrom
      } : {}),
      bytesWritten: buffer.byteLength,
      contentDigest: sha256(buffer),
      slideCount: ooxml.slideCount,
      entryCount: ooxml.entryCount,
      theme: deck.themeId,
      style: deck.style,
      ...(appliedReferenceStyle ? { referenceStylePath: appliedReferenceStyle } : {}),
      layouts: deck.slides.map((s) => s.layout),
      layoutAudit: audit,
      visualCheck,
      ...(previewHtmlPath ? { previewHtmlPath } : {})
    };
  }

  throw new Error(`PRESENTATION_OPERATION_UNKNOWN:${operation}`);
}
