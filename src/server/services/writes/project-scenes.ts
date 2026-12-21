/**
 * Project scene writes shared by the server fns (functions/project-scenes.ts) and the agent tools.
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../../db'
import {
  characterSceneOverrides,
  generatedImages,
  projectScenePacks,
  projectScenes,
} from '../../db/schema'
import { deleteImageFiles } from '../image'
import { normalizeOutfitForStorage, sceneHairEntryOrNull } from './library'
import type { ScenePositionSpec } from '@/lib/character-positions'
import type { OutfitEntry } from '@/lib/character-parts'
import type { PresenceSetting } from '@/lib/scene-characters'
import type { LoraEntry } from '@/lib/loras'
import type { StyleChoice } from '@/lib/styles'
import type { SceneHair } from '@/lib/hair'
import { sanitizeStyleChoice } from '@/lib/styles'
import { parseAxisValues, stringifyOutfitEntries } from '@/lib/character-parts'
import { encodePosition } from '@/lib/character-positions'
import { parsePresenceSetting } from '@/lib/scene-characters'
import {
  applyBulkSceneLoras,
  parseLoraOff,
  parseLoras,
  sanitizeLoras,
} from '@/lib/loras'

const encodeSceneStyle = (style: StyleChoice | null) =>
  style === null ? null : JSON.stringify(sanitizeStyleChoice(style))

export async function upsertCharacterOverride(data: {
  projectSceneId: number
  characterId: number
  placeholders: string
}) {
  db.insert(characterSceneOverrides)
    .values({
      projectSceneId: data.projectSceneId,
      characterId: data.characterId,
      placeholders: data.placeholders,
    })
    .onConflictDoUpdate({
      target: [
        characterSceneOverrides.projectSceneId,
        characterSceneOverrides.characterId,
      ],
      set: { placeholders: data.placeholders },
    })
    .run()
  return { success: true }
}

/** Set the scene's values for global axes (replaces the whole map). */
export async function updateSceneParts(data: {
  sceneId: number
  axisValues: Record<string, number>
}) {
  db.update(projectScenes)
    .set({
      axisValues: JSON.stringify(data.axisValues),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(projectScenes.id, data.sceneId))
    .run()
  return { success: true }
}

/**
 * Scene LoRAs and the project LoRAs turned off in this scene (`loraOff` =
 * names). Omitted fields stay unchanged.
 */
export async function updateSceneLoras(data: {
  sceneId: number
  loras?: Array<LoraEntry>
  loraOff?: Array<string>
}) {
  db.update(projectScenes)
    .set({
      ...(data.loras !== undefined && {
        loras: JSON.stringify(sanitizeLoras(data.loras)),
      }),
      ...(data.loraOff !== undefined && {
        loraOff: JSON.stringify(parseLoraOff(JSON.stringify(data.loraOff))),
      }),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(projectScenes.id, data.sceneId))
    .run()
  return { success: true }
}

/** Scene style: a choice of its own, or null = follow the project. */
export async function updateSceneStyle(data: {
  sceneId: number
  style: StyleChoice | null
}) {
  db.update(projectScenes)
    .set({
      style: encodeSceneStyle(data.style),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(projectScenes.id, data.sceneId))
    .run()
  return { success: true }
}

/** Selection mode "그림체…": same scene style for every given scene (one transaction). */
export async function bulkSetSceneStyle(data: {
  sceneIds: Array<number>
  style: StyleChoice | null
}) {
  if (data.sceneIds.length === 0) return { success: true, updated: 0 }
  const style = encodeSceneStyle(data.style)
  const now = new Date().toISOString()
  db.transaction((tx) => {
    tx.update(projectScenes)
      .set({ style, updatedAt: now })
      .where(inArray(projectScenes.id, data.sceneIds))
      .run()
  })
  return { success: true, updated: data.sceneIds.length }
}

/** Merge: given keys are set on every scene, other keys stay untouched. */
export async function bulkSetSceneAxisValues(data: {
  sceneIds: Array<number>
  axisValues: Record<string, number>
}) {
  if (data.sceneIds.length === 0) return { success: true, updated: 0 }
  const now = new Date().toISOString()
  db.transaction((tx) => {
    const rows = tx
      .select({ id: projectScenes.id, axisValues: projectScenes.axisValues })
      .from(projectScenes)
      .where(inArray(projectScenes.id, data.sceneIds))
      .all()
    for (const row of rows) {
      const merged = {
        ...parseAxisValues(row.axisValues),
        ...data.axisValues,
      }
      tx.update(projectScenes)
        .set({ axisValues: JSON.stringify(merged), updatedAt: now })
        .where(eq(projectScenes.id, row.id))
        .run()
    }
  })
  return { success: true, updated: data.sceneIds.length }
}

/**
 * Upsert the per-scene parts of a character override. `axisValues` replaces
 * the map; `outfitItemIds`: array = replace outfit for this scene, null =
 * reset to the slot default; `hair`: entry (a hair item) / 'none' = this
 * scene's hair, null = follow. Omitted fields are untouched.
 */
export async function updateCharacterOverrideParts(data: {
  sceneId: number
  characterId: number
  axisValues?: Record<string, number>
  outfitItemIds?: Array<OutfitEntry> | null
  hair?: SceneHair
}) {
  const patch: {
    axisValues?: string
    outfitItemIds?: string | null
    hair?: string | null
  } = {}
  if (data.axisValues !== undefined) {
    patch.axisValues = JSON.stringify(data.axisValues)
  }
  if (data.outfitItemIds !== undefined) {
    patch.outfitItemIds =
      data.outfitItemIds === null
        ? null
        : stringifyOutfitEntries(normalizeOutfitForStorage(data.outfitItemIds))
  }
  if (data.hair !== undefined) {
    // A hair item deleted meanwhile (or not a hair item) = follow; the editor
    // re-sends its hair on every save, so this must not block the save.
    // (Agent tools validate the hair before calling this.)
    const entry =
      data.hair === null || data.hair === 'none'
        ? data.hair
        : sceneHairEntryOrNull(data.hair)
    patch.hair = entry === null ? null : JSON.stringify(entry)
  }
  db.insert(characterSceneOverrides)
    .values({
      projectSceneId: data.sceneId,
      characterId: data.characterId,
      ...patch,
    })
    .onConflictDoUpdate({
      target: [
        characterSceneOverrides.projectSceneId,
        characterSceneOverrides.characterId,
      ],
      set: patch,
    })
    .run()
  return { success: true }
}

/** Set (or clear with null = inherit) the position override of one character in one or more scenes */
export async function setCharacterPositionOverride(data: {
  projectSceneIds: Array<number>
  characterId: number
  position: ScenePositionSpec | null
}) {
  const position = encodePosition(data.position)
  db.transaction((tx) => {
    for (const projectSceneId of data.projectSceneIds) {
      tx.insert(characterSceneOverrides)
        .values({ projectSceneId, characterId: data.characterId, position })
        .onConflictDoUpdate({
          target: [
            characterSceneOverrides.projectSceneId,
            characterSceneOverrides.characterId,
          ],
          set: { position },
        })
        .run()
    }
  })
  return { success: true }
}

export async function addProjectScene(data: {
  projectId: number
  name: string
  /** Target pack; default = the project's first pack (created if none) */
  packId?: number
  /** Copy placeholders and character overrides from this scene */
  copyFromSceneId?: number
}) {
  return db.transaction((tx) => {
    let pack = data.packId
      ? tx
          .select()
          .from(projectScenePacks)
          .where(eq(projectScenePacks.id, data.packId))
          .get()
      : tx
          .select()
          .from(projectScenePacks)
          .where(eq(projectScenePacks.projectId, data.projectId))
          .orderBy(asc(projectScenePacks.sortOrder), asc(projectScenePacks.id))
          .get()
    if (pack && pack.projectId !== data.projectId) {
      throw new Error('Pack not found')
    }
    if (data.packId && !pack) throw new Error('Pack not found')

    if (!pack) {
      pack = tx
        .insert(projectScenePacks)
        .values({
          projectId: data.projectId,
          name: 'Scenes',
        })
        .returning()
        .get()
    }

    const duplicate = tx
      .select({ id: projectScenes.id })
      .from(projectScenes)
      .where(
        and(
          eq(projectScenes.projectScenePackId, pack.id),
          eq(projectScenes.name, data.name),
        ),
      )
      .get()
    if (duplicate) throw new Error('DUPLICATE_SCENE_NAME')

    const source = data.copyFromSceneId
      ? tx
          .select()
          .from(projectScenes)
          .where(eq(projectScenes.id, data.copyFromSceneId))
          .get()
      : undefined

    if (source) {
      const sourcePack = tx
        .select()
        .from(projectScenePacks)
        .where(eq(projectScenePacks.id, source.projectScenePackId))
        .get()
      if (sourcePack?.projectId !== data.projectId) {
        throw new Error('Scene not found')
      }
    }

    // New scenes go to the end of the pack
    const maxSort = tx
      .select({
        max: sql<number>`coalesce(max(${projectScenes.sortOrder}), -1)`,
      })
      .from(projectScenes)
      .where(eq(projectScenes.projectScenePackId, pack.id))
      .get()

    const scene = tx
      .insert(projectScenes)
      .values({
        projectScenePackId: pack.id,
        name: data.name,
        placeholders: source?.placeholders ?? '{}',
        axisValues: source?.axisValues ?? '{}',
        loras: source?.loras ?? '[]',
        loraOff: source?.loraOff ?? '[]',
        style: source?.style ?? null,
        sortOrder: (maxSort?.max ?? -1) + 1,
      })
      .returning()
      .get()

    if (source) {
      const overrides = tx
        .select()
        .from(characterSceneOverrides)
        .where(eq(characterSceneOverrides.projectSceneId, source.id))
        .all()
      for (const override of overrides) {
        tx.insert(characterSceneOverrides)
          .values({
            projectSceneId: scene.id,
            characterId: override.characterId,
            placeholders: override.placeholders,
            axisValues: override.axisValues,
            outfitItemIds: override.outfitItemIds,
            hair: override.hair,
            position: override.position,
            presence: override.presence,
            replacePrompt: override.replacePrompt,
            replaceNegative: override.replaceNegative,
          })
          .run()
      }
    }

    return scene
  })
}

/** Generic scene update (name / placeholders JSON / thumbnail; null = automatic). */
export async function updateProjectScene(data: {
  id: number
  name?: string
  placeholders?: string
  thumbnailImageId?: number | null
}) {
  const { id, ...updates } = data
  db.update(projectScenes)
    .set({ ...updates, updatedAt: new Date().toISOString() })
    .where(eq(projectScenes.id, id))
    .run()
  return { success: true }
}

export async function renameProjectScene(data: { id: number; name: string }) {
  db.update(projectScenes)
    .set({ name: data.name, updatedAt: new Date().toISOString() })
    .where(eq(projectScenes.id, data.id))
    .run()
  return { success: true }
}

export async function bulkDeleteProjectScenes(data: {
  ids: Array<number>
  deleteFiles?: boolean
}) {
  const { ids: sceneIds, deleteFiles = false } = data

  if (sceneIds.length === 0) return { success: true, deletedCount: 0 }

  let deletedCount = 0
  for (const sceneId of sceneIds) {
    const scene = db
      .select({ projectScenePackId: projectScenes.projectScenePackId })
      .from(projectScenes)
      .where(eq(projectScenes.id, sceneId))
      .get()

    if (!scene) continue

    // Collect file paths before cascade delete
    const files = db
      .select({
        filePath: generatedImages.filePath,
        thumbnailPath: generatedImages.thumbnailPath,
      })
      .from(generatedImages)
      .where(eq(generatedImages.projectSceneId, sceneId))
      .all()

    db.delete(projectScenes).where(eq(projectScenes.id, sceneId)).run()
    if (deleteFiles) deleteImageFiles(files)
    deletedCount++
  }

  return { success: true, deletedCount }
}

export async function bulkUpdatePlaceholders(data: {
  updates: Array<{ sceneId: number; placeholders: string }>
}) {
  const now = new Date().toISOString()
  db.transaction((tx) => {
    for (const update of data.updates) {
      tx.update(projectScenes)
        .set({ placeholders: update.placeholders, updatedAt: now })
        .where(eq(projectScenes.id, update.sceneId))
        .run()
    }
  })
  return { success: true }
}

/**
 * Set a character's presence in one scene (null = Default) and optionally its
 * Replace prompt/negative. Omitted fields are untouched.
 */
export async function setCharacterPresence(data: {
  sceneId: number
  characterId: number
  presence?: PresenceSetting
  replacePrompt?: string
  replaceNegative?: string
}) {
  const patch: {
    presence?: PresenceSetting
    replacePrompt?: string
    replaceNegative?: string
  } = {}
  if (data.presence !== undefined) {
    patch.presence = parsePresenceSetting(data.presence)
  }
  if (data.replacePrompt !== undefined) {
    patch.replacePrompt = data.replacePrompt
  }
  if (data.replaceNegative !== undefined) {
    patch.replaceNegative = data.replaceNegative
  }
  if (Object.keys(patch).length === 0) return { success: true }
  db.insert(characterSceneOverrides)
    .values({
      projectSceneId: data.sceneId,
      characterId: data.characterId,
      ...patch,
    })
    .onConflictDoUpdate({
      target: [
        characterSceneOverrides.projectSceneId,
        characterSceneOverrides.characterId,
      ],
      set: patch,
    })
    .run()
  return { success: true }
}

/**
 * Selection mode "LoRAs…": add (same LoRA = replaced) / remove scene LoRAs and
 * turn project LoRAs off/on for every given scene, in one transaction.
 */
export async function bulkSetSceneLoras(data: {
  sceneIds: Array<number>
  add?: Array<LoraEntry>
  remove?: Array<string>
  projectOff?: Array<{ name: string; off: boolean }>
}) {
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
}

/**
 * Bulk presence: set Default/On/Off for the listed characters on every scene
 * (one transaction). Stored Replace text is kept.
 */
export async function bulkSetCharacterPresence(data: {
  sceneIds: Array<number>
  changes: Array<{
    characterId: number
    presence: Exclude<PresenceSetting, 'replace'>
  }>
}) {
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
}
