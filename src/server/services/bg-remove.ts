/**
 * Background removal service powered by ISNet Anime ONNX (`isnetis.onnx`)
 * running in an isolated child process (`src/server/workers/bg-remove-worker.mjs`).
 *
 * Original files (`data/images/...`) are never modified. Cutouts are stored in
 * `data/cutouts/...` + `data/cutout-thumbnails/...` and referenced from
 * `generated_images.cutout_path`.
 */
import { fork } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { generatedImages } from '../db/schema'
import { dataPath } from '../data-dir'
import { dataFile } from './data-registry'
import { deleteCutoutFiles, saveCutoutImage } from './image'
import { evictProcessedCache } from './postprocess'
import { createLogger } from './logger'
import type { ChildProcess } from 'node:child_process'

const log = createLogger('bg-remove')

const IDLE_TIMEOUT_MS = 5 * 60 * 1000 // release ONNX memory after 5 min idle

type WorkerMsg =
  | { type: 'ready'; provider: string }
  | { type: 'result'; id: number; data: Uint8Array }
  | { type: 'error'; id?: number; code?: string; message: string }

interface PendingReq {
  resolve: (data: Uint8Array) => void
  reject: (err: Error) => void
}

interface BgWorkerState {
  worker: ChildProcess | null
  starting: Promise<ChildProcess> | null
  pending: Map<number, PendingReq>
  nextId: number
  idleTimer: ReturnType<typeof setTimeout> | null
}

const G = globalThis as unknown as { __bgRemoveWorker?: BgWorkerState }
const S: BgWorkerState = (G.__bgRemoveWorker ??= {
  worker: null,
  starting: null,
  pending: new Map(),
  nextId: 1,
  idleTimer: null,
})

/** Path to installed `isnetis.onnx` (primary `./data/isnetis.onnx`, fallback `./data/models/isnetis.onnx`). */
export function resolveBgRemoveModelPath(): string | null {
  const primary = dataFile('isnetis.onnx')
  if (existsSync(primary)) return primary
  const fallback = dataPath('./data/models/isnetis.onnx')
  if (existsSync(fallback)) return fallback
  return null
}

export function isBgRemoveModelInstalled(): boolean {
  return resolveBgRemoveModelPath() !== null
}

function resetIdleTimer() {
  if (S.idleTimer) clearTimeout(S.idleTimer)
  S.idleTimer = setTimeout(() => {
    if (S.pending.size === 0) {
      log.info('idle', 'Stopping idle background removal worker')
      closeBgRemoveWorker()
    }
  }, IDLE_TIMEOUT_MS)
  S.idleTimer.unref?.()
}

/** Terminate the background removal worker to free ONNX memory or allow model file replacement. */
export function closeBgRemoveWorker(): void {
  if (S.idleTimer) {
    clearTimeout(S.idleTimer)
    S.idleTimer = null
  }
  const w = S.worker
  S.worker = null
  S.starting = null
  const err = new Error('Background removal worker closed')
  for (const p of S.pending.values()) p.reject(err)
  S.pending.clear()
  if (w && w.exitCode === null) w.kill()
}

async function ensureWorker(): Promise<ChildProcess> {
  if (S.worker && S.worker.exitCode === null) {
    resetIdleTimer()
    return S.worker
  }
  if (S.starting) return S.starting

  const modelPath = resolveBgRemoveModelPath()
  if (!modelPath) {
    const err = new Error('BG_REMOVE_MODEL_NOT_INSTALLED')
    throw err
  }
  const script = resolve(
    process.cwd(),
    'src/server/workers/bg-remove-worker.mjs',
  )
  if (!existsSync(script)) {
    throw new Error('Background removal worker script not found')
  }

  S.starting = new Promise<ChildProcess>((resolveReady, rejectReady) => {
    const w = fork(script, [], {
      serialization: 'advanced',
      execArgv: [],
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    })

    let ready = false
    const failPending = (err: Error) => {
      for (const p of S.pending.values()) p.reject(err)
      S.pending.clear()
    }

    w.on('message', (m: WorkerMsg) => {
      if (m.type === 'ready') {
        ready = true
        S.worker = w
        S.starting = null
        log.info('worker.ready', 'Background removal worker ready', {
          provider: m.provider,
        })
        resetIdleTimer()
        resolveReady(w)
      } else if (m.type === 'result') {
        const req = S.pending.get(m.id)
        S.pending.delete(m.id)
        resetIdleTimer()
        req?.resolve(m.data)
      } else if (m.type === 'error') {
        const err = new Error(m.code || m.message)
        if (m.id != null) {
          const req = S.pending.get(m.id)
          S.pending.delete(m.id)
          resetIdleTimer()
          req?.reject(err)
        } else if (!ready) {
          S.starting = null
          w.kill()
          rejectReady(err)
        }
      }
    })

    w.on('exit', (code, signal) => {
      const err = new Error(
        `Background removal worker exited (${signal ?? code})`,
      )
      if (!ready) {
        S.starting = null
        rejectReady(err)
      }
      if (S.worker === w) {
        S.worker = null
      }
      failPending(err)
    })

    w.send({ type: 'init', modelPath })
  })

  return S.starting
}

/** Run ONNX background removal on an image file and return RGBA PNG bytes. */
export async function removeBackgroundBuffer(
  absoluteImagePath: string,
): Promise<Uint8Array> {
  const w = await ensureWorker()
  return new Promise<Uint8Array>((resolveReq, rejectReq) => {
    if (S.worker !== w || w.exitCode !== null) {
      rejectReq(new Error('Background removal worker unavailable'))
      return
    }
    const id = S.nextId++
    S.pending.set(id, { resolve: resolveReq, reject: rejectReq })
    w.send({ type: 'remove', id, imagePath: absoluteImagePath })
  })
}

export interface CutoutUpdateResult {
  id: number
  hasAlpha: number
  cutoutPath: string | null
  cutoutThumbnailPath: string | null
}

/** Run background removal for a DB image and save its non-destructive cutout files. */
export async function removeBackgroundForImage(
  imageId: number,
): Promise<CutoutUpdateResult> {
  const row = db
    .select({
      id: generatedImages.id,
      filePath: generatedImages.filePath,
      hasAlpha: generatedImages.hasAlpha,
    })
    .from(generatedImages)
    .where(eq(generatedImages.id, imageId))
    .get()

  if (!row) throw new Error('Image not found')
  const absSrc = dataPath(row.filePath)
  if (!existsSync(absSrc)) throw new Error('Image file not found')

  const t0 = Date.now()
  const pngBytes = await removeBackgroundBuffer(absSrc)
  const { cutoutPath, cutoutThumbnailPath } = await saveCutoutImage(
    row.filePath,
    pngBytes,
  )

  db.update(generatedImages)
    .set({ cutoutPath, cutoutThumbnailPath })
    .where(eq(generatedImages.id, imageId))
    .run()

  evictProcessedCache(imageId)
  log.info('remove', 'Background removed for image', {
    imageId,
    durationMs: Date.now() - t0,
  })

  return {
    id: imageId,
    hasAlpha: row.hasAlpha,
    cutoutPath,
    cutoutThumbnailPath,
  }
}

/** Delete the derived cutout for an image, restoring the original view. */
export function restoreBackgroundForImage(
  imageId: number,
): CutoutUpdateResult {
  const row = db
    .select({
      id: generatedImages.id,
      hasAlpha: generatedImages.hasAlpha,
      cutoutPath: generatedImages.cutoutPath,
      cutoutThumbnailPath: generatedImages.cutoutThumbnailPath,
    })
    .from(generatedImages)
    .where(eq(generatedImages.id, imageId))
    .get()

  if (!row) throw new Error('Image not found')

  deleteCutoutFiles([row])
  db.update(generatedImages)
    .set({ cutoutPath: null, cutoutThumbnailPath: null })
    .where(eq(generatedImages.id, imageId))
    .run()

  evictProcessedCache(imageId)
  return {
    id: imageId,
    hasAlpha: row.hasAlpha,
    cutoutPath: null,
    cutoutThumbnailPath: null,
  }
}

/** Remove backgrounds sequentially for a batch of images. */
export async function bulkRemoveBackground(
  imageIds: Array<number>,
  options?: { force?: boolean },
): Promise<{
  processed: number
  skipped: number
  failed: number
  updated: Array<CutoutUpdateResult>
}> {
  if (imageIds.length === 0) {
    return { processed: 0, skipped: 0, failed: 0, updated: [] }
  }
  if (!isBgRemoveModelInstalled()) {
    throw new Error('BG_REMOVE_MODEL_NOT_INSTALLED')
  }

  const rows = db
    .select({
      id: generatedImages.id,
      hasAlpha: generatedImages.hasAlpha,
      cutoutPath: generatedImages.cutoutPath,
    })
    .from(generatedImages)
    .where(inArray(generatedImages.id, imageIds))
    .all()

  const byId = new Map(rows.map((r) => [r.id, r]))
  let processed = 0
  let skipped = 0
  let failed = 0
  const updated: Array<CutoutUpdateResult> = []

  for (const id of imageIds) {
    const row = byId.get(id)
    if (!row) {
      skipped++
      continue
    }
    if (!options?.force && (row.cutoutPath || row.hasAlpha === 1)) {
      skipped++
      continue
    }
    try {
      const res = await removeBackgroundForImage(id)
      updated.push(res)
      processed++
    } catch (error) {
      failed++
      log.warn('bulkRemove.itemFailed', 'Background removal failed for image', {
        imageId: id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return { processed, skipped, failed, updated }
}

/** Restore backgrounds (delete cutouts) for a batch of images. */
export function bulkRestoreBackground(imageIds: Array<number>): {
  restored: number
  updated: Array<CutoutUpdateResult>
} {
  if (imageIds.length === 0) return { restored: 0, updated: [] }
  const rows = db
    .select({
      id: generatedImages.id,
      hasAlpha: generatedImages.hasAlpha,
      cutoutPath: generatedImages.cutoutPath,
      cutoutThumbnailPath: generatedImages.cutoutThumbnailPath,
    })
    .from(generatedImages)
    .where(inArray(generatedImages.id, imageIds))
    .all()

  const withCutout = rows.filter((r) => r.cutoutPath || r.cutoutThumbnailPath)
  if (withCutout.length > 0) {
    deleteCutoutFiles(withCutout)
    db.update(generatedImages)
      .set({ cutoutPath: null, cutoutThumbnailPath: null })
      .where(
        inArray(
          generatedImages.id,
          withCutout.map((r) => r.id),
        ),
      )
      .run()
    for (const r of withCutout) evictProcessedCache(r.id)
  }

  return {
    restored: withCutout.length,
    updated: withCutout.map((r) => ({
      id: r.id,
      hasAlpha: r.hasAlpha,
      cutoutPath: null,
      cutoutThumbnailPath: null,
    })),
  }
}
