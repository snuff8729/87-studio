/**
 * Write tools — project scene packs, scene order / thumbnail, style
 * duplicate, reference images, tag bookmarks and tournament matches. Writes
 * go through `services/writes/*`; undo adapters live in
 * `../undo/misc-adapters.ts` (pack / reference / bookmark / bookmark-image /
 * match) and `../undo/project-adapters.ts` (scene).
 */
import { asc, count, eq, inArray } from 'drizzle-orm'
import { db } from '../../../db'
import { generatedImages, projectScenes, styles } from '../../../db/schema'
import * as packWrites from '../../writes/project-scene-packs'
import * as sceneWrites from '../../writes/project-scenes'
import * as referenceWrites from '../../writes/references'
import * as styleWrites from '../../writes/styles'
import * as bookmarkWrites from '../../writes/tag-bookmarks'
import * as tournamentWrites from '../../writes/tournament'
import {
  bookmarkFull,
  bookmarkImageFull,
  bookmarkImageSnapshot,
  bookmarkSnapshot,
  matchSnapshot,
  movePackToIndex,
  packFull,
  packRow,
  packSceneIds,
  packSnapshot,
  packsOfProject,
  referenceSnapshot,
} from '../undo/misc-adapters'
import {
  moveToIndex,
  sceneIndex,
  sceneInfo,
  sceneSnapshot,
} from '../undo/project-adapters'
import { styleRow, styleSnapshot } from '../undo/library-text-adapters'
import { bookmarkList, referenceOwnerArg } from './read-misc'
import { projectOrThrow } from './write-project'
import {
  S,
  changeLabel,
  changedKeys,
  defineWriteTool,
  diffEntries,
  fieldLabel,
  intList,
  kindLabel,
  localeOf,
  optName,
  optText,
  pick,
  reqInt,
  reqName,
  resolveRef,
  schema,
  strList,
  toJson,
  tr,
  unknownRef,
  withoutIndex,
  writeError,
} from './write-helpers'
import { ToolError } from './types'
import type { Json, Locale, Obj } from './write-helpers'
import type { ToolCtx } from './types'
import type { ChangeRecordInput, WriteTool } from './write-types'
import type { ChangedTarget, TargetType } from '@/lib/agent/types'
import { isNameTaken } from '@/lib/project-packs'

const noChange = (l: Locale) => tr(l, 'No change', '바뀌는 것 없음')

/** One flat update record (only the keys that change). */
function update(
  type: TargetType,
  targetId: string,
  target: string,
  l: Locale,
  cur: Record<string, Json>,
  next: Record<string, Json>,
) {
  const keys = changedKeys(pick(cur, Object.keys(next)), next)
  const before = pick(cur, keys)
  const after = pick(next, keys)
  const record: ChangeRecordInput | null = keys.length
    ? {
        targetType: type,
        targetId,
        targetLabel: changeLabel(
          target,
          keys.map((k) => fieldLabel(l, k)),
        ),
        op: 'update',
        before,
        after,
        undoable: true,
      }
    : null
  return { keys, before, after, record }
}

function imagesInScenes(sceneIds: Array<number>): number {
  if (sceneIds.length === 0) return 0
  return (
    db
      .select({ n: count() })
      .from(generatedImages)
      .where(inArray(generatedImages.projectSceneId, sceneIds))
      .get()?.n ?? 0
  )
}

// ─── packs ──────────────────────────────────────────────────────────────────

const workspaceHref = (projectId: number) => `/workspace/${projectId}`

function packOrThrow(id: number, ctx: ToolCtx) {
  const p = packRow(id)
  if (p) return p
  const pid = ctx.screen?.projectId
  throw unknownRef(
    'pack id',
    id,
    pid ? packsOfProject(pid).map((r) => ({ id: r.id, name: r.name })) : [],
  )
}

function assertFreePackName(
  projectId: number,
  name: string,
  exceptId?: number,
) {
  const others = packsOfProject(projectId)
    .filter((p) => p.id !== exceptId)
    .map((p) => p.name)
  if (isNameTaken(name, others))
    throw new ToolError(
      `A pack named "${name}" already exists in this project — pick another name`,
    )
}

const PACK_ERRORS = {
  DUPLICATE_PACK_NAME: 'A pack with that name already exists in this project',
}

const createPack = defineWriteTool({
  name: 'create_pack',
  description:
    'Add an empty scene pack (a group of scenes) to a project, at the end. Pack names are unique within the project. Add scenes to it with add_scene (packId) or move_scenes. Returns the new packId.',
  parameters: schema(
    { projectId: S.int('Project id'), name: S.str('Pack name') },
    ['projectId', 'name'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const projectId = reqInt(o, 'projectId')
    const p = projectOrThrow(projectId)
    const name = reqName(o, 'name')
    assertFreePackName(projectId, name)
    const target = kindLabel(l, 'pack', name)
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target,
        summary: kindLabel(l, 'project', p.name),
        href: workspaceHref(projectId),
      },
      entries: [{ label: fieldLabel(l, 'name'), before: null, after: name }],
      run: async () => {
        let row
        try {
          row = await packWrites.createProjectScenePack({ projectId, name })
        } catch (e) {
          throw writeError(e, PACK_ERRORS)
        }
        return {
          llm: { ok: true, packId: row.id, name: row.name },
          changes: [
            {
              targetType: 'pack' as const,
              targetId: String(row.id),
              targetLabel: target,
              op: 'create' as const,
              before: null,
              after: withoutIndex(packSnapshot(row.id)),
              undoable: true,
            },
          ],
          broadcast: [{ type: 'pack' as const, id: String(row.id), projectId }],
        }
      },
    })
  },
})

const updatePack = defineWriteTool({
  name: 'update_pack',
  description:
    "Rename a project scene pack (newName) and/or move it to another position among the project's packs (position: 0 = first). The pack order is the order of the scene rail, the board and generation.",
  parameters: schema(
    {
      packId: S.int('Pack id (see get_project packs)'),
      newName: S.str('New pack name'),
      position: S.int('New 0-based position among the packs'),
    },
    ['packId'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const pack = packOrThrow(reqInt(o, 'packId'), ctx)
    const next: Record<string, Json> = {}
    const newName = optName(o, 'newName')
    if (newName !== undefined) {
      if (newName !== pack.name)
        assertFreePackName(pack.projectId, newName, pack.id)
      next.name = newName
    }
    if (o.position !== undefined && o.position !== null) {
      const n = packsOfProject(pack.projectId).length
      next.index = Math.max(0, Math.min(n - 1, reqInt(o, 'position')))
    }
    if (Object.keys(next).length === 0)
      throw new ToolError('Nothing to change: pass newName and/or position')
    const target = kindLabel(l, 'pack', pack.name)
    const u = update(
      'pack',
      String(pack.id),
      target,
      l,
      packSnapshot(pack.id) ?? {},
      next,
    )
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: u.keys.map((k) => fieldLabel(l, k)).join(', '),
        href: workspaceHref(pack.projectId),
      },
      entries: diffEntries(l, u.before, u.after),
      note: u.keys.length ? undefined : noChange(l),
      run: async () => {
        if ('name' in u.after) {
          try {
            await packWrites.renameProjectScenePack({
              projectId: pack.projectId,
              id: pack.id,
              name: String(u.after.name),
            })
          } catch (e) {
            throw writeError(e, PACK_ERRORS)
          }
        }
        if (typeof u.after.index === 'number')
          await movePackToIndex(pack.id, u.after.index)
        return {
          llm: { ok: true, packId: pack.id, changed: u.keys },
          changes: u.record ? [u.record] : [],
          broadcast: [
            {
              type: 'pack' as const,
              id: String(pack.id),
              projectId: pack.projectId,
            },
          ],
        }
      },
    })
  },
})

const deletePack = defineWriteTool({
  name: 'delete_pack',
  description:
    "Delete a project scene pack with all its scenes. Image files stay on disk, but the scenes' images disappear from the gallery — deleting a pack whose scenes have images cannot be undone (the user is always asked). A pack without images can be undone.",
  parameters: schema({ packId: S.int('Pack id') }, ['packId']),
  grade: 'delete',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const pack = packOrThrow(reqInt(o, 'packId'), ctx)
    const sceneIds = packSceneIds(pack.id)
    const images = imagesInScenes(sceneIds)
    const target = kindLabel(l, 'pack', pack.name)
    return Promise.resolve({
      display: {
        verb: 'delete' as const,
        target,
        summary: tr(
          l,
          `${sceneIds.length} scenes · ${images} images`,
          `씬 ${sceneIds.length}개 · 이미지 ${images}장`,
        ),
      },
      entries: [
        {
          label: target,
          before: tr(l, `${sceneIds.length} scenes`, `씬 ${sceneIds.length}개`),
          after: null,
        },
      ],
      irreversible: images > 0,
      ...(images > 0 && {
        irreversibleReason: tr(
          l,
          `${images} images disappear from the gallery (files stay) · can't be undone`,
          `이미지 ${images}장이 갤러리에서 사라져요 (파일은 남음) · 되돌릴 수 없음`,
        ),
      }),
      run: async () => {
        const full = images === 0 ? packFull(pack.id) : null
        // Never delete image files (spec §5.3)
        await packWrites.removeProjectScenePack({
          id: pack.id,
          projectId: pack.projectId,
          deleteFiles: false,
        })
        return {
          llm: {
            ok: true,
            deleted: pack.id,
            scenesDeleted: sceneIds.length,
            imagesRemovedFromGallery: images,
          },
          changes: [
            {
              targetType: 'pack' as const,
              targetId: String(pack.id),
              targetLabel: target,
              op: 'delete' as const,
              before: full,
              after: null,
              undoable: images === 0,
            },
          ],
          broadcast: [
            {
              type: 'pack' as const,
              id: String(pack.id),
              projectId: pack.projectId,
            },
          ],
        }
      },
    })
  },
})

// ─── scene order / thumbnail ────────────────────────────────────────────────

function sceneOrThrow(id: number) {
  const info = sceneInfo(id)
  if (info) return info
  const list = db
    .select({ id: projectScenes.id, name: projectScenes.name })
    .from(projectScenes)
    .orderBy(asc(projectScenes.id))
    .limit(11)
    .all()
  throw unknownRef('scene id', id, list)
}

const reorderScene = defineWriteTool({
  name: 'reorder_scene',
  description:
    'Move a scene to another position inside its own pack (position: 0 = first). To move scenes to another pack use move_scenes.',
  parameters: schema(
    {
      sceneId: S.int('Scene id'),
      position: S.int('New 0-based position inside the pack'),
    },
    ['sceneId', 'position'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const info = sceneOrThrow(reqInt(o, 'sceneId'))
    const n = packSceneIds(info.scene.projectScenePackId).length
    const index = Math.max(0, Math.min(n - 1, reqInt(o, 'position')))
    const target = kindLabel(l, 'scene', info.scene.name)
    const u = update(
      'scene',
      String(info.scene.id),
      target,
      l,
      { index: sceneIndex(info.scene.id) },
      { index },
    )
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: fieldLabel(l, 'index'),
        href: `/workspace/${info.projectId}?scene=${info.scene.id}`,
      },
      entries: u.keys.length
        ? [
            {
              label: fieldLabel(l, 'index'),
              before: String(Number(u.before.index) + 1),
              after: String(index + 1),
            },
          ]
        : [],
      note: u.keys.length ? undefined : noChange(l),
      run: async () => {
        if (u.keys.length)
          await moveToIndex(info.projectId, info.scene.id, index)
        return {
          llm: {
            ok: true,
            sceneId: info.scene.id,
            position: sceneIndex(info.scene.id),
          },
          changes: u.record ? [u.record] : [],
          broadcast: [
            {
              type: 'scene' as const,
              id: String(info.scene.id),
              projectId: info.projectId,
            },
          ],
        }
      },
    })
  },
})

const setSceneThumbnail = defineWriteTool({
  name: 'set_scene_thumbnail',
  description:
    "Pin one of a scene's own images as the scene's thumbnail (scene rail / board), or imageId null = automatic (the newest image).",
  parameters: schema(
    {
      sceneId: S.int('Scene id'),
      imageId: {
        type: ['integer', 'null'],
        description: 'A gallery image id of this scene; null = automatic',
      },
    },
    ['sceneId', 'imageId'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const info = sceneOrThrow(reqInt(o, 'sceneId'))
    const imageId = o.imageId === null ? null : reqInt(o, 'imageId')
    if (imageId !== null) {
      const img = db
        .select({ sceneId: generatedImages.projectSceneId })
        .from(generatedImages)
        .where(eq(generatedImages.id, imageId))
        .get()
      if (img?.sceneId !== info.scene.id) {
        const list = db
          .select({ id: generatedImages.id })
          .from(generatedImages)
          .where(eq(generatedImages.projectSceneId, info.scene.id))
          .limit(11)
          .all()
          .map((r) => ({ id: r.id, name: `image #${r.id}` }))
        throw unknownRef('image id (of this scene)', imageId, list)
      }
    }
    const target = kindLabel(l, 'scene', info.scene.name)
    const u = update(
      'scene',
      String(info.scene.id),
      target,
      l,
      sceneSnapshot(info.scene.id) ?? {},
      { thumbnailImageId: imageId },
    )
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: fieldLabel(l, 'thumbnailImageId'),
        href: `/workspace/${info.projectId}?scene=${info.scene.id}`,
      },
      entries: diffEntries(l, u.before, u.after),
      note: u.keys.length ? undefined : noChange(l),
      run: async () => {
        if (u.keys.length) {
          await sceneWrites.updateProjectScene({
            id: info.scene.id,
            thumbnailImageId: imageId,
          })
        }
        return {
          llm: { ok: true, sceneId: info.scene.id, thumbnailImageId: imageId },
          changes: u.record ? [u.record] : [],
          broadcast: [
            {
              type: 'scene' as const,
              id: String(info.scene.id),
              projectId: info.projectId,
            },
          ],
        }
      },
    })
  },
})

// ─── style duplicate ────────────────────────────────────────────────────────

const duplicateStyle = defineWriteTool({
  name: 'duplicate_style',
  description:
    'Copy a style (by "id" or "name") as "<name> (Copy)" — prompt, negative, settings, LoRAs and engine (not the thumbnail). Returns the new styleId; edit it with update_style.',
  parameters: schema({ id: S.int('Style id'), name: S.str('Style name') }),
  grade: 'write',
  planKind: 'style',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const ref = o.id ?? o.name
    if (ref === undefined) throw new ToolError('Pass the style "id" or "name"')
    const rows = db
      .select({ id: styles.id, name: styles.name })
      .from(styles)
      .all()
    const hit = resolveRef('style', ref, rows)
    const s = styleRow(hit.id)
    if (!s) throw new ToolError('Style not found')
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target: kindLabel(l, 'style', `${s.name} (Copy)`),
        summary: tr(l, `copy of "${s.name}"`, `"${s.name}" 복제`),
        href: `/styles?style=${s.id}`,
      },
      entries: diffEntries(l, {}, { prompt: s.prompt, negative: s.negative }),
      run: async () => {
        const row = await styleWrites.duplicateStyle({ id: s.id })
        return {
          llm: { ok: true, styleId: row.id, name: row.name },
          changes: [
            {
              targetType: 'style' as const,
              targetId: String(row.id),
              targetLabel: kindLabel(l, 'style', row.name),
              op: 'create' as const,
              before: null,
              after: styleSnapshot(row.id),
              undoable: true,
            },
          ],
        }
      },
    })
  },
})

// ─── references ─────────────────────────────────────────────────────────────

const refHref = (projectId: number | null) =>
  projectId === null ? '/generate' : `/workspace/${projectId}`

function refLabel(l: Locale, r: referenceWrites.ReferenceRow) {
  const pos =
    referenceWrites
      .referencesOf(r.projectId, r.type as referenceWrites.ReferenceType)
      .findIndex((x) => x.id === r.id) + 1
  return kindLabel(
    l,
    'reference',
    `${r.type === 'vibe' ? 'Vibe' : 'Precise'} ${pos || '?'}`,
  )
}

function referenceOrThrow(id: number, ctx: ToolCtx) {
  const r = referenceWrites.referenceRow(id)
  if (r) return r
  const owner = ctx.screen?.projectId ?? null
  throw unknownRef(
    'reference id',
    id,
    referenceWrites.referencesOf(owner).map((x) => ({
      id: x.id,
      name: `${x.type} #${x.sortOrder + 1}`,
    })),
  )
}

function referenceBroadcast(r: {
  id: number
  projectId: number | null
}): Array<ChangedTarget> {
  return [
    {
      type: 'reference',
      id: String(r.id),
      ...(r.projectId !== null && { projectId: r.projectId }),
    },
  ]
}

const OWNER_PROP = {
  type: ['integer', 'null'],
  description: 'Project id; omit for Quick Generate',
}

const addReference = defineWriteTool({
  name: 'add_reference',
  description:
    'Add a gallery image as a reference image of a project (or of Quick Generate when projectId is omitted). type "vibe" (Vibe Transfer: style / mood; max 16) or "precise" (Precise Reference: character / style, V4.5 only). The image file is copied. COST: a vibe reference is encoded by NovelAI on the next generation, which spends Anlas (graded as a cost: it asks first unless the session is in auto mode).',
  parameters: schema(
    {
      projectId: OWNER_PROP,
      type: { type: 'string', enum: ['vibe', 'precise'] },
      imageId: S.int('Gallery image id to use'),
    },
    ['type', 'imageId'],
  ),
  grade: 'cost',
  planKind: 'reference',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const projectId = referenceOwnerArg(o)
    const owner =
      projectId === null
        ? 'Quick Generate'
        : kindLabel(l, 'project', projectOrThrow(projectId).name)
    const type = o.type
    if (type !== 'vibe' && type !== 'precise')
      throw new ToolError('"type" must be "vibe" or "precise"')
    const imageId = reqInt(o, 'imageId')
    const img = db
      .select({ id: generatedImages.id })
      .from(generatedImages)
      .where(eq(generatedImages.id, imageId))
      .get()
    if (!img)
      throw new ToolError(
        `Unknown gallery image id ${imageId} (use view_images or query to find one)`,
      )
    if (
      type === 'vibe' &&
      referenceWrites.referencesOf(projectId, 'vibe').length >=
        referenceWrites.MAX_VIBES
    )
      throw new ToolError('This already has 16 vibe references (the maximum)')
    const target = kindLabel(
      l,
      'reference',
      `${type === 'vibe' ? 'Vibe' : 'Precise'} · ${tr(l, 'image', '이미지')} #${imageId}`,
    )
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target,
        summary: owner,
        href: refHref(projectId),
      },
      entries: [{ label: fieldLabel(l, 'kind'), before: null, after: type }],
      note:
        type === 'vibe'
          ? tr(
              l,
              'Encoded by NovelAI on the next generation (spends Anlas)',
              '다음 생성 때 NovelAI가 인코딩해요 (Anlas 사용)',
            )
          : undefined,
      run: async () => {
        let row
        try {
          row = await referenceWrites.createReferenceFromImage({
            projectId,
            type,
            imageId,
          })
        } catch (e) {
          throw writeError(e, {
            IMAGE_NOT_FOUND: `Image ${imageId} not found`,
            IMAGE_FILE_MISSING: `The file of image ${imageId} is missing on disk`,
          })
        }
        return {
          llm: { ok: true, referenceId: row.id, type, projectId },
          changes: [
            {
              targetType: 'reference' as const,
              targetId: String(row.id),
              targetLabel: refLabel(l, row),
              op: 'create' as const,
              before: null,
              after: referenceSnapshot(row.id),
              undoable: true,
            },
          ],
          broadcast: referenceBroadcast(row),
        }
      },
    })
  },
})

function unit(o: Obj, key: string): number | undefined {
  const v = o[key]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1)
    throw new ToolError(`"${key}" must be a number 0–1`)
  return Math.round(v * 100) / 100
}

const updateReference = defineWriteTool({
  name: 'update_reference',
  description:
    'Change a reference image: strength (0–1), informationExtracted (vibe, 0–1; changing it means a new encoding on the next generation = Anlas, so such a call is graded as a cost), fidelity (precise, 0–1), referenceMode (precise: "character", "style" or "character&style") and/or enabled (on / off).',
  parameters: schema(
    {
      referenceId: S.int('Reference id (list_references)'),
      strength: { type: 'number' },
      informationExtracted: { type: 'number' },
      fidelity: { type: 'number' },
      referenceMode: {
        type: 'string',
        enum: ['character', 'style', 'character&style'],
      },
      enabled: { type: 'boolean' },
    },
    ['referenceId'],
  ),
  grade: 'write',
  planKind: 'reference',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const r = referenceOrThrow(reqInt(o, 'referenceId'), ctx)
    const next: Record<string, Json> = {}
    for (const k of ['strength', 'informationExtracted', 'fidelity']) {
      const v = unit(o, k)
      if (v !== undefined) next[k] = v
    }
    if (o.referenceMode !== undefined) {
      if (
        o.referenceMode !== 'character' &&
        o.referenceMode !== 'style' &&
        o.referenceMode !== 'character&style'
      )
        throw new ToolError(
          '"referenceMode" must be "character", "style" or "character&style"',
        )
      next.referenceMode = o.referenceMode
    }
    if (o.enabled !== undefined) {
      if (typeof o.enabled !== 'boolean')
        throw new ToolError('"enabled" must be true or false')
      next.enabled = o.enabled
    }
    if (Object.keys(next).length === 0) throw new ToolError('Nothing to change')
    const target = refLabel(l, r)
    const u = update(
      'reference',
      String(r.id),
      target,
      l,
      referenceSnapshot(r.id) ?? {},
      next,
    )
    // A vibe needs a new NovelAI encoding (Anlas) on the next generation when
    // its informationExtracted changes, or when an unencoded one is turned on
    const reencodes =
      r.type === 'vibe' &&
      (u.keys.includes('informationExtracted') ||
        (u.keys.includes('enabled') &&
          u.after.enabled === true &&
          !r.encodedVibePath))
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: u.keys.map((k) => fieldLabel(l, k)).join(', '),
        href: refHref(r.projectId),
      },
      entries: diffEntries(l, u.before, u.after),
      note: u.keys.length
        ? reencodes
          ? tr(
              l,
              'The next generation encodes this vibe again (spends Anlas).',
              '다음 생성 때 이 바이브를 다시 인코딩해요 (Anlas 사용).',
            )
          : undefined
        : noChange(l),
      ...(reencodes && { grade: 'cost' as const }),
      run: async () => {
        if (u.keys.length) {
          await referenceWrites.updateReference({
            id: r.id,
            ...(typeof u.after.strength === 'number' && {
              strength: u.after.strength,
            }),
            ...(typeof u.after.informationExtracted === 'number' && {
              informationExtracted: u.after.informationExtracted,
            }),
            ...(typeof u.after.fidelity === 'number' && {
              fidelity: u.after.fidelity,
            }),
            ...(typeof u.after.referenceMode === 'string' && {
              referenceMode: u.after.referenceMode,
            }),
            ...(typeof u.after.enabled === 'boolean' && {
              enabled: u.after.enabled ? 1 : 0,
            }),
          })
        }
        return {
          llm: { ok: true, referenceId: r.id, changed: u.keys },
          changes: u.record ? [u.record] : [],
          broadcast: referenceBroadcast(r),
        }
      },
    })
  },
})

const reorderReferences = defineWriteTool({
  name: 'reorder_references',
  description:
    'Set the order of the reference images of one type (all vibe or all precise references of the same project / Quick Generate): pass ALL their ids in the new order.',
  parameters: schema(
    {
      referenceIds: S.ints('Every reference id of that type, in the new order'),
    },
    ['referenceIds'],
  ),
  grade: 'write',
  planKind: 'reference',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const ids = intList(o, 'referenceIds')
    const first = referenceOrThrow(ids[0], ctx)
    const type = first.type as referenceWrites.ReferenceType
    const all = referenceWrites.referencesOf(first.projectId, type)
    const allIds = all.map((r) => r.id)
    if (ids.length !== allIds.length || ids.some((id) => !allIds.includes(id)))
      throw new ToolError(
        `Pass every ${type} reference id of this ${first.projectId === null ? 'Quick Generate' : 'project'} exactly once: ${allIds.join(', ')}`,
      )
    const moved = all
      .map((r) => ({ r, from: r.sortOrder, to: ids.indexOf(r.id) }))
      .filter((m) => m.from !== m.to)
    const target = kindLabel(
      l,
      'reference',
      type === 'vibe' ? 'Vibe' : 'Precise',
    )
    const oldOrder = allIds.join(', ')
    const newOrder = ids.join(', ')
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: fieldLabel(l, 'index'),
        href: refHref(first.projectId),
      },
      entries:
        oldOrder === newOrder
          ? []
          : [
              {
                label: fieldLabel(l, 'index'),
                before: oldOrder,
                after: newOrder,
              },
            ],
      note: moved.length ? undefined : noChange(l),
      run: async () => {
        const labels = new Map(all.map((r) => [r.id, refLabel(l, r)]))
        if (moved.length)
          await referenceWrites.reorderReferences({ orderedIds: ids })
        return {
          llm: { ok: true, order: ids },
          changes: moved.map((m) => ({
            targetType: 'reference' as const,
            targetId: String(m.r.id),
            targetLabel: changeLabel(labels.get(m.r.id) ?? target, [
              fieldLabel(l, 'index'),
            ]),
            op: 'update' as const,
            before: { sortOrder: m.from },
            after: { sortOrder: m.to },
            undoable: true,
          })),
          broadcast: referenceBroadcast(first),
        }
      },
    })
  },
})

const deleteReference = defineWriteTool({
  name: 'delete_reference',
  description:
    'Delete a reference image. Its image file is deleted too, so this cannot be undone (the user is always asked).',
  parameters: schema({ referenceId: S.int('Reference id') }, ['referenceId']),
  grade: 'delete',
  planKind: 'reference',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const r = referenceOrThrow(reqInt(o, 'referenceId'), ctx)
    const target = refLabel(l, r)
    return Promise.resolve({
      display: {
        verb: 'delete' as const,
        target,
        summary:
          r.projectId === null
            ? 'Quick Generate'
            : kindLabel(l, 'project', projectOrThrow(r.projectId).name),
      },
      entries: [{ label: target, before: r.type, after: null }],
      irreversible: true,
      irreversibleReason: tr(
        l,
        "The reference image file is deleted · can't be undone",
        '참조 이미지 파일이 지워져요 · 되돌릴 수 없음',
      ),
      run: async () => {
        await referenceWrites.deleteReference(r.id)
        return {
          llm: { ok: true, deleted: r.id },
          changes: [
            {
              targetType: 'reference' as const,
              targetId: String(r.id),
              targetLabel: target,
              op: 'delete' as const,
              before: toJson({ type: r.type }),
              after: null,
              undoable: false,
            },
          ],
          broadcast: referenceBroadcast(r),
        }
      },
    })
  },
})

// ─── tag bookmarks ──────────────────────────────────────────────────────────

const TAGS_HREF = '/tags'

function bookmarkArg(o: Obj) {
  const ref = o.id ?? o.name
  if (ref === undefined) throw new ToolError('Pass the bookmark "id" or "name"')
  const hit = resolveRef('bookmark', ref, bookmarkList())
  const row = bookmarkWrites.bookmarkRow(hit.id)
  if (!row) throw new ToolError('Bookmark not found')
  return row
}

function assertFreeBookmarkName(name: string, exceptId?: number) {
  const dup = bookmarkList().find((b) => b.name === name)
  if (dup && dup.id !== exceptId)
    throw new ToolError(`A bookmark named "${name}" already exists`)
}

function tagList(o: Obj): Array<string> | undefined {
  const list = strList(o, 'tags')
  if (!list) return undefined
  return [
    ...new Set(list.map((t) => t.trim().toLowerCase()).filter(Boolean)),
  ].sort()
}

const BOOKMARK_ERRORS = {
  DUPLICATE_BOOKMARK_NAME: 'A bookmark with that name already exists',
}

const bookmarkBroadcast = (id: number): Array<ChangedTarget> => [
  { type: 'bookmark', id: String(id) },
]

const createBookmark = defineWriteTool({
  name: 'create_bookmark',
  description:
    'Create a tag bookmark (/tags): name = the Danbooru tag (e.g. "school uniform"), optional memo and classification tags. Returns the new bookmarkId.',
  parameters: schema(
    {
      name: S.str('Tag name'),
      memo: S.str('Memo'),
      tags: S.strs('Classification tags'),
    },
    ['name'],
  ),
  grade: 'write',
  planKind: 'bookmark',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const name = reqName(o, 'name')
    assertFreeBookmarkName(name)
    const memo = optText(o, 'memo')
    const tags = tagList(o) ?? []
    const target = kindLabel(l, 'bookmark', name)
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target,
        summary: tags.join(', '),
        href: TAGS_HREF,
      },
      entries: diffEntries(
        l,
        {},
        { ...(memo && { memo }), ...(tags.length && { tags }) },
      ),
      run: async () => {
        let row
        try {
          row = await bookmarkWrites.createTagBookmark({
            name,
            ...(memo !== undefined && { memo }),
          })
          if (tags.length)
            await bookmarkWrites.setBookmarkTags({
              bookmarkId: row.id,
              tagNames: tags,
            })
        } catch (e) {
          throw writeError(e, BOOKMARK_ERRORS)
        }
        return {
          llm: { ok: true, bookmarkId: row.id, name: row.name },
          changes: [
            {
              targetType: 'bookmark' as const,
              targetId: String(row.id),
              targetLabel: target,
              op: 'create' as const,
              before: null,
              after: bookmarkSnapshot(row.id),
              undoable: true,
            },
          ],
          broadcast: bookmarkBroadcast(row.id),
        }
      },
    })
  },
})

const updateBookmark = defineWriteTool({
  name: 'update_bookmark',
  description:
    'Change a tag bookmark (find it by "id" or "name"): newName, memo (REPLACES it; "" clears), tags (REPLACES the classification tags), thumbnailBookmarkImageId (one of ITS images — the bookmark image id from get_bookmark; null = none).',
  parameters: schema({
    id: S.int('Bookmark id'),
    name: S.str('Bookmark name (to find it)'),
    newName: S.str('New name'),
    memo: S.str('Full new memo'),
    tags: S.strs('Full new classification tag list'),
    thumbnailBookmarkImageId: {
      type: ['integer', 'null'],
      description: 'A bookmark image id of this bookmark; null = none',
    },
  }),
  grade: 'write',
  planKind: 'bookmark',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const b = bookmarkArg(o)
    const next: Record<string, Json> = {}
    const newName = optName(o, 'newName')
    if (newName !== undefined) {
      assertFreeBookmarkName(newName, b.id)
      next.name = newName
    }
    const memo = optText(o, 'memo')
    if (memo !== undefined) next.memo = memo === '' ? null : memo
    const tags = tagList(o)
    if (tags) next.tags = tags
    if (o.thumbnailBookmarkImageId !== undefined) {
      const t =
        o.thumbnailBookmarkImageId === null
          ? null
          : reqInt(o, 'thumbnailBookmarkImageId')
      if (t !== null && bookmarkWrites.bookmarkImageRow(t)?.bookmarkId !== b.id)
        throw unknownRef(
          'bookmark image id (of this bookmark)',
          t,
          bookmarkWrites
            .bookmarkImagesOf(b.id)
            .map((i) => ({ id: i.id, name: `${i.source} image` })),
        )
      next.thumbnailImageId = t
    }
    if (Object.keys(next).length === 0)
      throw new ToolError(
        'Nothing to change: pass newName, memo, tags or thumbnailBookmarkImageId',
      )
    const target = kindLabel(l, 'bookmark', b.name)
    const u = update(
      'bookmark',
      String(b.id),
      target,
      l,
      bookmarkSnapshot(b.id) ?? {},
      next,
    )
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: u.keys.map((k) => fieldLabel(l, k)).join(', '),
        href: TAGS_HREF,
      },
      entries: diffEntries(l, u.before, u.after),
      note: u.keys.length ? undefined : noChange(l),
      run: async () => {
        if (u.keys.length) {
          try {
            await bookmarkWrites.updateTagBookmark({
              id: b.id,
              ...('name' in u.after && { name: String(u.after.name) }),
              ...('memo' in u.after && {
                memo: (u.after.memo ?? null) as string | null,
              }),
              ...('thumbnailImageId' in u.after && {
                thumbnailImageId: (u.after.thumbnailImageId ?? null) as
                  | number
                  | null,
              }),
            })
          } catch (e) {
            throw writeError(e, BOOKMARK_ERRORS)
          }
          if ('tags' in u.after)
            await bookmarkWrites.setBookmarkTags({
              bookmarkId: b.id,
              tagNames: (u.after.tags ?? []) as Array<string>,
            })
        }
        return {
          llm: { ok: true, bookmarkId: b.id, changed: u.keys },
          changes: u.record ? [u.record] : [],
          broadcast: bookmarkBroadcast(b.id),
        }
      },
    })
  },
})

const deleteBookmark = defineWriteTool({
  name: 'delete_bookmark',
  description:
    'Delete a tag bookmark (by "id" or "name") with its memo, tags and image list (gallery images themselves stay). Can be undone unless it holds uploaded images (their files are deleted).',
  parameters: schema({
    id: S.int('Bookmark id'),
    name: S.str('Bookmark name'),
  }),
  grade: 'delete',
  planKind: 'bookmark',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const b = bookmarkArg(o)
    const images = bookmarkWrites.bookmarkImagesOf(b.id)
    const uploads = images.filter((i) => i.source === 'upload').length
    const target = kindLabel(l, 'bookmark', b.name)
    return Promise.resolve({
      display: {
        verb: 'delete' as const,
        target,
        summary: tr(l, `${images.length} images`, `이미지 ${images.length}장`),
      },
      entries: diffEntries(l, { ...(b.memo && { memo: b.memo }) }, {}),
      irreversible: uploads > 0,
      ...(uploads > 0 && {
        irreversibleReason: tr(
          l,
          `${uploads} uploaded image files are deleted · can't be undone`,
          `업로드한 이미지 파일 ${uploads}개가 지워져요 · 되돌릴 수 없음`,
        ),
      }),
      run: async () => {
        const before = uploads === 0 ? bookmarkFull(b.id) : null
        await bookmarkWrites.deleteTagBookmark(b.id)
        return {
          llm: { ok: true, deleted: b.id },
          changes: [
            {
              targetType: 'bookmark' as const,
              targetId: String(b.id),
              targetLabel: target,
              op: 'delete' as const,
              before,
              after: null,
              undoable: uploads === 0,
            },
          ],
          broadcast: bookmarkBroadcast(b.id),
        }
      },
    })
  },
})

const addBookmarkImages = defineWriteTool({
  name: 'add_bookmark_images',
  description:
    'Add gallery images to a tag bookmark (find it by "id" or "name") as reference images; images it already holds are skipped.',
  parameters: schema(
    {
      id: S.int('Bookmark id'),
      name: S.str('Bookmark name'),
      imageIds: S.ints('Gallery image ids'),
    },
    ['imageIds'],
  ),
  grade: 'write',
  planKind: 'bookmark',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const b = bookmarkArg(o)
    const ids = intList(o, 'imageIds')
    const found = db
      .select({ id: generatedImages.id })
      .from(generatedImages)
      .where(inArray(generatedImages.id, ids))
      .all()
      .map((r) => r.id)
    const missing = ids.filter((id) => !found.includes(id))
    if (missing.length)
      throw new ToolError(
        `Unknown gallery image ids: ${missing.join(', ')} (use view_images or query)`,
      )
    const held = new Set(
      bookmarkWrites.bookmarkImagesOf(b.id).map((i) => i.galleryImageId),
    )
    const adding = ids.filter((id) => !held.has(id))
    const target = kindLabel(l, 'bookmark', b.name)
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: tr(
          l,
          `+${adding.length} images`,
          `이미지 +${adding.length}장`,
        ),
        href: TAGS_HREF,
      },
      entries: adding.map((id) => ({
        label: tr(l, 'Image', '이미지'),
        before: null,
        after: `#${id}`,
      })),
      note: adding.length
        ? undefined
        : tr(l, 'Already in the bookmark', '이미 북마크에 있어요'),
      run: async () => {
        const res = await bookmarkWrites.addBookmarkImagesFromGallery({
          bookmarkId: b.id,
          galleryImageIds: adding,
        })
        return {
          llm: {
            ok: true,
            bookmarkId: b.id,
            added: res.added,
            skipped: ids.length - res.added,
          },
          changes: res.addedIds.map((rowId) => {
            const snap = bookmarkImageSnapshot(rowId)
            return {
              targetType: 'bookmark-image' as const,
              targetId: String(rowId),
              targetLabel: `${target} · ${tr(l, 'image', '이미지')} #${snap?.galleryImageId ?? rowId}`,
              op: 'create' as const,
              before: null,
              after: snap,
              undoable: true,
            }
          }),
          broadcast: bookmarkBroadcast(b.id),
        }
      },
    })
  },
})

const removeBookmarkImage = defineWriteTool({
  name: 'remove_bookmark_image',
  description:
    'Remove one image from a tag bookmark (bookmarkImageId from get_bookmark). A gallery image only leaves the bookmark (can be undone); an uploaded image file is deleted (cannot be undone).',
  parameters: schema(
    { bookmarkImageId: S.int('Bookmark image id (get_bookmark images[].id)') },
    ['bookmarkImageId'],
  ),
  grade: 'delete',
  planKind: 'bookmark',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const id = reqInt(o, 'bookmarkImageId')
    const img = bookmarkWrites.bookmarkImageRow(id)
    if (!img)
      throw new ToolError(
        `Unknown bookmark image id ${id} (see get_bookmark images[].id)`,
      )
    const b = bookmarkWrites.bookmarkRow(img.bookmarkId)
    const upload = img.source === 'upload'
    const target = `${kindLabel(l, 'bookmark', b?.name ?? '?')} · ${tr(l, 'image', '이미지')} #${img.galleryImageId ?? id}`
    return Promise.resolve({
      display: {
        verb: 'delete' as const,
        target,
        summary: img.source,
      },
      entries: [{ label: target, before: img.source, after: null }],
      irreversible: upload,
      ...(upload && {
        irreversibleReason: tr(
          l,
          "The uploaded image file is deleted · can't be undone",
          '업로드한 이미지 파일이 지워져요 · 되돌릴 수 없음',
        ),
      }),
      run: async () => {
        const before = upload ? null : bookmarkImageFull(id)
        await bookmarkWrites.removeBookmarkImage(id)
        return {
          llm: { ok: true, removed: id },
          changes: [
            {
              targetType: 'bookmark-image' as const,
              targetId: String(id),
              targetLabel: target,
              op: 'delete' as const,
              before,
              after: null,
              undoable: !upload,
            },
          ],
          broadcast: bookmarkBroadcast(img.bookmarkId),
        }
      },
    })
  },
})

// ─── tournament ─────────────────────────────────────────────────────────────

const RESULT_TEXT: Record<tournamentWrites.MatchResult, [string, string]> = {
  left: ['left wins', '왼쪽 승'],
  right: ['right wins', '오른쪽 승'],
  both_win: ['both win', '둘 다 승'],
  both_lose: ['both lose', '둘 다 패'],
}

const recordMatch = defineWriteTool({
  name: 'record_match',
  description:
    'Record one tournament (이상형 월드컵) match between two images of the same scene: result "left" (leftImageId wins), "right", "both_win" or "both_lose". Updates both images\' wins / losses (shown as win rate). Undo removes the match and takes the wins / losses back.',
  parameters: schema(
    {
      sceneId: S.int('Project scene id'),
      leftImageId: S.int('First image id (of the scene)'),
      rightImageId: S.int('Second image id (of the scene)'),
      result: {
        type: 'string',
        enum: ['left', 'right', 'both_win', 'both_lose'],
      },
    },
    ['sceneId', 'leftImageId', 'rightImageId', 'result'],
  ),
  grade: 'write',
  planKind: 'tournament',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const info = sceneOrThrow(reqInt(o, 'sceneId'))
    const left = reqInt(o, 'leftImageId')
    const right = reqInt(o, 'rightImageId')
    const result = o.result as tournamentWrites.MatchResult
    if (!tournamentWrites.MATCH_RESULTS.includes(result))
      throw new ToolError(
        '"result" must be "left", "right", "both_win" or "both_lose"',
      )
    if (left === right) throw new ToolError('Pick two different images')
    const inScene = db
      .select({ id: generatedImages.id })
      .from(generatedImages)
      .where(eq(generatedImages.projectSceneId, info.scene.id))
      .all()
      .map((r) => r.id)
    for (const id of [left, right])
      if (!inScene.includes(id))
        throw unknownRef(
          'image id (of this scene)',
          id,
          inScene.slice(0, 11).map((x) => ({ id: x, name: `image #${x}` })),
        )
    const target = kindLabel(l, 'match', `#${left} vs #${right}`)
    const [en, ko] = RESULT_TEXT[result]
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target,
        summary: `${kindLabel(l, 'scene', info.scene.name)} · ${tr(l, en, ko)}`,
        href: `/workspace/${info.projectId}?scene=${info.scene.id}`,
      },
      entries: [
        { label: fieldLabel(l, 'result'), before: null, after: tr(l, en, ko) },
      ],
      run: async () => {
        const m = await tournamentWrites.recordMatch({
          projectSceneId: info.scene.id,
          image1Id: left,
          image2Id: right,
          result,
        })
        return {
          llm: { ok: true, matchId: m.id },
          changes: [
            {
              targetType: 'match' as const,
              targetId: String(m.id),
              targetLabel: `${target} · ${tr(l, en, ko)}`,
              op: 'create' as const,
              before: null,
              after: matchSnapshot(m.id),
              undoable: true,
            },
          ],
          broadcast: [
            {
              type: 'match' as const,
              id: String(m.id),
              projectId: info.projectId,
            },
            {
              type: 'image' as const,
              id: String(left),
            },
            {
              type: 'image' as const,
              id: String(right),
            },
          ],
        }
      },
    })
  },
})

export const MISC_WRITE_TOOLS: Array<WriteTool> = [
  createPack,
  updatePack,
  deletePack,
  reorderScene,
  setSceneThumbnail,
  duplicateStyle,
  addReference,
  updateReference,
  reorderReferences,
  deleteReference,
  createBookmark,
  updateBookmark,
  deleteBookmark,
  addBookmarkImages,
  removeBookmarkImage,
  recordMatch,
]
