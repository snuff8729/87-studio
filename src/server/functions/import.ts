import { createServerFn } from '@tanstack/react-start'
import { db } from '../db'
import { scenePacks, scenes } from '../db/schema'
import { createLogger } from '../services/logger'

const log = createLogger('fn.import')

export interface ImportScenePackInput {
  name: string
  scenes: Array<{ name: string; placeholders: string; sortOrder: number }>
}

function insertPack(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  data: ImportScenePackInput,
) {
  const pack = tx
    .insert(scenePacks)
    .values({ name: data.name })
    .returning()
    .get()

  for (const scene of data.scenes) {
    tx.insert(scenes)
      .values({
        scenePackId: pack.id,
        name: scene.name,
        placeholders: scene.placeholders,
        sortOrder: scene.sortOrder,
      })
      .run()
  }

  return pack
}

export const importScenePack = createServerFn({ method: 'POST' })
  .inputValidator((data: ImportScenePackInput) => data)
  .handler(({ data }) => {
    let pack!: { id: number; name: string }
    db.transaction((tx) => {
      pack = insertPack(tx, data)
    })

    log.info('importScenePack', 'Scene pack imported', {
      scenePackId: pack.id,
      name: data.name,
      sceneCount: data.scenes.length,
    })

    return pack
  })

export const importScenePacks = createServerFn({ method: 'POST' })
  .inputValidator((data: { packs: Array<ImportScenePackInput> }) => data)
  .handler(({ data }) => {
    const created: Array<{ id: number; name: string }> = []
    db.transaction((tx) => {
      for (const packInput of data.packs) {
        created.push(insertPack(tx, packInput))
      }
    })

    const totalScenes = data.packs.reduce((sum, p) => sum + p.scenes.length, 0)
    log.info('importScenePacks', 'Scene packs imported', {
      packCount: created.length,
      totalScenes,
    })

    return created
  })
