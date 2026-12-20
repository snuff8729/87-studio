/**
 * Write tools — project scenes, per-scene character values and reserve
 * counts (Task 6). Writes go through `services/writes/*`; reserve counts
 * live in the browser tab (`requestClientAction`). Undo adapters:
 * `../undo/project-adapters.ts`.
 */
import { and, asc, eq } from 'drizzle-orm'
import { db } from '../../../db'
import {
  characterSceneOverrides,
  characters,
  projectScenePacks,
  projectScenes,
} from '../../../db/schema'
import * as packWrites from '../../writes/project-scene-packs'
import * as sceneWrites from '../../writes/project-scenes'
import { loadLibraryData } from '../../parts'
import { requestClientAction } from '../client-channel'
import {
  characterRow,
  overrideId,
  overrideSnapshot,
  reserveTargetId,
  sceneCreateSnapshot,
  sceneFull,
  sceneImageCount,
  sceneIndex,
  sceneInfo,
  sceneOverridesDigest,
  sceneSnapshot,
} from '../undo/project-adapters'
import {
  S,
  applyMap,
  changeLabel,
  changedKeys,
  defineWriteTool,
  diffEntries,
  fieldLabel,
  flat,
  intList,
  kindLabel,
  localeOf,
  objArg,
  optInt,
  optText,
  parseObj,
  pick,
  reqInt,
  reqName,
  resolveRef,
  schema,
  strList,
  textMap,
  toJson,
  tr,
  unknownRef,
  writeError,
} from './write-helpers'
import {
  projectOrThrow,
  styleChoiceArg,
  styleChoiceText,
} from './write-project'
import { ToolError } from './types'
import type { DiffEntry, Json, Locale, Obj } from './write-helpers'
import type { ToolCtx } from './types'
import type { ChangeRecordInput, WriteTool } from './write-types'
import type { ChangedTarget } from '@/lib/agent/types'
import type { ReserveSnapshot } from '@/lib/agent/client-actions'
import type { PresenceSetting } from '@/lib/scene-characters'
import { parsePositionSpec } from '@/lib/character-positions'

// ─── lookups ────────────────────────────────────────────────────────────────

function scenesOfProject(projectId: number) {
  return db
    .select({ id: projectScenes.id, name: projectScenes.name })
    .from(projectScenes)
    .innerJoin(
      projectScenePacks,
      eq(projectScenes.projectScenePackId, projectScenePacks.id),
    )
    .where(eq(projectScenePacks.projectId, projectId))
    .orderBy(
      asc(projectScenePacks.sortOrder),
      asc(projectScenes.sortOrder),
      asc(projectScenes.id),
    )
    .all()
}

export function sceneOrThrow(id: number, ctx: ToolCtx, projectId?: number) {
  const info = sceneInfo(id)
  if (info && (projectId === undefined || info.projectId === projectId))
    return info
  const pid = projectId ?? ctx.screen?.projectId
  const list = pid
    ? scenesOfProject(pid)
    : db
        .select({ id: projectScenes.id, name: projectScenes.name })
        .from(projectScenes)
        .orderBy(asc(projectScenes.id))
        .limit(11)
        .all()
  throw unknownRef('scene id', id, list)
}

/** Several scenes; all must be in the same project. */
export function scenesOrThrow(ids: Array<number>, ctx: ToolCtx) {
  const first = sceneOrThrow(ids[0], ctx)
  return ids.map((id) => sceneOrThrow(id, ctx, first.projectId))
}

export function characterOfProject(id: number, projectId: number) {
  const c = characterRow(id)
  if (c && c.projectId === projectId) return c
  const list = db
    .select({ id: characters.id, name: characters.name })
    .from(characters)
    .where(eq(characters.projectId, projectId))
    .orderBy(asc(characters.slotIndex))
    .all()
  throw unknownRef('character id (of this project)', id, list)
}

export const sceneHref = (projectId: number, sceneId: number) =>
  `/workspace/${projectId}?scene=${sceneId}`

const sceneTarget = (l: Locale, name: string) => kindLabel(l, 'scene', name)

export function multiTarget(l: Locale, names: Array<string>) {
  return names.length === 1
    ? sceneTarget(l, names[0])
    : tr(l, `${names.length} scenes`, `씬 ${names.length}개`)
}

/** A flat update of one target: changed keys, before/after, record. */
export function flatChange(
  type: ChangeRecordInput['targetType'],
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

export const noChange = (l: Locale) => tr(l, 'No change', '바뀌는 것 없음')

export function sceneBroadcast(
  projectId: number,
  type: ChangedTarget['type'],
  ids: Array<string>,
): Array<ChangedTarget> {
  return ids.map((id) => ({ type, id, projectId }))
}

// ─── add / rename ───────────────────────────────────────────────────────────

function packOfProject(projectId: number, ref: unknown) {
  const packs = db
    .select({ id: projectScenePacks.id, name: projectScenePacks.name })
    .from(projectScenePacks)
    .where(eq(projectScenePacks.projectId, projectId))
    .orderBy(asc(projectScenePacks.sortOrder), asc(projectScenePacks.id))
    .all()
  return resolveRef('pack', ref, packs)
}

const addScene = defineWriteTool({
  name: 'add_scene',
  description:
    "Add a scene to a project (at the end of a pack; default = the first pack). copyFromSceneId copies that scene's placeholder values, character overrides, axes, LoRAs and style. Returns the new sceneId. Scene names must be unique within a pack.",
  parameters: schema(
    {
      projectId: S.int('Project id'),
      name: S.str('Scene name'),
      packId: S.int('Target pack id (project scene pack)'),
      copyFromSceneId: S.int('Copy values from this scene of the same project'),
    },
    ['projectId', 'name'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const projectId = reqInt(o, 'projectId')
    const p = projectOrThrow(projectId)
    const name = reqName(o, 'name')
    const packArg = optInt(o, 'packId')
    const pack =
      packArg !== undefined ? packOfProject(projectId, packArg) : undefined
    const copyFrom = optInt(o, 'copyFromSceneId')
    if (copyFrom !== undefined) sceneOrThrow(copyFrom, ctx, projectId)
    const target = sceneTarget(l, name)
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target,
        summary: kindLabel(l, 'project', p.name),
        href: `/workspace/${projectId}`,
      },
      entries: [
        { label: fieldLabel(l, 'name'), before: null, after: name },
        ...(pack
          ? [{ label: fieldLabel(l, 'packId'), before: null, after: pack.name }]
          : []),
      ],
      run: async () => {
        let scene
        try {
          scene = await sceneWrites.addProjectScene({
            projectId,
            name,
            ...(pack && { packId: pack.id }),
            ...(copyFrom !== undefined && { copyFromSceneId: copyFrom }),
          })
        } catch (e) {
          throw writeError(e, {
            DUPLICATE_SCENE_NAME: `A scene named "${name}" already exists in that pack — pick another name`,
          })
        }
        return {
          llm: { ok: true, sceneId: scene.id, name },
          changes: [
            {
              targetType: 'scene' as const,
              targetId: String(scene.id),
              targetLabel: target,
              op: 'create' as const,
              before: null,
              // `#overrides`: what a copied scene came with (undo keeps
              // values the user enters later — sceneInUse)
              after: {
                ...sceneCreateSnapshot(scene.id),
                '#overrides': sceneOverridesDigest(scene.id),
              },
              undoable: true,
            },
          ],
          broadcast: sceneBroadcast(projectId, 'scene', [String(scene.id)]),
        }
      },
    })
  },
})

const renameScene = defineWriteTool({
  name: 'rename_scene',
  description:
    "Rename a project scene. Names must be unique within the scene's pack.",
  parameters: schema({ sceneId: S.int('Scene id'), name: S.str('New name') }, [
    'sceneId',
    'name',
  ]),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const id = reqInt(o, 'sceneId')
    const { scene, projectId } = sceneOrThrow(id, ctx)
    const name = reqName(o, 'name')
    const dup = db
      .select({ id: projectScenes.id })
      .from(projectScenes)
      .where(
        and(
          eq(projectScenes.projectScenePackId, scene.projectScenePackId),
          eq(projectScenes.name, name),
        ),
      )
      .get()
    if (dup && dup.id !== id)
      throw new ToolError(
        `A scene named "${name}" already exists in that pack — pick another name`,
      )
    const target = sceneTarget(l, scene.name)
    const ch = flatChange(
      'scene',
      String(id),
      target,
      l,
      sceneSnapshot(id) ?? {},
      { name },
    )
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: `→ "${name}"`,
        href: sceneHref(projectId, id),
      },
      entries: diffEntries(l, ch.before, ch.after),
      note: ch.keys.length ? undefined : noChange(l),
      run: async () => {
        if (ch.record) await sceneWrites.renameProjectScene({ id, name })
        return {
          llm: { ok: true, sceneId: id, name },
          changes: ch.record ? [ch.record] : [],
          broadcast: sceneBroadcast(projectId, 'scene', [String(id)]),
        }
      },
    })
  },
})

// ─── placeholders ───────────────────────────────────────────────────────────

/** `{set, unset}` → flat `placeholders.*` next values. */
function placeholderNext(o: Obj): Record<string, Json> {
  const set = textMap(o, 'set')
  const unset = strList(o, 'unset') ?? []
  const next: Record<string, Json> = flat('placeholders', set)
  for (const k of unset) next[`placeholders.${k}`] = null
  return next
}

const updateScenePlaceholders = defineWriteTool({
  name: 'update_scene_placeholders',
  description:
    'Set or remove placeholder values of one or more scenes (the values that fill `@{slot:name}` in the project\'s general prompt). Per scene: "set" = {placeholderName: text} (other keys stay), "unset" = keys to clear. For a character\'s own values in a scene use update_character_override.',
  parameters: schema(
    {
      updates: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            sceneId: S.int('Scene id'),
            set: S.textMap('placeholder name → value'),
            unset: S.strs('placeholder names to clear'),
          },
          required: ['sceneId'],
        },
      },
    },
    ['updates'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const updates = Array.isArray(o.updates) ? (o.updates as Array<Obj>) : []
    if (updates.length === 0)
      throw new ToolError('"updates" must list at least one scene')
    const rows = updates.map((u) => {
      const id = reqInt(u, 'sceneId')
      const info = sceneOrThrow(id, ctx)
      const next = placeholderNext(u)
      if (Object.keys(next).length === 0)
        throw new ToolError(`Scene ${id}: nothing to change (set/unset)`)
      const target = sceneTarget(l, info.scene.name)
      return {
        id,
        info,
        target,
        ...flatChange(
          'scene',
          String(id),
          target,
          l,
          sceneSnapshot(id) ?? {},
          next,
        ),
      }
    })
    const projectId = rows[0].info.projectId
    const changed = rows.filter((r) => r.record)
    const entries: Array<DiffEntry> = rows.flatMap((r) =>
      diffEntries(l, r.before, r.after, r.target),
    )
    const fields = [
      ...new Set(rows.flatMap((r) => r.keys.map((k) => fieldLabel(l, k)))),
    ]
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target: multiTarget(
          l,
          rows.map((r) => r.info.scene.name),
        ),
        summary: fields.join(', '),
        href:
          rows.length === 1
            ? sceneHref(projectId, rows[0].id)
            : `/workspace/${projectId}`,
      },
      entries,
      note: changed.length ? undefined : noChange(l),
      run: async () => {
        if (changed.length) {
          await sceneWrites.bulkUpdatePlaceholders({
            updates: changed.map((r) => {
              const cur = parseObj(sceneInfo(r.id)?.scene.placeholders ?? '{}')
              const patch = Object.fromEntries(
                Object.entries(r.after).map(([k, v]) => [
                  k.slice('placeholders.'.length),
                  v,
                ]),
              )
              return {
                sceneId: r.id,
                placeholders: JSON.stringify(applyMap(cur, patch)),
              }
            }),
          })
        }
        return {
          llm: {
            ok: true,
            updated: changed.map((r) => ({ sceneId: r.id, keys: r.keys })),
          },
          changes: changed.map((r) => r.record as ChangeRecordInput),
          broadcast: sceneBroadcast(
            projectId,
            'scene',
            rows.map((r) => String(r.id)),
          ),
        }
      },
    })
  },
})

// ─── character overrides ────────────────────────────────────────────────────

export function overrideTarget(l: Locale, sceneName: string, charName: string) {
  return `${sceneTarget(l, sceneName)} · ${kindLabel(l, 'character', charName)}`
}

const updateCharacterOverride = defineWriteTool({
  name: 'update_character_override',
  description:
    'Set or remove a character\'s own placeholder values in one scene (they fill `@{slot:name}` in that character\'s prompt). "set" = {placeholderName: text} (other keys stay), "unset" = keys to clear.',
  parameters: schema(
    {
      sceneId: S.int('Scene id'),
      characterId: S.int('Project character id'),
      set: S.textMap('placeholder name → value'),
      unset: S.strs('placeholder names to clear'),
    },
    ['sceneId', 'characterId'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const sceneId = reqInt(o, 'sceneId')
    const { scene, projectId } = sceneOrThrow(sceneId, ctx)
    const c = characterOfProject(reqInt(o, 'characterId'), projectId)
    const next = placeholderNext(o)
    if (Object.keys(next).length === 0)
      throw new ToolError('Nothing to change: pass "set" and/or "unset"')
    const target = overrideTarget(l, scene.name, c.name)
    const ch = flatChange(
      'override',
      overrideId(sceneId, c.id),
      target,
      l,
      overrideSnapshot(sceneId, c.id) ?? {},
      next,
    )
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: ch.keys.map((k) => fieldLabel(l, k)).join(', '),
        href: sceneHref(projectId, sceneId),
      },
      entries: diffEntries(l, ch.before, ch.after),
      note: ch.keys.length ? undefined : noChange(l),
      run: async () => {
        if (ch.record) {
          const o2 = db
            .select({ placeholders: characterSceneOverrides.placeholders })
            .from(characterSceneOverrides)
            .where(
              and(
                eq(characterSceneOverrides.projectSceneId, sceneId),
                eq(characterSceneOverrides.characterId, c.id),
              ),
            )
            .get()
          const patch = Object.fromEntries(
            Object.entries(ch.after).map(([k, v]) => [
              k.slice('placeholders.'.length),
              v,
            ]),
          )
          await sceneWrites.upsertCharacterOverride({
            projectSceneId: sceneId,
            characterId: c.id,
            placeholders: JSON.stringify(
              applyMap(parseObj(o2?.placeholders), patch),
            ),
          })
        }
        return {
          llm: { ok: true, sceneId, characterId: c.id, changed: ch.keys },
          changes: ch.record ? [ch.record] : [],
          broadcast: sceneBroadcast(projectId, 'override', [
            overrideId(sceneId, c.id),
          ]),
        }
      },
    })
  },
})

const setCharacterPresence = defineWriteTool({
  name: 'set_character_presence',
  description:
    'Set whether a character appears in one scene ("sceneId") or several ("sceneIds", same project): "default" (follow the character\'s appearance setting), "on", "off" (removed from the image) or "replace" (use replacePrompt / replaceNegative instead of the character prompt in the scene).',
  parameters: schema(
    {
      sceneId: S.int('Scene id'),
      sceneIds: S.ints('Several scene ids (same project)'),
      characterId: S.int('Project character id'),
      presence: { type: 'string', enum: ['default', 'on', 'off', 'replace'] },
      replacePrompt: S.str('Prompt used in this scene when presence = replace'),
      replaceNegative: S.str(
        'Negative used in this scene when presence = replace',
      ),
    },
    ['characterId', 'presence'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const sceneIdList =
      o.sceneIds !== undefined ? intList(o, 'sceneIds') : [reqInt(o, 'sceneId')]
    const infos = scenesOrThrow(sceneIdList, ctx)
    const projectId = infos[0].projectId
    const c = characterOfProject(reqInt(o, 'characterId'), projectId)
    const presArg = o.presence
    if (!['default', 'on', 'off', 'replace'].includes(String(presArg)))
      throw new ToolError(
        '"presence" must be "default", "on", "off" or "replace"',
      )
    const next: Record<string, Json> = {
      presence: presArg === 'default' ? null : String(presArg),
    }
    const rp = optText(o, 'replacePrompt')
    const rn = optText(o, 'replaceNegative')
    if (rp !== undefined) next.replacePrompt = rp
    if (rn !== undefined) next.replaceNegative = rn
    const rows = infos.map((info) => {
      const target = overrideTarget(l, info.scene.name, c.name)
      return {
        sceneId: info.scene.id,
        target,
        ...flatChange(
          'override',
          overrideId(info.scene.id, c.id),
          target,
          l,
          overrideSnapshot(info.scene.id, c.id) ?? {},
          next,
        ),
      }
    })
    const changed = rows.filter((r) => r.record)
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target:
          rows.length === 1
            ? rows[0].target
            : `${multiTarget(
                l,
                infos.map((i) => i.scene.name),
              )} · ${kindLabel(l, 'character', c.name)}`,
        summary: String(presArg),
        href:
          infos.length === 1
            ? sceneHref(projectId, infos[0].scene.id)
            : `/workspace/${projectId}`,
      },
      entries:
        rows.length === 1
          ? diffEntries(l, rows[0].before, rows[0].after)
          : rows.flatMap((r) => diffEntries(l, r.before, r.after, r.target)),
      note: changed.length ? undefined : noChange(l),
      run: async () => {
        for (const r of changed) {
          await sceneWrites.setCharacterPresence({
            sceneId: r.sceneId,
            characterId: c.id,
            ...('presence' in r.after && {
              presence: r.after.presence as PresenceSetting,
            }),
            ...('replacePrompt' in r.after && {
              replacePrompt: String(r.after.replacePrompt ?? ''),
            }),
            ...('replaceNegative' in r.after && {
              replaceNegative: String(r.after.replaceNegative ?? ''),
            }),
          })
        }
        return {
          llm: {
            ok: true,
            updatedScenes: changed.map((r) => r.sceneId),
            characterId: c.id,
            presence: presArg,
          },
          changes: changed.map((r) => r.record as ChangeRecordInput),
          broadcast: sceneBroadcast(
            projectId,
            'override',
            rows.map((r) => overrideId(r.sceneId, c.id)),
          ),
        }
      },
    })
  },
})

const setCharacterPosition = defineWriteTool({
  name: 'set_character_position',
  description:
    'Set a character\'s position in one or more scenes: {"mode":"inherit"} (use the character default), {"mode":"ai"}, {"mode":"random"} or {"mode":"fixed","x":0–1,"y":0–1} (top-left origin).',
  parameters: schema(
    {
      sceneIds: S.ints('Scene ids (same project)'),
      characterId: S.int('Project character id'),
      position: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['inherit', 'ai', 'random', 'fixed'] },
          x: { type: 'number' },
          y: { type: 'number' },
        },
        required: ['mode'],
      },
    },
    ['sceneIds', 'characterId', 'position'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const infos = scenesOrThrow(intList(o, 'sceneIds'), ctx)
    const projectId = infos[0].projectId
    const c = characterOfProject(reqInt(o, 'characterId'), projectId)
    const spec = parsePositionSpec(o.position, true)
    if (!spec)
      throw new ToolError(
        'position must be {"mode":"inherit"|"ai"|"random"} or {"mode":"fixed","x":0–1,"y":0–1}',
      )
    const value: Json = spec.mode === 'inherit' ? null : toJson(spec)
    const rows = infos.map((info) => {
      const target = overrideTarget(l, info.scene.name, c.name)
      return {
        info,
        target,
        ...flatChange(
          'override',
          overrideId(info.scene.id, c.id),
          target,
          l,
          overrideSnapshot(info.scene.id, c.id) ?? {},
          { position: value },
        ),
      }
    })
    const changed = rows.filter((r) => r.record)
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target: `${multiTarget(
          l,
          infos.map((i) => i.scene.name),
        )} · ${kindLabel(l, 'character', c.name)}`,
        summary: `${fieldLabel(l, 'position')}: ${spec.mode}`,
        href:
          infos.length === 1
            ? sceneHref(projectId, infos[0].scene.id)
            : `/workspace/${projectId}`,
      },
      entries: rows.flatMap((r) => diffEntries(l, r.before, r.after, r.target)),
      note: changed.length ? undefined : noChange(l),
      run: async () => {
        if (changed.length) {
          await sceneWrites.setCharacterPositionOverride({
            projectSceneIds: changed.map((r) => r.info.scene.id),
            characterId: c.id,
            position: spec,
          })
        }
        return {
          llm: {
            ok: true,
            updatedScenes: changed.map((r) => r.info.scene.id),
          },
          changes: changed.map((r) => r.record as ChangeRecordInput),
          broadcast: sceneBroadcast(
            projectId,
            'override',
            rows.map((r) => overrideId(r.info.scene.id, c.id)),
          ),
        }
      },
    })
  },
})

// ─── axes / style ───────────────────────────────────────────────────────────

const setSceneAxes = defineWriteTool({
  name: 'set_scene_axes',
  description:
    'Set global character-parts axis values (e.g. View, Framing) of one or more scenes by NAME: {"View": "Back", "Framing": "Upper body"}. Other axes stay as they are.',
  parameters: schema(
    {
      sceneIds: S.ints('Scene ids (same project)'),
      axes: S.textMap('axis name → value name'),
    },
    ['sceneIds', 'axes'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const infos = scenesOrThrow(intList(o, 'sceneIds'), ctx)
    const projectId = infos[0].projectId
    const axesArg = textMap(o, 'axes')
    if (Object.keys(axesArg).length === 0)
      throw new ToolError('"axes" must name at least one axis')
    const lib = loadLibraryData(projectId)
    const globals = lib.axes.filter(
      (a) => a.ownerCharacterId === null && a.ownerItemId === null,
    )
    const ids: Record<string, number> = {}
    const names = new Map<string, string>()
    for (const [axisName, valueName] of Object.entries(axesArg)) {
      const axis = resolveRef('global axis', axisName, globals)
      const value = resolveRef(
        `value of axis ${axis.name}`,
        valueName,
        axis.values,
      )
      ids[String(axis.id)] = value.id
      names.set(String(axis.id), axis.name)
    }
    const valueName = (axisId: string, v: Json | undefined) => {
      if (v === null || v === undefined) return null
      const axis = globals.find((a) => String(a.id) === axisId)
      return axis?.values.find((x) => x.id === v)?.name ?? `#${String(v)}`
    }
    const rows = infos.map((info) => {
      const target = sceneTarget(l, info.scene.name)
      const ch = flatChange(
        'scene',
        String(info.scene.id),
        target,
        l,
        sceneSnapshot(info.scene.id) ?? {},
        flat('axisValues', ids),
      )
      if (ch.record) {
        ch.record.targetLabel = changeLabel(
          target,
          ch.keys.map((k) => names.get(k.slice('axisValues.'.length)) ?? k),
        )
      }
      return { info, target, ...ch }
    })
    const changed = rows.filter((r) => r.record)
    const entries = rows.flatMap((r) =>
      r.keys.map((k) => {
        const axisId = k.slice('axisValues.'.length)
        return {
          label: `${r.target} · ${names.get(axisId) ?? axisId}`,
          before: valueName(axisId, r.before[k]),
          after: valueName(axisId, r.after[k]),
        }
      }),
    )
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target: multiTarget(
          l,
          infos.map((i) => i.scene.name),
        ),
        summary: Object.entries(axesArg)
          .map(([a, v]) => `${a}: ${v}`)
          .join(', '),
        href:
          infos.length === 1
            ? sceneHref(projectId, infos[0].scene.id)
            : `/workspace/${projectId}`,
      },
      entries,
      note: changed.length ? undefined : noChange(l),
      run: async () => {
        if (changed.length) {
          await sceneWrites.bulkSetSceneAxisValues({
            sceneIds: changed.map((r) => r.info.scene.id),
            axisValues: ids,
          })
        }
        return {
          llm: { ok: true, updatedScenes: changed.map((r) => r.info.scene.id) },
          changes: changed.map((r) => r.record as ChangeRecordInput),
          broadcast: sceneBroadcast(
            projectId,
            'scene',
            rows.map((r) => String(r.info.scene.id)),
          ),
        }
      },
    })
  },
})

const setSceneStyle = defineWriteTool({
  name: 'set_scene_style',
  description:
    'Give one or more scenes their own style choice, or make them follow the project again ({"follow": true}). Otherwise pass mode none|single|multi with style ids/names (and pick for multi).',
  parameters: schema(
    {
      sceneIds: S.ints('Scene ids (same project)'),
      follow: {
        type: 'boolean',
        description: 'true = follow the project style',
      },
      mode: { type: 'string', enum: ['none', 'single', 'multi'] },
      styles: {
        type: 'array',
        items: { type: ['integer', 'string'] },
        description: 'Style ids or names',
      },
      pick: { type: 'string', enum: ['random', 'sequential'] },
    },
    ['sceneIds'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const infos = scenesOrThrow(intList(o, 'sceneIds'), ctx)
    const projectId = infos[0].projectId
    let value: Json
    if (o.follow === true) value = null
    else if (o.mode !== undefined) value = toJson(styleChoiceArg(o))
    else throw new ToolError('Pass {"follow": true} or a "mode"')
    const rows = infos.map((info) => {
      const target = sceneTarget(l, info.scene.name)
      return {
        info,
        target,
        ...flatChange(
          'scene',
          String(info.scene.id),
          target,
          l,
          sceneSnapshot(info.scene.id) ?? {},
          { style: value },
        ),
      }
    })
    const changed = rows.filter((r) => r.record)
    const show = (v: Json | undefined) =>
      v === null || v === undefined
        ? tr(l, 'follow project', '프로젝트 따름')
        : styleChoiceText(v)
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target: multiTarget(
          l,
          infos.map((i) => i.scene.name),
        ),
        summary: `${fieldLabel(l, 'style')}: ${show(value)}`,
        href:
          infos.length === 1
            ? sceneHref(projectId, infos[0].scene.id)
            : `/workspace/${projectId}`,
      },
      entries: rows
        .filter((r) => r.record)
        .map((r) => ({
          label: `${r.target} · ${fieldLabel(l, 'style')}`,
          before: show(r.before.style),
          after: show(r.after.style),
        })),
      note: changed.length ? undefined : noChange(l),
      run: async () => {
        if (changed.length) {
          await sceneWrites.bulkSetSceneStyle({
            sceneIds: changed.map((r) => r.info.scene.id),
            style: value === null ? null : styleChoiceArg(o),
          })
        }
        return {
          llm: { ok: true, updatedScenes: changed.map((r) => r.info.scene.id) },
          changes: changed.map((r) => r.record as ChangeRecordInput),
          broadcast: sceneBroadcast(
            projectId,
            'scene',
            rows.map((r) => String(r.info.scene.id)),
          ),
        }
      },
    })
  },
})

// ─── move / delete ──────────────────────────────────────────────────────────

const moveScenes = defineWriteTool({
  name: 'move_scenes',
  description:
    'Move scenes to another pack of the same project (to its end). Name clashes in the target pack get " (2)", " (3)" … Pass targetPackId or targetPackName.',
  parameters: schema(
    {
      sceneIds: S.ints('Scene ids (same project)'),
      targetPackId: S.int('Target pack id'),
      targetPackName: S.str('Target pack name'),
    },
    ['sceneIds'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const infos = scenesOrThrow(intList(o, 'sceneIds'), ctx)
    const projectId = infos[0].projectId
    const ref = o.targetPackId ?? o.targetPackName
    if (ref === undefined)
      throw new ToolError('Pass targetPackId or targetPackName')
    const pack = packOfProject(projectId, ref)
    const moving = infos.filter((i) => i.scene.projectScenePackId !== pack.id)
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target: multiTarget(
          l,
          infos.map((i) => i.scene.name),
        ),
        summary: `→ ${tr(l, 'pack', '팩')} "${pack.name}"`,
        href: `/workspace/${projectId}`,
      },
      entries: moving.map((i) => ({
        label: `${sceneTarget(l, i.scene.name)} · ${fieldLabel(l, 'packId')}`,
        before: i.packName,
        after: pack.name,
      })),
      note: moving.length ? undefined : noChange(l),
      run: async () => {
        const befores = moving.map((i) => ({
          id: i.scene.id,
          name: i.scene.name,
          before: {
            packId: i.scene.projectScenePackId,
            name: i.scene.name,
            index: sceneIndex(i.scene.id),
          },
        }))
        const res = await packWrites.moveProjectScenes({
          projectId,
          sceneIds: moving.map((i) => i.scene.id),
          targetPackId: pack.id,
        })
        const changes: Array<ChangeRecordInput> = befores.map((b) => {
          const now = sceneSnapshot(b.id)
          const after = { packId: now?.packId ?? null, name: now?.name ?? null }
          return {
            targetType: 'scene',
            targetId: String(b.id),
            targetLabel: changeLabel(sceneTarget(l, b.name), [
              fieldLabel(l, 'packId'),
            ]),
            op: 'update',
            before: b.before,
            after,
            undoable: true,
          }
        })
        return {
          llm: { ok: true, moved: res.moved, renamed: res.renamed },
          changes,
          broadcast: sceneBroadcast(
            projectId,
            'scene',
            infos.map((i) => String(i.scene.id)),
          ),
        }
      },
    })
  },
})

const deleteScene = defineWriteTool({
  name: 'delete_scene',
  description:
    "Delete project scenes. Image files stay on disk, but the scenes' images disappear from the gallery — deleting a scene that has images cannot be undone (the user is always asked). Image-less scenes can be undone.",
  parameters: schema({ sceneIds: S.ints('Scene ids (same project)') }, [
    'sceneIds',
  ]),
  grade: 'delete',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const infos = scenesOrThrow(intList(o, 'sceneIds'), ctx)
    const projectId = infos[0].projectId
    const counts = infos.map((i) => sceneImageCount(i.scene.id))
    const images = counts.reduce((a, b) => a + b, 0)
    return Promise.resolve({
      display: {
        verb: 'delete' as const,
        target: multiTarget(
          l,
          infos.map((i) => i.scene.name),
        ),
        summary: images
          ? tr(l, `${images} images`, `이미지 ${images}장`)
          : tr(l, 'no images', '이미지 없음'),
      },
      entries: infos.map((i, n) => ({
        label: sceneTarget(l, i.scene.name),
        before: tr(l, `${counts[n]} images`, `이미지 ${counts[n]}장`),
        after: null,
      })),
      irreversible: images > 0,
      ...(images > 0 && {
        irreversibleReason: tr(
          l,
          `${images} images disappear from the gallery (files stay) · can't be undone`,
          `이미지 ${images}장이 갤러리에서 사라져요 (파일은 남음) · 되돌릴 수 없음`,
        ),
      }),
      run: async () => {
        const fulls = infos.map((i, n) => ({
          info: i,
          full: counts[n] === 0 ? sceneFull(i.scene.id) : null,
          images: counts[n],
        }))
        // Never delete image files (spec §5.3)
        await sceneWrites.bulkDeleteProjectScenes({
          ids: infos.map((i) => i.scene.id),
          deleteFiles: false,
        })
        return {
          llm: {
            ok: true,
            deleted: infos.map((i) => i.scene.id),
            imagesRemovedFromGallery: images,
          },
          changes: fulls.map((f) => ({
            targetType: 'scene' as const,
            targetId: String(f.info.scene.id),
            targetLabel: sceneTarget(l, f.info.scene.name),
            op: 'delete' as const,
            before: f.full,
            after: null,
            undoable: f.images === 0,
          })),
          broadcast: sceneBroadcast(
            projectId,
            'scene',
            infos.map((i) => String(i.scene.id)),
          ),
        }
      },
    })
  },
})

// ─── reserve counts (browser) ───────────────────────────────────────────────

const setReserveCounts = defineWriteTool({
  name: 'set_reserve_counts',
  description:
    'Set how many images each scene will generate (the reserve steppers of the workspace, stored in the open app tab). counts = {sceneId: n} (0–999, null = back to the default), defaultCount = the project default. Needs an open app tab.',
  parameters: schema(
    {
      projectId: S.int('Project id'),
      counts: {
        type: 'object',
        additionalProperties: { type: ['integer', 'null'] },
        description: 'sceneId → image count',
      },
      defaultCount: S.int('Default count for scenes without their own'),
    },
    ['projectId'],
  ),
  grade: 'write',
  planKind: 'reserve',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const projectId = reqInt(o, 'projectId')
    const p = projectOrThrow(projectId)
    const counts = (objArg(o, 'counts') ?? {}) as Record<string, number | null>
    const defaultCount = optInt(o, 'defaultCount')
    const sceneIds = Object.keys(counts)
    if (sceneIds.length === 0 && defaultCount === undefined)
      throw new ToolError('Pass counts and/or defaultCount')
    const scenes = sceneIds.map((id) =>
      sceneOrThrow(Number(id), ctx, projectId),
    )
    for (const [k, n] of Object.entries(counts))
      if (n !== null && (!Number.isInteger(n) || n < 0 || n > 999))
        throw new ToolError(`Count for scene ${k} must be an integer 0–999`)
    if (defaultCount !== undefined && (defaultCount < 0 || defaultCount > 999))
      throw new ToolError('defaultCount must be 0–999')
    // Current values (also fails early with no-tab)
    const { after: cur } = await requestClientAction({
      type: 'reserve.read',
      projectId,
      sceneIds: sceneIds.map(Number),
    })
    const now = (cur ?? {}) as ReserveSnapshot
    const label = (id: string) =>
      sceneTarget(
        l,
        scenes.find((s) => String(s.scene.id) === id)?.scene.name ?? id,
      )
    const reserveWord = tr(l, 'Reserve', '예약')
    const entries: Array<DiffEntry> = [
      ...sceneIds.map((id) => ({
        label: `${label(id)} · ${reserveWord}`,
        before: now.counts?.[id] == null ? null : String(now.counts[id]),
        after: counts[id] == null ? null : String(counts[id]),
      })),
      ...(defaultCount !== undefined
        ? [
            {
              label: tr(l, 'Default count', '기본 장수'),
              before:
                now.defaultCount === undefined
                  ? null
                  : String(now.defaultCount),
              after: String(defaultCount),
            },
          ]
        : []),
    ]
    const target = `${kindLabel(l, 'project', p.name)} · ${tr(l, 'reserve counts', '예약 장수')}`
    return {
      display: {
        verb: 'update' as const,
        target,
        summary: tr(l, `${sceneIds.length} scenes`, `씬 ${sceneIds.length}개`),
        href: `/workspace/${projectId}`,
      },
      entries,
      run: async () => {
        const res = await requestClientAction({
          type: 'reserve.set',
          projectId,
          counts,
          ...(defaultCount !== undefined && { defaultCount }),
        })
        return {
          llm: { ok: true, projectId, counts, defaultCount },
          changes: [
            {
              targetType: 'reserve' as const,
              targetId: reserveTargetId(
                projectId,
                sceneIds,
                defaultCount !== undefined,
              ),
              targetLabel: target,
              op: 'update' as const,
              before: res.before,
              after: res.after,
              undoable: true,
            },
          ],
          broadcast: [{ type: 'reserve' as const, projectId }],
        }
      },
    }
  },
})

export const SCENE_WRITE_TOOLS: Array<WriteTool> = [
  addScene,
  renameScene,
  updateScenePlaceholders,
  updateCharacterOverride,
  setCharacterPresence,
  setCharacterPosition,
  setSceneAxes,
  setSceneStyle,
  moveScenes,
  deleteScene,
  setReserveCounts,
]
