/**
 * Snapshots + undo adapters of Task 7 targets: bundle, style, image (gallery
 * marks + tags) and quick (browser state; targetId = JSON of the touched
 * fields). Writes go through `services/writes/*` / the client channel.
 */
import { count, eq, inArray, like, or } from 'drizzle-orm'
import { db } from '../../../db'
import {
  bundleTagAssignments,
  bundleTags,
  characterSceneOverrides,
  characters,
  generatedImages,
  imageBundles,
  imageStyles,
  imageTags,
  projectScenes,
  projects,
  promptBundles,
  styles,
  tags,
} from '../../../db/schema'
import * as bundleWrites from '../../writes/bundles'
import * as galleryWrites from '../../writes/gallery'
import * as projectWrites from '../../writes/projects'
import * as sceneWrites from '../../writes/project-scenes'
import * as styleWrites from '../../writes/styles'
import { requestClientAction } from '../client-channel'
import { lastLocale } from '../locale'
import {
  applyMap,
  flat,
  parseObj,
  toJson,
  tr,
  unflat,
} from '../tools/write-helpers'
import { registerUndoAdapter } from './registry'
import type { Json, Obj } from '../tools/write-helpers'
import type { QuickFields, QuickSnapshot } from '@/lib/agent/client-actions'
import type { StyleChoice } from '@/lib/styles'
import type { WildcardMode } from '@/lib/wildcard'
import { parseLoras } from '@/lib/loras'
import { parseStyleParams, sanitizeStyleEngine } from '@/lib/style-bundles'
import {
  parseSceneStyle,
  removeStyleId,
  sanitizeStyleChoice,
} from '@/lib/styles'

type Snap = Record<string, Json>
const locale = () => (lastLocale() === 'ko' ? 'ko' : 'en')

// ─── bundle ─────────────────────────────────────────────────────────────────

export function bundleRow(id: number) {
  return db.select().from(promptBundles).where(eq(promptBundles.id, id)).get()
}

export function bundleSnapshot(id: number): Snap | null {
  const b = bundleRow(id)
  if (!b) return null
  return {
    name: b.name,
    description: b.description ?? null,
    content: b.content,
    kind: b.kind,
    wildcardMode: b.wildcardMode,
    tags: bundleTagNames(id),
    thumbnailImageId: b.thumbnailImageId ?? null,
  }
}

export function bundleTagNames(id: number): Array<string> {
  return db
    .select({ name: bundleTags.name })
    .from(bundleTagAssignments)
    .innerJoin(bundleTags, eq(bundleTagAssignments.tagId, bundleTags.id))
    .where(eq(bundleTagAssignments.bundleId, id))
    .all()
    .map((r) => r.name)
    .sort()
}

/** A gallery image still exists (thumbnails / links to put back). */
export function imageExists(id: number): boolean {
  return !!db
    .select({ id: generatedImages.id })
    .from(generatedImages)
    .where(eq(generatedImages.id, id))
    .get()
}

export function bundleImageCount(id: number): number {
  return (
    db
      .select({ n: count() })
      .from(imageBundles)
      .where(eq(imageBundles.bundleId, id))
      .get()?.n ?? 0
  )
}

/** Where prompt text references `@{bundle:<name>` (project/scene/style/…). */
export function bundleReferenced(name: string): boolean {
  const pat = `%@{bundle:${name}%`
  const hit = (n: number | undefined) => (n ?? 0) > 0
  return (
    hit(
      db
        .select({ n: count() })
        .from(projects)
        .where(
          or(
            like(projects.generalPrompt, pat),
            like(projects.negativePrompt, pat),
          ),
        )
        .get()?.n,
    ) ||
    hit(
      db
        .select({ n: count() })
        .from(characters)
        .where(
          or(
            like(characters.charPrompt, pat),
            like(characters.charNegative, pat),
          ),
        )
        .get()?.n,
    ) ||
    hit(
      db
        .select({ n: count() })
        .from(projectScenes)
        .where(like(projectScenes.placeholders, pat))
        .get()?.n,
    ) ||
    hit(
      db
        .select({ n: count() })
        .from(characterSceneOverrides)
        .where(
          or(
            like(characterSceneOverrides.placeholders, pat),
            like(characterSceneOverrides.replacePrompt, pat),
          ),
        )
        .get()?.n,
    ) ||
    hit(
      db
        .select({ n: count() })
        .from(styles)
        .where(or(like(styles.prompt, pat), like(styles.negative, pat)))
        .get()?.n,
    ) ||
    hit(
      db
        .select({ n: count() })
        .from(promptBundles)
        .where(like(promptBundles.content, pat))
        .get()?.n,
    )
  )
}

export function bundleInUse(id: number): string | null {
  const b = bundleRow(id)
  if (!b) return null
  if (bundleImageCount(id) > 0)
    return tr(locale(), 'images use it now', '이후에 이미지가 생겨서')
  if (bundleReferenced(b.name))
    return tr(
      locale(),
      'a prompt references it now',
      '프롬프트에서 쓰고 있어서',
    )
  return null
}

async function restoreBundle(id: number, b: Obj): Promise<void> {
  await bundleWrites.updateBundle({
    id,
    ...('name' in b && { name: String(b.name) }),
    ...('description' in b && {
      description: (b.description ?? null) as unknown as string,
    }),
    ...('content' in b && { content: String(b.content ?? '') }),
    ...('wildcardMode' in b && {
      wildcardMode: b.wildcardMode as WildcardMode,
    }),
    ...('kind' in b && { kind: b.kind as 'text' | 'wildcard' }),
  })
  if ('tags' in b && Array.isArray(b.tags))
    await bundleWrites.setBundleTags({
      bundleId: id,
      tagNames: b.tags as Array<string>,
    })
  if ('thumbnailImageId' in b)
    await bundleWrites.setBundleThumbnail({
      bundleId: id,
      imageId: (b.thumbnailImageId ?? null) as number | null,
    })
}

async function recreateBundle(before: Obj): Promise<string> {
  const { row, tags: tagNames } = before as unknown as {
    row: typeof promptBundles.$inferSelect
    tags: Array<string>
  }
  const created = await bundleWrites.createBundle({
    name: row.name,
    ...(row.description !== null && { description: row.description }),
    content: row.content,
    kind: row.kind as 'text' | 'wildcard',
    wildcardMode: row.wildcardMode as WildcardMode,
    negative: row.negative,
    ...(row.styleParams !== null && {
      styleParams: parseStyleParams(row.styleParams),
    }),
    loras: parseLoras(row.loras),
  })
  if (tagNames.length)
    await bundleWrites.setBundleTags({ bundleId: created.id, tagNames })
  if (row.thumbnailImageId !== null && imageExists(row.thumbnailImageId))
    await bundleWrites.setBundleThumbnail({
      bundleId: created.id,
      imageId: row.thumbnailImageId,
    })
  return String(created.id)
}

registerUndoAdapter('bundle', {
  snapshot: (id) => Promise.resolve(bundleSnapshot(Number(id))),
  restore: (id, before) => restoreBundle(Number(id), before as Obj),
  remove: (id) => bundleWrites.deleteBundle(Number(id)).then(() => {}),
  recreate: (before) => recreateBundle(before as Obj),
  inUse: (id) => Promise.resolve(bundleInUse(Number(id))),
})

// ─── style ──────────────────────────────────────────────────────────────────

export function styleRow(id: number) {
  return db.select().from(styles).where(eq(styles.id, id)).get()
}

export function styleSnapshot(id: number): Snap | null {
  const s = styleRow(id)
  if (!s) return null
  return {
    name: s.name,
    engine: s.engine,
    prompt: s.prompt,
    negative: s.negative,
    ...flat('params', parseStyleParams(s.params) as Obj),
    loras: toJson(parseLoras(s.loras)),
    thumbnailImageId: s.thumbnailImageId ?? null,
  }
}

export function styleImageCount(id: number): number {
  return (
    db
      .select({ n: count() })
      .from(imageStyles)
      .where(eq(imageStyles.styleId, id))
      .get()?.n ?? 0
  )
}

export function styleInUse(id: number): string | null {
  if (styleImageCount(id) > 0)
    return tr(locale(), 'images use it now', '이후에 이미지가 생겨서')
  const u = styleWrites.styleUsage(id)
  if (u.projectIds.length || u.sceneIds.length)
    return tr(
      locale(),
      'a project or scene uses it now',
      '프로젝트·씬에서 쓰고 있어서',
    )
  return null
}

async function restoreStyle(id: number, b: Obj): Promise<void> {
  const params = unflat('params', b)
  await styleWrites.updateStyle({
    id,
    ...('engine' in b && { engine: sanitizeStyleEngine(b.engine) }),
    ...('name' in b && { name: String(b.name) }),
    ...('prompt' in b && { prompt: String(b.prompt ?? '') }),
    ...('negative' in b && { negative: String(b.negative ?? '') }),
    ...(params && {
      params: applyMap(
        parseStyleParams(styleRow(id)?.params) as Record<string, unknown>,
        params,
      ),
    }),
    ...('loras' in b && { loras: parseLoras(JSON.stringify(b.loras ?? [])) }),
    ...('thumbnailImageId' in b && {
      thumbnailImageId: (b.thumbnailImageId ?? null) as number | null,
    }),
  })
}

/** Projects / scenes whose choice included a style (delete undo). */
export function styleUsageSnapshot(id: number) {
  const u = styleWrites.styleUsage(id)
  return {
    projects: u.projectIds.map((pid) => ({
      id: pid,
      choice: sanitizeStyleChoice(
        parseObj(
          db
            .select({ parameters: projects.parameters })
            .from(projects)
            .where(eq(projects.id, pid))
            .get()?.parameters,
        ).style,
      ),
    })),
    scenes: u.sceneIds.map((sid) => ({
      id: sid,
      choice: parseSceneStyle(
        db
          .select({ style: projectScenes.style })
          .from(projectScenes)
          .where(eq(projectScenes.id, sid))
          .get()?.style,
      ),
    })),
  }
}

const sameChoice = (a: StyleChoice | null, b: StyleChoice | null) =>
  JSON.stringify(a) === JSON.stringify(b)

/** The recorded choice with the old style id swapped for the new one. */
const swapId = (c: StyleChoice, oldId: number, newId: number): StyleChoice =>
  sanitizeStyleChoice({
    ...c,
    ids: c.ids.map((i) => (i === oldId ? newId : i)),
  })

async function recreateStyle(before: Obj): Promise<string> {
  const { row, usage } = before as unknown as {
    row: typeof styles.$inferSelect
    usage: ReturnType<typeof styleUsageSnapshot>
  }
  const created = await styleWrites.createStyle({
    name: row.name,
    engine: sanitizeStyleEngine(row.engine),
    prompt: row.prompt,
    negative: row.negative,
    params: parseStyleParams(row.params),
    loras: parseLoras(row.loras),
  })
  // Put the style back where it was chosen — only where nothing changed since
  for (const p of usage.projects) {
    const cur = db
      .select({ parameters: projects.parameters })
      .from(projects)
      .where(eq(projects.id, p.id))
      .get()
    if (!cur) continue
    const params = parseObj(cur.parameters)
    const now = sanitizeStyleChoice(params.style)
    if (!sameChoice(now, removeStyleId(p.choice, row.id))) continue
    await projectWrites.updateProject({
      id: p.id,
      parameters: JSON.stringify({
        ...params,
        style: swapId(p.choice, row.id, created.id),
      }),
    })
  }
  for (const s of usage.scenes) {
    const cur = db
      .select({ style: projectScenes.style })
      .from(projectScenes)
      .where(eq(projectScenes.id, s.id))
      .get()
    if (!cur || !s.choice) continue
    if (
      !sameChoice(parseSceneStyle(cur.style), removeStyleId(s.choice, row.id))
    )
      continue
    await sceneWrites.updateSceneStyle({
      sceneId: s.id,
      style: swapId(s.choice, row.id, created.id),
    })
  }
  return String(created.id)
}

registerUndoAdapter('style', {
  snapshot: (id) => Promise.resolve(styleSnapshot(Number(id))),
  restore: (id, before) => restoreStyle(Number(id), before as Obj),
  remove: (id) => styleWrites.deleteStyle({ id: Number(id) }).then(() => {}),
  recreate: (before) => recreateStyle(before as Obj),
  inUse: (id) => Promise.resolve(styleInUse(Number(id))),
})

// ─── image ──────────────────────────────────────────────────────────────────

export function imageTagNames(id: number): Array<string> {
  return db
    .select({ name: tags.name })
    .from(imageTags)
    .innerJoin(tags, eq(imageTags.tagId, tags.id))
    .where(eq(imageTags.imageId, id))
    .all()
    .map((r) => r.name)
    .sort()
}

export function imageSnapshot(id: number): Snap | null {
  const img = db
    .select()
    .from(generatedImages)
    .where(eq(generatedImages.id, id))
    .get()
  if (!img) return null
  return {
    isFavorite: img.isFavorite === 1,
    rating: img.rating ?? null,
    memo: img.memo ?? null,
    tags: imageTagNames(id),
  }
}

/** Make an image's tag set equal to `names` (add/remove the difference). */
export async function setImageTags(
  id: number,
  names: Array<string>,
): Promise<void> {
  const cur = imageTagNames(id)
  const add = names.filter((n) => !cur.includes(n))
  const removeNames = cur.filter((n) => !names.includes(n))
  const removeIds = removeNames.length
    ? db
        .select({ id: tags.id })
        .from(tags)
        .where(inArray(tags.name, removeNames))
        .all()
        .map((r) => r.id)
    : []
  if (add.length || removeIds.length) {
    await galleryWrites.bulkUpdateImageTags({
      imageIds: [id],
      addTagNames: add,
      removeTagIds: removeIds,
    })
  }
}

async function restoreImage(id: number, b: Obj): Promise<void> {
  const upd: Parameters<typeof galleryWrites.updateImage>[0] = { id }
  if ('isFavorite' in b) upd.isFavorite = b.isFavorite ? 1 : 0
  if ('rating' in b) upd.rating = (b.rating ?? null) as number | null
  if ('memo' in b) upd.memo = (b.memo ?? null) as string | null
  if (Object.keys(upd).length > 1) await galleryWrites.updateImage(upd)
  if ('tags' in b && Array.isArray(b.tags))
    await setImageTags(id, b.tags as Array<string>)
}

registerUndoAdapter('image', {
  snapshot: (id) => Promise.resolve(imageSnapshot(Number(id))),
  restore: (id, before) => restoreImage(Number(id), before as Obj),
})

// ─── quick (browser state) ──────────────────────────────────────────────────

registerUndoAdapter('quick', {
  async snapshot(id) {
    const fields = JSON.parse(id) as QuickFields
    const { after } = await requestClientAction({ type: 'quick.read', fields })
    return after
  },
  async restore(_id, before) {
    await requestClientAction({
      type: 'quick.restore',
      state: (before ?? {}) as QuickSnapshot,
    })
  },
})
