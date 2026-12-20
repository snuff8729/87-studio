/**
 * Styles (그림체): CRUD, "Save as style" and the one-time migration info
 * (spec `2026-12-20-styles-split-design.md`). The choice lives in project /
 * Quick `parameters.style` and `project_scenes.style` (`@/lib/styles`).
 */
import { createServerFn } from '@tanstack/react-start'
import { asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db'
import { generatedImages, imageStyles, styles } from '../db/schema'
import { createLogger } from '../services/logger'
import { writePreviewImage } from '../services/preview-image'
import {
  STYLE_PREVIEW_DIR,
  markStyleMigrationSummarySeen,
  readStyleMigrationRecord,
  readStyleMigrationSummary,
} from '../services/style-migration-runner'
import * as styleWrites from '../services/writes/styles'
import { cleanName, styleUsage, toRow } from '../services/writes/styles'
import type { StyleParams } from '@/lib/style-bundles'
import type { LoraEntry } from '@/lib/loras'
import type { StyleDbRow } from '../services/writes/styles'
import { formatStyleSummary, sanitizeStyleParams } from '@/lib/style-bundles'
import { sanitizeLoras } from '@/lib/loras'

const log = createLogger('fn.styles')

/** Thumbnail URL: chosen image → uploaded preview → null (icon). */
function thumbUrl(r: StyleDbRow, thumbnailPath: string | null): string | null {
  if (thumbnailPath) {
    return `/api/thumbnails/${thumbnailPath.replace('data/thumbnails/', '')}`
  }
  if (r.previewPath) {
    const file = r.previewPath.replace(`${STYLE_PREVIEW_DIR}/`, '')
    return `/api/style-previews/${file}?v=${encodeURIComponent(r.updatedAt ?? '')}`
  }
  return null
}

function thumbnailPathOf(imageId: number | null): string | null {
  if (imageId == null) return null
  return (
    db
      .select({ thumbnailPath: generatedImages.thumbnailPath })
      .from(generatedImages)
      .where(eq(generatedImages.id, imageId))
      .get()?.thumbnailPath ?? null
  )
}

export const listStyles = createServerFn({ method: 'GET' }).handler(
  async () => {
    const rows = db.select().from(styles).orderBy(asc(styles.name)).all()
    const counts = new Map(
      db
        .select({ id: imageStyles.styleId, n: sql<number>`count(*)` })
        .from(imageStyles)
        .groupBy(imageStyles.styleId)
        .all()
        .map((c) => [c.id, c.n]),
    )
    const thumbIds = rows.flatMap((r) =>
      r.thumbnailImageId != null ? [r.thumbnailImageId] : [],
    )
    const thumbs = new Map(
      thumbIds.length === 0
        ? []
        : db
            .select({
              id: generatedImages.id,
              thumbnailPath: generatedImages.thumbnailPath,
            })
            .from(generatedImages)
            .where(inArray(generatedImages.id, thumbIds))
            .all()
            .map((t) => [t.id, t.thumbnailPath]),
    )
    return rows.map((r) => {
      const row = toRow(r)
      return {
        ...row,
        /** Settings summary (`832×1216 · 28 steps · …`); LoRA count is `loras.length` */
        summary: formatStyleSummary(row.params),
        thumbUrl: thumbUrl(
          r,
          r.thumbnailImageId != null
            ? (thumbs.get(r.thumbnailImageId) ?? null)
            : null,
        ),
        imageCount: counts.get(r.id) ?? 0,
      }
    })
  },
)

export const getStyle = createServerFn({ method: 'GET' })
  .inputValidator((data: { id: number }) => data)
  .handler(async ({ data }) => {
    const r = db.select().from(styles).where(eq(styles.id, data.id)).get()
    if (!r) throw new Error('STYLE_NOT_FOUND')
    const count = db
      .select({ n: sql<number>`count(*)` })
      .from(imageStyles)
      .where(eq(imageStyles.styleId, r.id))
      .get()
    const recentImages = db
      .select({
        id: generatedImages.id,
        filePath: generatedImages.filePath,
        thumbnailPath: generatedImages.thumbnailPath,
        seed: generatedImages.seed,
        isFavorite: generatedImages.isFavorite,
        rating: generatedImages.rating,
        createdAt: generatedImages.createdAt,
      })
      .from(imageStyles)
      .innerJoin(generatedImages, eq(imageStyles.imageId, generatedImages.id))
      .where(eq(imageStyles.styleId, r.id))
      .orderBy(desc(generatedImages.createdAt), desc(generatedImages.id))
      .limit(24)
      .all()
    const usage = styleUsage(r.id)
    const row = toRow(r)
    return {
      ...row,
      summary: formatStyleSummary(row.params),
      thumbUrl: thumbUrl(r, thumbnailPathOf(r.thumbnailImageId)),
      imageCount: count?.n ?? 0,
      recentImages,
      usage: {
        projects: usage.projectIds.length,
        scenes: usage.sceneIds.length,
      },
    }
  })

export const createStyle = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      name: string
      prompt?: string
      negative?: string
      params?: StyleParams
      loras?: Array<LoraEntry>
    }) => data,
  )
  .handler(async ({ data }) => styleWrites.createStyle(data))

export const updateStyle = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      id: number
      name?: string
      prompt?: string
      negative?: string
      params?: StyleParams
      loras?: Array<LoraEntry>
      /** null = back to automatic (uploaded preview / icon) */
      thumbnailImageId?: number | null
    }) => data,
  )
  .handler(async ({ data }) => styleWrites.updateStyle(data))

export const duplicateStyle = createServerFn({ method: 'POST' })
  .inputValidator((data: { id: number }) => data)
  .handler(async ({ data }) => {
    const src = db.select().from(styles).where(eq(styles.id, data.id)).get()
    if (!src) throw new Error('STYLE_NOT_FOUND')
    const taken = new Set(
      db
        .select({ name: styles.name })
        .from(styles)
        .all()
        .map((r) => r.name),
    )
    let name = `${src.name} (Copy)`
    for (let n = 2; taken.has(name); n++) name = `${src.name} (Copy ${n})`
    const r = db
      .insert(styles)
      .values({
        name,
        prompt: src.prompt,
        negative: src.negative,
        params: src.params,
        loras: src.loras,
        sortOrder: src.sortOrder,
      })
      .returning()
      .get()
    log.info('duplicate', 'Style duplicated', { from: src.id, styleId: r.id })
    return toRow(r)
  })

/**
 * Delete a style: it is removed from every project / scene choice (single →
 * none), its image links go (cascade) and its uploaded preview file too.
 * Queued jobs keep their copy and still generate with it.
 */
export const deleteStyle = createServerFn({ method: 'POST' })
  .inputValidator((data: { id: number }) => data)
  .handler(async ({ data }) => styleWrites.deleteStyle(data))

/**
 * "Save as style": create a style from an image's prompt / settings.
 * - `imageId` (gallery image): becomes the thumbnail and is linked (`image_styles`)
 * - `imageData` (base64 upload, not in the DB): stored as a 512px webp preview
 */
export const createStyleFromImage = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      name: string
      prompt: string
      negative?: string
      params?: StyleParams
      /** LoRAs (with their turned-on keywords) taken from the image */
      loras?: Array<LoraEntry>
      imageId?: number
      imageData?: string
    }) => data,
  )
  .handler(async ({ data }) => {
    const name = cleanName(data.name)
    const style = db.transaction((tx) => {
      const dup = tx
        .select({ id: styles.id })
        .from(styles)
        .where(eq(styles.name, name))
        .get()
      if (dup) throw new Error('DUPLICATE_STYLE_NAME')
      const r = tx
        .insert(styles)
        .values({
          name,
          prompt: data.prompt,
          negative: data.negative ?? '',
          params: JSON.stringify(sanitizeStyleParams(data.params ?? {})),
          loras: JSON.stringify(sanitizeLoras(data.loras ?? [])),
          thumbnailImageId: data.imageId ?? null,
        })
        .returning()
        .get()
      if (data.imageId != null) {
        const exists = tx
          .select({ id: generatedImages.id })
          .from(generatedImages)
          .where(eq(generatedImages.id, data.imageId))
          .get()
        if (!exists) throw new Error('Image not found')
        tx.insert(imageStyles)
          .values({ imageId: data.imageId, styleId: r.id })
          .onConflictDoNothing()
          .run()
      }
      return r
    })

    // Uploaded image: written after the transaction; a failure leaves the
    // style without a preview (logged), never without the style.
    let previewPath: string | null = null
    if (data.imageId == null && data.imageData) {
      try {
        previewPath = await writePreviewImage(
          STYLE_PREVIEW_DIR,
          style.id,
          data.imageData,
        )
        db.update(styles)
          .set({ previewPath })
          .where(eq(styles.id, style.id))
          .run()
      } catch (error) {
        log.warn('createFromImage', 'Failed to save style preview', {
          styleId: style.id,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    log.info('createFromImage', 'Style created from image', {
      styleId: style.id,
      name,
      imageId: data.imageId ?? null,
      preview: previewPath !== null,
    })
    return { id: style.id, name, previewPath }
  })

/** Migration record for the Quick Generate client (`migrateQuickState`); null = not migrated. */
export const getStyleMigrationRecord = createServerFn({
  method: 'GET',
}).handler(async () => readStyleMigrationRecord(db))

/** What the one-time migration did (`seen` = the notice was shown); null = not migrated. */
export const getStyleMigrationSummary = createServerFn({
  method: 'GET',
}).handler(async () => readStyleMigrationSummary(db))

export const markStyleMigrationSeen = createServerFn({
  method: 'POST',
}).handler(async () => {
  markStyleMigrationSummarySeen(db)
  return { success: true }
})
