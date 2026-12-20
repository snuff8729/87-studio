import { createServerFn } from '@tanstack/react-start'
import * as packWrites from '../services/writes/project-scene-packs'

export const createProjectScenePack = createServerFn({ method: 'POST' })
  .inputValidator((data: { projectId: number; name: string }) => data)
  .handler(async ({ data }) => packWrites.createProjectScenePack(data))

export const renameProjectScenePack = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { projectId: number; id: number; name: string }) => data,
  )
  .handler(async ({ data }) => packWrites.renameProjectScenePack(data))

/** Moves a pack one step up/down; rewrites a dense 0..n-1 order. */
export const reorderProjectScenePack = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { projectId: number; id: number; direction: 'up' | 'down' }) => data,
  )
  .handler(async ({ data }) => packWrites.reorderProjectScenePack(data))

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
