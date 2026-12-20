/**
 * Project scene pack writes shared by the server fns (functions/project-scene-packs.ts) and the agent tools.
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../../db'
import {
  generatedImages,
  projectScenePacks,
  projectScenes,
} from '../../db/schema'
import { deleteImageFiles } from '../image'
import { createLogger } from '../logger'
import {
  isNameTaken,
  swapNeighbor,
  uniqueSuffixedName,
} from '@/lib/project-packs'

const log = createLogger('fn.projects')

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

export function packsOf(tx: Tx, projectId: number) {
  return tx
    .select()
    .from(projectScenePacks)
    .where(eq(projectScenePacks.projectId, projectId))
    .orderBy(asc(projectScenePacks.sortOrder), asc(projectScenePacks.id))
    .all()
}

export function scenesOf(tx: Tx, packId: number) {
  return tx
    .select()
    .from(projectScenes)
    .where(eq(projectScenes.projectScenePackId, packId))
    .orderBy(asc(projectScenes.sortOrder), asc(projectScenes.id))
    .all()
}

export function ownedPack(tx: Tx, projectId: number, packId: number) {
  const pack = tx
    .select()
    .from(projectScenePacks)
    .where(eq(projectScenePacks.id, packId))
    .get()
  if (!pack || pack.projectId !== projectId) throw new Error('Pack not found')
  return pack
}

/**
 * Moves scenes to the end of `targetPackId` (in the given order). Names that
 * collide in the target get " (2)", " (3)", ... Returns moved/renamed counts.
 */
export async function moveProjectScenes(data: {
  projectId: number
  sceneIds: Array<number>
  targetPackId: number
}) {
  return db.transaction((tx) => {
    const target = ownedPack(tx, data.projectId, data.targetPackId)
    const projectPackIds = new Set(packsOf(tx, data.projectId).map((p) => p.id))
    const rows =
      data.sceneIds.length > 0
        ? tx
            .select()
            .from(projectScenes)
            .where(inArray(projectScenes.id, data.sceneIds))
            .all()
        : []
    const byId = new Map(rows.map((r) => [r.id, r]))
    const ordered = data.sceneIds
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => r != null)
    if (ordered.length !== new Set(data.sceneIds).size) {
      throw new Error('Scene not found')
    }
    for (const scene of ordered) {
      if (!projectPackIds.has(scene.projectScenePackId)) {
        throw new Error('Scene not found')
      }
    }

    const targetScenes = scenesOf(tx, target.id)
    const taken = targetScenes.map((s) => s.name)
    let nextSort =
      targetScenes.reduce((m, s) => Math.max(m, s.sortOrder ?? 0), -1) + 1
    const now = new Date().toISOString()
    let moved = 0
    let renamed = 0
    const movedIds: Array<number> = []
    for (const scene of ordered) {
      if (scene.projectScenePackId === target.id) continue
      const name = uniqueSuffixedName(scene.name, taken)
      if (name !== scene.name) renamed++
      taken.push(name)
      tx.update(projectScenes)
        .set({
          projectScenePackId: target.id,
          name,
          sortOrder: nextSort++,
          updatedAt: now,
        })
        .where(eq(projectScenes.id, scene.id))
        .run()
      moved++
      movedIds.push(scene.id)
    }
    return { moved, renamed, movedIds }
  })
}

/** Moves a scene one step up/down inside its pack (dense re-numbering). */
export async function moveProjectScene(data: {
  projectId: number
  id: number
  direction: 'up' | 'down'
}) {
  db.transaction((tx) => {
    const scene = tx
      .select()
      .from(projectScenes)
      .where(eq(projectScenes.id, data.id))
      .get()
    if (!scene) throw new Error('Scene not found')
    ownedPack(tx, data.projectId, scene.projectScenePackId)
    const ids = scenesOf(tx, scene.projectScenePackId).map((s) => s.id)
    const next = swapNeighbor(ids, data.id, data.direction)
    if (!next) return
    next.forEach((id, index) => {
      tx.update(projectScenes)
        .set({ sortOrder: index })
        .where(and(eq(projectScenes.id, id)))
        .run()
    })
  })
  return { success: true }
}

export async function createProjectScenePack(data: {
  projectId: number
  name: string
}) {
  const name = data.name.trim()
  if (!name) throw new Error('Name required')
  return db.transaction((tx) => {
    const packs = packsOf(tx, data.projectId)
    if (
      isNameTaken(
        name,
        packs.map((p) => p.name),
      )
    ) {
      throw new Error('DUPLICATE_PACK_NAME')
    }
    const maxSort = tx
      .select({
        max: sql<number>`coalesce(max(${projectScenePacks.sortOrder}), -1)`,
      })
      .from(projectScenePacks)
      .where(eq(projectScenePacks.projectId, data.projectId))
      .get()
    return tx
      .insert(projectScenePacks)
      .values({
        projectId: data.projectId,
        name,
        sortOrder: (maxSort?.max ?? -1) + 1,
      })
      .returning()
      .get()
  })
}

export async function renameProjectScenePack(data: {
  projectId: number
  id: number
  name: string
}) {
  const name = data.name.trim()
  if (!name) throw new Error('Name required')
  db.transaction((tx) => {
    ownedPack(tx, data.projectId, data.id)
    const others = packsOf(tx, data.projectId)
      .filter((p) => p.id !== data.id)
      .map((p) => p.name)
    if (isNameTaken(name, others)) throw new Error('DUPLICATE_PACK_NAME')
    tx.update(projectScenePacks)
      .set({ name })
      .where(eq(projectScenePacks.id, data.id))
      .run()
  })
  return { success: true }
}

/** Moves a pack one step up/down; rewrites a dense 0..n-1 order. */
export async function reorderProjectScenePack(data: {
  projectId: number
  id: number
  direction: 'up' | 'down'
}) {
  db.transaction((tx) => {
    ownedPack(tx, data.projectId, data.id)
    const ids = packsOf(tx, data.projectId).map((p) => p.id)
    const next = swapNeighbor(ids, data.id, data.direction)
    if (!next) return
    next.forEach((id, index) => {
      tx.update(projectScenePacks)
        .set({ sortOrder: index })
        .where(eq(projectScenePacks.id, id))
        .run()
    })
  })
  return { success: true }
}

/**
 * Removes a project scene pack (its scenes and their image records cascade).
 * Image files stay unless `deleteFiles`.
 */
export async function removeProjectScenePack(data: {
  id: number
  projectId?: number
  deleteFiles?: boolean
}) {
  const { id, projectId, deleteFiles = false } = data
  if (projectId != null) {
    const owner = db
      .select({ projectId: projectScenePacks.projectId })
      .from(projectScenePacks)
      .where(eq(projectScenePacks.id, id))
      .get()
    if (owner?.projectId !== projectId) throw new Error('Pack not found')
  }
  // Collect image files for scenes in this pack before cascade delete
  const sceneIds = db
    .select({ id: projectScenes.id })
    .from(projectScenes)
    .where(eq(projectScenes.projectScenePackId, id))
    .all()
    .map((s) => s.id)
  let files: Array<{ filePath: string; thumbnailPath: string | null }> = []
  if (sceneIds.length > 0) {
    files = db
      .select({
        filePath: generatedImages.filePath,
        thumbnailPath: generatedImages.thumbnailPath,
      })
      .from(generatedImages)
      .where(inArray(generatedImages.projectSceneId, sceneIds))
      .all()
  }
  log.info('removeScenePack', 'Project scene pack removed', {
    projectScenePackId: id,
    imageFiles: files.length,
  })
  db.delete(projectScenePacks).where(eq(projectScenePacks.id, id)).run()
  if (deleteFiles) deleteImageFiles(files)
  return { success: true }
}
