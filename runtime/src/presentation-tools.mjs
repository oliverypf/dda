// Governed presentation.build tool and CLI presentation subcommand.
// Compiles structured Deck Spec JSON into native editable .pptx files through
// dda's host lease, path-scope, and OOXML/Playwright layout verification gates.

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { ACTIONS, CAPABILITIES, SAFETY_ERROR_CODES, SafetyError } from './runtime-safety-monitor.mjs';
import { MAX_PPTX_BYTES, readPptxMetadata } from './decision/pptx-metadata.mjs';
import {
  DEFAULT_THEME,
  MAX_ARCHITECTURE_LAYERS,
  MAX_SOURCES,
  PRESENTATION_LAYOUTS,
  PRESENTATION_STYLE_OPTIONS,
  PRESENTATION_THEMES,
  PRESENTATION_THEME_ALIASES,
  auditDeckSpec,
  buildPresentationBuffer,
  checkDeckPreviewLayout,
  createHeadlessBrowserSession,
  normalizeDeckSpec,
  renderDeckPreviewHtml
} from './presentation-builder.mjs';
import { inspectReferenceStyleFile } from './presentation-style-extractor.mjs';
import { reviewPresentationVisuals } from './presentation-visual-review.mjs';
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

const calloutSchema = {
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

const toneSchema = {
  type: 'string',
  maxLength: 32,
  description: DIAGRAM_TONE_HINT
};

const edgeSchema = {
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
    style: { type: 'string', maxLength: 32, description: 'Optional line style: solid or dashed.' },
    type: { type: 'string', maxLength: 32 },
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
      type: 'string',
      maxLength: 220,
      description: 'Optional bottom key-conclusion bar displayed above the footer on content slides (great for executive/Huawei-style decks). Distinct from takeaways[] used by layout="summary".'
    },
    footer: { type: 'string', maxLength: 120 },
    notes: { type: 'string', maxLength: 2000 },
    author: { type: 'string', maxLength: 100 },
    date: { type: 'string', maxLength: 60 },
    tags: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 40 } },
    lead: { type: 'string', maxLength: 240 },
    body: { type: 'string', maxLength: 500, description: 'Main paragraph text for layout="bullets" (when bullets[] is omitted).' },
    bullets: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 240 }, description: 'Bullet list for layout="bullets" (or optional notes on metrics/chart/diagram).' },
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
    summary: { type: 'string', maxLength: 220, description: 'Optional bottom summary bar for layout="table" (for layout="summary", put key points in takeaways[]).' },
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
          emphasis: { type: 'boolean', description: 'Optional focal accent highlight for the most critical KPI card.' }
        }
      }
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
      description: `For layout="architecture": 2-${MAX_ARCHITECTURE_LAYERS} top-to-bottom architectural tiers containing 1-6 component nodes each (prefer 3-5 layers for spacious visuals; 6-${MAX_ARCHITECTURE_LAYERS} auto-switch to compact tier spacing).`,
      items: {
        type: 'object',
        required: ['nodes'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', maxLength: 64 },
          title: { type: 'string', minLength: 1, maxLength: 120 },
          name: { type: 'string', maxLength: 120 },
          label: { type: 'string', maxLength: 120 },
          badge: { type: 'string', maxLength: 36 },
          tone: toneSchema,
          nodes: {
            type: 'array',
            minItems: 1,
            maxItems: 6,
            items: {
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
                    kind: { type: 'string', maxLength: 32, description: 'Component kind: service, component, client, gateway, store, database, external, or queue.' },
                    shape: { type: 'string', maxLength: 32, description: 'Alias for kind.' },
                    type: { type: 'string', maxLength: 32, description: 'Alias for kind.' },
                    tone: toneSchema,
                    emphasis: { type: 'boolean' }
                  }
                }
              ]
            }
          }
        }
      }
    },
    sidebar: {
      type: 'object',
      description: 'Optional vertical cross-cutting pillar (e.g. Security/Governance/Audit) for layout="architecture".',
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
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 6,
          items: {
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
          }
        },
        nodes: {
          type: 'array',
          minItems: 1,
          maxItems: 6,
          items: {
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
          }
        }
      }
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
      description: 'For layout="sequence": participants/lifelines (string or object with label/name/title, optional id, detail/role/description, tone).',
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
      maxItems: 10,
      description: 'For layout="table": required list of >=1 data rows matching columns.',
      items: { type: 'array', maxItems: 8, items: { type: ['string', 'number', 'boolean'], maxLength: 160 } }
    },
    chart: {
      type: 'object',
      required: ['categories', 'series'],
      additionalProperties: false,
      description: 'For layout="chart": required chart config ({type, title?, categories, series}). Use ONLY when numeric data proves a real comparison, trend, or distribution—avoid vanity directory/file-count bar charts or extreme-skew (>6x) single-series charts that flatten smaller bars (use architecture, custom SVG diagram, or table instead). Pair with 3+ concise insights and a callout.',
      properties: {
        type: { type: 'string', enum: ['bar', 'line', 'pie', 'doughnut'] },
        title: { type: 'string', maxLength: 80 },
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
    }
  }
};

const hexColorSchema = { type: 'string', pattern: '^#?[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?$', maxLength: 7 };

const customThemeSchema = {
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
    footerRule: { type: 'boolean' },
    showPageNumber: { type: 'boolean' }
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
    footer: { type: 'string', maxLength: 120 }
  }
};

const patchOpSchema = {
  type: 'object',
  required: ['op'],
  additionalProperties: false,
  properties: {
    op: {
      type: 'string',
      enum: ['update_slide', 'replace_slide', 'insert_slide', 'remove_slide', 'move_slide', 'update_meta'],
      description: 'Incremental deck edit operation. Slide indices are 1-based (matching layoutAudit.warnings[].slide and visualCheck slide numbers).'
    },
    slideIndex: {
      type: 'integer',
      minimum: 1,
      maximum: 41,
      description: '1-based target slide index for update_slide, replace_slide, insert_slide (defaults to append at end), or remove_slide.'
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

export function normalizePresentationPatchInput(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return rawInput;
  if (!Array.isArray(rawInput.ops)) return rawInput;
  let changed = false;
  const ops = rawInput.ops.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    if (item.set === undefined) return item;
    const nextOp = { ...item };
    if (nextOp.op === 'update_meta') {
      if (nextOp.meta === undefined) nextOp.meta = nextOp.set;
      delete nextOp.set;
      changed = true;
    } else if (nextOp.op === 'update_slide') {
      if (nextOp.slide === undefined) nextOp.slide = nextOp.set;
      delete nextOp.set;
      changed = true;
    }
    return nextOp;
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
      description: 'Exact workspace-relative .pptx path returned by presentation.build earlier in this run.'
    },
    ops: {
      type: 'array',
      minItems: 1,
      maxItems: 32,
      items: patchOpSchema,
      description: 'Ordered list of targeted slide/metadata patch operations applied sequentially before re-compiling and re-verifying the deck in place.'
    },
    previewHtmlPath: {
      type: 'string',
      minLength: 6,
      maxLength: 512,
      description: 'Optional workspace-relative .html path to update alongside the .pptx (defaults to the previewHtmlPath from the previous build, if any).'
    },
    checkLayout: {
      type: 'boolean',
      description: 'Run static layout audit and Playwright 16:9 DOM overflow/overlap/edge-label-affinity check (default: true).'
    }
  }
};

export function applyPresentationPatchOps(rawDeck, ops) {
  if (!rawDeck || typeof rawDeck !== 'object' || !Array.isArray(rawDeck.slides)) {
    throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'cached presentation spec is invalid');
  }
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, 'presentation.patch ops must be a non-empty array');
  }
  const next = structuredClone(rawDeck);
  const slides = next.slides;
  const ALLOWED_META_KEYS = new Set(['title', 'subtitle', 'tagline', 'theme', 'customTheme', 'style', 'author', 'date', 'footer']);

  for (let i = 0; i < ops.length; i += 1) {
    const item = ops[i];
    const op = item?.op;
    const prefix = `ops[${i}] (${op || 'unknown'})`;
    if (op === 'update_slide') {
      const idx = item.slideIndex;
      if (!Number.isInteger(idx) || idx < 1 || idx > slides.length) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, `${prefix}: slideIndex ${idx} out of range 1..${slides.length}`);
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
    } else if (op === 'replace_slide') {
      const idx = item.slideIndex;
      if (!Number.isInteger(idx) || idx < 1 || idx > slides.length) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, `${prefix}: slideIndex ${idx} out of range 1..${slides.length}`);
      }
      if (!item.slide || typeof item.slide !== 'object' || typeof item.slide.title !== 'string' || !item.slide.title.trim()) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, `${prefix}: slide object with title is required`);
      }
      slides[idx - 1] = structuredClone(item.slide);
    } else if (op === 'insert_slide') {
      if (!item.slide || typeof item.slide !== 'object' || typeof item.slide.title !== 'string' || !item.slide.title.trim()) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, `${prefix}: slide object with title is required`);
      }
      if (slides.length >= 40) {
        throw new SafetyError(SAFETY_ERROR_CODES.CONTENT_TOO_LARGE, `${prefix}: deck already has maximum 40 slides`);
      }
      const idx = item.slideIndex === undefined ? slides.length + 1 : item.slideIndex;
      if (!Number.isInteger(idx) || idx < 1 || idx > slides.length + 1) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, `${prefix}: slideIndex ${idx} out of range 1..${slides.length + 1}`);
      }
      slides.splice(idx - 1, 0, structuredClone(item.slide));
    } else if (op === 'remove_slide') {
      const idx = item.slideIndex;
      if (slides.length <= 1) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, `${prefix}: cannot remove the last remaining slide`);
      }
      if (!Number.isInteger(idx) || idx < 1 || idx > slides.length) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, `${prefix}: slideIndex ${idx} out of range 1..${slides.length}`);
      }
      slides.splice(idx - 1, 1);
    } else if (op === 'move_slide') {
      const from = item.fromIndex;
      const to = item.toIndex;
      if (!Number.isInteger(from) || from < 1 || from > slides.length || !Number.isInteger(to) || to < 1 || to > slides.length) {
        throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, `${prefix}: fromIndex/toIndex must be within 1..${slides.length}`);
      }
      const [moved] = slides.splice(from - 1, 1);
      slides.splice(to - 1, 0, moved);
    } else if (op === 'update_meta') {
      const metaFields = item.meta ?? item.set;
      if (metaFields && typeof metaFields === 'object' && !Array.isArray(metaFields)) {
        for (const [k, v] of Object.entries(metaFields)) {
          if (!ALLOWED_META_KEYS.has(k)) {
            throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, `${prefix}: metadata key "${k}" is not allowed`);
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
      throw new SafetyError(SAFETY_ERROR_CODES.PATH_INVALID, `${prefix}: unsupported op`);
    }
  }
  return next;
}

const TOP_LEVEL_DECK_ALIAS_KEYS = ['title', 'subtitle', 'tagline', 'theme', 'customTheme', 'style', 'author', 'date', 'footer', 'slides'];

export function normalizePresentationBuildInput(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return rawInput;
  const hasTopDeckField = TOP_LEVEL_DECK_ALIAS_KEYS.some((key) => rawInput[key] !== undefined);
  if (!hasTopDeckField) return rawInput;
  const next = { ...rawInput };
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

export function registerPresentationTools(registry, {
  leaseProvider,
  monitor,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed,
  visionReviewer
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
    const browserSession = createHeadlessBrowserSession({ signal });
    let deck;
    let buffer;
    let audit;
    let ooxml;
    let previewHtml;
    let visualCheck;
    try {
      ({ deck, buffer, audit } = await buildPresentationBuffer(effectiveRawDeck, { browserSession, signal }));
      if (buffer.byteLength > MAX_PPTX_BYTES) {
        throw new SafetyError(SAFETY_ERROR_CODES.CONTENT_TOO_LARGE, `pptx exceeds ${MAX_PPTX_BYTES} bytes`);
      }
      ooxml = await readPptxMetadata(buffer, { includeSlideText: true, includeSourceLinks: true });
      previewHtml = renderDeckPreviewHtml(deck);
      visualCheck = checkLayout === false
        ? { status: 'SKIPPED', engine: 'skipped', checkedSlides: 0, overflows: [], overlaps: [], outOfBounds: [], edgeLabelIssues: [], screenshots: [] }
        : await checkDeckPreviewLayout(previewHtml, { browserSession, signal });
    } finally {
      await browserSession.close();
    }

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
      const hasRefineIssues = (Array.isArray(audit?.warnings) && audit.warnings.length > 0)
        || (Array.isArray(visualCheck?.overflows) && visualCheck.overflows.length > 0)
        || (Array.isArray(visualCheck?.overlaps) && visualCheck.overlaps.length > 0)
        || (Array.isArray(visualCheck?.outOfBounds) && visualCheck.outOfBounds.length > 0)
        || edgeLabelIssues.length > 0;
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
          refineHint: `To fix layout/visual warnings in place without resending the full deck JSON, call presentation.patch({ path: "${authorization.path.path}", ops: [...] })${writtenPreviewPath ? ` (preview "${writtenPreviewPath}" updates automatically)` : ''}.`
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
    name: 'presentation.build',
    description: [
      'Compile a structured Deck Spec JSON into a native editable 16:9 PowerPoint (.pptx) file with built-in themes, reference-file style matching (referenceStylePath), custom brand palettes/typography (deck.customTheme), configurable chrome/geometry/density (deck.style), bottom key-conclusion bar (slide.takeaway), native editable vector diagrams (architecture, flowchart, sequence), custom offline SVG diagrams, charts, OOXML verification, and Playwright DOM overflow checks.',
      `Default theme: ${DEFAULT_THEME} (Huawei executive style, used automatically unless another theme, customTheme, or referenceStylePath is specified). Themes: ${Object.keys(PRESENTATION_THEMES).join(', ')}.`,
      `Layouts: ${PRESENTATION_LAYOUTS.join(', ')}.`,
      `Required fields by layout (in addition to layout & title): section(optional number/tags), agenda(items), metrics(metrics), two-column(left, right), comparison(pairs, optional leftHeading/rightHeading/leftTone/rightTone), cards(cards), qa-grid(items of {question, answer, tag?}), flow(steps), architecture(layers: 2-${MAX_ARCHITECTURE_LAYERS}), flowchart(nodes, edges), sequence(actors, messages), diagram(svg), table(columns, rows), chart(chart), bullets(bullets or body), summary(takeaways, optional highlight/cta), sources(sources: 1-${MAX_SOURCES}). Supports **bold** inline lead-in emphasis in bullets, cards, comparisons, qa-grid, and summary items.`,
      'When matching a reference file style, pass referenceStylePath (and optionally customize deck.customTheme / deck.style).',
      'Use layout="architecture" for layered system/component diagrams with directional arrows and optional cross-cutting sidebar (populate sidebar.items[].detail; prefer adjacent-layer edges), layout="flowchart" for branching/decision/loop flowcharts with auto-layout (keep box labels <=6 CJK chars and draw every branch promised in the title), layout="sequence" for actor interaction lifelines (keep message labels <=22 weighted units so pills stay crisp single-line), layout="diagram" for custom offline SVG visuals (include viewBox="0 0 740 480" with right panel or "0 0 1140 480" full width, text >=13px, and pair right panel with 3-4 insights + callout), and layout="chart" ONLY for meaningful comparative/trend data (never raw file-count vanity charts or >6x extreme-skew single-series bar charts).',
      'Avoid sparse empty cards/panels: populate layout="cards" with body + 2-3 concrete bullets (or badge + multi-line mechanism/code evidence—never a single short line floating above a bottom tag); populate layout="two-column" with 3-5 "**关键词**：" bullets per side (or switch to comparison); never stack both callout and takeaway on the same slide; omit redundant leading numbers in agenda item.title, redundant step.title prefixes in flow detail, and redundant kicker prefixes in slide.title; keep agenda, section dividers, and slide kickers on one unified chapter numbering scheme; deliver a dedicated slide for any tradeoffs/costs/limitations promised in the cover or agenda.',
      'Inspect and fix layoutAudit.warnings and visualCheck issues before delivery—prefer presentation.patch({ path, ops }) for targeted fixes. For 10+ slide decks or tight output limits, build 3-5 starter slides with checkLayout: false, then append batches via presentation.patch (op="insert_slide", checkLayout: true last).',
      'By default (overwrite=false), if path already exists before the current run, this tool preserves the original file and automatically creates a new versioned filename (e.g. name-v2.pptx, name-v3.pptx); any file created during THIS run can be updated in place via presentation.patch (or presentation.build with the exact returned path) without creating extra -vN files.',
      'Prefer this tool over hand-writing OOXML scripts whenever creating or redesigning a .pptx deck.'
    ].join(' '),
    inputSchema: buildInputSchema,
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
    name: 'presentation.patch',
    description: [
      'Apply targeted incremental edits (update_slide, replace_slide, insert_slide, remove_slide, move_slide, update_meta) to a .pptx deck built earlier in THIS run via presentation.build, then re-compile, re-verify OOXML + Playwright layout/edge-label-affinity, and update the same .pptx (and its companion previewHtmlPath) in place without resending the full deck JSON.',
      'Slide indices in ops[] are 1-based, matching layoutAudit.warnings[].slide and visualCheck slide numbers. Always prefer presentation.patch over resending the whole deck to presentation.build when fixing warnings, removing extra takeaways, splitting a dense slide, or inserting a new slide.',
      'Keep each call compact (1-3 ops per call, or 1-2 ops when inserting/replacing slides with tables or inline <svg>; set checkLayout: false on intermediate calls). For inline <svg> strings, prefer single quotes on XML attributes (e.g. viewBox=\'0 0 740 480\') to avoid JSON escaping errors.'
    ].join(' '),
    inputSchema: patchInputSchema,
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
      const targetKey = normalizePathKey(canonical.absolutePath);
      const cached = builtDecksThisRun.get(targetKey);
      if (!cached) {
        throw new SafetyError(
          SAFETY_ERROR_CODES.PATH_INVALID,
          `presentation.patch requires a .pptx built earlier in this run via presentation.build (no cached spec for "${targetPath}")`
        );
      }
      const patchedRawDeck = applyPresentationPatchOps(cached.rawDeck, input.ops);
      return compileAndWritePresentation({
        actionName: 'patch_presentation',
        targetPath: canonical.path,
        previewHtmlPath: explicitPreviewHtmlPath ?? cached.previewHtmlPath,
        allowOverwrite: false,
        effectiveRawDeck: patchedRawDeck,
        resolvedRefStylePath: cached.referenceStylePath,
        checkLayout: input?.checkLayout,
        context
      });
    }
  });

  registry.register({
    name: 'presentation.visual_review',
    description: 'Read-only multimodal visual self-check for a .pptx built earlier in THIS run via presentation.build/patch. Renders key slides (cover, diagram/chart/table, and warned slides) to PNG via Playwright and runs an aesthetic/density/contrast review when a vision model is configured, returning slide-indexed findings directly patchable via presentation.patch.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          minLength: 6,
          maxLength: 512,
          description: 'Exact workspace-relative .pptx path built earlier in THIS run.'
        },
        slides: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          items: { type: 'integer', minimum: 1, maximum: 40 },
          description: 'Optional 1-based slide indices to visually inspect (auto-selects key slides if omitted).'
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
      const cached = builtDecksThisRun.get(normalizePathKey(canonical.absolutePath));
      if (!cached?.previewHtml) {
        throw new SafetyError(
          SAFETY_ERROR_CODES.PATH_INVALID,
          `presentation.visual_review requires a .pptx built earlier in this run via presentation.build (no cached preview for "${targetPath}")`
        );
      }
      const review = await reviewPresentationVisuals({
        deck: cached.deck,
        previewHtml: cached.previewHtml,
        layoutAudit: cached.audit,
        visualCheck: cached.visualCheck,
        visionReviewer,
        explicitSlides: input?.slides,
        maxSlides: input?.maxSlides,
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
