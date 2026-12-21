import { createHash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import sharp from 'sharp'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { dataPath } from '../data-dir'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from '../data-fs'
import { db } from '../db'
import { referenceImages } from '../db/schema'
import { createLogger } from './logger'
import { NAI_MOCK, mockEncodeVibe } from './nai-mock'
import { uploadComfyReferenceImage } from './comfy-client'
import type {
  ComfyRefsSnapshot,
  SnapRefBackend,
  Studio87ReferencePayload,
} from '@/lib/comfy-types'
import type { StoredSnapRefMeta } from '@/lib/comfy-refs'
import {
  buildSnapRefImageMeta,
  evaluateItemLimits,
  normalizeSnapRefMode,
  sanitizeComfyReference,
} from '@/lib/comfy-refs'

const log = createLogger('reference')
const REFERENCES_DIR = './data/references'

/** Normalize path separators to forward slashes */
function normalizePath(p: string): string {
  return p.replaceAll('\\', '/')
}

// ─── Upload & Save ──────────────────────────────────────────────────────────

export function uploadReferenceImage(
  projectId: number | null,
  type: 'vibe' | 'precise' | 'snapref',
  imageBuffer: Buffer,
) {
  const uuid = randomUUID()
  const subdir = projectId != null ? String(projectId) : 'quick'
  const filePath = join(REFERENCES_DIR, subdir, `${uuid}.png`)
  const thumbnailPath = join(REFERENCES_DIR, subdir, `${uuid}_thumb.png`)

  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, imageBuffer)

  log.info('upload', 'Reference image saved', {
    projectId,
    type,
    filePath,
    sizeBytes: imageBuffer.byteLength,
  })

  // Get next sort order
  const projectCondition =
    projectId != null
      ? eq(referenceImages.projectId, projectId)
      : isNull(referenceImages.projectId)
  const maxOrder = db
    .select({ sortOrder: referenceImages.sortOrder })
    .from(referenceImages)
    .where(and(projectCondition, eq(referenceImages.type, type)))
    .orderBy(referenceImages.sortOrder)
    .all()
  const nextOrder =
    maxOrder.length > 0 ? Math.max(...maxOrder.map((r) => r.sortOrder)) + 1 : 0

  const row = db
    .insert(referenceImages)
    .values({
      projectId,
      type,
      filePath: normalizePath(filePath),
      thumbnailPath: normalizePath(thumbnailPath),
      ...(type === 'snapref' ? { strength: 1.0 } : {}),
      sortOrder: nextOrder,
    })
    .returning()
    .get()

  return row
}

export async function generateReferenceThumbnail(
  sourcePath: string,
  thumbnailPath: string,
): Promise<void> {
  try {
    await sharp(dataPath(sourcePath))
      .resize({
        width: 256,
        height: 256,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .png()
      .toFile(dataPath(thumbnailPath))
    log.info('thumbnail', 'Reference thumbnail generated', { thumbnailPath })
  } catch (error) {
    log.error(
      'thumbnail.failed',
      'Reference thumbnail generation failed',
      { sourcePath, thumbnailPath },
      error,
    )
    throw error
  }
}

// ─── Precise Reference: Resize + Letterbox ──────────────────────────────────

const PRECISE_DIMENSIONS = [
  { w: 1472, h: 1472, aspect: 1 },
  { w: 1536, h: 1024, aspect: 1536 / 1024 },
  { w: 1024, h: 1536, aspect: 1024 / 1536 },
]

export async function processDirectorImage(filePath: string): Promise<string> {
  const processedPath = filePath.replace(/\.[^.]+$/, '_processed.png')

  const metadata = await sharp(dataPath(filePath)).metadata()
  const srcW = metadata.width || 1024
  const srcH = metadata.height || 1024
  const srcAspect = srcW / srcH

  // Find best matching dimension
  let best = PRECISE_DIMENSIONS[0]
  let bestDiff = Math.abs(srcAspect - best.aspect)
  for (const dim of PRECISE_DIMENSIONS) {
    const diff = Math.abs(srcAspect - dim.aspect)
    if (diff < bestDiff) {
      best = dim
      bestDiff = diff
    }
  }

  await sharp(dataPath(filePath))
    .resize(best.w, best.h, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0 },
    })
    .png()
    .toFile(dataPath(processedPath))

  log.info('process', 'Director image processed', {
    filePath,
    processedPath,
    targetW: best.w,
    targetH: best.h,
  })

  return normalizePath(processedPath)
}

// ─── Vibe Encoding ──────────────────────────────────────────────────────────

const ENCODE_VIBE_URL = 'https://image.novelai.net/ai/encode-vibe'

export async function encodeVibeImage(
  apiKey: string,
  filePath: string,
  model: string,
  informationExtracted: number,
): Promise<string> {
  const encodedPath = filePath.replace(/\.[^.]+$/, '_vibe.bin')

  if (NAI_MOCK) {
    const mockData = await mockEncodeVibe()
    mkdirSync(dirname(encodedPath), { recursive: true })
    writeFileSync(encodedPath, mockData)
    return normalizePath(encodedPath)
  }

  const imageBuffer = readFileSync(filePath)
  const imageBase64 = imageBuffer.toString('base64')

  const response = await fetch(ENCODE_VIBE_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      image: imageBase64,
      model,
      information_extracted: informationExtracted,
    }),
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    log.error('encode.failed', 'Vibe encoding failed', {
      status: response.status,
      responseText: text.slice(0, 500),
    })
    throw new Error(`Vibe encoding failed: ${response.status} ${text}`)
  }

  const encodedData = new Uint8Array(await response.arrayBuffer())
  mkdirSync(dirname(encodedPath), { recursive: true })
  writeFileSync(encodedPath, encodedData)

  log.info('encode', 'Vibe encoded', {
    filePath,
    encodedPath,
    model,
    sizeBytes: encodedData.byteLength,
  })

  return normalizePath(encodedPath)
}

export function isVibeEncodingValid(
  ref: typeof referenceImages.$inferSelect,
  currentModel: string,
): boolean {
  return !!(
    ref.encodedVibePath &&
    ref.encodedModel === currentModel &&
    existsSync(ref.encodedVibePath)
  )
}

// ─── Query ──────────────────────────────────────────────────────────────────

export function getEnabledReferences(
  projectId: number | null,
  type: 'vibe' | 'precise' | 'snapref',
) {
  const projectCondition =
    projectId != null
      ? eq(referenceImages.projectId, projectId)
      : isNull(referenceImages.projectId)
  return db
    .select()
    .from(referenceImages)
    .where(
      and(
        projectCondition,
        eq(referenceImages.type, type),
        eq(referenceImages.enabled, 1),
      ),
    )
    .orderBy(asc(referenceImages.sortOrder))
    .all()
}

export function getProjectReferences(projectId: number | null) {
  const projectCondition =
    projectId != null
      ? eq(referenceImages.projectId, projectId)
      : isNull(referenceImages.projectId)
  return db
    .select()
    .from(referenceImages)
    .where(projectCondition)
    .orderBy(asc(referenceImages.type), asc(referenceImages.sortOrder))
    .all()
}

// ─── Delete ─────────────────────────────────────────────────────────────────

function safeUnlink(filePath: string): void {
  try {
    if (existsSync(filePath)) unlinkSync(filePath)
  } catch (error) {
    log.error('delete.failed', 'Failed to delete file', { filePath }, error)
  }
}

export function deleteReferenceImage(id: number): void {
  const ref = db
    .select()
    .from(referenceImages)
    .where(eq(referenceImages.id, id))
    .get()
  if (!ref) return

  safeUnlink(ref.filePath)
  if (ref.thumbnailPath) safeUnlink(ref.thumbnailPath)
  if (ref.processedPath) safeUnlink(ref.processedPath)
  if (ref.encodedVibePath) safeUnlink(ref.encodedVibePath)

  db.delete(referenceImages).where(eq(referenceImages.id, id)).run()

  // Clean up empty project directory
  const dir = dirname(ref.filePath)
  try {
    if (existsSync(dir) && readdirSync(dir).length === 0) {
      rmSync(dir, { recursive: true })
    }
  } catch {
    /* ignore */
  }

  log.info('delete', 'Reference image deleted', { id, filePath: ref.filePath })
}

// ─── Prepare reference data for generation ──────────────────────────────────

export async function prepareVibeData(
  projectId: number | null,
  apiKey: string,
  model: string,
) {
  const refs = getEnabledReferences(projectId, 'vibe')
  if (refs.length === 0) return undefined

  const vibes: Array<{
    encoded: string
    strength: number
    infoExtracted: number
  }> = []

  for (const ref of refs) {
    let encodedPath = ref.encodedVibePath

    // Re-encode if needed (no cache or model mismatch)
    if (!isVibeEncodingValid(ref, model)) {
      log.info('encode.needed', 'Vibe encoding needed', {
        refId: ref.id,
        currentModel: model,
        cachedModel: ref.encodedModel,
      })
      encodedPath = await encodeVibeImage(
        apiKey,
        ref.filePath,
        model,
        ref.informationExtracted,
      )

      db.update(referenceImages)
        .set({
          encodedVibePath: encodedPath,
          encodedModel: model,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(referenceImages.id, ref.id))
        .run()
    }

    const encodedData = readFileSync(encodedPath!)
    const encodedBase64 = encodedData.toString('base64')

    vibes.push({
      encoded: encodedBase64,
      strength: ref.strength,
      infoExtracted: ref.informationExtracted,
    })
  }

  return { vibes }
}

export async function preparePreciseData(projectId: number | null) {
  const refs = getEnabledReferences(projectId, 'precise')
  if (refs.length === 0) return undefined

  const precise: Array<{
    imageBase64: string
    strength: number
    fidelity: number
    mode: string
  }> = []

  for (const ref of refs) {
    let processedPath = ref.processedPath

    // Process if needed
    if (!processedPath || !existsSync(processedPath)) {
      processedPath = await processDirectorImage(ref.filePath)
      db.update(referenceImages)
        .set({ processedPath, updatedAt: new Date().toISOString() })
        .where(eq(referenceImages.id, ref.id))
        .run()
    }

    const imageData = readFileSync(processedPath)
    const imageBase64 = imageData.toString('base64')

    precise.push({
      imageBase64,
      strength: ref.strength,
      fidelity: ref.fidelity,
      mode: ref.referenceMode,
    })
  }

  return { precise }
}

/**
 * Snapshot enabled ComfyUI SnapRef references at queue time so edits made
 * afterwards do not affect pending jobs.
 */
export function snapshotComfySnapRefs(
  projectId: number | null,
  rawConfig: unknown,
): ComfyRefsSnapshot | undefined {
  const cfg = sanitizeComfyReference(rawConfig)
  if (!cfg.enabled) return undefined
  const refs = getEnabledReferences(projectId, 'snapref')
  if (refs.length === 0) return undefined
  return {
    ...cfg,
    items: refs.map((r) => ({
      id: r.id,
      filePath: r.filePath,
      thumbnailPath: r.thumbnailPath ?? null,
      mode: normalizeSnapRefMode(r.referenceMode),
      strength: r.strength,
    })),
  }
}

/**
 * Upload active SnapRef reference images to ComfyUI (deduplicated by content
 * hash) and return the per-run node payload + stored metadata.
 */
export async function prepareComfySnapRefData(
  snap: ComfyRefsSnapshot,
  backend: SnapRefBackend,
  defaultAdapter?: string,
): Promise<{
  payload: Studio87ReferencePayload
  meta: StoredSnapRefMeta
} | null> {
  if (!snap.enabled || snap.items.length === 0) return null
  if (backend === 'moss' && snap.strength <= 0) return null

  const evaluated = evaluateItemLimits(
    snap.items.map((it) => ({ ...it, enabled: true })),
    backend,
    snap.twoCharacters,
  )
  const applied = evaluated.filter((e) => e.applied).map((e) => e.item)
  if (applied.length === 0) return null

  const uploadedItems: Studio87ReferencePayload['items'] = []
  for (const item of applied) {
    if (!existsSync(item.filePath)) {
      log.warn('snapref.missingFile', 'Reference image file missing on disk', {
        id: item.id,
        filePath: item.filePath,
      })
      continue
    }
    const bytes = readFileSync(item.filePath)
    const hash = createHash('sha256').update(bytes).digest('hex')
    const uploaded = await uploadComfyReferenceImage(hash, bytes)
    uploadedItems.push({
      filename: uploaded.filename,
      imageType: uploaded.imageType,
      mode: item.mode,
      strength: item.strength,
    })
  }
  if (uploadedItems.length === 0) return null

  const meta = buildSnapRefImageMeta(snap, backend, defaultAdapter)
  if (!meta) return null

  const payload: Studio87ReferencePayload = {
    enabled: true,
    backend,
    ...(snap.adapter ? { adapter: snap.adapter } : {}),
    fidelity: snap.fidelity,
    strength: snap.strength,
    twoCharacters: snap.twoCharacters,
    background: snap.background,
    items: uploadedItems,
  }
  return { payload, meta }
}
