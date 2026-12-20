/**
 * Tag bookmark writes shared by the server fns (functions/tag-bookmarks.ts)
 * and the agent tools. A bookmark = a Danbooru tag name + memo, its own
 * classification tags and reference images (gallery images or uploads).
 */
import { asc, eq, inArray, notInArray } from 'drizzle-orm'
import { db } from '../../db'
import {
  generatedImages,
  tagBookmarkImages,
  tagBookmarkTagAssignments,
  tagBookmarkTags,
  tagBookmarks,
} from '../../db/schema'
import { existsSync, unlinkSync } from '../../data-fs'
import { createLogger } from '../logger'

const log = createLogger('fn.tagBookmarks')

export type BookmarkRow = typeof tagBookmarks.$inferSelect
export type BookmarkImageRow = typeof tagBookmarkImages.$inferSelect

export function bookmarkRow(id: number): BookmarkRow | undefined {
  return db.select().from(tagBookmarks).where(eq(tagBookmarks.id, id)).get()
}

export function bookmarkImageRow(id: number): BookmarkImageRow | undefined {
  return db
    .select()
    .from(tagBookmarkImages)
    .where(eq(tagBookmarkImages.id, id))
    .get()
}

export function bookmarkImagesOf(bookmarkId: number) {
  return db
    .select()
    .from(tagBookmarkImages)
    .where(eq(tagBookmarkImages.bookmarkId, bookmarkId))
    .orderBy(asc(tagBookmarkImages.sortOrder), asc(tagBookmarkImages.id))
    .all()
}

export function bookmarkTagNames(bookmarkId: number): Array<string> {
  return db
    .select({ name: tagBookmarkTags.name })
    .from(tagBookmarkTagAssignments)
    .innerJoin(
      tagBookmarkTags,
      eq(tagBookmarkTagAssignments.tagId, tagBookmarkTags.id),
    )
    .where(eq(tagBookmarkTagAssignments.bookmarkId, bookmarkId))
    .all()
    .map((r) => r.name)
    .sort()
}

function nameTaken(name: string, exceptId?: number): boolean {
  const hit = db
    .select({ id: tagBookmarks.id })
    .from(tagBookmarks)
    .where(eq(tagBookmarks.name, name))
    .get()
  return !!hit && hit.id !== exceptId
}

export async function createTagBookmark(data: { name: string; memo?: string }) {
  const name = data.name.trim()
  if (!name) throw new Error('Name required')
  if (nameTaken(name)) throw new Error('DUPLICATE_BOOKMARK_NAME')
  const result = db
    .insert(tagBookmarks)
    .values({ name, memo: data.memo })
    .returning()
    .get()
  log.info('create', 'Tag bookmark created', { id: result.id, name })
  return result
}

/** Memo (null clears), name (unique) and/or thumbnail (a bookmark image id, null = none). */
export async function updateTagBookmark(data: {
  id: number
  memo?: string | null
  name?: string
  thumbnailImageId?: number | null
}) {
  const set: Partial<typeof tagBookmarks.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  }
  if (data.memo !== undefined) set.memo = data.memo
  if (data.name !== undefined) {
    const name = data.name.trim()
    if (!name) throw new Error('Name required')
    if (nameTaken(name, data.id)) throw new Error('DUPLICATE_BOOKMARK_NAME')
    set.name = name
  }
  if (data.thumbnailImageId !== undefined)
    set.thumbnailImageId = data.thumbnailImageId
  db.update(tagBookmarks).set(set).where(eq(tagBookmarks.id, data.id)).run()
  return { success: true }
}

/** Delete a bookmark; files of its uploaded images go too. */
export async function deleteTagBookmark(id: number) {
  const uploadedImages = db
    .select()
    .from(tagBookmarkImages)
    .where(eq(tagBookmarkImages.bookmarkId, id))
    .all()
    .filter((img) => img.source === 'upload')

  for (const img of uploadedImages) {
    try {
      if (existsSync(img.filePath)) unlinkSync(img.filePath)
      if (img.thumbnailPath && existsSync(img.thumbnailPath))
        unlinkSync(img.thumbnailPath)
    } catch {
      // ignore cleanup errors
    }
  }

  db.delete(tagBookmarks).where(eq(tagBookmarks.id, id)).run()
  log.info('delete', 'Tag bookmark deleted', { id })
  return { success: true }
}

/** One gallery image row (no duplicate check; `sortOrder` defaults to 0). */
export async function addBookmarkImageFromGallery(data: {
  bookmarkId: number
  galleryImageId: number
  sortOrder?: number
}) {
  const img = db
    .select()
    .from(generatedImages)
    .where(eq(generatedImages.id, data.galleryImageId))
    .get()
  if (!img) throw new Error('Image not found')

  return db
    .insert(tagBookmarkImages)
    .values({
      bookmarkId: data.bookmarkId,
      source: 'gallery',
      galleryImageId: data.galleryImageId,
      filePath: img.filePath,
      thumbnailPath: img.thumbnailPath,
      ...(data.sortOrder !== undefined && { sortOrder: data.sortOrder }),
    })
    .returning()
    .get()
}

/** Adds gallery images to a bookmark, skipping ones it already holds. */
export async function addBookmarkImagesFromGallery(data: {
  bookmarkId: number
  galleryImageIds: Array<number>
}) {
  const existing = new Set(
    db
      .select({ id: tagBookmarkImages.galleryImageId })
      .from(tagBookmarkImages)
      .where(eq(tagBookmarkImages.bookmarkId, data.bookmarkId))
      .all()
      .map((r) => r.id),
  )
  const imgs =
    data.galleryImageIds.length > 0
      ? db
          .select()
          .from(generatedImages)
          .where(inArray(generatedImages.id, data.galleryImageIds))
          .all()
      : []
  let added = 0
  const addedIds: Array<number> = []
  for (const img of imgs) {
    if (existing.has(img.id)) continue
    const row = db
      .insert(tagBookmarkImages)
      .values({
        bookmarkId: data.bookmarkId,
        source: 'gallery',
        galleryImageId: img.id,
        filePath: img.filePath,
        thumbnailPath: img.thumbnailPath,
      })
      .returning({ id: tagBookmarkImages.id })
      .get()
    addedIds.push(row.id)
    added++
  }
  return { added, skipped: imgs.length - added, addedIds }
}

/** Remove one bookmark image (an upload's files go too). */
export async function removeBookmarkImage(id: number) {
  const img = bookmarkImageRow(id)
  if (!img) return { success: true }

  if (img.source === 'upload') {
    try {
      if (existsSync(img.filePath)) unlinkSync(img.filePath)
      if (img.thumbnailPath && existsSync(img.thumbnailPath))
        unlinkSync(img.thumbnailPath)
    } catch {
      // ignore
    }
  }

  db.delete(tagBookmarkImages).where(eq(tagBookmarkImages.id, id)).run()

  // Do not leave the bookmark pointing at the removed image: fall back to
  // the next remaining image (or none)
  const bookmark = db
    .select({ thumbnailImageId: tagBookmarks.thumbnailImageId })
    .from(tagBookmarks)
    .where(eq(tagBookmarks.id, img.bookmarkId))
    .get()
  if (bookmark?.thumbnailImageId === id) {
    const next = db
      .select({ id: tagBookmarkImages.id })
      .from(tagBookmarkImages)
      .where(eq(tagBookmarkImages.bookmarkId, img.bookmarkId))
      .orderBy(asc(tagBookmarkImages.sortOrder))
      .limit(1)
      .get()
    db.update(tagBookmarks)
      .set({ thumbnailImageId: next?.id ?? null })
      .where(eq(tagBookmarks.id, img.bookmarkId))
      .run()
  }
  return { success: true }
}

export async function setBookmarkThumbnail(data: {
  bookmarkId: number
  imageId: number | null
}) {
  db.update(tagBookmarks)
    .set({
      thumbnailImageId: data.imageId,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(tagBookmarks.id, data.bookmarkId))
    .run()
  return { success: true }
}

/** Replace a bookmark's classification tags (unused tags are removed). */
export async function setBookmarkTags(data: {
  bookmarkId: number
  tagNames: Array<string>
}) {
  const { bookmarkId, tagNames } = data
  const uniqueNames = [
    ...new Set(
      tagNames.map((n) => n.trim().toLowerCase()).filter((n) => n.length > 0),
    ),
  ]

  db.delete(tagBookmarkTagAssignments)
    .where(eq(tagBookmarkTagAssignments.bookmarkId, bookmarkId))
    .run()

  if (uniqueNames.length > 0) {
    for (const name of uniqueNames) {
      db.insert(tagBookmarkTags).values({ name }).onConflictDoNothing().run()
    }

    const tagRows = db
      .select({ id: tagBookmarkTags.id })
      .from(tagBookmarkTags)
      .where(inArray(tagBookmarkTags.name, uniqueNames))
      .all()

    for (const tag of tagRows) {
      db.insert(tagBookmarkTagAssignments)
        .values({ bookmarkId, tagId: tag.id })
        .run()
    }
  }

  const usedTagIds = db
    .selectDistinct({ tagId: tagBookmarkTagAssignments.tagId })
    .from(tagBookmarkTagAssignments)
    .all()
    .map((r) => r.tagId)

  if (usedTagIds.length === 0) {
    db.delete(tagBookmarkTags).run()
  } else {
    db.delete(tagBookmarkTags)
      .where(notInArray(tagBookmarkTags.id, usedTagIds))
      .run()
  }

  return { success: true }
}
