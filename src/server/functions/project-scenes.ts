import { createServerFn } from '@tanstack/react-start'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import {
  characterSceneOverrides,
  generatedImages,
  projectScenePacks,
  projectScenes,
} from '../db/schema'
import { deleteImageFiles } from '../services/image'
import * as sceneWrites from '../services/writes/project-scenes'
import type { ScenePositionSpec } from '@/lib/character-positions'
import type { OutfitEntry } from '@/lib/character-parts'
import type { PresenceSetting } from '@/lib/scene-characters'
import type { LoraEntry } from '@/lib/loras'
import type { StyleChoice } from '@/lib/styles'
import { parsePresenceSetting } from '@/lib/scene-characters'
import { applyBulkSceneLoras, parseLoraOff, parseLoras } from '@/lib/loras'

export const listProjectScenePacks = createServerFn({ method: 'GET' })
  .inputValidator((projectId: number) => projectId)
  .handler(async ({ data: projectId }) => {
    const packs = db
      .select()
      .from(projectScenePacks)
      .where(eq(projectScenePacks.projectId, projectId))
      .orderBy(asc(projectScenePacks.sortOrder), asc(projectScenePacks.id))
      .all()

    const result = []
    for (const pack of packs) {
      const sceneList = db
        .select()
        .from(projectScenes)
        .where(eq(projectScenes.projectScenePackId, pack.id))
        .orderBy(asc(projectScenes.sortOrder), asc(projectScenes.id))
        .all()
      result.push({ ...pack, scenes: sceneList })
    }
    return result
  })

export const updateProjectScene = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      id: number
      name?: string
      placeholders?: string
      thumbnailImageId?: number | null
    }) => data,
  )
  .handler(async ({ data }) => {
    const { id, ...updates } = data
    db.update(projectScenes)
      .set({ ...updates, updatedAt: new Date().toISOString() })
      .where(eq(projectScenes.id, id))
      .run()
    return { success: true }
  })

export const getCharacterOverrides = createServerFn({ method: 'GET' })
  .inputValidator((projectSceneId: number) => projectSceneId)
  .handler(async ({ data: projectSceneId }) => {
    return db
      .select()
      .from(characterSceneOverrides)
      .where(eq(characterSceneOverrides.projectSceneId, projectSceneId))
      .all()
  })

export const upsertCharacterOverride = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      projectSceneId: number
      characterId: number
      placeholders: string
    }) => data,
  )
  .handler(async ({ data }) => sceneWrites.upsertCharacterOverride(data))

/** Set the scene's values for global axes (replaces the whole map). */
export const updateSceneParts = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { sceneId: number; axisValues: Record<string, number> }) => data,
  )
  .handler(async ({ data }) => sceneWrites.updateSceneParts(data))

/**
 * Scene LoRAs and the project LoRAs turned off in this scene (`loraOff` =
 * names). Omitted fields stay unchanged.
 */
export const updateSceneLoras = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      sceneId: number
      loras?: Array<LoraEntry>
      loraOff?: Array<string>
    }) => data,
  )
  .handler(async ({ data }) => sceneWrites.updateSceneLoras(data))

/**
 * Selection mode "LoRAs…": add (same LoRA = replaced) / remove scene LoRAs and
 * turn project LoRAs off/on for every given scene, in one transaction.
 */
export const bulkSetSceneLoras = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      sceneIds: Array<number>
      add?: Array<LoraEntry>
      remove?: Array<string>
      projectOff?: Array<{ name: string; off: boolean }>
    }) => data,
  )
  .handler(async ({ data }) => {
    if (data.sceneIds.length === 0) return { success: true, updated: 0 }
    const now = new Date().toISOString()
    db.transaction((tx) => {
      const rows = tx
        .select({
          id: projectScenes.id,
          loras: projectScenes.loras,
          loraOff: projectScenes.loraOff,
        })
        .from(projectScenes)
        .where(inArray(projectScenes.id, data.sceneIds))
        .all()
      for (const row of rows) {
        const next = applyBulkSceneLoras(
          { loras: parseLoras(row.loras), loraOff: parseLoraOff(row.loraOff) },
          data,
        )
        tx.update(projectScenes)
          .set({
            loras: JSON.stringify(next.loras),
            loraOff: JSON.stringify(next.loraOff),
            updatedAt: now,
          })
          .where(eq(projectScenes.id, row.id))
          .run()
      }
    })
    return { success: true, updated: data.sceneIds.length }
  })

/** Scene style: a choice of its own, or null = follow the project. */
export const updateSceneStyle = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { sceneId: number; style: StyleChoice | null }) => data,
  )
  .handler(async ({ data }) => sceneWrites.updateSceneStyle(data))

/** Selection mode "그림체…": same scene style for every given scene (one transaction). */
export const bulkSetSceneStyle = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { sceneIds: Array<number>; style: StyleChoice | null }) => data,
  )
  .handler(async ({ data }) => sceneWrites.bulkSetSceneStyle(data))

/** Merge: given keys are set on every scene, other keys stay untouched. */
export const bulkSetSceneAxisValues = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { sceneIds: Array<number>; axisValues: Record<string, number> }) =>
      data,
  )
  .handler(async ({ data }) => sceneWrites.bulkSetSceneAxisValues(data))

/**
 * Upsert the per-scene parts of a character override. `axisValues` replaces
 * the map; `outfitItemIds`: array = replace outfit for this scene, null =
 * reset to the slot default. Omitted fields are untouched.
 */
export const updateCharacterOverrideParts = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      sceneId: number
      characterId: number
      axisValues?: Record<string, number>
      outfitItemIds?: Array<number | OutfitEntry> | null
    }) => data,
  )
  .handler(async ({ data }) => sceneWrites.updateCharacterOverrideParts(data))

/** Set (or clear with null = inherit) the position override of one character in one or more scenes */
export const setCharacterPositionOverride = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      projectSceneIds: Array<number>
      characterId: number
      position: ScenePositionSpec | null
    }) => data,
  )
  .handler(async ({ data }) => sceneWrites.setCharacterPositionOverride(data))

export const addProjectScene = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      projectId: number
      name: string
      /** Target pack; default = the project's first pack (created if none) */
      packId?: number
      /** Copy placeholders and character overrides from this scene */
      copyFromSceneId?: number
    }) => data,
  )
  .handler(async ({ data }) => sceneWrites.addProjectScene(data))

export const deleteProjectScene = createServerFn({ method: 'POST' })
  .inputValidator((data: { id: number; deleteFiles?: boolean }) => data)
  .handler(async ({ data: { id: projectSceneId, deleteFiles = false } }) => {
    // Collect file paths before cascade delete
    const files = db
      .select({
        filePath: generatedImages.filePath,
        thumbnailPath: generatedImages.thumbnailPath,
      })
      .from(generatedImages)
      .where(eq(generatedImages.projectSceneId, projectSceneId))
      .all()

    db.delete(projectScenes).where(eq(projectScenes.id, projectSceneId)).run()
    // Kept files become orphans (cleaned up via Settings > Storage)
    if (deleteFiles) deleteImageFiles(files)

    return { success: true }
  })

export const renameProjectScene = createServerFn({ method: 'POST' })
  .inputValidator((data: { id: number; name: string }) => data)
  .handler(async ({ data }) => sceneWrites.renameProjectScene(data))

export const duplicateProjectScene = createServerFn({ method: 'POST' })
  .inputValidator((projectSceneId: number) => projectSceneId)
  .handler(async ({ data: projectSceneId }) => {
    const scene = db
      .select()
      .from(projectScenes)
      .where(eq(projectScenes.id, projectSceneId))
      .get()

    if (!scene) throw new Error('Scene not found')

    return db.transaction((tx) => {
      // Free name: "(Copy)", "(Copy 2)", ...
      const taken = new Set(
        tx
          .select({ name: projectScenes.name })
          .from(projectScenes)
          .where(eq(projectScenes.projectScenePackId, scene.projectScenePackId))
          .all()
          .map((r) => r.name),
      )
      let name = `${scene.name} (Copy)`
      for (let n = 2; taken.has(name); n++) {
        name = `${scene.name} (Copy ${n})`
      }

      // Make room right after the source scene
      tx.update(projectScenes)
        .set({ sortOrder: sql`${projectScenes.sortOrder} + 1` })
        .where(
          and(
            eq(projectScenes.projectScenePackId, scene.projectScenePackId),
            sql`${projectScenes.sortOrder} > ${scene.sortOrder}`,
          ),
        )
        .run()

      // Insert duplicated scene
      const newScene = db
        .insert(projectScenes)
        .values({
          projectScenePackId: scene.projectScenePackId,
          sourceSceneId: scene.sourceSceneId,
          name,
          placeholders: scene.placeholders,
          axisValues: scene.axisValues,
          loras: scene.loras,
          loraOff: scene.loraOff,
          style: scene.style,
          sortOrder: (scene.sortOrder ?? 0) + 1,
        })
        .returning()
        .get()

      // Copy character overrides
      const overrides = db
        .select()
        .from(characterSceneOverrides)
        .where(eq(characterSceneOverrides.projectSceneId, projectSceneId))
        .all()

      for (const override of overrides) {
        tx.insert(characterSceneOverrides)
          .values({
            projectSceneId: newScene.id,
            characterId: override.characterId,
            placeholders: override.placeholders,
            axisValues: override.axisValues,
            outfitItemIds: override.outfitItemIds,
            position: override.position,
            presence: override.presence,
            replacePrompt: override.replacePrompt,
            replaceNegative: override.replaceNegative,
          })
          .run()
      }

      return newScene
    })
  })

export const bulkDeleteProjectScenes = createServerFn({ method: 'POST' })
  .inputValidator((data: { ids: Array<number>; deleteFiles?: boolean }) => data)
  .handler(async ({ data }) => sceneWrites.bulkDeleteProjectScenes(data))

export const bulkUpdatePlaceholders = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { updates: Array<{ sceneId: number; placeholders: string }> }) =>
      data,
  )
  .handler(async ({ data }) => sceneWrites.bulkUpdatePlaceholders(data))

export const getAllCharacterOverrides = createServerFn({ method: 'GET' })
  .inputValidator((projectSceneIds: Array<number>) => projectSceneIds)
  .handler(async ({ data: projectSceneIds }) => {
    if (projectSceneIds.length === 0) return []
    return db
      .select()
      .from(characterSceneOverrides)
      .where(inArray(characterSceneOverrides.projectSceneId, projectSceneIds))
      .all()
  })

/**
 * Set a character's presence in one scene (null = Default) and optionally its
 * Replace prompt/negative. Omitted fields are untouched.
 */
export const setCharacterPresence = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      sceneId: number
      characterId: number
      presence?: PresenceSetting
      replacePrompt?: string
      replaceNegative?: string
    }) => data,
  )
  .handler(async ({ data }) => sceneWrites.setCharacterPresence(data))

/**
 * Bulk presence: set Default/On/Off for the listed characters on every scene
 * (one transaction). Stored Replace text is kept.
 */
export const bulkSetCharacterPresence = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      sceneIds: Array<number>
      changes: Array<{
        characterId: number
        presence: Exclude<PresenceSetting, 'replace'>
      }>
    }) => data,
  )
  .handler(async ({ data }) => {
    db.transaction((tx) => {
      for (const sceneId of data.sceneIds) {
        for (const c of data.changes) {
          const presence = parsePresenceSetting(c.presence)
          if (presence === 'replace') continue
          tx.insert(characterSceneOverrides)
            .values({
              projectSceneId: sceneId,
              characterId: c.characterId,
              presence,
            })
            .onConflictDoUpdate({
              target: [
                characterSceneOverrides.projectSceneId,
                characterSceneOverrides.characterId,
              ],
              set: { presence },
            })
            .run()
        }
      }
    })
    return { success: true, updated: data.sceneIds.length }
  })
