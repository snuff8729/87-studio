/**
 * Hair parts (pure). Hair is an outfit item of kind 'hair'; each character gets
 * 0 or 1 hair chosen by priority. See
 * docs/superpowers/specs/2026-12-21-hair-parts-design.md §4
 */
import {
  HAIR_TOKEN,
  outfitEntriesMatch,
  parseOutfitEntries,
  resolveVarValues,
} from './character-parts'
import type { ItemVariable, OutfitEntry } from './character-parts'

/** Scene hair: an entry, `'none'` (no hair in this scene) or null (follow). */
export type SceneHair = OutfitEntry | 'none' | null
export type HairSource =
  | 'scene'
  | 'scene-outfit'
  | 'slot-outfit'
  | 'character'
  | 'none'

function parseJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw || 'null')
  } catch {
    return raw
  }
}

/** One outfit entry `{id, vars?}` (JSON string or value); anything else → null. */
export function parseHairEntry(raw: unknown): OutfitEntry | null {
  const v = parseJson(raw)
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  return parseOutfitEntries([v])[0] ?? null
}

/** JSON string or value: `"none"` → 'none', `{id, vars?}` → entry, else null. */
export function parseSceneHair(raw: unknown): SceneHair {
  const v = parseJson(raw)
  if (v === 'none') return 'none'
  return parseHairEntry(v)
}

/** First hair entry = hair; other hair entries are dropped; order kept. */
export function splitHair(
  entries: Array<OutfitEntry>,
  isHair: (id: number) => boolean,
): { hair: OutfitEntry | null; outfit: Array<OutfitEntry> } {
  let hair: OutfitEntry | null = null
  const outfit: Array<OutfitEntry> = []
  for (const e of entries) {
    if (!isHair(e.id)) outfit.push(e)
    else if (!hair) hair = e
  }
  return { hair, outfit }
}

/** `[hair?, ...outfit]` — storage form (at most one hair, first). */
export function normalizeHairEntries(
  entries: Array<OutfitEntry>,
  isHair: (id: number) => boolean,
): Array<OutfitEntry> {
  const { hair, outfit } = splitHair(entries, isHair)
  return hair ? [hair, ...outfit] : outfit
}

/**
 * Priority: scene pick (incl. 'none') > scene outfit hair > slot outfit hair >
 * library character default. Entries whose id is not a (known) hair item are
 * treated as absent.
 */
export function resolveHair(args: {
  sceneHair: SceneHair
  sceneOutfit: Array<OutfitEntry> | null
  slotOutfit: Array<OutfitEntry>
  characterDefault: OutfitEntry | null
  isHair: (id: number) => boolean
}): { entry: OutfitEntry | null; source: HairSource | null } {
  const { sceneHair, sceneOutfit, slotOutfit, characterDefault, isHair } = args
  if (sceneHair === 'none') return { entry: null, source: 'none' }
  if (sceneHair && isHair(sceneHair.id))
    return { entry: sceneHair, source: 'scene' }
  if (sceneOutfit) {
    const h = splitHair(sceneOutfit, isHair).hair
    if (h) return { entry: h, source: 'scene-outfit' }
  }
  const slot = splitHair(slotOutfit, isHair).hair
  if (slot) return { entry: slot, source: 'slot-outfit' }
  if (characterDefault && isHair(characterDefault.id))
    return { entry: characterDefault, source: 'character' }
  return { entry: null, source: null }
}

/**
 * A preset matches when its outfit part (hair excluded) equals the effective
 * outfit and, if the preset has a hair, the resolved hair is the same item with
 * the same resolved variable values. A preset without outfit items never matches.
 */
export function presetMatchesOutfit(
  preset: Array<OutfitEntry>,
  outfit: Array<OutfitEntry>,
  hair: OutfitEntry | null,
  isHair: (id: number) => boolean,
  itemVars: (id: number) => Array<ItemVariable> | undefined,
): boolean {
  const p = splitHair(preset, isHair)
  if (p.outfit.length === 0) return false
  if (!outfitEntriesMatch(p.outfit, outfit, itemVars)) return false
  if (!p.hair) return true
  if (!hair || hair.id !== p.hair.id) return false
  const defs = itemVars(hair.id)
  const a = resolveVarValues(defs, p.hair.vars)
  const b = resolveVarValues(defs, hair.vars)
  return (defs ?? []).every((d) => a[d.name] === b[d.name])
}

/**
 * The resolved hair yields no prompt text here (and is not fully covered):
 * the grey "Empty" badge / info line.
 */
export function hairIsEmpty(
  hairId: number | undefined | null,
  hiddenItemIds: Array<number>,
  emptyItemIds: Array<number>,
): boolean {
  return (
    hairId != null &&
    emptyItemIds.includes(hairId) &&
    !hiddenItemIds.includes(hairId)
  )
}

/**
 * Replace an outfit list (preset load, agent outfit write) without silently
 * dropping the hair: if `incoming` names a hair item it replaces the current
 * hair, otherwise the current hair is kept first. Result is in storage form.
 */
export function replaceOutfitKeepHair(
  current: Array<OutfitEntry>,
  incoming: Array<OutfitEntry>,
  isHair: (id: number) => boolean,
): Array<OutfitEntry> {
  const next = splitHair(incoming, isHair)
  const hair = next.hair ?? splitHair(current, isHair).hair
  return hair ? [hair, ...next.outfit] : next.outfit
}

/**
 * Set or clear the hair of an outfit list (`hair` = null → no hair in the
 * list); the outfit items are kept in order.
 */
export function withHair(
  entries: Array<OutfitEntry>,
  hair: OutfitEntry | null,
  isHair: (id: number) => boolean,
): Array<OutfitEntry> {
  const { outfit } = splitHair(entries, isHair)
  return hair ? [hair, ...outfit] : outfit
}

/**
 * Hair of a project / Quick character slot as generation sees it: null when
 * the character is not in the image or does not use parts — presence `off`
 * (left out) or `replace` (replace prompt instead of parts), or a slot without
 * parts (no library link, empty outfit). Otherwise `resolveHair`.
 */
export function resolveSlotHair(args: {
  /** Effective presence in the scene (default 'on' = no scene / Quick). */
  presence?: 'on' | 'off' | 'replace'
  linked: boolean
  sceneHair: SceneHair
  sceneOutfit: Array<OutfitEntry> | null
  slotOutfit: Array<OutfitEntry>
  characterDefault: OutfitEntry | null
  isHair: (id: number) => boolean
}): { entry: OutfitEntry | null; source: HairSource | null } | null {
  if (args.presence === 'off' || args.presence === 'replace') return null
  if (!args.linked && args.slotOutfit.length === 0) return null
  return resolveHair(args)
}

/**
 * Composed character-fragment text has no character content: empty, or only
 * the `@{hair}` placement token (with separators).
 */
export function charTextIsEmpty(char: string): boolean {
  return (
    char
      .split(HAIR_TOKEN)
      .join('')
      .replace(/[\s,]+/g, '') === ''
  )
}
