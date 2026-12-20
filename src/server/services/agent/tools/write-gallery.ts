/**
 * Write tools — gallery image marks and tags (Task 7). Writes go through
 * `services/writes/gallery`; undo adapter `image` in
 * `../undo/library-text-adapters.ts` (tags restored as an exact name set).
 */
import { inArray } from 'drizzle-orm'
import { db } from '../../../db'
import { generatedImages, tags } from '../../../db/schema'
import * as galleryWrites from '../../writes/gallery'
import { imageSnapshot, imageTagNames } from '../undo/library-text-adapters'
import {
  S,
  changeLabel,
  changedKeys,
  defineWriteTool,
  diffEntries,
  fieldLabel,
  intList,
  localeOf,
  pick,
  schema,
  strList,
  tr,
} from './write-helpers'
import { ToolError } from './types'
import type { Json, Locale } from './write-helpers'
import type { ChangeRecordInput, WriteTool } from './write-types'

const imageLabel = (l: Locale, id: number) =>
  `${tr(l, 'Image', '이미지')} #${id}`

function imagesOrThrow(ids: Array<number>) {
  const found = new Set(
    db
      .select({ id: generatedImages.id })
      .from(generatedImages)
      .where(inArray(generatedImages.id, ids))
      .all()
      .map((r) => r.id),
  )
  const missing = ids.filter((id) => !found.has(id))
  if (missing.length)
    throw new ToolError(
      `Unknown image ids: ${missing.join(', ')} (find images with view_images or query)`,
    )
}

const imagesTarget = (l: Locale, ids: Array<number>) =>
  ids.length === 1
    ? imageLabel(l, ids[0])
    : tr(l, `${ids.length} images`, `이미지 ${ids.length}장`)

const href = (ids: Array<number>) =>
  ids.length === 1 ? `?imageDetail=${ids[0]}` : '/gallery'

const setImages = defineWriteTool({
  name: 'set_images',
  description:
    'Set favorite / rating (1–5, null = none) / memo (null = none) of gallery images.',
  parameters: schema(
    {
      imageIds: S.ints('Gallery image ids'),
      favorite: { type: 'boolean' },
      rating: { type: ['integer', 'null'], minimum: 1, maximum: 5 },
      memo: { type: ['string', 'null'] },
    },
    ['imageIds'],
  ),
  grade: 'write',
  planKind: 'gallery',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const ids = intList(o, 'imageIds')
    imagesOrThrow(ids)
    const next: Record<string, Json> = {}
    if (o.favorite !== undefined) {
      if (typeof o.favorite !== 'boolean')
        throw new ToolError('"favorite" must be true or false')
      next.isFavorite = o.favorite
    }
    if (o.rating !== undefined) {
      const r = o.rating
      if (
        r !== null &&
        (!Number.isInteger(r) || (r as number) < 1 || (r as number) > 5)
      )
        throw new ToolError('"rating" must be 1–5 or null')
      next.rating = r as number | null
    }
    if (o.memo !== undefined) {
      if (o.memo !== null && typeof o.memo !== 'string')
        throw new ToolError('"memo" must be a string or null')
      next.memo = o.memo === '' ? null : (o.memo)
    }
    if (Object.keys(next).length === 0)
      throw new ToolError('Nothing to change: pass favorite, rating or memo')
    const rows = ids.map((id) => {
      const cur = imageSnapshot(id) ?? {}
      const keys = changedKeys(pick(cur, Object.keys(next)), next)
      return { id, keys, before: pick(cur, keys), after: pick(next, keys) }
    })
    const changed = rows.filter((r) => r.keys.length)
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target: imagesTarget(l, ids),
        summary: Object.keys(next)
          .map((k) => fieldLabel(l, k))
          .join(', '),
        href: href(ids),
      },
      entries: rows.flatMap((r) =>
        diffEntries(l, r.before, r.after, imageLabel(l, r.id)),
      ),
      note: changed.length ? undefined : tr(l, 'No change', '바뀌는 것 없음'),
      run: async () => {
        for (const r of changed) {
          await galleryWrites.updateImage({
            id: r.id,
            ...('isFavorite' in r.after && {
              isFavorite: r.after.isFavorite ? 1 : 0,
            }),
            ...('rating' in r.after && {
              rating: r.after.rating as number | null,
            }),
            ...('memo' in r.after && { memo: r.after.memo as string | null }),
          })
        }
        const changes: Array<ChangeRecordInput> = changed.map((r) => ({
          targetType: 'image',
          targetId: String(r.id),
          targetLabel: changeLabel(
            imageLabel(l, r.id),
            r.keys.map((k) => fieldLabel(l, k)),
          ),
          op: 'update',
          before: r.before,
          after: r.after,
          undoable: true,
        }))
        return {
          llm: { ok: true, updated: changed.map((r) => r.id) },
          changes,
        }
      },
    })
  },
})

const norm = (s: string) => s.trim().toLowerCase()

const tagImages = defineWriteTool({
  name: 'tag_images',
  description:
    "Add and/or remove the user's gallery tags (manual labels, not prompt tags) on images. Tags are lower-cased; missing tags are created.",
  parameters: schema(
    {
      imageIds: S.ints('Gallery image ids'),
      add: S.strs('Tag names to add'),
      remove: S.strs('Tag names to remove'),
    },
    ['imageIds'],
  ),
  grade: 'write',
  planKind: 'gallery',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const ids = intList(o, 'imageIds')
    imagesOrThrow(ids)
    const add = [
      ...new Set((strList(o, 'add') ?? []).map(norm).filter(Boolean)),
    ]
    const remove = [
      ...new Set((strList(o, 'remove') ?? []).map(norm).filter(Boolean)),
    ]
    if (add.length === 0 && remove.length === 0)
      throw new ToolError('Pass "add" and/or "remove" tag names')
    const rows = ids.map((id) => {
      const cur = imageTagNames(id)
      const next = [
        ...new Set([...cur.filter((t) => !remove.includes(t)), ...add]),
      ].sort()
      return {
        id,
        cur,
        next,
        changed: JSON.stringify(cur) !== JSON.stringify(next),
      }
    })
    const changed = rows.filter((r) => r.changed)
    const label = fieldLabel(l, 'tags')
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target: imagesTarget(l, ids),
        summary: [
          ...add.map((t) => `+${t}`),
          ...remove.map((t) => `−${t}`),
        ].join(' '),
        href: href(ids),
      },
      entries: changed.map((r) => ({
        label: `${imageLabel(l, r.id)} · ${label}`,
        before: r.cur.join(', ') || null,
        after: r.next.join(', ') || null,
      })),
      note: changed.length ? undefined : tr(l, 'No change', '바뀌는 것 없음'),
      run: async () => {
        if (changed.length) {
          const removeIds = remove.length
            ? db
                .select({ id: tags.id })
                .from(tags)
                .where(inArray(tags.name, remove))
                .all()
                .map((r) => r.id)
            : []
          await galleryWrites.bulkUpdateImageTags({
            imageIds: changed.map((r) => r.id),
            addTagNames: add,
            removeTagIds: removeIds,
          })
        }
        const changes: Array<ChangeRecordInput> = changed.map((r) => ({
          targetType: 'image',
          targetId: String(r.id),
          targetLabel: changeLabel(imageLabel(l, r.id), [label]),
          op: 'update',
          before: { tags: r.cur },
          after: { tags: imageTagNames(r.id) },
          undoable: true,
        }))
        return {
          llm: { ok: true, updated: changed.map((r) => r.id) },
          changes,
        }
      },
    })
  },
})

export const GALLERY_WRITE_TOOLS: Array<WriteTool> = [setImages, tagImages]
