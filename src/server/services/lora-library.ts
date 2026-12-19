/**
 * LoRA library: names from ComfyUI (object_info LoraLoader list) or the
 * loras folder, info rows in `loras` (triggers, default strength, memo,
 * thumbnail), file metadata (safetensors header) and cached thumbnails.
 * The ComfyUI folder is only read.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { desc, eq, sql } from 'drizzle-orm'
import sharp from 'sharp'
import { db } from '../db'
import { generatedImages, imageLoras, loras } from '../db/schema'
import { dataPath } from '../data-dir'
import { mkdirSync } from '../data-fs'
import { getObjectInfo, readSetting } from './comfy-client'
import {
  findPreviewFile,
  listLoraFiles,
  loraFilePath,
  lorasDirOf,
  readLoraMeta,
} from './lora-files'
import { createLogger } from './logger'
import type { LoraTrigger } from '@/lib/lora-meta'
import { comboList } from '@/lib/comfy-workflow-check'
import { loraMetaSummary, triggersFromSafetensorsMeta } from '@/lib/lora-meta'
import { loraDisplayName, loraFolder } from '@/lib/loras'

const log = createLogger('lora-library')

const THUMB_DIR = 'data/lora-thumbs'
const THUMB_LONG_SIDE = 256

export type LoraAvailability = 'comfy' | 'folder' | 'none'

export interface LoraListItem {
  name: string
  display: string
  folder: string
  triggers: Array<LoraTrigger>
  defaultStrength: number
  memo: string | null
  thumbUrl: string | null
  missing: boolean
  imageCount: number
}

type LoraRow = typeof loras.$inferSelect

// ─── Names ─────────────────────────────────────────────────────────────────

function comfyDir(): string | null {
  return readSetting('comfy_dir')?.trim() || null
}

/** The loras folder, or why there is none. */
function lorasFolder():
  | { dir: string }
  | { dir: null; reason: 'noDir' | 'noFolder' } {
  const root = comfyDir()
  if (!root) return { dir: null, reason: 'noDir' }
  const dir = lorasDirOf(root)
  try {
    if (fs.statSync(dir).isDirectory()) return { dir }
  } catch {
    /* missing */
  }
  return { dir: null, reason: 'noFolder' }
}

/** ComfyUI's LoraLoader names (includes extra_model_paths), null = offline. */
async function comfyLoraNames(): Promise<Array<string> | null> {
  const info = await getObjectInfo().catch(() => null)
  const spec = info?.LoraLoader?.input.required?.lora_name
  if (!spec) return null
  return comboList(spec)?.filter((v): v is string => typeof v === 'string') ?? null
}

async function knownNames(): Promise<{
  available: LoraAvailability
  reason?: 'noDir' | 'noFolder'
  names: Array<string> | null
  dir: string | null
}> {
  const folder = lorasFolder()
  const comfy = await comfyLoraNames()
  if (comfy) return { available: 'comfy', names: comfy, dir: folder.dir }
  if (folder.dir !== null)
    return { available: 'folder', names: listLoraFiles(folder.dir), dir: folder.dir }
  return { available: 'none', reason: folder.reason, names: null, dir: null }
}

/** Names ComfyUI can load ("file missing" check); null = unknown (no warning). */
export async function getLoraNameList(): Promise<Array<string> | null> {
  return (await knownNames()).names
}

// ─── Rows ──────────────────────────────────────────────────────────────────

export function parseTriggers(json: string | null | undefined): Array<LoraTrigger> {
  let v: unknown
  try {
    v = JSON.parse(json || '[]')
  } catch {
    return []
  }
  return sanitizeTriggers(v)
}

export function sanitizeTriggers(v: unknown): Array<LoraTrigger> {
  if (!Array.isArray(v)) return []
  const out: Array<LoraTrigger> = []
  for (const t of v) {
    if (!t || typeof t !== 'object') continue
    const r = t as Record<string, unknown>
    const text = typeof r.text === 'string' ? r.text.trim() : ''
    if (!text || out.some((o) => o.text === text)) continue
    const source =
      r.source === 'meta' || r.source === 'tags' ? r.source : 'user'
    out.push({ text, defaultOn: r.defaultOn === true, source })
  }
  return out
}

function fileMeta(dir: string | null, name: string) {
  const file = dir ? loraFilePath(dir, name) : null
  return { file, meta: file ? readLoraMeta(file) : null }
}

/** Create the info row for a LoRA seen for the first time (reads its header). */
function createRow(dir: string | null, name: string): LoraRow {
  const { file, meta } = fileMeta(dir, name)
  const triggers = meta ? triggersFromSafetensorsMeta(meta) : []
  return db
    .insert(loras)
    .values({
      name,
      triggers: JSON.stringify(triggers),
      metaReadAt: file ? new Date().toISOString() : null,
    })
    .onConflictDoNothing()
    .returning()
    .get() ?? db.select().from(loras).where(eq(loras.name, name)).get()!
}

function rowsByName(): Map<string, LoraRow> {
  return new Map(
    db
      .select()
      .from(loras)
      .all()
      .map((r) => [r.name, r]),
  )
}

function imageCounts(): Map<string, number> {
  const rows = db
    .select({ name: imageLoras.loraName, n: sql<number>`count(*)` })
    .from(imageLoras)
    .groupBy(imageLoras.loraName)
    .all()
  return new Map(rows.map((r) => [r.name, r.n]))
}

// ─── Thumbnails ────────────────────────────────────────────────────────────

/** In-memory: file path → mtime + whether the header has a thumbnail. */
const headerThumbCache = new Map<string, { mtimeMs: number; thumb: string | null }>()

function headerThumbnail(file: string, mtimeMs: number): string | null {
  const c = headerThumbCache.get(file)
  if (c && c.mtimeMs === mtimeMs) return c.thumb
  const meta = readLoraMeta(file)
  const thumb = meta ? (loraMetaSummary(meta).thumbnail ?? null) : null
  headerThumbCache.set(file, { mtimeMs, thumb })
  return thumb
}

/**
 * Cached webp (`data/lora-thumbs/<sha1(name)>.webp`) from the header
 * thumbnail or the preview file next to the LoRA; regenerated when the
 * source is newer. URL carries `?v=<mtime>` (the route is cached immutable).
 */
async function fileThumbUrl(dir: string | null, name: string): Promise<string | null> {
  if (!dir) return null
  const file = loraFilePath(dir, name)
  if (!file) return null
  let source: { mtimeMs: number; data: () => Buffer } | null = null
  try {
    const st = fs.statSync(file)
    const header = headerThumbnail(file, st.mtimeMs)
    if (header) {
      const b64 = header.slice(header.indexOf(',') + 1)
      source = { mtimeMs: st.mtimeMs, data: () => Buffer.from(b64, 'base64') }
    } else {
      const preview = findPreviewFile(file)
      if (preview) {
        const pst = fs.statSync(preview)
        source = { mtimeMs: pst.mtimeMs, data: () => fs.readFileSync(preview) }
      }
    }
  } catch {
    return null
  }
  if (!source) return null
  const key = createHash('sha1').update(name).digest('hex')
  const logical = `${THUMB_DIR}/${key}.webp`
  const out = dataPath(logical)
  let cacheMtime = 0
  try {
    cacheMtime = fs.statSync(out).mtimeMs
  } catch {
    /* not cached */
  }
  if (cacheMtime < source.mtimeMs) {
    try {
      mkdirSync(THUMB_DIR, { recursive: true })
      const buf = await sharp(source.data())
        .resize(THUMB_LONG_SIDE, THUMB_LONG_SIDE, {
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: 85 })
        .toBuffer()
      fs.writeFileSync(out, buf)
      cacheMtime = fs.statSync(out).mtimeMs
    } catch (error) {
      log.warn('thumb', 'Failed to build LoRA thumbnail', {
        name,
        error: error instanceof Error ? error.message : String(error),
      })
      return null
    }
  }
  return `/api/lora-thumbs/${key}.webp?v=${Math.round(cacheMtime)}`
}

function imageThumbUrl(imageId: number | null): string | null {
  if (imageId == null) return null
  const img = db
    .select({ thumbnailPath: generatedImages.thumbnailPath })
    .from(generatedImages)
    .where(eq(generatedImages.id, imageId))
    .get()
  const p = img?.thumbnailPath
  return p ? `/api/thumbnails/${p.replace(/^data\/thumbnails\//, '')}` : null
}

async function thumbUrlOf(row: LoraRow | undefined, dir: string | null, name: string) {
  return imageThumbUrl(row?.thumbnailImageId ?? null) ?? (await fileThumbUrl(dir, name))
}

// ─── Public API ────────────────────────────────────────────────────────────

function toItem(
  name: string,
  row: LoraRow | undefined,
  extra: { thumbUrl: string | null; missing: boolean; imageCount: number },
): LoraListItem {
  return {
    name,
    display: loraDisplayName(name),
    folder: loraFolder(name),
    triggers: parseTriggers(row?.triggers),
    defaultStrength: row?.defaultStrength ?? 1,
    memo: row?.memo ?? null,
    ...extra,
  }
}

export async function listLoraItems(): Promise<{
  available: LoraAvailability
  reason?: 'noDir' | 'noFolder'
  items: Array<LoraListItem>
}> {
  const known = await knownNames()
  const rows = rowsByName()
  const counts = imageCounts()
  const names = known.names ?? []
  const nameSet = new Set(names)
  // first sight of a file in the folder: read its metadata once
  if (known.dir) {
    const inFolder = new Set(listLoraFiles(known.dir))
    for (const n of names) {
      if (rows.has(n) || !inFolder.has(n)) continue
      try {
        rows.set(n, createRow(known.dir, n))
      } catch (error) {
        log.warn('createRow', 'Failed to read LoRA metadata', {
          name: n,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }
  const all = [
    ...names,
    ...[...rows.keys()].filter((n) => !nameSet.has(n)).sort(),
  ]
  const items: Array<LoraListItem> = []
  for (const name of all) {
    const row = rows.get(name)
    items.push(
      toItem(name, row, {
        thumbUrl: await thumbUrlOf(row, known.dir, name),
        // the list is unknown when nothing is available: never "missing"
        missing: known.names !== null && !nameSet.has(name),
        imageCount: counts.get(name) ?? 0,
      }),
    )
  }
  return {
    available: known.available,
    ...(known.reason && { reason: known.reason }),
    items,
  }
}

export async function getLoraDetail(name: string) {
  const known = await knownNames()
  let row = db.select().from(loras).where(eq(loras.name, name)).get()
  const file = known.dir ? loraFilePath(known.dir, name) : null
  if (!row && file) row = createRow(known.dir, name)
  const meta = file ? readLoraMeta(file) : null
  let sizeBytes: number | undefined
  if (file) {
    try {
      sizeBytes = fs.statSync(file).size
    } catch {
      /* gone */
    }
  }
  const recentImages = db
    .select({
      id: generatedImages.id,
      thumbnailPath: generatedImages.thumbnailPath,
    })
    .from(imageLoras)
    .innerJoin(generatedImages, eq(imageLoras.imageId, generatedImages.id))
    .where(eq(imageLoras.loraName, name))
    .orderBy(desc(generatedImages.id))
    .limit(24)
    .all()
  const count =
    db
      .select({ n: sql<number>`count(*)` })
      .from(imageLoras)
      .where(eq(imageLoras.loraName, name))
      .get()?.n ?? 0
  const baseModel = meta ? loraMetaSummary(meta).baseModel : undefined
  return {
    ...toItem(name, row, {
      thumbUrl: await thumbUrlOf(row, known.dir, name),
      missing: known.names !== null && !known.names.includes(name),
      imageCount: count,
    }),
    ...(sizeBytes !== undefined && { sizeBytes }),
    ...(baseModel && { baseModel }),
    thumbnailImageId: row?.thumbnailImageId ?? null,
    recentImages,
  }
}

function ensureRow(name: string): LoraRow {
  const row = db.select().from(loras).where(eq(loras.name, name)).get()
  if (row) return row
  return createRow(lorasFolder().dir, name)
}

export function updateLoraInfo(data: {
  name: string
  triggers?: Array<LoraTrigger>
  defaultStrength?: number
  memo?: string | null
  thumbnailImageId?: number | null
}) {
  ensureRow(data.name)
  const set: Partial<typeof loras.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  }
  if (data.triggers !== undefined)
    set.triggers = JSON.stringify(sanitizeTriggers(data.triggers))
  if (data.defaultStrength !== undefined && Number.isFinite(data.defaultStrength))
    set.defaultStrength =
      Math.round(Math.min(2, Math.max(-2, data.defaultStrength)) * 100) / 100
  if (data.memo !== undefined) set.memo = data.memo
  if (data.thumbnailImageId !== undefined)
    set.thumbnailImageId = data.thumbnailImageId
  db.update(loras).set(set).where(eq(loras.name, data.name)).run()
  return { success: true }
}

/**
 * Re-read the file metadata: keywords from the file replace the previous
 * automatic ones (a keyword that stays keeps its "on by default"); user
 * keywords are kept after them.
 */
export function rereadLoraInfo(name: string) {
  const row = ensureRow(name)
  const dir = lorasFolder().dir
  const file = dir ? loraFilePath(dir, name) : null
  if (!file) throw new Error('LORA_FILE_NOT_FOUND')
  const meta = readLoraMeta(file)
  const prev = parseTriggers(row.triggers)
  const user = prev.filter((t) => t.source === 'user')
  const auto = (meta ? triggersFromSafetensorsMeta(meta) : [])
    .filter((t) => !user.some((u) => u.text === t.text))
    .map((t) => {
      const old = prev.find((p) => p.text === t.text)
      return old ? { ...t, defaultOn: old.defaultOn } : t
    })
  const triggers = [...auto, ...user]
  db.update(loras)
    .set({
      triggers: JSON.stringify(triggers),
      metaReadAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(loras.name, name))
    .run()
  return { triggers }
}
