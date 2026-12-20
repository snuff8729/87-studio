/**
 * Snapshots + undo adapters of the remaining targets: project scene packs
 * (`pack`), reference images (`reference`), tag bookmarks (`bookmark`,
 * `bookmark-image`) and tournament matches (`match`). Writes go through
 * `services/writes/*`, like the tools.
 */
import { and, asc, eq } from 'drizzle-orm'
import { db } from '../../../db'
import {
  generatedImages,
  projectScenePacks,
  projectScenes,
  tournamentMatches,
} from '../../../db/schema'
import * as packWrites from '../../writes/project-scene-packs'
import * as referenceWrites from '../../writes/references'
import * as bookmarkWrites from '../../writes/tag-bookmarks'
import * as tournamentWrites from '../../writes/tournament'
import { repointTarget } from '../changes'
import { lastLocale } from '../locale'
import { toJson, tr } from '../tools/write-helpers'
import { registerUndoAdapter } from './registry'
import { projectRow, recreateScene, sceneFull } from './project-adapters'
import type { Json, Obj } from '../tools/write-helpers'
import { uniqueSuffixedName } from '@/lib/project-packs'

type Snap = Record<string, Json>
const locale = () => (lastLocale() === 'ko' ? 'ko' : 'en')

function imageExists(id: number | null | undefined): boolean {
  if (id == null) return false
  return !!db
    .select({ id: generatedImages.id })
    .from(generatedImages)
    .where(eq(generatedImages.id, id))
    .get()
}

// ─── pack ───────────────────────────────────────────────────────────────────

export function packRow(id: number) {
  return db
    .select()
    .from(projectScenePacks)
    .where(eq(projectScenePacks.id, id))
    .get()
}

/** Packs of a project in order. */
export function packsOfProject(projectId: number) {
  return db
    .select()
    .from(projectScenePacks)
    .where(eq(projectScenePacks.projectId, projectId))
    .orderBy(asc(projectScenePacks.sortOrder), asc(projectScenePacks.id))
    .all()
}

export function packIndex(id: number): number {
  const p = packRow(id)
  if (!p) return -1
  return packsOfProject(p.projectId).findIndex((r) => r.id === id)
}

/** Scene ids of a pack in order. */
export function packSceneIds(id: number): Array<number> {
  return db
    .select({ id: projectScenes.id })
    .from(projectScenes)
    .where(eq(projectScenes.projectScenePackId, id))
    .orderBy(asc(projectScenes.sortOrder), asc(projectScenes.id))
    .all()
    .map((r) => r.id)
}

export function packSnapshot(id: number): Snap | null {
  const p = packRow(id)
  if (!p) return null
  return { name: p.name, index: packIndex(id) }
}

/** Move a pack to `index` (0-based) with the app's up/down steps. */
export async function movePackToIndex(id: number, index: number) {
  const p = packRow(id)
  if (!p) return
  for (let guard = 0; guard < 500; guard++) {
    const cur = packIndex(id)
    if (cur < 0 || cur === index) return
    await packWrites.reorderProjectScenePack({
      projectId: p.projectId,
      id,
      direction: cur > index ? 'up' : 'down',
    })
    if (packIndex(id) === cur) return
  }
}

async function restorePack(id: number, b: Obj): Promise<void> {
  const p = packRow(id)
  if (!p) throw new Error('Pack not found')
  if (typeof b.name === 'string' && b.name !== p.name)
    await packWrites.renameProjectScenePack({
      projectId: p.projectId,
      id,
      name: b.name,
    })
  if (typeof b.index === 'number') await movePackToIndex(id, b.index)
}

/** Everything a deleted (image-less) pack needs to come back. */
export function packFull(id: number): Snap | null {
  const p = packRow(id)
  if (!p) return null
  return toJson({
    row: p,
    index: packIndex(id),
    scenes: packSceneIds(id).map((sid) => sceneFull(sid)),
  }) as Snap
}

async function recreatePack(before: Obj): Promise<string> {
  const { row, index, scenes } = before as unknown as {
    row: typeof projectScenePacks.$inferSelect
    index: number
    scenes: Array<Obj | null>
  }
  if (!projectRow(row.projectId)) throw new Error('Project not found')
  const name = uniqueSuffixedName(
    row.name,
    packsOfProject(row.projectId).map((p) => p.name),
  )
  const pack = await packWrites.createProjectScenePack({
    projectId: row.projectId,
    name,
  })
  try {
    for (const full of scenes) {
      if (!full) continue
      const sceneRow = (full as { row: { id: number } }).row
      const newId = await recreateScene({
        ...full,
        row: { ...sceneRow, projectScenePackId: pack.id },
      })
      if (newId !== String(sceneRow.id))
        repointTarget('scene', String(sceneRow.id), newId)
    }
    if (index >= 0) await movePackToIndex(pack.id, index)
  } catch (e) {
    await packWrites
      .removeProjectScenePack({ id: pack.id, deleteFiles: false })
      .catch(() => undefined)
    throw e
  }
  return String(pack.id)
}

registerUndoAdapter('pack', {
  snapshot: (id) => Promise.resolve(packSnapshot(Number(id))),
  restore: (id, before) => restorePack(Number(id), before as Obj),
  remove: (id) =>
    packWrites
      .removeProjectScenePack({ id: Number(id), deleteFiles: false })
      .then(() => {}),
  recreate: (before) => recreatePack(before as Obj),
  inUse: (id) =>
    Promise.resolve(
      packSceneIds(Number(id)).length > 0
        ? tr(locale(), 'it has scenes now', '이후에 씬이 생겨서')
        : null,
    ),
})

// ─── reference ──────────────────────────────────────────────────────────────

export function referenceSnapshot(id: number): Snap | null {
  const r = referenceWrites.referenceRow(id)
  if (!r) return null
  return {
    strength: r.strength,
    informationExtracted: r.informationExtracted,
    fidelity: r.fidelity,
    referenceMode: r.referenceMode,
    enabled: r.enabled === 1,
    sortOrder: r.sortOrder,
  }
}

async function restoreReference(id: number, b: Obj): Promise<void> {
  if (!referenceWrites.referenceRow(id)) throw new Error('Reference not found')
  await referenceWrites.updateReference({
    id,
    ...(typeof b.strength === 'number' && { strength: b.strength }),
    ...(typeof b.informationExtracted === 'number' && {
      informationExtracted: b.informationExtracted,
    }),
    ...(typeof b.fidelity === 'number' && { fidelity: b.fidelity }),
    ...(typeof b.referenceMode === 'string' && {
      referenceMode: b.referenceMode,
    }),
    ...(typeof b.enabled === 'boolean' && { enabled: b.enabled ? 1 : 0 }),
    ...(typeof b.sortOrder === 'number' && { sortOrder: b.sortOrder }),
  })
}

registerUndoAdapter('reference', {
  snapshot: (id) => Promise.resolve(referenceSnapshot(Number(id))),
  restore: (id, before) => restoreReference(Number(id), before as Obj),
  remove: (id) => referenceWrites.deleteReference(Number(id)).then(() => {}),
})

// ─── bookmark ───────────────────────────────────────────────────────────────

export function bookmarkSnapshot(id: number): Snap | null {
  const b = bookmarkWrites.bookmarkRow(id)
  if (!b) return null
  return {
    name: b.name,
    memo: b.memo ?? null,
    tags: bookmarkWrites.bookmarkTagNames(id),
    thumbnailImageId: b.thumbnailImageId ?? null,
  }
}

async function restoreBookmark(id: number, b: Obj): Promise<void> {
  if (!bookmarkWrites.bookmarkRow(id)) throw new Error('Bookmark not found')
  const upd: Parameters<typeof bookmarkWrites.updateTagBookmark>[0] = { id }
  if (typeof b.name === 'string') upd.name = b.name
  if ('memo' in b) upd.memo = (b.memo ?? null) as string | null
  if ('thumbnailImageId' in b) {
    const t = (b.thumbnailImageId ?? null) as number | null
    // the image may be gone since: no thumbnail then
    upd.thumbnailImageId =
      t !== null && bookmarkWrites.bookmarkImageRow(t)?.bookmarkId === id
        ? t
        : null
  }
  if (Object.keys(upd).length > 1) await bookmarkWrites.updateTagBookmark(upd)
  if (Array.isArray(b.tags))
    await bookmarkWrites.setBookmarkTags({
      bookmarkId: id,
      tagNames: b.tags as Array<string>,
    })
}

/** Everything a deleted bookmark needs (only gallery images come back). */
export function bookmarkFull(id: number): Snap | null {
  const b = bookmarkWrites.bookmarkRow(id)
  if (!b) return null
  return toJson({
    row: b,
    tags: bookmarkWrites.bookmarkTagNames(id),
    images: bookmarkWrites.bookmarkImagesOf(id),
  }) as Snap
}

async function recreateBookmark(before: Obj): Promise<string> {
  const { row, tags, images } = before as unknown as {
    row: bookmarkWrites.BookmarkRow
    tags: Array<string>
    images: Array<bookmarkWrites.BookmarkImageRow>
  }
  const created = await bookmarkWrites.createTagBookmark({
    name: row.name,
    ...(row.memo !== null && { memo: row.memo }),
  })
  try {
    if (tags.length)
      await bookmarkWrites.setBookmarkTags({
        bookmarkId: created.id,
        tagNames: tags,
      })
    let thumb: number | null = null
    for (const img of images) {
      if (img.source !== 'gallery' || !imageExists(img.galleryImageId))
        continue
      const added = await bookmarkWrites.addBookmarkImageFromGallery({
        bookmarkId: created.id,
        galleryImageId: img.galleryImageId!,
        sortOrder: img.sortOrder ?? undefined,
      })
      if (img.id === row.thumbnailImageId) thumb = added.id
      repointTarget('bookmark-image', String(img.id), String(added.id))
    }
    if (thumb !== null)
      await bookmarkWrites.setBookmarkThumbnail({
        bookmarkId: created.id,
        imageId: thumb,
      })
  } catch (e) {
    await bookmarkWrites.deleteTagBookmark(created.id).catch(() => undefined)
    throw e
  }
  return String(created.id)
}

registerUndoAdapter('bookmark', {
  snapshot: (id) => Promise.resolve(bookmarkSnapshot(Number(id))),
  restore: (id, before) => restoreBookmark(Number(id), before as Obj),
  remove: (id) =>
    bookmarkWrites.deleteTagBookmark(Number(id)).then(() => {}),
  recreate: (before) => recreateBookmark(before as Obj),
  inUse: (id) =>
    Promise.resolve(
      bookmarkWrites.bookmarkImagesOf(Number(id)).length > 0
        ? tr(locale(), 'images were added to it since', '이후에 이미지가 생겨서')
        : null,
    ),
})

// ─── bookmark image ─────────────────────────────────────────────────────────

export function bookmarkImageSnapshot(id: number): Snap | null {
  const r = bookmarkWrites.bookmarkImageRow(id)
  if (!r) return null
  return {
    bookmarkId: r.bookmarkId,
    galleryImageId: r.galleryImageId ?? null,
  }
}

/** A removed gallery-image row of a bookmark (delete undo). */
export function bookmarkImageFull(id: number): Snap | null {
  const r = bookmarkWrites.bookmarkImageRow(id)
  if (!r) return null
  const b = bookmarkWrites.bookmarkRow(r.bookmarkId)
  return toJson({ row: r, wasThumbnail: b?.thumbnailImageId === id }) as Snap
}

async function recreateBookmarkImage(before: Obj): Promise<string> {
  const { row, wasThumbnail } = before as unknown as {
    row: bookmarkWrites.BookmarkImageRow
    wasThumbnail: boolean
  }
  if (!bookmarkWrites.bookmarkRow(row.bookmarkId))
    throw new Error('Bookmark not found')
  if (row.source !== 'gallery' || !imageExists(row.galleryImageId))
    throw new Error('Image not found')
  const added = await bookmarkWrites.addBookmarkImageFromGallery({
    bookmarkId: row.bookmarkId,
    galleryImageId: row.galleryImageId!,
    sortOrder: row.sortOrder ?? undefined,
  })
  if (wasThumbnail)
    await bookmarkWrites.setBookmarkThumbnail({
      bookmarkId: row.bookmarkId,
      imageId: added.id,
    })
  return String(added.id)
}

registerUndoAdapter('bookmark-image', {
  snapshot: (id) => Promise.resolve(bookmarkImageSnapshot(Number(id))),
  restore: () => Promise.reject(new Error('not supported')),
  remove: (id) =>
    bookmarkWrites.removeBookmarkImage(Number(id)).then(() => {}),
  recreate: (before) => recreateBookmarkImage(before as Obj),
})

// ─── tournament match ───────────────────────────────────────────────────────

export function matchSnapshot(id: number): Snap | null {
  const m = db
    .select()
    .from(tournamentMatches)
    .where(eq(tournamentMatches.id, id))
    .get()
  if (!m) return null
  return {
    sceneId: m.projectSceneId,
    image1Id: m.image1Id,
    image2Id: m.image2Id,
    result: m.result,
  }
}

registerUndoAdapter('match', {
  snapshot: (id) => Promise.resolve(matchSnapshot(Number(id))),
  restore: () => Promise.reject(new Error('not supported')),
  remove: (id) => tournamentWrites.removeMatch(Number(id)).then(() => {}),
})

/** Images of a scene (tournament checks). */
export function sceneImageIds(sceneId: number): Array<number> {
  return db
    .select({ id: generatedImages.id })
    .from(generatedImages)
    .where(and(eq(generatedImages.projectSceneId, sceneId)))
    .all()
    .map((r) => r.id)
}
