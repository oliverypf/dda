// Multimodal VLM & Deterministic Character Consistency Critic for dda short dramas.
// Captures bounded representative scene keyframes from the rendered HTML5 master via
// Playwright, runs deterministic cross-scene & Character Bible consistency checks, and
// optionally runs a single-turn VLM visual consistency audit (e.g. deepseek-v4.1-flash)
// returning exact findings + regenerateScenes recommendations for drama.patch.

import { closeHeadlessBrowser } from './presentation-builder.mjs';
import { launchDramaBrowser } from './drama-renderer.mjs';
import { auditCharactersAgainstBible } from './drama-character-bible.mjs';
import { buildCanonicalCharacterDna } from './drama-image.mjs';

const DEFAULT_MAX_REVIEW_SCENES = 6;
const MAX_REVIEW_SCENES = 10;

const DRAMA_VISUAL_CONSISTENCY_SYSTEM_PROMPT = [
  'You are a Chief Short-Drama Continuity & Visual Consistency Director auditing rendered scene keyframes (and optional character reference portraits) of a short drama.',
  'Inspect every attached scene frame for:',
  '1. Cross-scene character identity consistency: Do recurring characters maintain consistent gender, facial structure, hairstyle, hair color, and outfit across scenes (unless the scene explicitly indicates a plot costume change)?',
  '2. Character visibility & framing: Are actors clearly framed and legible without giant text panels, clipped heads, or HUD/subtitle collisions?',
  '3. Visual style & lighting cohesion: Do all scenes stay faithful to the drama visualStyle without jarring art-style breaks or garbled artifacts?',
  'Return ONLY strict JSON matching:',
  '{"status":"PASS"|"REVISE","score":0-100,"consistencyScore":0-100,"summary":"concise 1-sentence verdict","findings":[{"scene":1,"severity":"high"|"medium"|"low","category":"character-drift"|"costume-mismatch"|"low-contrast"|"staging-occlusion"|"style-mismatch","characterId":"optional_id","issue":"exact visual consistency issue","suggestedPatch":"concrete drama.patch fix or regenerateScenes suggestion"}],"regenerateScenes":[2]}',
  'If all scenes look consistent, crisp, and character-forward, return status="PASS", findings=[], regenerateScenes=[].'
].join('\n');

/**
 * Deterministic character & visual consistency checks (always runs offline, zero LLM cost).
 */
export function auditDeterministicCharacterConsistency(spec, timeline = null, { bibleData = null } = {}) {
  const characters = Array.isArray(spec?.characters) ? spec.characters : [];
  const scenes = Array.isArray(spec?.scenes) ? spec.scenes : [];
  const charById = new Map(characters.map((c) => [c.id, c]));
  const findings = [];

  // 1. Visual contrast collisions among human characters (identical gender + hairStyle + hairColor + outfit)
  const seenSignatures = new Map();
  for (const ch of characters) {
    if (ch.type !== 'human') continue;
    const sig = `${ch.gender}|${ch.hairStyle}|${ch.hairColor || 'ink'}|${ch.outfit}`;
    if (seenSignatures.has(sig)) {
      const other = seenSignatures.get(sig);
      findings.push({
        scene: 1,
        severity: 'medium',
        category: 'low-contrast',
        code: 'LOW_CHARACTER_VISUAL_CONTRAST',
        characterId: ch.id,
        issue: `角色「${ch.name}」与「${other.name}」外貌高度撞型（同性别、发型 ${ch.hairStyle}、发色 ${ch.hairColor || 'ink'}、服饰 ${ch.outfit}），观众容易脸盲。`,
        suggestedPatch: `通过 drama.patch (op="update_character", characterId="${ch.id}") 调整 hairColor、hairStyle、outfit 或 accessory 以拉开角色辨识度。`
      });
    } else {
      seenSignatures.set(sig, ch);
    }
  }

  // 2. Missing AI appearance anchor when AI keyframes were generated
  const aiGenerated = Number(timeline?.imageSummary?.generatedCount || 0) > 0;
  if (aiGenerated) {
    const counts = new Map();
    for (const sc of scenes) {
      const present = new Set();
      for (const b of sc.beats || []) {
        if (b.speaker && b.speaker !== 'narrator') present.add(b.speaker);
        if (b.target) present.add(b.target);
      }
      for (const id of present) counts.set(id, (counts.get(id) || 0) + 1);
    }
    for (const ch of characters) {
      const appearScenes = counts.get(ch.id) || 0;
      const hasAppearance = typeof ch.appearance === 'string' && ch.appearance.trim().length >= 12;
      const hasRef = Boolean(ch.referenceImagePath);
      if (appearScenes >= 2 && !hasAppearance && !hasRef) {
        findings.push({
          scene: 1,
          severity: 'medium',
          category: 'character-drift',
          code: 'MISSING_AI_APPEARANCE_ANCHOR',
          characterId: ch.id,
          issue: `AI 分镜模式下，常驻角色「${ch.name}」跨 ${appearScenes} 幕出场但缺少详细 appearance 外观锚点或 referenceImagePath 参考图，容易跨幕换脸。`,
          suggestedPatch: `为角色「${ch.name}」补充 appearance（年龄、发型、服装特征）或 referenceImagePath 定妆图，并开启 saveToCharacterBible。`
        });
      }
    }
  }

  // 3. Orphan speaker IDs in beats
  for (let sIdx = 0; sIdx < scenes.length; sIdx += 1) {
    const sc = scenes[sIdx];
    for (const b of sc.beats || []) {
      if (b.speaker && b.speaker !== 'narrator' && !charById.has(b.speaker)) {
        findings.push({
          scene: sIdx + 1,
          severity: 'high',
          category: 'character-drift',
          code: 'ORPHAN_SPEAKER_ID',
          characterId: b.speaker,
          issue: `第 ${sIdx + 1} 幕台词引用了未在 characters 中声明的角色 ID「${b.speaker}」。`,
          suggestedPatch: `在 spec.characters 中声明 "${b.speaker}" 或修正该句 speaker。`
        });
      }
    }
  }

  // 4. Cross-episode Character Bible drift
  if (bibleData) {
    const bibleDrifts = auditCharactersAgainstBible(spec, bibleData);
    for (const d of bibleDrifts) {
      findings.push({
        scene: 1,
        severity: 'high',
        category: 'costume-mismatch',
        code: d.code,
        characterId: d.characterId,
        issue: d.message,
        suggestedPatch: `开启 lockCharacterBible: true 或通过 drama.patch (op="update_character", characterId="${d.characterId}") 对齐角色档案。`
      });
    }
  }

  // 5. Duplicate voice preset collision among human characters
  const seenVoices = new Map();
  for (const ch of characters) {
    if (ch.type !== 'human' || !ch.voice) continue;
    if (seenVoices.has(ch.voice)) {
      const other = seenVoices.get(ch.voice);
      findings.push({
        scene: 1,
        severity: 'low',
        category: 'character-drift',
        code: 'DUPLICATE_CHARACTER_VOICE',
        characterId: ch.id,
        issue: `角色「${ch.name}」与「${other.name}」共用了完全相同的配音音色（${ch.voice}），对话区分度偏低。`,
        suggestedPatch: `通过 drama.patch (op="update_character", characterId="${ch.id}") 改为不同的音色预设（如 male-deep / male-urgent / male-young 或 female-warm / female-sharp / female-sweet）。`
      });
    } else {
      seenVoices.set(ch.voice, ch);
    }
  }

  return findings;
}

/**
 * Capture representative scene keyframes & run layoutAudit inside headless Playwright.
 */
export async function captureDramaSceneKeyframes(html, timeline, {
  width = 1280,
  height = 720,
  maxScenes = DEFAULT_MAX_REVIEW_SCENES,
  explicitScenes,
  timeoutMs = 20000,
  signal
} = {}) {
  const scenes = Array.isArray(timeline?.scenes) ? timeline.scenes : [];
  if (typeof html !== 'string' || !html.trim() || !scenes.length) {
    return { status: 'SKIPPED', engine: 'skipped', frames: [], layoutAudit: null };
  }
  const cap = Math.max(1, Math.min(MAX_REVIEW_SCENES, Number(maxScenes) || DEFAULT_MAX_REVIEW_SCENES));
  const selectedIndices = Array.isArray(explicitScenes) && explicitScenes.length > 0
    ? [...new Set(explicitScenes.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= scenes.length))].slice(0, cap)
    : scenes.map((_, i) => i + 1).slice(0, cap);

  const launched = await launchDramaBrowser({ timeoutMs, signal });
  if (!launched?.browser) {
    return {
      status: 'UNAVAILABLE',
      engine: launched?.engine || 'unavailable',
      frames: [],
      layoutAudit: null,
      note: launched?.error || 'browser unavailable'
    };
  }
  let context;
  try {
    context = await launched.browser.newContext({
      viewport: { width: Math.max(360, Number(width) || 1280), height: Math.max(360, Number(height) || 720) },
      deviceScaleFactor: 1
    });
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load', timeout: timeoutMs });
    await page.evaluate(async () => {
      document.body.classList.add('render-mode');
      if (window.__dramaController?.ensureImages) {
        await window.__dramaController.ensureImages();
      }
    });
    const layoutAudit = await page.evaluate(() => window.__dramaController?.auditVisualLayout?.() || { ok: true, checkedBeats: 0, issues: [] });
    const stage = page.locator('canvas#stage');
    const frames = [];

    for (const sceneNum of selectedIndices) {
      const sc = scenes[sceneNum - 1];
      if (!sc) continue;
      const targetBeat = (sc.beats || []).find((b) => b.speaker && b.speaker !== 'narrator') || sc.beats?.[0];
      const sampleSec = targetBeat
        ? Math.min(targetBeat.endSec - 0.05, targetBeat.startSec + Math.min(0.6, (targetBeat.speechDurationSec || 1) * 0.45))
        : (sc.startSec + 0.4);
      await page.evaluate((sec) => window.__dramaController?.renderAt?.(sec), Math.max(0, sampleSec));
      let buf = await stage.screenshot({ type: 'png', timeout: timeoutMs });
      let mimeType = 'image/png';
      if (buf.byteLength > 64 * 1024) {
        try {
          const jpg = await stage.screenshot({ type: 'jpeg', quality: 80, timeout: timeoutMs });
          if (jpg.byteLength > 0 && jpg.byteLength < buf.byteLength) {
            buf = jpg;
            mimeType = 'image/jpeg';
          }
        } catch {}
      }
      frames.push({
        scene: sceneNum,
        title: sc.title,
        setting: sc.setting,
        speaker: targetBeat?.speaker || '',
        shot: targetBeat?.shot || '',
        mimeType,
        bytes: buf.byteLength,
        dataBase64: buf.toString('base64')
      });
    }
    return { status: 'CAPTURED', engine: launched.engine, frames, layoutAudit };
  } catch (error) {
    return {
      status: 'UNAVAILABLE',
      engine: 'error',
      frames: [],
      layoutAudit: null,
      note: error instanceof Error ? error.message.slice(0, 200) : String(error ?? 'capture failed')
    };
  } finally {
    if (context) await closeHeadlessBrowser(context, { timeoutMs: 1500 });
    await closeHeadlessBrowser(launched.browser, { timeoutMs: 2500 });
  }
}

export function parseDramaVisualReviewJson(rawText) {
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
    const consistencyScore = Number.isFinite(Number(parsed.consistencyScore))
      ? Math.max(0, Math.min(100, Math.round(Number(parsed.consistencyScore))))
      : score;
    const findings = Array.isArray(parsed.findings)
      ? parsed.findings
          .filter((item) => item && typeof item === 'object' && typeof item.issue === 'string' && item.issue.trim())
          .slice(0, 16)
          .map((item) => ({
            scene: Number.isInteger(Number(item.scene)) ? Number(item.scene) : 1,
            severity: ['high', 'medium', 'low'].includes(item.severity) ? item.severity : 'medium',
            category: String(item.category ?? 'character-drift').slice(0, 40),
            ...(typeof item.characterId === 'string' && item.characterId.trim() ? { characterId: item.characterId.trim().slice(0, 32) } : {}),
            issue: String(item.issue).trim().slice(0, 300),
            ...(typeof item.suggestedPatch === 'string' && item.suggestedPatch.trim()
              ? { suggestedPatch: item.suggestedPatch.trim().slice(0, 300) }
              : {})
          }))
      : [];
    const regenerateScenes = Array.isArray(parsed.regenerateScenes)
      ? [...new Set(parsed.regenerateScenes.map(Number).filter((n) => Number.isInteger(n) && n >= 1))]
      : [];
    return {
      status: findings.some((f) => f.severity === 'high') ? 'REVISE' : status,
      score,
      consistencyScore,
      summary: typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 300) : '',
      findings,
      regenerateScenes
    };
  } catch {
    return null;
  }
}

/**
 * Combined Deterministic + Playwright Layout + Optional Multimodal VLM Character Consistency Review.
 */
export async function reviewDramaVisualConsistency({
  spec,
  timeline,
  html,
  characterRefs = {},
  bibleData = null,
  visionReviewer,
  focus = '',
  maxScenes = DEFAULT_MAX_REVIEW_SCENES,
  explicitScenes,
  includeCapturedImages = false,
  signal
} = {}) {
  const deterministicFindings = auditDeterministicCharacterConsistency(spec, timeline, { bibleData });
  const capture = await captureDramaSceneKeyframes(html, timeline, {
    width: spec?.width,
    height: spec?.height,
    maxScenes,
    explicitScenes,
    signal
  });

  const layoutAudit = capture.layoutAudit || { ok: true, checkedBeats: 0, issues: [] };
  const layoutFindings = (layoutAudit.issues || []).map((iss) => ({
    scene: 1,
    severity: 'high',
    category: 'staging-occlusion',
    code: iss.code || 'LAYOUT_ISSUE',
    issue: `${iss.beatId || 'beat'}: ${iss.message || 'layout issue'}`,
    suggestedPatch: '调整对应幕镜头或道具卡片尺寸后重新渲染。'
  }));

  const baseFindings = [...deterministicFindings, ...layoutFindings];
  const baseHigh = baseFindings.filter((f) => f.severity === 'high').length;
  const baseMed = baseFindings.filter((f) => f.severity === 'medium').length;
  const baseScore = Math.max(0, Math.min(100, 95 - baseHigh * 16 - baseMed * 8));

  const buildDeterministicResult = (extra = {}) => ({
    status: baseHigh > 0 ? 'REVISE' : 'PASS',
    mode: 'deterministic+layout',
    score: baseScore,
    consistencyScore: baseScore,
    capturedSceneCount: capture.frames.length,
    captureStatus: capture.status,
    layoutAudit,
    summary: baseFindings.length === 0
      ? `确定性人物设定与布局审核全部通过（已抽帧 ${capture.frames.length} 幕）。`
      : `检测到 ${baseFindings.length} 项人物一致性/布局问题，建议按 suggestedPatch 修正。`,
    deterministicFindings,
    findings: baseFindings,
    regenerateScenes: [],
    ...extra
  });

  if (capture.status !== 'CAPTURED' || !capture.frames.length || typeof visionReviewer !== 'function') {
    return buildDeterministicResult();
  }

  const availability = typeof visionReviewer.checkAvailability === 'function'
    ? visionReviewer.checkAvailability()
    : { available: true };
  if (availability?.available === false) {
    return buildDeterministicResult({
      visionUnavailableReason: availability.reason || 'vision model unavailable',
      ...(availability.visionUnsupported ? { visionUnsupported: true } : {})
    });
  }

  // Build multimodal content payload: Cast DNA + Character Reference Portraits + Scene Keyframes
  const castSummary = (spec?.characters || [])
    .map((c) => `- ${c.id}: ${buildCanonicalCharacterDna(c)}`)
    .join('\n');
  const customContent = [
    {
      type: 'text',
      text: [
        `Short Drama: ${spec?.title || '(untitled)'} | visualStyle=${spec?.visualStyle || 'cinematic-real'} | dramaMode=${spec?.dramaMode || 'character'} | imageEngine=${timeline?.imageSummary?.engine || 'illustrated'}`,
        focus ? `User Focus: ${String(focus).trim().slice(0, 400)}` : '',
        'Cast Visual DNA:',
        castSummary || '(none)',
        `Auditing ${capture.frames.length} rendered scene keyframes for cross-scene character identity consistency, costume continuity, framing clarity, and style cohesion. Return ONLY the strict JSON object.`
      ].filter(Boolean).join('\n')
    }
  ];

  // Attach up to 2 character reference portraits if present
  const refEntries = Object.entries(characterRefs || {}).filter(([, uri]) => typeof uri === 'string' && uri.startsWith('data:image/')).slice(0, 2);
  for (const [charId, dataUrl] of refEntries) {
    customContent.push({ type: 'text', text: `Character Reference Portrait Anchor: ${charId}` });
    customContent.push({ type: 'input-image', dataUrl });
  }
  for (const frame of capture.frames) {
    customContent.push({
      type: 'text',
      text: `Scene ${frame.scene}: ${frame.title} (setting=${frame.setting}, speaker=${frame.speaker || 'narrator'}, shot=${frame.shot})`
    });
    customContent.push({
      type: 'input-image',
      dataUrl: `data:${frame.mimeType};base64,${frame.dataBase64}`
    });
  }

  try {
    const vlmRes = await visionReviewer({
      system: DRAMA_VISUAL_CONSISTENCY_SYSTEM_PROMPT,
      customContent,
      reason: 'drama-visual-review',
      signal
    });
    if (vlmRes?.unavailable) {
      return buildDeterministicResult({
        visionUnavailableReason: vlmRes.reason || 'vision model unavailable',
        ...(vlmRes.visionUnsupported ? { visionUnsupported: true } : {})
      });
    }
    const parsed = parseDramaVisualReviewJson(vlmRes?.rawText || '');
    if (!parsed) {
      return buildDeterministicResult({
        reviewerModel: vlmRes?.reviewerModel,
        visionNote: 'VLM returned non-JSON response; falling back to deterministic+layout findings.'
      });
    }
    const combinedFindings = [...baseFindings, ...parsed.findings];
    const hasHigh = combinedFindings.some((f) => f.severity === 'high');
    const result = {
      status: hasHigh || parsed.status === 'REVISE' ? 'REVISE' : 'PASS',
      mode: 'vlm+deterministic',
      reviewerModel: vlmRes?.reviewerModel || 'vision-model',
      score: Math.min(baseScore, parsed.score),
      consistencyScore: parsed.consistencyScore,
      capturedSceneCount: capture.frames.length,
      captureStatus: capture.status,
      layoutAudit,
      summary: parsed.summary || `VLM 视觉一致性审校完成（一致性评分 ${parsed.consistencyScore}/100）。`,
      deterministicFindings,
      findings: combinedFindings,
      regenerateScenes: parsed.regenerateScenes
    };
    if (includeCapturedImages) {
      result._visualAttachments = capture.frames.slice(0, 4).map((f) => ({
        mimeType: f.mimeType,
        dataBase64: f.dataBase64,
        caption: `Scene ${f.scene}: ${f.title}`
      }));
    }
    return result;
  } catch (error) {
    return buildDeterministicResult({
      visionNote: error instanceof Error ? error.message.slice(0, 200) : String(error ?? 'vlm review failed')
    });
  }
}
