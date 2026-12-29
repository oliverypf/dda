// Workspace-level Short-Drama Character Bible ("角色圣经") for cross-episode
// visual, voice, seed, reference portrait, and persona consistency.

import { deriveCharacterSeed } from './drama-builder.mjs';

export const DEFAULT_CHARACTER_BIBLE_PATH = 'docs/characters/character-bible.json';

const HYDRATE_FIELDS = Object.freeze([
  'name',
  'role',
  'type',
  'gender',
  'voice',
  'accentColor',
  'hairStyle',
  'hairColor',
  'skinTone',
  'eyeColor',
  'ageGroup',
  'faceShape',
  'outfit',
  'outfitColor',
  'glasses',
  'accessory',
  'avatarStyle',
  'appearance',
  'referenceImagePath',
  'seed',
  'desire',
  'flawOrStance',
  'voiceHabit',
  'relationships'
]);

const LOCKED_VISUAL_FIELDS = Object.freeze([
  'gender',
  'voice',
  'hairStyle',
  'hairColor',
  'skinTone',
  'eyeColor',
  'ageGroup',
  'faceShape',
  'outfit',
  'outfitColor',
  'glasses',
  'accessory',
  'avatarStyle',
  'appearance',
  'referenceImagePath',
  'seed'
]);

const DRIFT_AUDIT_FIELDS = Object.freeze([
  'gender',
  'voice',
  'hairStyle',
  'hairColor',
  'skinTone',
  'outfit'
]);

function clip(value, maxLen) {
  const s = String(value ?? '').replace(/\r\n?/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

export function normalizeCharacterBibleCard(raw = {}) {
  const id = clip(raw.id || raw.name || 'char', 32).toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'char';
  const name = clip(raw.name || id, 24) || id;
  const rawSeed = Number(raw.seed);
  const seed = Number.isInteger(rawSeed) && rawSeed > 0 ? rawSeed : deriveCharacterSeed(id, name);
  const episodes = Array.isArray(raw.episodes)
    ? [...new Set(raw.episodes.map((e) => clip(e, 80)).filter(Boolean))].slice(-20)
    : [];
  const card = {
    id,
    name,
    ...(raw.role ? { role: clip(raw.role, 48) } : {}),
    type: raw.type === 'ai' || raw.gender === 'ai' ? 'ai' : 'human',
    ...(raw.gender ? { gender: clip(raw.gender, 16) } : {}),
    ...(raw.voice ? { voice: clip(raw.voice, 32) } : {}),
    ...(raw.accentColor ? { accentColor: clip(raw.accentColor, 16) } : {}),
    ...(raw.hairStyle ? { hairStyle: clip(raw.hairStyle, 24) } : {}),
    ...(raw.hairColor ? { hairColor: clip(raw.hairColor, 24) } : {}),
    ...(raw.skinTone ? { skinTone: clip(raw.skinTone, 24) } : {}),
    ...(raw.eyeColor ? { eyeColor: clip(raw.eyeColor, 24) } : {}),
    ...(raw.ageGroup ? { ageGroup: clip(raw.ageGroup, 16) } : {}),
    ...(raw.faceShape ? { faceShape: clip(raw.faceShape, 16) } : {}),
    ...(raw.outfit ? { outfit: clip(raw.outfit, 24) } : {}),
    ...(raw.outfitColor ? { outfitColor: clip(raw.outfitColor, 24) } : {}),
    ...(raw.glasses !== undefined ? { glasses: Boolean(raw.glasses) } : {}),
    ...(raw.accessory ? { accessory: clip(raw.accessory, 24) } : {}),
    ...(raw.avatarStyle ? { avatarStyle: clip(raw.avatarStyle, 16) } : {}),
    ...(raw.appearance ? { appearance: clip(raw.appearance, 200) } : {}),
    ...(raw.referenceImagePath ? { referenceImagePath: clip(raw.referenceImagePath, 260) } : {}),
    seed,
    ...(raw.desire ? { desire: clip(raw.desire, 120) } : {}),
    ...(raw.flawOrStance ? { flawOrStance: clip(raw.flawOrStance, 120) } : {}),
    ...(raw.voiceHabit ? { voiceHabit: clip(raw.voiceHabit, 100) } : {}),
    ...(raw.relationships ? { relationships: clip(raw.relationships, 160) } : {}),
    episodes,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
      ? raw.updatedAt.trim()
      : new Date().toISOString()
  };
  return card;
}

export function normalizeCharacterBibleData(raw) {
  const rawList = Array.isArray(raw?.characters) ? raw.characters : (Array.isArray(raw) ? raw : []);
  const byId = new Map();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const card = normalizeCharacterBibleCard(item);
    byId.set(card.id, card);
  }
  return {
    version: 1,
    updatedAt: typeof raw?.updatedAt === 'string' && raw.updatedAt.trim()
      ? raw.updatedAt.trim()
      : new Date().toISOString(),
    characters: [...byId.values()]
  };
}

function findBibleMatch(charLike, byId, byName) {
  const idKey = clip(charLike?.id || '', 32).toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (idKey && byId.has(idKey)) return byId.get(idKey);
  const nameKey = clip(charLike?.name || '', 24).toLowerCase();
  if (nameKey && byName.has(nameKey)) return byName.get(nameKey);
  return null;
}

/**
 * Hydrate a draft DramaSpec's characters (and optional characterIds) from a workspace
 * Character Bible so recurring cast retain identical voice, appearance, seed, and referenceImagePath.
 */
export function hydrateSpecFromCharacterBible(rawSpec, rawBible, { lockVisualIdentity = false } = {}) {
  if (!rawSpec || typeof rawSpec !== 'object' || Array.isArray(rawSpec) || !rawBible) {
    return { spec: rawSpec, matchedIds: [], hydratedCount: 0 };
  }
  const bible = normalizeCharacterBibleData(rawBible);
  if (!bible.characters.length) {
    return { spec: rawSpec, matchedIds: [], hydratedCount: 0 };
  }
  const byId = new Map(bible.characters.map((c) => [c.id, c]));
  const byName = new Map(bible.characters.map((c) => [c.name.toLowerCase(), c]));

  const next = { ...rawSpec };
  const inputChars = Array.isArray(rawSpec.characters) ? rawSpec.characters.map((c) => ({ ...c })) : [];
  const existingIds = new Set(
    inputChars.map((c) => clip(c?.id || '', 32).toLowerCase().replace(/[^a-z0-9_-]/g, '')).filter(Boolean)
  );

  // Expand explicit characterIds stubs from the Bible
  if (Array.isArray(rawSpec.characterIds)) {
    for (const rawId of rawSpec.characterIds) {
      const idKey = clip(rawId, 32).toLowerCase().replace(/[^a-z0-9_-]/g, '');
      if (!idKey || existingIds.has(idKey)) continue;
      const card = byId.get(idKey);
      if (card) {
        inputChars.push({ id: card.id, name: card.name });
        existingIds.add(card.id);
      }
    }
    delete next.characterIds;
  }

  const matchedIds = [];
  let hydratedCount = 0;

  next.characters = inputChars.map((draft) => {
    const card = findBibleMatch(draft, byId, byName);
    if (!card) return draft;
    matchedIds.push(card.id);
    const merged = { ...draft };
    let changed = false;
    for (const field of HYDRATE_FIELDS) {
      const cardVal = card[field];
      if (cardVal === undefined || cardVal === '') continue;
      const draftMissing = merged[field] === undefined || merged[field] === null || merged[field] === '';
      if (draftMissing || (lockVisualIdentity && LOCKED_VISUAL_FIELDS.includes(field))) {
        if (merged[field] !== cardVal) {
          merged[field] = cardVal;
          changed = true;
        }
      }
    }
    if (changed) hydratedCount += 1;
    return merged;
  });

  return { spec: next, matchedIds: [...new Set(matchedIds)], hydratedCount };
}

/**
 * Upsert a normalized drama's cast into the workspace Character Bible JSON.
 */
export function mergeCharactersIntoBible(existingBible, normalizedSpec, { writtenRefPathsByCharId = {} } = {}) {
  const base = normalizeCharacterBibleData(existingBible);
  const byId = new Map(base.characters.map((c) => [c.id, c]));
  const episodeTitle = clip(normalizedSpec?.title || '', 80);
  const nowIso = new Date().toISOString();

  for (const ch of normalizedSpec?.characters || []) {
    if (!ch || !ch.id) continue;
    const prev = byId.get(ch.id);
    const episodes = [
      ...(prev?.episodes || []),
      ...(episodeTitle ? [episodeTitle] : [])
    ];
    const refPath = writtenRefPathsByCharId[ch.id] || ch.referenceImagePath || prev?.referenceImagePath || '';
    const mergedCard = normalizeCharacterBibleCard({
      ...prev,
      ...ch,
      ...(refPath ? { referenceImagePath: refPath } : {}),
      episodes,
      updatedAt: nowIso
    });
    byId.set(mergedCard.id, mergedCard);
  }

  return {
    version: 1,
    updatedAt: nowIso,
    characters: [...byId.values()]
  };
}

/**
 * Detect visual/voice drift between a drama's characters and the workspace Character Bible.
 */
export function auditCharactersAgainstBible(specOrCharacters, rawBible) {
  if (!rawBible) return [];
  const bible = normalizeCharacterBibleData(rawBible);
  if (!bible.characters.length) return [];
  const byId = new Map(bible.characters.map((c) => [c.id, c]));
  const byName = new Map(bible.characters.map((c) => [c.name.toLowerCase(), c]));
  const chars = Array.isArray(specOrCharacters)
    ? specOrCharacters
    : (Array.isArray(specOrCharacters?.characters) ? specOrCharacters.characters : []);

  const drifts = [];
  for (const ch of chars) {
    if (!ch || typeof ch !== 'object') continue;
    const card = findBibleMatch(ch, byId, byName);
    if (!card) continue;
    const mismatchedFields = [];
    for (const field of DRIFT_AUDIT_FIELDS) {
      const expected = card[field];
      const actual = ch[field];
      if (!expected || !actual) continue;
      if (String(expected).toLowerCase() !== String(actual).toLowerCase()) {
        mismatchedFields.push({ field, expected, actual });
      }
    }
    if (mismatchedFields.length > 0) {
      drifts.push({
        code: 'CHARACTER_BIBLE_DRIFT',
        characterId: card.id,
        characterName: card.name,
        mismatchedFields,
        message: `角色「${card.name}」与角色档案不一致：${mismatchedFields.map((m) => `${m.field}(档案=${m.expected}, 当前=${m.actual})`).join('、')}。`
      });
    }
  }
  return drifts;
}
