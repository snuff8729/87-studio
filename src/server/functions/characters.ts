import { createServerFn } from '@tanstack/react-start'
import { eq, max } from 'drizzle-orm'
import { db } from '../db'
import { characterSceneOverrides, characters } from '../db/schema'
import { createLogger } from '../services/logger'
import * as characterWrites from '../services/writes/characters'
import type { PositionSpec } from '@/lib/character-positions'
import type { OutfitEntry } from '@/lib/character-parts'
import type { Appearance } from '@/lib/scene-characters'
import type { LoraEntry } from '@/lib/loras'

const log = createLogger('fn.characters')

export const listCharacters = createServerFn({ method: 'GET' })
  .inputValidator((projectId: number) => projectId)
  .handler(async ({ data: projectId }) => {
    return db
      .select()
      .from(characters)
      .where(eq(characters.projectId, projectId))
      .orderBy(characters.slotIndex)
      .all()
  })

export const createCharacter = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      projectId: number
      name: string
      charPrompt?: string
      charNegative?: string
      position?: PositionSpec | null
    }) => data,
  )
  .handler(async ({ data }) => characterWrites.createCharacter(data))

export const updateCharacter = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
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
    }) => data,
  )
  .handler(async ({ data }) => characterWrites.updateCharacter(data))

export const deleteCharacter = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => characterWrites.deleteCharacter(id))

export const moveCharacter = createServerFn({ method: 'POST' })
  .inputValidator((data: { id: number; direction: -1 | 1 }) => data)
  .handler(async ({ data }) => {
    return db.transaction((tx) => {
      const current = tx
        .select()
        .from(characters)
        .where(eq(characters.id, data.id))
        .get()
      if (!current) return { success: false }
      const siblings = tx
        .select()
        .from(characters)
        .where(eq(characters.projectId, current.projectId))
        .orderBy(characters.slotIndex)
        .all()
      const index = siblings.findIndex((c) => c.id === current.id)
      const other = siblings[index + data.direction]
      if (!other) return { success: false }
      // UNIQUE(project_id, slot_index): park one row on a temporary index
      const a = current.slotIndex ?? 0
      const b = other.slotIndex ?? 0
      tx.update(characters)
        .set({ slotIndex: -1 })
        .where(eq(characters.id, current.id))
        .run()
      tx.update(characters)
        .set({ slotIndex: a })
        .where(eq(characters.id, other.id))
        .run()
      tx.update(characters)
        .set({ slotIndex: b })
        .where(eq(characters.id, current.id))
        .run()
      return { success: true }
    })
  })

/** Set the slot order of a project's characters (ids = all of them, new order). */
export const reorderCharacters = createServerFn({ method: 'POST' })
  .inputValidator((data: { ids: Array<number> }) => data)
  .handler(async ({ data }) => characterWrites.reorderCharacters(data))

export const duplicateCharacter = createServerFn({ method: 'POST' })
  .inputValidator((data: { id: number; name: string }) => data)
  .handler(async ({ data }) => {
    return db.transaction((tx) => {
      const source = tx
        .select()
        .from(characters)
        .where(eq(characters.id, data.id))
        .get()
      if (!source) throw new Error('Character not found')
      const maxSlot = tx
        .select({ max: max(characters.slotIndex) })
        .from(characters)
        .where(eq(characters.projectId, source.projectId))
        .get()
      const copy = tx
        .insert(characters)
        .values({
          projectId: source.projectId,
          slotIndex: (maxSlot?.max ?? -1) + 1,
          name: data.name,
          charPrompt: source.charPrompt,
          charNegative: source.charNegative,
          libraryCharacterId: source.libraryCharacterId,
          outfitItemIds: source.outfitItemIds,
          axisValues: source.axisValues,
          position: source.position,
          appearance: source.appearance,
          loras: source.loras,
        })
        .returning()
        .get()
      const overrides = tx
        .select()
        .from(characterSceneOverrides)
        .where(eq(characterSceneOverrides.characterId, source.id))
        .all()
      for (const o of overrides) {
        tx.insert(characterSceneOverrides)
          .values({
            projectSceneId: o.projectSceneId,
            characterId: copy.id,
            placeholders: o.placeholders,
            axisValues: o.axisValues,
            outfitItemIds: o.outfitItemIds,
            hair: o.hair,
            position: o.position,
            presence: o.presence,
            replacePrompt: o.replacePrompt,
            replaceNegative: o.replaceNegative,
          })
          .run()
      }
      log.info('duplicate', 'Character duplicated', {
        sourceId: source.id,
        characterId: copy.id,
        overrides: overrides.length,
      })
      return copy
    })
  })
