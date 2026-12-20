/**
 * Project scene pack writes shared by the server fns (functions/project-scene-packs.ts) and the agent tools.
 */
import { and, asc, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import { projectScenePacks, projectScenes } from '../../db/schema'
import { swapNeighbor, uniqueSuffixedName } from '@/lib/project-packs'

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
