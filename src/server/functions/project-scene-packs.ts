import { createServerFn } from '@tanstack/react-start'
import { eq, sql } from 'drizzle-orm'
import { db } from '../db'
import { projectScenePacks } from '../db/schema'
import * as packWrites from '../services/writes/project-scene-packs'
import { ownedPack, packsOf } from '../services/writes/project-scene-packs'
import { isNameTaken, swapNeighbor } from '@/lib/project-packs'

export const createProjectScenePack = createServerFn({ method: 'POST' })
  .inputValidator((data: { projectId: number; name: string }) => data)
  .handler(async ({ data }) => {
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
  })

export const renameProjectScenePack = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { projectId: number; id: number; name: string }) => data,
  )
  .handler(async ({ data }) => {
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
  })

/** Moves a pack one step up/down; rewrites a dense 0..n-1 order. */
export const reorderProjectScenePack = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { projectId: number; id: number; direction: 'up' | 'down' }) => data,
  )
  .handler(async ({ data }) => {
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
  })

/**
 * Moves scenes to the end of `targetPackId` (in the given order). Names that
 * collide in the target get " (2)", " (3)", ... Returns moved/renamed counts.
 */
export const moveProjectScenes = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      projectId: number
      sceneIds: Array<number>
      targetPackId: number
    }) => data,
  )
  .handler(async ({ data }) => packWrites.moveProjectScenes(data))

/** Moves a scene one step up/down inside its pack (dense re-numbering). */
export const moveProjectScene = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { projectId: number; id: number; direction: 'up' | 'down' }) => data,
  )
  .handler(async ({ data }) => packWrites.moveProjectScene(data))
