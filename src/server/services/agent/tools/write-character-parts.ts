/**
 * Write tools — character parts on project characters and scenes, and LoRA
 * lists: slot parts arguments shared by create_character / update_character
 * (linked library character, default outfit with variable values, local-axis
 * defaults, character LoRAs), detach_character, per-scene character parts
 * (outfit / axes / reset, several scenes at once), scene LoRAs and project
 * LoRAs. Records are flat (`outfit`, `axisValues.<id>`, `loras`), undone by
 * the project adapters.
 */
import { asc, eq } from 'drizzle-orm'
import { db } from '../../../db'
import { characterSceneOverrides, characters } from '../../../db/schema'
import * as libraryWrites from '../../writes/library'
import * as projectWrites from '../../writes/projects'
import * as sceneWrites from '../../writes/project-scenes'
import {
  libraryCharacterSnapshot,
  outfitItemSnapshot,
  ownerDigest,
} from '../undo/parts-adapters'
import {
  characterRow,
  characterSnapshot,
  overrideId,
  overrideSnapshot,
  projectRow,
  projectSnapshot,
  sceneSnapshot,
} from '../undo/project-adapters'
import {
  HAIR_ENTRY_SCHEMA,
  LORAS_SCHEMA,
  OUTFIT_SCHEMA,
  axesArg,
  globalAxesOf,
  hairEntryArg,
  libraryIn,
  localAxesOf,
  lorasArg,
  lorasText,
  outfitArg,
} from './parts-common'
import {
  S,
  changeLabel,
  changedKeys,
  defineWriteTool,
  fieldLabel,
  flat,
  intList,
  kindLabel,
  localeOf,
  parseObj,
  pick,
  reqInt,
  schema,
  strList,
  toJson,
  tr,
} from './write-helpers'
import {
  characterOfProject,
  flatChange,
  multiTarget,
  noChange,
  overrideTarget,
  sceneBroadcast,
  sceneHref,
  scenesOrThrow,
} from './write-scenes'
import { AXES_SCHEMA, partsDiff } from './slot-parts'
import { ToolError } from './types'
import type { Json } from './write-helpers'
import type { ChangeRecordInput, WriteTool } from './write-types'
import type { OwnedAxis } from '@/lib/agent/parts-args'
import type { LoraEntry } from '@/lib/loras'
import { parseOutfitEntries } from '@/lib/character-parts'
import { loraDisplayName, parseLoraOff, parseLoras } from '@/lib/loras'
import { parseSceneHair } from '@/lib/hair'
import { sceneHairKeyword } from '@/lib/agent/parts-args'

// ─── detach ─────────────────────────────────────────────────────────────────

const detachCharacter = defineWriteTool({
  name: 'detach_character',
  description:
    "Detach a project character from the global parts library: its linked library character and the global outfit items it uses (default outfit + scene outfits) are copied into project-only copies, and every character of this project that used them is relinked to the copies. Later edits of the global library no longer affect this project. Can be undone (relinks the globals, removes the copies if unchanged).",
  parameters: schema({ characterId: S.int('Project character id') }, [
    'characterId',
  ]),
  grade: 'write',
  planKind: 'character',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const id = reqInt(o, 'characterId')
    const c = characterRow(id)
    if (!c) throw new ToolError(`Unknown character ${id}`)
    const lib = libraryIn(c.projectId)
    const linked = lib.characters.find((x) => x.id === c.libraryCharacterId)
    const used = new Set(parseOutfitEntries(c.outfitItemIds).map((e) => e.id))
    for (const ov of db
      .select({
        o: characterSceneOverrides.outfitItemIds,
        h: characterSceneOverrides.hair,
      })
      .from(characterSceneOverrides)
      .where(eq(characterSceneOverrides.characterId, id))
      .all()) {
      if (ov.o) parseOutfitEntries(ov.o).forEach((e) => used.add(e.id))
      const h = parseSceneHair(ov.h)
      if (h && h !== 'none') used.add(h.id)
    }
    const charGlobal = linked && linked.projectId == null ? linked : undefined
    // The copied character's default hair is copied too
    if (charGlobal?.defaultHair) used.add(charGlobal.defaultHair.id)
    const items = lib.items.filter((i) => used.has(i.id) && i.projectId == null)
    if (!charGlobal && items.length === 0)
      throw new ToolError(
        'Nothing to detach: the character uses no global library character or outfit items',
      )
    const target = kindLabel(l, 'character', c.name)
    const copies = [
      ...(charGlobal ? [kindLabel(l, 'libraryCharacter', charGlobal.name)] : []),
      ...items.map((i) => kindLabel(l, 'outfitItem', i.name)),
    ]
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: tr(l, 'detach from the library', '라이브러리에서 분리'),
        href: `/workspace/${c.projectId}`,
      },
      entries: [
        {
          label: tr(l, 'Project-only copies', '프로젝트 전용 복사본'),
          before: null,
          after: copies.join(', '),
        },
      ],
      run: async () => {
        const slots = db
          .select()
          .from(characters)
          .where(eq(characters.projectId, c.projectId))
          .orderBy(asc(characters.slotIndex))
          .all()
        const overridesOf = (cid: number) =>
          db
            .select({ s: characterSceneOverrides.projectSceneId })
            .from(characterSceneOverrides)
            .where(eq(characterSceneOverrides.characterId, cid))
            .all()
            .map((r) => r.s)
        const beforeSlots = slots.map((s) => ({
          s,
          snap: characterSnapshot(s.id) ?? {},
          ovs: overridesOf(s.id).map((sceneId) => ({
            sceneId,
            snap: overrideSnapshot(sceneId, s.id) ?? {},
          })),
        }))
        const res = await libraryWrites.detachCharacterSlot({
          characterSlotId: id,
        })
        const changes: Array<ChangeRecordInput> = []
        if (
          res.libraryCharacterId != null &&
          res.libraryCharacterId !== c.libraryCharacterId
        ) {
          const snap = libraryCharacterSnapshot(res.libraryCharacterId)
          changes.push({
            targetType: 'library-character',
            targetId: String(res.libraryCharacterId),
            targetLabel: `${kindLabel(l, 'libraryCharacter', String(snap?.name ?? ''))} · ${tr(l, 'project copy', '프로젝트 복사본')}`,
            op: 'create',
            before: null,
            after: {
              ...(snap ?? {}),
              '#digest': ownerDigest('character', res.libraryCharacterId),
            },
            undoable: true,
          })
        }
        for (const copyId of Object.values(res.itemIdMap)) {
          const snap = outfitItemSnapshot(copyId)
          changes.push({
            targetType: 'outfit-item',
            targetId: String(copyId),
            targetLabel: `${kindLabel(l, 'outfitItem', String(snap?.name ?? ''))} · ${tr(l, 'project copy', '프로젝트 복사본')}`,
            op: 'create',
            before: null,
            after: {
              ...(snap ?? {}),
              '#digest': ownerDigest('item', copyId),
            },
            undoable: true,
          })
        }
        const keysOf = (a: Record<string, Json>, b: Record<string, Json>) =>
          [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
            (k) =>
              (k === 'libraryCharacterId' ||
                k === 'outfit' ||
                k === 'hair' ||
                k.startsWith('axisValues.')) &&
              JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null),
          )
        const full = (snap: Record<string, Json>, keys: Array<string>) =>
          Object.fromEntries(keys.map((k) => [k, snap[k] ?? null]))
        for (const b of beforeSlots) {
          const now = characterSnapshot(b.s.id) ?? {}
          const keys = keysOf(b.snap, now)
          if (keys.length)
            changes.push({
              targetType: 'character',
              targetId: String(b.s.id),
              targetLabel: changeLabel(
                kindLabel(l, 'character', b.s.name),
                [tr(l, 'detach', '분리')],
              ),
              op: 'update',
              before: full(b.snap, keys),
              after: full(now, keys),
              undoable: true,
            })
          for (const ov of b.ovs) {
            const nowOv = overrideSnapshot(ov.sceneId, b.s.id) ?? {}
            const k2 = keysOf(ov.snap, nowOv)
            if (k2.length)
              changes.push({
                targetType: 'override',
                targetId: overrideId(ov.sceneId, b.s.id),
                targetLabel: changeLabel(
                  `${kindLabel(l, 'character', b.s.name)} · #${ov.sceneId}`,
                  [tr(l, 'detach', '분리')],
                ),
                op: 'update',
                before: full(ov.snap, k2),
                after: full(nowOv, k2),
                undoable: true,
              })
          }
        }
        return {
          llm: {
            ok: true,
            libraryCharacterId: res.libraryCharacterId,
            itemIdMap: res.itemIdMap,
          },
          changes,
          broadcast: [
            { type: 'character' as const, id: String(id), projectId: c.projectId },
            { type: 'project' as const, id: String(c.projectId) },
            { type: 'library-character' as const, id: String(res.libraryCharacterId ?? '') },
          ],
        }
      },
    })
  },
})

// ─── per-scene character parts ──────────────────────────────────────────────

const setCharacterSceneParts = defineWriteTool({
  name: 'set_character_scene_parts',
  description:
    "Set a project character's parts in one or more scenes (same project): \"outfit\" = \"default\" (use the character's default outfit) or a list of outfit items (with optional variable values) worn in these scenes only; \"hair\" = a hair item (name/id or {item, vars}) for these scenes, \"none\" = no hair in these scenes, \"default\" = follow (hair in the scene outfit > in the default outfit > the library character's default hair); \"axes\" = per-character axis values in these scenes ({\"View\": \"Back\", \"Zipper (Blazer)\": \"Open\"}; null = inherit the scene / slot value); \"reset\": true clears outfit, hair and axes first.",
  parameters: schema(
    {
      sceneIds: S.ints('Scene ids (same project)'),
      characterId: S.int('Project character id'),
      outfit: {
        anyOf: [
          { type: 'string', enum: ['default'] },
          { type: 'null' },
          OUTFIT_SCHEMA,
        ],
        description:
          '"default" / null = the character\'s default outfit; or the outfit items list (a list without a hair item keeps a hair already in this scene outfit)',
      },
      hair: {
        anyOf: [
          { type: 'string', enum: ['default', 'none'] },
          { type: 'null' },
          HAIR_ENTRY_SCHEMA,
        ],
        description:
          '"default" / null = follow, "none" = no hair, or a hair item (name / id / {item, vars})',
      },
      axes: AXES_SCHEMA,
      reset: {
        type: 'boolean',
        description: 'Clear outfit, hair and axes first',
      },
    },
    ['sceneIds', 'characterId'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const infos = scenesOrThrow(intList(o, 'sceneIds'), ctx)
    const projectId = infos[0].projectId
    const c = characterOfProject(reqInt(o, 'characterId'), projectId)
    if (
      o.outfit === undefined &&
      o.hair === undefined &&
      o.axes === undefined &&
      o.reset !== true
    )
      throw new ToolError('Nothing to change: pass outfit, hair, axes or reset')
    const lib = libraryIn(projectId)
    const slotOutfit = parseOutfitEntries(c.outfitItemIds)
    const rows = infos.map((info) => {
      const cur = overrideSnapshot(info.scene.id, c.id) ?? {}
      const next: Record<string, Json> = {}
      if (o.reset === true) {
        next.outfit = null
        next.hair = null
        for (const k of Object.keys(cur))
          if (k.startsWith('axisValues.')) next[k] = null
      }
      let outfit =
        'outfit' in next
          ? null
          : cur.outfit == null
            ? null
            : parseOutfitEntries(JSON.stringify(cur.outfit))
      if (o.outfit !== undefined) {
        if (o.outfit === null || o.outfit === 'default') {
          outfit = null
          next.outfit = null
        } else {
          outfit = outfitArg(o.outfit, lib, outfit ?? slotOutfit, 'outfit', {
            keepHairFrom: outfit ?? [],
          })
          next.outfit = toJson(outfit)
        }
      }
      if (o.hair !== undefined) {
        const kw = sceneHairKeyword(o.hair)
        if (kw !== undefined) next.hair = kw
        else {
          const h = 'hair' in next ? null : parseSceneHair(cur.hair ?? null)
          next.hair = toJson(
            hairEntryArg(o.hair, lib, h === 'none' ? null : h, 'hair'),
          )
        }
      }
      if (o.axes !== undefined) {
        // Local axes of a scene hair item count too
        const h = parseSceneHair('hair' in next ? next.hair : (cur.hair ?? null))
        const axes: Array<OwnedAxis> = [
          ...globalAxesOf(lib),
          ...localAxesOf(lib, c.libraryCharacterId, [
            ...(h && h !== 'none' ? [h] : []),
            ...(outfit ?? slotOutfit),
          ]),
        ]
        const { set, unset } = axesArg(o.axes, axes)
        Object.assign(next, flat('axisValues', set))
        for (const id of unset) next[`axisValues.${id}`] = null
      }
      const target = overrideTarget(l, info.scene.name, c.name)
      return {
        info,
        target,
        ...flatChange(
          'override',
          overrideId(info.scene.id, c.id),
          target,
          l,
          cur,
          next,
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
        summary: tr(l, 'parts', '파츠'),
        href:
          infos.length === 1
            ? sceneHref(projectId, infos[0].scene.id)
            : `/workspace/${projectId}`,
      },
      entries: rows.flatMap((r) =>
        partsDiff(l, r.before, r.after, lib, infos.length > 1 ? r.target : undefined),
      ),
      note: changed.length ? undefined : noChange(l),
      run: async () => {
        for (const r of changed) {
          const axisKeys = Object.keys(r.after).filter((k) =>
            k.startsWith('axisValues.'),
          )
          const ov = overrideSnapshot(r.info.scene.id, c.id) ?? {}
          const axes: Record<string, number> = {}
          for (const [k, v] of Object.entries(ov))
            if (k.startsWith('axisValues.') && typeof v === 'number')
              axes[k.slice(11)] = v
          for (const k of axisKeys) {
            const v = r.after[k]
            if (v === null) delete axes[k.slice(11)]
            else axes[k.slice(11)] = v as number
          }
          await sceneWrites.updateCharacterOverrideParts({
            sceneId: r.info.scene.id,
            characterId: c.id,
            ...(axisKeys.length > 0 && { axisValues: axes }),
            ...('outfit' in r.after && {
              outfitItemIds:
                r.after.outfit === null
                  ? null
                  : parseOutfitEntries(JSON.stringify(r.after.outfit)),
            }),
            ...('hair' in r.after && {
              hair: parseSceneHair(r.after.hair),
            }),
          })
        }
        return {
          llm: { ok: true, updatedScenes: changed.map((r) => r.info.scene.id) },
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

// ─── LoRAs: scenes / project ────────────────────────────────────────────────

function projectLoras(projectId: number): Array<LoraEntry> {
  const params = parseObj(projectRow(projectId)?.parameters)
  return parseLoras(JSON.stringify(params.loras ?? []))
}

/** Project LoRA names by name / display name (errors list the project's). */
function projectLoraNames(
  refs: Array<string>,
  list: Array<LoraEntry>,
  key: string,
): Array<string> {
  return refs.map((r) => {
    const g = r.trim().toLowerCase()
    const hit =
      list.find((x) => x.name.toLowerCase() === g) ??
      list.find((x) => loraDisplayName(x.name).toLowerCase() === g)
    if (!hit)
      throw new ToolError(
        `"${key}": "${r}" is not a project LoRA. Project LoRAs: ${
          list.map((x) => `"${x.name}"`).join(', ') || '(none)'
        }`,
      )
    return hit.name
  })
}

const setSceneLoras = defineWriteTool({
  name: 'set_scene_loras',
  description:
    'Change the LoRAs of one or more scenes (same project; applied with the ComfyUI engine only): "loras" REPLACES the scene-only LoRA list; "add" adds / updates entries; "remove" removes scene-only LoRAs by name; "projectOff" turns project LoRAs off in these scenes, "projectOn" turns them back on.',
  parameters: schema(
    {
      sceneIds: S.ints('Scene ids (same project)'),
      loras: LORAS_SCHEMA,
      add: LORAS_SCHEMA,
      remove: S.strs('Scene-only LoRA names to remove'),
      projectOff: S.strs('Project LoRA names to turn off in these scenes'),
      projectOn: S.strs('Project LoRA names to turn back on'),
    },
    ['sceneIds'],
  ),
  grade: 'write',
  planKind: 'scene',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const infos = scenesOrThrow(intList(o, 'sceneIds'), ctx)
    const projectId = infos[0].projectId
    if (
      ['loras', 'add', 'remove', 'projectOff', 'projectOn'].every(
        (k) => o[k] === undefined,
      )
    )
      throw new ToolError(
        'Nothing to change: pass loras, add, remove, projectOff or projectOn',
      )
    const proj = projectLoras(projectId)
    const off = o.projectOff
      ? projectLoraNames(strList(o, 'projectOff') ?? [], proj, 'projectOff')
      : []
    const on = o.projectOn
      ? projectLoraNames(strList(o, 'projectOn') ?? [], proj, 'projectOn')
      : []
    const remove = o.remove ? (strList(o, 'remove') ?? []).map((x) => x.trim().toLowerCase()) : []
    const lib = libraryIn(projectId)
    const rows: Array<
      ReturnType<typeof flatChange> & {
        info: (typeof infos)[number]
        target: string
      }
    > = []
    for (const info of infos) {
      const cur = sceneSnapshot(info.scene.id) ?? {}
      let list = parseLoras(JSON.stringify(cur.loras ?? []))
      const next: Record<string, Json> = {}
      if (o.loras !== undefined || o.add !== undefined || o.remove !== undefined) {
        if (o.loras !== undefined) list = await lorasArg(o.loras, list)
        if (o.add !== undefined) {
          const added = await lorasArg(o.add, list, 'add')
          list = [
            ...list.map((x) => added.find((a) => a.name === x.name) ?? x),
            ...added.filter((a) => !list.some((x) => x.name === a.name)),
          ]
        }
        if (remove.length) {
          const missing = remove.filter(
            (r) =>
              !list.some(
                (x) =>
                  x.name.toLowerCase() === r ||
                  loraDisplayName(x.name).toLowerCase() === r,
              ),
          )
          if (missing.length && infos.length === 1)
            throw new ToolError(
              `Scene "${info.scene.name}" has no scene LoRA ${missing.map((m) => `"${m}"`).join(', ')}. Its LoRAs: ${
                list.map((x) => `"${x.name}"`).join(', ') || '(none)'
              }`,
            )
          list = list.filter(
            (x) =>
              !remove.includes(x.name.toLowerCase()) &&
              !remove.includes(loraDisplayName(x.name).toLowerCase()),
          )
        }
        next.loras = toJson(list)
      }
      if (off.length || on.length) {
        const curOff = parseLoraOff(JSON.stringify(cur.loraOff ?? []))
        next.loraOff = [
          ...curOff.filter((n) => !on.includes(n)),
          ...off.filter((n) => !curOff.includes(n)),
        ]
      }
      const target = kindLabel(l, 'scene', info.scene.name)
      rows.push({
        info,
        target,
        ...flatChange('scene', String(info.scene.id), target, l, cur, next),
      })
    }
    const changed = rows.filter((r) => r.record)
    return {
      display: {
        verb: 'update' as const,
        target: multiTarget(
          l,
          infos.map((i) => i.scene.name),
        ),
        summary: fieldLabel(l, 'loras'),
        href:
          infos.length === 1
            ? sceneHref(projectId, infos[0].scene.id)
            : `/workspace/${projectId}`,
      },
      entries: rows.flatMap((r) =>
        partsDiff(l, r.before, r.after, lib, infos.length > 1 ? r.target : undefined),
      ),
      note: changed.length ? undefined : noChange(l),
      run: async () => {
        for (const r of changed)
          await sceneWrites.updateSceneLoras({
            sceneId: r.info.scene.id,
            ...('loras' in r.after && {
              loras: parseLoras(JSON.stringify(r.after.loras)),
            }),
            ...('loraOff' in r.after && {
              loraOff: parseLoraOff(JSON.stringify(r.after.loraOff)),
            }),
          })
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
    }
  },
})

const setProjectLoras = defineWriteTool({
  name: 'set_project_loras',
  description:
    'Set the project LoRAs (Params › Project LoRAs; every scene uses them unless turned off there; ComfyUI engine only). REPLACES the list; an entry for a LoRA already in it keeps its strength / keywords unless given.',
  parameters: schema(
    { projectId: S.int('Project id'), loras: LORAS_SCHEMA },
    ['projectId', 'loras'],
  ),
  grade: 'write',
  planKind: 'project',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const projectId = reqInt(o, 'projectId')
    const p = projectRow(projectId)
    if (!p) throw new ToolError(`Unknown project ${projectId}`)
    const list = await lorasArg(o.loras, projectLoras(projectId))
    const cur = projectSnapshot(projectId) ?? {}
    const next: Record<string, Json> = {
      'parameters.loras': list.length ? toJson(list) : null,
    }
    const keys = changedKeys(pick(cur, Object.keys(next)), next)
    const target = kindLabel(l, 'project', p.name)
    const before = pick(cur, keys)
    const after = pick(next, keys)
    return {
      display: {
        verb: 'update' as const,
        target,
        summary: fieldLabel(l, 'loras'),
        href: `/workspace/${projectId}`,
      },
      entries: keys.length
        ? [
            {
              label: fieldLabel(l, 'loras'),
              before: before['parameters.loras']
                ? lorasText(parseLoras(JSON.stringify(before['parameters.loras'])))
                : '–',
              after: list.length ? lorasText(list) : '–',
            },
          ]
        : [],
      note: keys.length ? undefined : noChange(l),
      run: async () => {
        if (keys.length) {
          const params = parseObj(projectRow(projectId)?.parameters)
          if (list.length) params.loras = toJson(list)
          else delete params.loras
          await projectWrites.updateProject({
            id: projectId,
            parameters: JSON.stringify(params),
          })
        }
        return {
          llm: { ok: true, projectId, loras: list.map((x) => x.name) },
          changes: keys.length
            ? [
                {
                  targetType: 'project' as const,
                  targetId: String(projectId),
                  targetLabel: changeLabel(target, [fieldLabel(l, 'loras')]),
                  op: 'update' as const,
                  before,
                  after,
                  undoable: true,
                },
              ]
            : [],
        }
      },
    }
  },
})

export const CHARACTER_PARTS_WRITE_TOOLS: Array<WriteTool> = [
  detachCharacter,
  setCharacterSceneParts,
  setSceneLoras,
  setProjectLoras,
]
