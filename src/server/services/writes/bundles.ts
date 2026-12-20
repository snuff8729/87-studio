/**
 * Prompt bundle writes shared by the server fns (functions/bundles.ts) and the agent tools.
 */
import { eq, inArray, notInArray } from 'drizzle-orm'
import { db } from '../../db'
import {
  bundleTagAssignments,
  bundleTags,
  promptBundles,
} from '../../db/schema'
import { createLogger } from '../logger'
import { existsSync, unlinkSync } from '../../data-fs'
import type { BundleKind, WildcardMode } from '@/lib/wildcard'
import { normalizeKind, normalizeMode } from '@/lib/wildcard'

const log = createLogger('fn.bundles')

export async function setBundleTags(data: {
  bundleId: number
  tagNames: Array<string>
}) {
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
      db.insert(bundleTagAssignments).values({ bundleId, tagId: tag.id }).run()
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
}

export async function createBundle(data: {
  name: string
  description?: string
  content?: string
  kind?: BundleKind
  wildcardMode?: WildcardMode
}) {
  const result = db
    .insert(promptBundles)
    .values({
      name: data.name.trim(),
      description: data.description,
      content: data.content ?? '',
      kind: normalizeKind(data.kind),
      wildcardMode: normalizeMode(data.wildcardMode),
    })
    .returning()
    .get()
  log.info('create', 'Bundle created', {
    bundleId: result.id,
    name: data.name,
  })
  return result
}

export async function updateBundle(data: {
  id: number
  name?: string
  description?: string
  content?: string
  kind?: BundleKind
  wildcardMode?: WildcardMode
}) {
  const { id, ...updates } = data
  const setValues: Record<string, unknown> = {
    updatedAt: new Date().toISOString(),
  }
  if (updates.name !== undefined) setValues.name = updates.name.trim()
  if (updates.description !== undefined)
    setValues.description = updates.description
  if (updates.content !== undefined) setValues.content = updates.content
  if (updates.kind !== undefined) setValues.kind = normalizeKind(updates.kind)
  if (updates.wildcardMode !== undefined)
    setValues.wildcardMode = normalizeMode(updates.wildcardMode)

  db.update(promptBundles).set(setValues).where(eq(promptBundles.id, id)).run()
  return { success: true }
}

/** Thumbnail image of a bundle (null = automatic / none). */
export async function setBundleThumbnail(data: {
  bundleId: number
  imageId: number | null
}) {
  db.update(promptBundles)
    .set({
      thumbnailImageId: data.imageId,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(promptBundles.id, data.bundleId))
    .run()
  return { success: true }
}

export async function deleteBundle(id: number) {
  log.info('delete', 'Bundle deleted', { bundleId: id })
  const row = db
    .select({ previewPath: promptBundles.previewPath })
    .from(promptBundles)
    .where(eq(promptBundles.id, id))
    .get()
  db.delete(promptBundles).where(eq(promptBundles.id, id)).run()
  // An uploaded preview file belongs to the bundle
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
}
