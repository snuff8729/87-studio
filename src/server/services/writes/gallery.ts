/**
 * Gallery image writes shared by the server fns (functions/gallery.ts) and the agent tools.
 */
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../db'
import { generatedImages, imageTags, tags } from '../../db/schema'

export async function updateImage(data: {
  id: number
  isFavorite?: number
  rating?: number | null
  memo?: string | null
}) {
  const { id, ...updates } = data
  db.update(generatedImages)
    .set(updates)
    .where(eq(generatedImages.id, id))
    .run()
  return { success: true }
}

/** Adds (creating missing tags by name) and/or removes tags on many images. */
export async function bulkUpdateImageTags(data: {
  imageIds: Array<number>
  addTagNames?: Array<string>
  addTagIds?: Array<number>
  removeTagIds?: Array<number>
}) {
  if (data.imageIds.length === 0) return { tags: [] }
  const addIds = new Set(data.addTagIds ?? [])
  const created: Array<{ id: number; name: string }> = []
  for (const raw of data.addTagNames ?? []) {
    const name = raw.trim().toLowerCase()
    if (!name) continue
    let tag = db.select().from(tags).where(eq(tags.name, name)).get()
    if (!tag) {
      tag = db.insert(tags).values({ name }).returning().get()
    }
    created.push(tag)
    addIds.add(tag.id)
  }
  for (const tagId of addIds) {
    for (const imageId of data.imageIds) {
      db.insert(imageTags)
        .values({ imageId, tagId })
        .onConflictDoNothing()
        .run()
    }
  }
  if (data.removeTagIds && data.removeTagIds.length > 0) {
    db.delete(imageTags)
      .where(
        and(
          inArray(imageTags.imageId, data.imageIds),
          inArray(imageTags.tagId, data.removeTagIds),
        ),
      )
      .run()
  }
  return { tags: created }
}
