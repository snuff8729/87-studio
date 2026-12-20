import { createServerFn } from '@tanstack/react-start'
import { asc, desc, eq, inArray, ne, notInArray, sql } from 'drizzle-orm'
import { db } from '../db'
import {
  bundleTagAssignments,
  bundleTags,
  generatedImages,
  imageBundles,
  promptBundles,
} from '../db/schema'
import { createLogger } from '../services/logger'
import { existsSync, unlinkSync } from '../data-fs'
import { writePreviewImage } from '../services/preview-image'
import { isStyleMigrationDone } from '../services/style-migration-runner'
import type { StyleParams } from '@/lib/style-bundles'
import type { BundleKind, WildcardMode } from '@/lib/wildcard'
import type { LoraEntry } from '@/lib/loras'
import { parseStyleParams, sanitizeStyleParams } from '@/lib/style-bundles'
import { normalizeKind, normalizeMode } from '@/lib/wildcard'
import { parseLoras, sanitizeLoras } from '@/lib/loras'

const log = createLogger('fn.bundles')

/** Styles are no longer a bundle kind (see `functions/styles.ts`). */
function bundleKind(kind: unknown): BundleKind {
  const k = normalizeKind(kind)
  if (k === 'style') throw new Error('STYLE_IS_NOT_A_BUNDLE')
  return k
}

/** Leftover style bundles are hidden once the migration has completed. */
function hideStyleBundles() {
  return isStyleMigrationDone(db) ? ne(promptBundles.kind, 'style') : undefined
}

export const listBundles = createServerFn({ method: 'GET' }).handler(
  async () => {
    const bundles = db
      .select()
      .from(promptBundles)
      .where(hideStyleBundles())
      .orderBy(asc(promptBundles.name))
      .all()

    return bundles.map((b) => {
      const count = db
        .select({ count: sql<number>`count(*)` })
        .from(imageBundles)
        .where(eq(imageBundles.bundleId, b.id))
        .get()

      let thumbnailPath: string | null = null
      if (b.thumbnailImageId) {
        const img = db
          .select({ thumbnailPath: generatedImages.thumbnailPath })
          .from(generatedImages)
          .where(eq(generatedImages.id, b.thumbnailImageId))
          .get()
        thumbnailPath = img?.thumbnailPath ?? null
      }

      const tags = db
        .select({ id: bundleTags.id, name: bundleTags.name })
        .from(bundleTagAssignments)
        .innerJoin(bundleTags, eq(bundleTagAssignments.tagId, bundleTags.id))
        .where(eq(bundleTagAssignments.bundleId, b.id))
        .orderBy(asc(bundleTags.name))
        .all()

      const { styleParams, loras, ...rest } = b
      return {
        ...rest,
        styleParams: parseStyleParams(styleParams),
        loras: parseLoras(loras),
        imageCount: count?.count ?? 0,
        thumbnailPath,
        tags,
      }
    })
  },
)

export const listBundleNames = createServerFn({ method: 'GET' }).handler(
  async () => {
    return db
      .select({
        id: promptBundles.id,
        name: promptBundles.name,
        content: promptBundles.content,
        kind: promptBundles.kind,
        wildcardMode: promptBundles.wildcardMode,
        negative: promptBundles.negative,
        styleParams: promptBundles.styleParams,
        loras: promptBundles.loras,
      })
      .from(promptBundles)
      .where(hideStyleBundles())
      .orderBy(asc(promptBundles.name))
      .all()
      .map((b) => ({
        ...b,
        styleParams: parseStyleParams(b.styleParams),
        loras: b.kind === 'style' ? parseLoras(b.loras) : [],
      }))
  },
)

export const listBundleTags = createServerFn({ method: 'GET' }).handler(
  async () => {
    return db
      .select({ id: bundleTags.id, name: bundleTags.name })
      .from(bundleTags)
      .orderBy(asc(bundleTags.name))
      .all()
  },
)

export const setBundleTags = createServerFn({ method: 'POST' })
  .inputValidator((data: { bundleId: number; tagNames: Array<string> }) => data)
  .handler(async ({ data }) => {
    const { bundleId, tagNames } = data
    const normalizedNames = tagNames
      .map((n) => n.trim().toLowerCase())
      .filter((n) => n.length > 0)

    // Remove duplicates
    const uniqueNames = [...new Set(normalizedNames)]

    // Delete existing assignments for this bundle
    db.delete(bundleTagAssignments)
      .where(eq(bundleTagAssignments.bundleId, bundleId))
      .run()

    if (uniqueNames.length > 0) {
      // Upsert tags — insert missing, get all IDs
      for (const name of uniqueNames) {
        db.insert(bundleTags).values({ name }).onConflictDoNothing().run()
      }

      const tagRows = db
        .select({ id: bundleTags.id, name: bundleTags.name })
        .from(bundleTags)
        .where(inArray(bundleTags.name, uniqueNames))
        .all()

      // Insert assignments
      for (const tag of tagRows) {
        db.insert(bundleTagAssignments)
          .values({ bundleId, tagId: tag.id })
          .run()
      }
    }

    // Clean up orphan tags (tags with no assignments)
    const usedTagIds = db
      .selectDistinct({ tagId: bundleTagAssignments.tagId })
      .from(bundleTagAssignments)
      .all()
      .map((r) => r.tagId)

    if (usedTagIds.length === 0) {
      db.delete(bundleTags).run()
    } else {
      db.delete(bundleTags).where(notInArray(bundleTags.id, usedTagIds)).run()
    }

    log.info('setBundleTags', 'Bundle tags updated', {
      bundleId,
      tags: uniqueNames,
    })
    return { success: true }
  })

export const getBundle = createServerFn({ method: 'GET' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => {
    const bundle = db
      .select()
      .from(promptBundles)
      .where(eq(promptBundles.id, id))
      .get()
    if (!bundle) throw new Error('Bundle not found')

    const count = db
      .select({ count: sql<number>`count(*)` })
      .from(imageBundles)
      .where(eq(imageBundles.bundleId, id))
      .get()

    return {
      ...bundle,
      styleParams: parseStyleParams(bundle.styleParams),
      loras: parseLoras(bundle.loras),
      imageCount: count?.count ?? 0,
    }
  })

export const createBundle = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      name: string
      description?: string
      content?: string
      kind?: BundleKind
      wildcardMode?: WildcardMode
      negative?: string
      styleParams?: StyleParams
      loras?: Array<LoraEntry>
    }) => data,
  )
  .handler(async ({ data }) => {
    const result = db
      .insert(promptBundles)
      .values({
        name: data.name.trim(),
        description: data.description,
        content: data.content ?? '',
        kind: bundleKind(data.kind),
        wildcardMode: normalizeMode(data.wildcardMode),
        negative: data.negative ?? '',
        styleParams:
          data.styleParams !== undefined
            ? JSON.stringify(sanitizeStyleParams(data.styleParams))
            : null,
        loras: JSON.stringify(sanitizeLoras(data.loras ?? [])),
      })
      .returning()
      .get()
    log.info('create', 'Bundle created', {
      bundleId: result.id,
      name: data.name,
    })
    return result
  })

const PREVIEW_DIR = 'data/bundle-previews'

/**
 * "Save as text bundle": create a text bundle from an image (styles:
 * `createStyleFromImage`; `kind: 'style'` is refused).
 * - `imageId` (gallery image): becomes the thumbnail and is linked to the bundle
 * - `imageData` (base64 upload, not in the DB): stored as a 512px webp preview
 */
export const createBundleFromImage = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      kind: BundleKind
      name: string
      content: string
      negative?: string
      styleParams?: StyleParams
      /** Style: LoRAs (with their turned-on keywords) taken from the image */
      loras?: Array<LoraEntry>
      imageId?: number
      imageData?: string
    }) => data,
  )
  .handler(async ({ data }) => {
    const name = data.name.trim()
    if (!name) throw new Error('EMPTY_BUNDLE_NAME')
    // Styles are saved with `createStyleFromImage` (functions/styles.ts)
    if (data.kind === 'style') throw new Error('STYLE_IS_NOT_A_BUNDLE')
    const kind = 'text'

    const bundle = db.transaction((tx) => {
      const dup = tx
        .select({ id: promptBundles.id })
        .from(promptBundles)
        .where(eq(promptBundles.name, name))
        .get()
      if (dup) throw new Error('DUPLICATE_BUNDLE_NAME')

      const row = tx
        .insert(promptBundles)
        .values({
          name,
          content: data.content,
          kind,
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
        tx.insert(imageBundles)
          .values({ imageId: data.imageId, bundleId: row.id })
          .onConflictDoNothing()
          .run()
      }
      return row
    })

    // Uploaded image: the file is written after the transaction. A failure
    // leaves the bundle without a preview (logged), never without the bundle.
    let previewPath: string | null = null
    if (data.imageId == null && data.imageData) {
      try {
        const logical = await writePreviewImage(
          PREVIEW_DIR,
          bundle.id,
          data.imageData,
        )
        db.update(promptBundles)
          .set({ previewPath: logical })
          .where(eq(promptBundles.id, bundle.id))
          .run()
        previewPath = logical
      } catch (error) {
        log.warn('createFromImage', 'Failed to save bundle preview', {
          bundleId: bundle.id,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    log.info('createFromImage', 'Bundle created from image', {
      bundleId: bundle.id,
      name,
      kind,
      imageId: data.imageId ?? null,
      preview: previewPath !== null,
    })
    return { id: bundle.id, name, previewPath }
  })

export const updateBundle = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      id: number
      name?: string
      description?: string
      content?: string
      kind?: BundleKind
      wildcardMode?: WildcardMode
      negative?: string
      styleParams?: StyleParams
      loras?: Array<LoraEntry>
    }) => data,
  )
  .handler(async ({ data }) => {
    const { id, ...updates } = data
    const setValues: Record<string, unknown> = {
      updatedAt: new Date().toISOString(),
    }
    if (updates.name !== undefined) setValues.name = updates.name.trim()
    if (updates.description !== undefined)
      setValues.description = updates.description
    if (updates.content !== undefined) setValues.content = updates.content
    if (updates.kind !== undefined) setValues.kind = bundleKind(updates.kind)
    if (updates.wildcardMode !== undefined)
      setValues.wildcardMode = normalizeMode(updates.wildcardMode)
    if (updates.negative !== undefined) setValues.negative = updates.negative
    if (updates.styleParams !== undefined) {
      setValues.styleParams = JSON.stringify(
        sanitizeStyleParams(updates.styleParams),
      )
    }
    if (updates.loras !== undefined)
      setValues.loras = JSON.stringify(sanitizeLoras(updates.loras))

    db.update(promptBundles)
      .set(setValues)
      .where(eq(promptBundles.id, id))
      .run()
    return { success: true }
  })

export const deleteBundle = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => {
    log.info('delete', 'Bundle deleted', { bundleId: id })
    const row = db
      .select({ previewPath: promptBundles.previewPath })
      .from(promptBundles)
      .where(eq(promptBundles.id, id))
      .get()
    db.delete(promptBundles).where(eq(promptBundles.id, id)).run()
    // NAIA preview file belongs to the bundle
    if (row?.previewPath && existsSync(row.previewPath)) {
      try {
        unlinkSync(row.previewPath)
      } catch (error) {
        log.warn('delete', 'Failed to delete bundle preview', {
          bundleId: id,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return { success: true }
  })

export const setBundleThumbnail = createServerFn({ method: 'POST' })
  .inputValidator((data: { bundleId: number; imageId: number }) => data)
  .handler(async ({ data }) => {
    db.update(promptBundles)
      .set({
        thumbnailImageId: data.imageId,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(promptBundles.id, data.bundleId))
      .run()
    return { success: true }
  })

export const listBundleImages = createServerFn({ method: 'GET' })
  .inputValidator(
    (data: { bundleId: number; page?: number; limit?: number }) => data,
  )
  .handler(async ({ data }) => {
    const page = data.page ?? 1
    const limit = data.limit ?? 40
    const offset = (page - 1) * limit

    return db
      .select({
        id: generatedImages.id,
        filePath: generatedImages.filePath,
        thumbnailPath: generatedImages.thumbnailPath,
        seed: generatedImages.seed,
        isFavorite: generatedImages.isFavorite,
        rating: generatedImages.rating,
        createdAt: generatedImages.createdAt,
      })
      .from(imageBundles)
      .innerJoin(generatedImages, eq(imageBundles.imageId, generatedImages.id))
      .where(eq(imageBundles.bundleId, data.bundleId))
      .orderBy(desc(generatedImages.createdAt), desc(generatedImages.id))
      .limit(limit)
      .offset(offset)
      .all()
  })
