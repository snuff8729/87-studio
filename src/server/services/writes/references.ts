/**
 * Reference image (Vibe Transfer / Precise Reference) writes shared by the
 * server fns (functions/references.ts) and the agent tools. `projectId`
 * null = Quick Generate.
 */
import { and, asc, eq, isNull } from 'drizzle-orm'
import { db } from '../../db'
import { generatedImages, referenceImages } from '../../db/schema'
import { existsSync, readFileSync } from '../../data-fs'
import {
  deleteReferenceImage,
  generateReferenceThumbnail,
  uploadReferenceImage,
} from '../reference'
import { createLogger } from '../logger'

const log = createLogger('fn.references')

export const MAX_VIBES = 16

export type ReferenceType = 'vibe' | 'precise' | 'snapref'
export type ReferenceRow = typeof referenceImages.$inferSelect

const ownerCondition = (projectId: number | null) =>
  projectId != null
    ? eq(referenceImages.projectId, projectId)
    : isNull(referenceImages.projectId)

/** References of a project (null = Quick Generate) of one type, in order. */
export function referencesOf(projectId: number | null, type?: ReferenceType) {
  return db
    .select()
    .from(referenceImages)
    .where(
      type
        ? and(ownerCondition(projectId), eq(referenceImages.type, type))
        : ownerCondition(projectId),
    )
    .orderBy(
      asc(referenceImages.type),
      asc(referenceImages.sortOrder),
      asc(referenceImages.id),
    )
    .all()
}

export function referenceRow(id: number): ReferenceRow | undefined {
  return db
    .select()
    .from(referenceImages)
    .where(eq(referenceImages.id, id))
    .get()
}

/** Save image bytes as a new reference (vibe count limit checked). */
export async function createReference(data: {
  projectId: number | null
  type: ReferenceType
  image: Buffer
}): Promise<ReferenceRow> {
  if (data.type === 'vibe') {
    if (referencesOf(data.projectId, 'vibe').length >= MAX_VIBES) {
      throw new Error('Maximum 16 vibe images allowed')
    }
  }
  const row = uploadReferenceImage(data.projectId, data.type, data.image)
  await generateReferenceThumbnail(row.filePath, row.thumbnailPath!)
  log.info('upload', 'Reference image uploaded', {
    id: row.id,
    projectId: data.projectId,
    type: data.type,
  })
  return row
}

/** A new reference from a gallery image's file (the file is copied). */
export async function createReferenceFromImage(data: {
  projectId: number | null
  type: ReferenceType
  imageId: number
}): Promise<ReferenceRow> {
  const img = db
    .select({ filePath: generatedImages.filePath })
    .from(generatedImages)
    .where(eq(generatedImages.id, data.imageId))
    .get()
  if (!img) throw new Error('IMAGE_NOT_FOUND')
  if (!existsSync(img.filePath)) throw new Error('IMAGE_FILE_MISSING')
  return createReference({
    projectId: data.projectId,
    type: data.type,
    image: readFileSync(img.filePath),
  })
}

export async function updateReference(data: {
  id: number
  strength?: number
  informationExtracted?: number
  fidelity?: number
  referenceMode?: string
  enabled?: number
  sortOrder?: number
}) {
  const updates: Record<string, unknown> = {
    updatedAt: new Date().toISOString(),
  }

  if (data.strength !== undefined) updates.strength = data.strength
  if (data.informationExtracted !== undefined)
    updates.informationExtracted = data.informationExtracted
  if (data.fidelity !== undefined) updates.fidelity = data.fidelity
  if (data.referenceMode !== undefined)
    updates.referenceMode = data.referenceMode
  if (data.enabled !== undefined) updates.enabled = data.enabled
  if (data.sortOrder !== undefined) updates.sortOrder = data.sortOrder

  // If informationExtracted changed for a vibe, invalidate encoding cache
  if (data.informationExtracted !== undefined) {
    updates.encodedVibePath = null
    updates.encodedModel = null
  }

  return db
    .update(referenceImages)
    .set(updates)
    .where(eq(referenceImages.id, data.id))
    .returning()
    .get()
}

export async function deleteReference(id: number) {
  deleteReferenceImage(id)
  log.info('delete', 'Reference image deleted', { id })
  return { success: true }
}

export async function reorderReferences(data: { orderedIds: Array<number> }) {
  for (let i = 0; i < data.orderedIds.length; i++) {
    db.update(referenceImages)
      .set({ sortOrder: i, updatedAt: new Date().toISOString() })
      .where(eq(referenceImages.id, data.orderedIds[i]))
      .run()
  }
  return { success: true }
}
