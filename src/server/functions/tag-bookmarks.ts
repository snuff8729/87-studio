import { join } from 'node:path'
import { createServerFn } from '@tanstack/react-start'
import { asc, eq, sql } from 'drizzle-orm'
import { mkdirSync, writeFileSync } from '../data-fs'
import { db } from '../db'
import {
  tagBookmarkImages,
  tagBookmarkTagAssignments,
  tagBookmarkTags,
  tagBookmarks,
} from '../db/schema'
import { generateThumbnail } from '../services/image'
import * as bookmarkWrites from '../services/writes/tag-bookmarks'

const TAG_IMAGES_DIR = './data/tag-images'

function normalizePath(p: string): string {
  return p.replaceAll('\\', '/')
}

// ── Bookmark CRUD ──

export const listTagBookmarks = createServerFn({ method: 'GET' })
  .inputValidator(
    (data: { search?: string; tags?: Array<string> } | undefined) => data ?? {},
  )
  .handler(async ({ data }) => {
    const allBookmarks = db
      .select()
      .from(tagBookmarks)
      .orderBy(asc(tagBookmarks.name))
      .all()

    return allBookmarks
      .map((b) => {
        const tags = db
          .select({ id: tagBookmarkTags.id, name: tagBookmarkTags.name })
          .from(tagBookmarkTagAssignments)
          .innerJoin(
            tagBookmarkTags,
            eq(tagBookmarkTagAssignments.tagId, tagBookmarkTags.id),
          )
          .where(eq(tagBookmarkTagAssignments.bookmarkId, b.id))
          .orderBy(asc(tagBookmarkTags.name))
          .all()

        let thumbnailPath: string | null = null
        if (b.thumbnailImageId) {
          const img = db
            .select({ thumbnailPath: tagBookmarkImages.thumbnailPath })
            .from(tagBookmarkImages)
            .where(eq(tagBookmarkImages.id, b.thumbnailImageId))
            .get()
          thumbnailPath = img?.thumbnailPath ?? null
        }

        const imageCount = db
          .select({ count: sql<number>`count(*)` })
          .from(tagBookmarkImages)
          .where(eq(tagBookmarkImages.bookmarkId, b.id))
          .get()

        return { ...b, tags, thumbnailPath, imageCount: imageCount?.count ?? 0 }
      })
      .filter((b) => {
        if (data.tags && data.tags.length > 0) {
          const bTagNames = b.tags.map((t) => t.name)
          if (!data.tags.some((ft) => bTagNames.includes(ft))) return false
        }
        if (data.search) {
          if (!b.name.toLowerCase().includes(data.search.toLowerCase()))
            return false
        }
        return true
      })
  })

export const getTagBookmark = createServerFn({ method: 'GET' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => {
    const bookmark = db
      .select()
      .from(tagBookmarks)
      .where(eq(tagBookmarks.id, id))
      .get()
    if (!bookmark) throw new Error('Bookmark not found')

    const images = db
      .select()
      .from(tagBookmarkImages)
      .where(eq(tagBookmarkImages.bookmarkId, id))
      .orderBy(asc(tagBookmarkImages.sortOrder))
      .all()

    const tags = db
      .select({ id: tagBookmarkTags.id, name: tagBookmarkTags.name })
      .from(tagBookmarkTagAssignments)
      .innerJoin(
        tagBookmarkTags,
        eq(tagBookmarkTagAssignments.tagId, tagBookmarkTags.id),
      )
      .where(eq(tagBookmarkTagAssignments.bookmarkId, id))
      .orderBy(asc(tagBookmarkTags.name))
      .all()

    return { ...bookmark, images, tags }
  })

export const createTagBookmark = createServerFn({ method: 'POST' })
  .inputValidator((data: { name: string; memo?: string }) => data)
  .handler(async ({ data }) => bookmarkWrites.createTagBookmark(data))


export const updateTagBookmark = createServerFn({ method: 'POST' })
  .inputValidator((data: { id: number; memo?: string }) => data)
  .handler(async ({ data }) =>
    bookmarkWrites.updateTagBookmark({ id: data.id, memo: data.memo }),
  )


export const deleteTagBookmark = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => bookmarkWrites.deleteTagBookmark(id))


// ── Image management ──

export const addBookmarkImageFromGallery = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { bookmarkId: number; galleryImageId: number }) => data,
  )
  .handler(async ({ data }) => bookmarkWrites.addBookmarkImageFromGallery(data))


/** Adds gallery images to a bookmark, skipping ones it already holds. */
export const addBookmarkImagesFromGallery = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { bookmarkId: number; galleryImageIds: Array<number> }) => data,
  )
  .handler(async ({ data }) => {
    const r = await bookmarkWrites.addBookmarkImagesFromGallery(data)
    return { added: r.added, skipped: r.skipped }
  })


export const addBookmarkImageUpload = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { bookmarkId: number; imageData: string; filename: string }) => data,
  )
  .handler(async ({ data }) => {
    const buffer = Buffer.from(data.imageData, 'base64')
    const uuid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const ext = data.filename.split('.').pop() || 'png'

    const dir = join(TAG_IMAGES_DIR, String(data.bookmarkId))
    mkdirSync(dir, { recursive: true })

    const filePath = normalizePath(join(dir, `${uuid}.${ext}`))
    const thumbnailPath = normalizePath(join(dir, `${uuid}_thumb.png`))

    writeFileSync(filePath, buffer)
    await generateThumbnail(filePath, thumbnailPath)

    const result = db
      .insert(tagBookmarkImages)
      .values({
        bookmarkId: data.bookmarkId,
        source: 'upload',
        filePath,
        thumbnailPath,
      })
      .returning()
      .get()
    return result
  })

export const removeBookmarkImage = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => bookmarkWrites.removeBookmarkImage(id))


export const setBookmarkThumbnail = createServerFn({ method: 'POST' })
  .inputValidator((data: { bookmarkId: number; imageId: number }) => data)
  .handler(async ({ data }) => bookmarkWrites.setBookmarkThumbnail(data))


// ── Classification tags ──

export const listBookmarkTags = createServerFn({ method: 'GET' }).handler(
  async () => {
    return db
      .select({ id: tagBookmarkTags.id, name: tagBookmarkTags.name })
      .from(tagBookmarkTags)
      .orderBy(asc(tagBookmarkTags.name))
      .all()
  },
)

export const setBookmarkTags = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { bookmarkId: number; tagNames: Array<string> }) => data,
  )
  .handler(async ({ data }) => bookmarkWrites.setBookmarkTags(data))

