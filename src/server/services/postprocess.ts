/**
 * Server-side asset postprocess service:
 * - Resolve project or quick-generate postprocess settings from DB
 * - Detect native alpha on saved PNGs
 * - Apply non-destructive character outline with in-memory LRU cache
 * - Render live previews (saved or unsaved config, real image or fallback silhouette)
 */
import { existsSync, statSync } from 'node:fs'
import { eq } from 'drizzle-orm'
import sharp from 'sharp'
import { db } from '../db'
import { generatedImages, projects, settings } from '../db/schema'
import { dataPath } from '../data-dir'
import { createLogger } from './logger'
import type {
  AssetPostprocessConfig,
  OutlineConfig,
  PostprocessConfigMap,
} from '@/lib/postprocess'
import {
  outlineConfigHash,
  postprocessFromProjectParams,
  sanitizeOutlineConfig,
  sanitizePostprocessConfig,
} from '@/lib/postprocess'
import { analyzeAlpha, applyCharacterOutline } from '@/lib/outline'

const log = createLogger('postprocess')

const QUICK_POSTPROCESS_KEY = 'quick_postprocess'
const LRU_MAX_ENTRIES = 64
const LRU_MAX_BYTES = 48 * 1024 * 1024 // 48 MB

interface CacheEntry {
  imageId: number
  buffer: Uint8Array
  etag: string
  applied: boolean
}

interface LruState {
  map: Map<string, CacheEntry>
  totalBytes: number
}

const G = globalThis as unknown as { __postprocessLru?: LruState }
const lru: LruState = (G.__postprocessLru ??= {
  map: new Map(),
  totalBytes: 0,
})

function lruGet(key: string): CacheEntry | undefined {
  const hit = lru.map.get(key)
  if (!hit) return undefined
  // refresh recency
  lru.map.delete(key)
  lru.map.set(key, hit)
  return hit
}

function lruSet(key: string, entry: CacheEntry) {
  const existing = lru.map.get(key)
  if (existing) {
    lru.totalBytes -= existing.buffer.byteLength
    lru.map.delete(key)
  }
  if (entry.buffer.byteLength > LRU_MAX_BYTES) return
  lru.map.set(key, entry)
  lru.totalBytes += entry.buffer.byteLength

  while (
    lru.map.size > LRU_MAX_ENTRIES ||
    lru.totalBytes > LRU_MAX_BYTES
  ) {
    const oldestKey = lru.map.keys().next().value
    if (oldestKey === undefined) break
    const oldest = lru.map.get(oldestKey)
    lru.map.delete(oldestKey)
    if (oldest) lru.totalBytes -= oldest.buffer.byteLength
  }
}

export function evictProcessedCache(imageId?: number): void {
  if (imageId == null) {
    lru.map.clear()
    lru.totalBytes = 0
    return
  }
  for (const [key, entry] of lru.map) {
    if (entry.imageId === imageId) {
      lru.totalBytes -= entry.buffer.byteLength
      lru.map.delete(key)
    }
  }
}

// ── Settings lookup ──────────────────────────────────────────────────────────

export function getQuickPostprocessConfig(): AssetPostprocessConfig {
  const row = db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, QUICK_POSTPROCESS_KEY))
    .get()
  if (!row?.value) return sanitizePostprocessConfig(null)
  try {
    return sanitizePostprocessConfig(JSON.parse(row.value))
  } catch {
    return sanitizePostprocessConfig(null)
  }
}

export function setQuickPostprocessConfig(
  raw: unknown,
): AssetPostprocessConfig {
  const clean = sanitizePostprocessConfig(raw)
  const value = JSON.stringify(clean)
  db.insert(settings)
    .values({ key: QUICK_POSTPROCESS_KEY, value })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value, updatedAt: new Date().toISOString() },
    })
    .run()
  return clean
}

export function getPostprocessConfig(
  projectId: number | null | undefined,
): AssetPostprocessConfig {
  if (projectId == null) return getQuickPostprocessConfig()
  const row = db
    .select({ parameters: projects.parameters })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get()
  return postprocessFromProjectParams(row?.parameters)
}

export function getAllPostprocessConfigs(): PostprocessConfigMap {
  const quick = getQuickPostprocessConfig()
  const projectRows = db
    .select({ id: projects.id, parameters: projects.parameters })
    .from(projects)
    .all()
  const projectMap: Record<number, AssetPostprocessConfig> = {}
  for (const p of projectRows) {
    const cfg = postprocessFromProjectParams(p.parameters)
    if (cfg.autoRemoveBackground || cfg.outline.enabled) {
      projectMap[p.id] = cfg
    }
  }
  return { quick, projects: projectMap }
}

// ── Alpha detection ──────────────────────────────────────────────────────────

/** Detect whether an image file has meaningful transparency (>= 0.1% transparent pixels). */
export async function detectImageHasAlpha(
  logicalOrAbsPath: string,
): Promise<boolean> {
  const abs = existsSync(logicalOrAbsPath)
    ? logicalOrAbsPath
    : dataPath(logicalOrAbsPath)
  if (!existsSync(abs)) return false
  try {
    const meta = await sharp(abs).metadata()
    if (!meta.hasAlpha || (meta.channels ?? 3) < 4) return false
    const { data, info } = await sharp(abs)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    return analyzeAlpha(
      new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      info.width,
      info.height,
    ).hasMeaningfulAlpha
  } catch (error) {
    log.warn('detectAlpha', 'Failed to inspect image alpha', {
      path: logicalOrAbsPath,
      error: error instanceof Error ? error.message : String(error),
    })
    return false
  }
}

// ── Outline rendering ────────────────────────────────────────────────────────

/** Apply character outline to an image file on disk and return PNG bytes. */
export async function renderOutlineToPng(
  absPath: string,
  outline: OutlineConfig,
  options?: { size?: 'full' | 'thumb'; maxPreviewSide?: number },
): Promise<{ buffer: Uint8Array; applied: boolean }> {
  const clean = sanitizeOutlineConfig(outline)
  const { data, info } = await sharp(absPath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const rgba = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  const res = applyCharacterOutline(rgba, info.width, info.height, clean)

  let pipeline = sharp(res.data, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })

  if (options?.size === 'thumb') {
    pipeline = pipeline.resize({
      width: 300,
      height: 300,
      fit: 'inside',
      withoutEnlargement: true,
    })
  } else if (options?.maxPreviewSide) {
    pipeline = pipeline.resize({
      width: options.maxPreviewSide,
      height: options.maxPreviewSide,
      fit: 'inside',
      withoutEnlargement: true,
    })
  }

  const out = await pipeline.png({ compressionLevel: 6 }).toBuffer()
  return {
    buffer: new Uint8Array(out.buffer, out.byteOffset, out.byteLength),
    applied: res.applied,
  }
}

/**
 * Render a stored DB image with its project/quick outline configuration (cached).
 * Returns null if the image row or file does not exist.
 */
export async function renderProcessedImageById(
  imageId: number,
  size: 'full' | 'thumb',
): Promise<{ buffer: Uint8Array; etag: string; applied: boolean } | null> {
  const row = db
    .select({
      id: generatedImages.id,
      projectId: generatedImages.projectId,
      filePath: generatedImages.filePath,
      cutoutPath: generatedImages.cutoutPath,
    })
    .from(generatedImages)
    .where(eq(generatedImages.id, imageId))
    .get()
  if (!row) return null

  const sourcePath = row.cutoutPath || row.filePath
  const absPath = dataPath(sourcePath)
  if (!existsSync(absPath)) return null

  const cfg = getPostprocessConfig(row.projectId)
  const stat = statSync(absPath)
  const hash = cfg.outline.enabled ? outlineConfigHash(cfg.outline) : 'off'
  const key = `${imageId}:${sourcePath}:${stat.mtimeMs}:${stat.size}:${size}:${hash}`

  const hit = lruGet(key)
  if (hit) {
    return { buffer: hit.buffer, etag: hit.etag, applied: hit.applied }
  }

  const rendered = await renderOutlineToPng(absPath, cfg.outline, { size })
  const etag = `"pp-${imageId}-${Math.trunc(stat.mtimeMs)}-${size}-${hash}"`
  lruSet(key, {
    imageId,
    buffer: rendered.buffer,
    etag,
    applied: rendered.applied,
  })
  return { buffer: rendered.buffer, etag, applied: rendered.applied }
}

/** Built-in transparent silhouette SVG used when previewing outline without any transparent image yet. */
const SAMPLE_SILHOUETTE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="640" viewBox="0 0 512 640">
  <defs>
    <linearGradient id="hair" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#5b627a"/>
      <stop offset="100%" stop-color="#353b4f"/>
    </linearGradient>
    <linearGradient id="outfit" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#d46374"/>
      <stop offset="100%" stop-color="#9e3e50"/>
    </linearGradient>
  </defs>
  <!-- Back hair -->
  <path d="M168 180 C140 250 130 370 156 460 C190 480 322 480 356 460 C382 370 372 250 344 180 C328 100 184 100 168 180 Z" fill="url(#hair)"/>
  <!-- Shoulders & torso -->
  <path d="M140 580 C144 460 176 378 220 356 L292 356 C336 378 368 460 372 580 Z" fill="url(#outfit)"/>
  <!-- Collar -->
  <path d="M220 356 L256 408 L292 356 Z" fill="#f5eef0"/>
  <!-- Neck -->
  <rect x="234" y="294" width="44" height="72" rx="18" fill="#f6ddd5"/>
  <!-- Head -->
  <ellipse cx="256" cy="222" rx="74" ry="86" fill="#fae4dc"/>
  <!-- Front hair / bangs -->
  <path d="M174 214 C174 134 214 102 256 102 C298 102 338 134 338 214 C324 182 308 168 292 174 C284 196 270 202 258 176 C244 202 224 196 216 172 C198 168 184 184 174 214 Z" fill="url(#hair)"/>
  <!-- Eyes -->
  <ellipse cx="228" cy="232" rx="10" ry="12" fill="#2d3142"/>
  <ellipse cx="284" cy="232" rx="10" ry="12" fill="#2d3142"/>
  <circle cx="225" cy="228" r="3.5" fill="#ffffff"/>
  <circle cx="281" cy="228" r="3.5" fill="#ffffff"/>
</svg>`

/**
 * Render an unsaved live preview of outline settings, either against a specific
 * image (`cutoutPath ?? filePath`) or the built-in sample silhouette.
 */
export async function renderOutlinePreview(args: {
  imageId?: number | null
  outline: OutlineConfig
}): Promise<{
  dataUrl: string
  applied: boolean
  isSample: boolean
  hasAlpha: boolean
}> {
  const clean = sanitizeOutlineConfig(args.outline)

  if (args.imageId != null) {
    const row = db
      .select({
        filePath: generatedImages.filePath,
        cutoutPath: generatedImages.cutoutPath,
      })
      .from(generatedImages)
      .where(eq(generatedImages.id, args.imageId))
      .get()
    if (row) {
      const sourcePath = row.cutoutPath || row.filePath
      const absPath = dataPath(sourcePath)
      if (existsSync(absPath)) {
        const { data, info } = await sharp(absPath)
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true })
        const rgba = new Uint8Array(
          data.buffer,
          data.byteOffset,
          data.byteLength,
        )
        const hasAlpha = analyzeAlpha(
          rgba,
          info.width,
          info.height,
        ).hasMeaningfulAlpha
        const res = applyCharacterOutline(rgba, info.width, info.height, clean)
        const out = await sharp(res.data, {
          raw: { width: info.width, height: info.height, channels: 4 },
        })
          .resize({
            width: 960,
            height: 960,
            fit: 'inside',
            withoutEnlargement: true,
          })
          .webp({ quality: 90 })
          .toBuffer()
        return {
          dataUrl: `data:image/webp;base64,${out.toString('base64')}`,
          applied: res.applied,
          isSample: false,
          hasAlpha,
        }
      }
    }
  }

  // Fallback to built-in sample silhouette
  const { data, info } = await sharp(Buffer.from(SAMPLE_SILHOUETTE_SVG))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const rgba = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  const res = applyCharacterOutline(rgba, info.width, info.height, clean)
  const out = await sharp(res.data, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .webp({ quality: 90 })
    .toBuffer()
  return {
    dataUrl: `data:image/webp;base64,${out.toString('base64')}`,
    applied: res.applied,
    isSample: true,
    hasAlpha: true,
  }
}
