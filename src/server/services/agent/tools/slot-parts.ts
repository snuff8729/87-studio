/**
 * Character parts arguments / display shared by the project-character and
 * scene write tools (kept free of tool-module imports so write-project can
 * use it without an import cycle): slot parts (linked library character,
 * default outfit with variable values, local-axis defaults, character LoRAs)
 * and the diff rows of parts keys.
 */
import { eq } from 'drizzle-orm'
import { db } from '../../../db'
import { characterSceneOverrides } from '../../../db/schema'
import * as characterWrites from '../../writes/characters'
import { characterRow, overrideId } from '../undo/project-adapters'
import {
  CHARACTER_HAIR_SCHEMA,
  CHARACTER_OUTFIT_SCHEMA,
  LORAS_SCHEMA,
  axesArg,
  hairText,
  isHairItem,
  libraryCharacterArg,
  libraryIn,
  localAxesOf,
  lorasArg,
  lorasText,
  outfitArg,
  outfitText,
  outfitWithHairArg,
  ownedAxes,
} from './parts-common'
import {
  changeLabel,
  fieldLabel,
  flat,
  kindLabel,
  toJson,
  tr,
} from './write-helpers'
import { ToolError } from './types'
import type { characters } from '../../../db/schema'
import type { LibraryData } from '../../parts'
import type { DiffEntry, Json, Locale, Obj } from './write-helpers'
import type { ChangeRecordInput } from './write-types'
import { axisLabel } from '@/lib/agent/parts-args'
import { parseAxisValues, parseOutfitEntries } from '@/lib/character-parts'
import { loraDisplayName, parseLoras } from '@/lib/loras'
import { parseSceneHair, splitHair } from '@/lib/hair'

export const AXES_SCHEMA = {
  type: 'object',
  additionalProperties: { type: ['string', 'null'] },
  description:
    'Axis → value NAME; null clears it (= inherit / default). Local axes of the linked character or an outfit item may be written "Zipper (Blazer)" when the plain name is ambiguous.',
}

// ─── display ────────────────────────────────────────────────────────────────

/** Diff rows of slot / override / scene parts keys, rendered by name. */
export function partsDiff(
  l: Locale,
  before: Record<string, Json>,
  after: Record<string, Json>,
  lib: LibraryData,
  prefix?: string,
): Array<DiffEntry> {
  const axes = ownedAxes(lib)
  const label = (k: string) => {
    const base = k.startsWith('axisValues.')
      ? (() => {
          const a = axes.find((x) => `axisValues.${x.id}` === k)
          return `${tr(l, 'Axis', '축')} · ${a ? axisLabel(a) : k.slice(11)}`
        })()
      : fieldLabel(l, k)
    return prefix ? `${prefix} · ${base}` : base
  }
  const cell = (k: string, v: Json | undefined): string | null => {
    if (k === 'outfit')
      return v === undefined
        ? null
        : v === null
          ? tr(l, '(slot default)', '(기본 의상)')
          : outfitText(parseOutfitEntries(JSON.stringify(v)), lib)
    if (k === 'hair')
      return v === undefined
        ? null
        : v === null
          ? tr(l, '(follow)', '(따름)')
          : v === 'none'
            ? tr(l, '(no hair)', '(헤어 없음)')
            : hairText(parseSceneHair(v), lib)
    if (v === undefined || v === null) return null
    if (k === 'libraryCharacterId')
      return (
        lib.characters.find((c) => c.id === v)?.name ?? `#${String(v)}`
      )
    if (k.startsWith('axisValues.')) {
      const a = axes.find((x) => `axisValues.${x.id}` === k)
      return a?.values.find((x) => x.id === v)?.name ?? `#${String(v)}`
    }
    if (k === 'loras' || k === 'parameters.loras')
      return lorasText(parseLoras(JSON.stringify(v)))
    if (k === 'loraOff')
      return Array.isArray(v) && v.length
        ? (v as Array<string>).map(loraDisplayName).join(', ')
        : '–'
    return typeof v === 'string' ? v : JSON.stringify(v)
  }
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => ({
      label: label(k),
      before: cell(k, before[k]),
      after: cell(k, after[k]),
    }))
}

// ─── slot parts args (create_character / update_character) ────────────────

export const SLOT_PARTS_SCHEMA = {
  libraryCharacter: {
    type: ['integer', 'string', 'null'],
    description:
      'Link a parts-library character (id or name; null unlinks). Its fragments fill @{char} (or go before the prompt).',
  },
  outfit: CHARACTER_OUTFIT_SCHEMA,
  hair: CHARACTER_HAIR_SCHEMA,
  axes: AXES_SCHEMA,
  loras: LORAS_SCHEMA,
}

/** Flat next values of the slot parts args (only the given ones). */
export async function slotPartsNext(
  o: Obj,
  c: typeof characters.$inferSelect | undefined,
  projectId: number,
): Promise<{ next: Record<string, Json>; lib: LibraryData; notes: Array<string> }> {
  const lib = libraryIn(projectId)
  const next: Record<string, Json> = {}
  const notes: Array<string> = []
  let linked = c?.libraryCharacterId ?? null
  if (o.libraryCharacter !== undefined) {
    linked =
      o.libraryCharacter === null
        ? null
        : libraryCharacterArg(o.libraryCharacter, lib).id
    next.libraryCharacterId = linked
  }
  let outfit = parseOutfitEntries(c?.outfitItemIds ?? '[]')
  if (o.outfit !== undefined) {
    outfit = outfitArg(o.outfit, lib, outfit, 'outfit', {
      keepHairFrom: outfit,
    })
    next.outfit = toJson(outfit)
  }
  if (o.hair !== undefined) {
    outfit = outfitWithHairArg(o.hair, lib, outfit)
    next.outfit = toJson(outfit)
  }
  if (o.axes !== undefined) {
    // + local axes of the hair that applies (outfit hair, else the linked
    // character's default hair)
    const isHair = (id: number) => isHairItem(lib, id)
    const libHair = lib.characters.find((x) => x.id === linked)?.defaultHair
    const hair = splitHair(outfit, isHair).hair ?? libHair ?? null
    const local = localAxesOf(lib, linked, [
      ...(hair ? [hair] : []),
      ...splitHair(outfit, isHair).outfit,
    ])
    if (local.length === 0)
      throw new ToolError(
        'This character has no local axes (they come from its linked library character and outfit items). Scene axes like View are set with set_scene_axes / set_character_scene_parts.',
      )
    const { set, unset } = axesArg(o.axes, local)
    Object.assign(next, flat('axisValues', set))
    for (const id of unset) next[`axisValues.${id}`] = null
  }
  if (o.loras !== undefined) {
    next.loras = toJson(await lorasArg(o.loras, parseLoras(c?.loras ?? '[]')))
    if (linked !== null)
      notes.push(
        'LoRAs of a linked character come from its library character; these apply only while unlinked.',
      )
  }
  return { next, lib, notes }
}

/** Apply flat slot parts values with the shared character write. */
export async function writeSlotParts(id: number, after: Record<string, Json>) {
  const keys = Object.keys(after)
  if (keys.length === 0) return
  const row = characterRow(id)
  const axisPatch = Object.fromEntries(
    keys
      .filter((k) => k.startsWith('axisValues.'))
      .map((k) => [k.slice(11), after[k]]),
  )
  const axes = { ...parseAxisValues(row?.axisValues) }
  for (const [k, v] of Object.entries(axisPatch)) {
    if (v === null) delete axes[k]
    else axes[k] = v as number
  }
  await characterWrites.updateCharacter({
    id,
    ...('libraryCharacterId' in after && {
      libraryCharacterId: after.libraryCharacterId as number | null,
    }),
    ...('outfit' in after && {
      outfitItemIds: parseOutfitEntries(JSON.stringify(after.outfit)),
    }),
    ...(Object.keys(axisPatch).length > 0 && { axisValues: axes }),
    ...('loras' in after && {
      loras: parseLoras(JSON.stringify(after.loras)),
    }),
  })
}

/**
 * Override outfits / scene hair the shared write clears when a slot ends up
 * unlinked with an empty outfit — recorded so undo puts them back.
 */
export function clearedOverrideOutfits(
  l: Locale,
  c: typeof characters.$inferSelect,
  after: Record<string, Json>,
): Array<ChangeRecordInput> {
  const linked =
    'libraryCharacterId' in after
      ? after.libraryCharacterId
      : c.libraryCharacterId
  const outfit =
    'outfit' in after
      ? parseOutfitEntries(JSON.stringify(after.outfit))
      : parseOutfitEntries(c.outfitItemIds)
  if (linked !== null || outfit.length > 0) return []
  return db
    .select()
    .from(characterSceneOverrides)
    .where(eq(characterSceneOverrides.characterId, c.id))
    .all()
    .filter((o) => o.outfitItemIds !== null || parseSceneHair(o.hair) !== null)
    .map((o) => {
      const before: Record<string, Json> = {}
      const after: Record<string, Json> = {}
      if (o.outfitItemIds !== null) {
        before.outfit = toJson(parseOutfitEntries(o.outfitItemIds))
        after.outfit = null
      }
      const hair = parseSceneHair(o.hair)
      if (hair !== null) {
        before.hair = toJson(hair)
        after.hair = null
      }
      return {
        targetType: 'override' as const,
        targetId: overrideId(o.projectSceneId, c.id),
        targetLabel: changeLabel(
          `${kindLabel(l, 'character', c.name)} · #${o.projectSceneId}`,
          Object.keys(after).map((k) => fieldLabel(l, k)),
        ),
        op: 'update' as const,
        before,
        after,
        undoable: true,
      }
    })
}

