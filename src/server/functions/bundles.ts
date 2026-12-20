import { createServerFn } from '@tanstack/react-start'
import { asc, desc, eq, ne, sql } from 'drizzle-orm'
import { db } from '../db'
import {
  bundleTagAssignments,
  bundleTags,
  generatedImages,
  imageBundles,
  promptBundles,
} from '../db/schema'
import { createLogger } from '../services/logger'
import { writePreviewImage } from '../services/preview-image'
import { isStyleMigrationDone } from '../services/style-migration-runner'
import * as bundleWrites from '../services/writes/bundles'
import type { StyleParams } from '@/lib/style-bundles'
import type { BundleKind, WildcardMode } from '@/lib/wildcard'
import type { LoraEntry } from '@/lib/loras'
import { parseStyleParams } from '@/lib/style-bundles'
import { parseLoras } from '@/lib/loras'

const log = createLogger('fn.bundles')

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
  .handler(async ({ data }) => bundleWrites.setBundleTags(data))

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
  .handler(async ({ data }) => bundleWrites.createBundle(data))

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
  .handler(async ({ data }) => bundleWrites.updateBundle(data))

export const deleteBundle = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => bundleWrites.deleteBundle(id))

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
