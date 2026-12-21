/**
 * Project character writes shared by the server fns (functions/characters.ts) and the agent tools.
 */
import { eq, max } from 'drizzle-orm'
import { db } from '../../db'
import { characterSceneOverrides, characters } from '../../db/schema'
import { createLogger } from '../logger'
import { normalizeOutfitForStorage } from './library'
import type { PositionSpec } from '@/lib/character-positions'
import type { OutfitEntry } from '@/lib/character-parts'
import type { Appearance } from '@/lib/scene-characters'
import type { LoraEntry } from '@/lib/loras'
import {
  parseOutfitEntries,
  stringifyOutfitEntries,
} from '@/lib/character-parts'
import { encodePosition } from '@/lib/character-positions'
import { sanitizeLoras } from '@/lib/loras'

const log = createLogger('fn.characters')

export async function createCharacter(data: {
  projectId: number
  name: string
  charPrompt?: string
  charNegative?: string
  position?: PositionSpec | null
}) {
  const maxSlot = db
    .select({ max: max(characters.slotIndex) })
    .from(characters)
    .where(eq(characters.projectId, data.projectId))
    .get()
  const slotIndex = (maxSlot?.max ?? -1) + 1

  const result = db
    .insert(characters)
    .values({
      projectId: data.projectId,
      slotIndex,
      name: data.name,
      charPrompt: data.charPrompt ?? '',
      charNegative: data.charNegative ?? '',
      position: encodePosition(data.position, true),
    })
    .returning()
    .get()
  log.info('create', 'Character created', {
    characterId: result.id,
    projectId: data.projectId,
    name: data.name,
  })
  return result
}

export async function updateCharacter(
  data: {
    id: number
    name?: string
    charPrompt?: string
    charNegative?: string
    /** Link / unlink a library character (null = unlink) */
    libraryCharacterId?: number | null
    /** Default outfit: ordered outfit item ids */
    outfitItemIds?: Array<OutfitEntry>
    /** Slot defaults for local axes: { [axisId]: valueId } */
    axisValues?: Record<string, number>
    /** PositionSpec (null/ai = AI decides) */
    position?: PositionSpec | null
    /** Scene appearance default (all scenes / only selected scenes) */
    appearance?: Appearance
    /** Character LoRAs (used only while not linked to a library character) */
    loras?: Array<LoraEntry>
  },
  opts?: {
    /**
     * Keep per-scene outfit overrides even when the slot ends unlinked with an
     * empty outfit (agent undo: they may be the user's later edits).
     */
    keepOverrideOutfits?: boolean
  },
) {
  const { id, outfitItemIds, axisValues, position, loras, ...rest } = data
  db.update(characters)
    .set({
      ...rest,
      ...(loras !== undefined
        ? { loras: JSON.stringify(sanitizeLoras(loras)) }
        : {}),
      ...(outfitItemIds !== undefined
        ? {
            outfitItemIds: stringifyOutfitEntries(
              normalizeOutfitForStorage(outfitItemIds),
            ),
          }
        : {}),
      ...(axisValues !== undefined
        ? { axisValues: JSON.stringify(axisValues) }
        : {}),
      ...(position !== undefined
        ? { position: encodePosition(position, true) }
        : {}),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(characters.id, id))
    .run()
  // Unlinked slot with an empty default outfit uses no parts at all: drop
  // stale per-scene outfit / hair overrides so they cannot resurface on relink
  const row = db.select().from(characters).where(eq(characters.id, id)).get()
  if (
    row &&
    !opts?.keepOverrideOutfits &&
    row.libraryCharacterId === null &&
    parseOutfitEntries(row.outfitItemIds).length === 0
  ) {
    db.update(characterSceneOverrides)
      .set({ outfitItemIds: null, hair: null })
      .where(eq(characterSceneOverrides.characterId, id))
      .run()
  }
  return { success: true }
}

export async function deleteCharacter(id: number) {
  log.info('delete', 'Character deleted', { characterId: id })
  db.delete(characters).where(eq(characters.id, id)).run()
  return { success: true }
}

/** Set the slot order of a project's characters (ids = all of them, new order). */
export async function reorderCharacters(data: { ids: Array<number> }) {
  return db.transaction((tx) => {
    const first = tx
      .select()
      .from(characters)
      .where(eq(characters.id, data.ids[0] ?? -1))
      .get()
    if (!first) return { success: false }
    const siblings = tx
      .select()
      .from(characters)
      .where(eq(characters.projectId, first.projectId))
      .all()
    const same =
      siblings.length === data.ids.length &&
      new Set(data.ids).size === data.ids.length &&
      siblings.every((c) => data.ids.includes(c.id))
    if (!same) throw new Error('Character list is out of date')
    // UNIQUE(project_id, slot_index): park every row on a temporary index first
    data.ids.forEach((id, i) => {
      tx.update(characters)
        .set({ slotIndex: -(i + 1) })
        .where(eq(characters.id, id))
        .run()
    })
    data.ids.forEach((id, i) => {
      tx.update(characters)
        .set({ slotIndex: i })
        .where(eq(characters.id, id))
        .run()
    })
    return { success: true }
  })
}
