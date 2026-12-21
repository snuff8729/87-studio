/**
 * Write tools — the rest of the parts library: delete / duplicate library
 * characters and outfit items, outfit presets, axes (global + local) and
 * their values, body areas, and LoRA info (keywords, default strength,
 * memo). Adapters: `../undo/parts-adapters.ts`, `../undo/parts-more-adapters.ts`.
 * Deleting something that is referenced elsewhere strips those references
 * (or image links), so such deletes are flagged irreversible.
 */
import { asc, count, eq, isNotNull } from 'drizzle-orm'
import { db } from '../../../db'
import {
  characterSceneOverrides,
  characters,
  fragments,
  libraryAxes,
  libraryCharacters,
  loras as lorasTable,
  outfitPresets,
  projectScenePacks,
  projectScenes,
} from '../../../db/schema'
import * as libraryWrites from '../../writes/library'
import {
  getLoraDetail,
  parseTriggers,
  updateLoraInfo,
} from '../../lora-library'
import {
  libraryCharacterSnapshot,
  outfitItemSnapshot,
  ownerDigest,
  ownerFull,
  ownerImageCount,
} from '../undo/parts-adapters'
import {
  areaOrder,
  areaRow,
  areaSnapshot,
  areaUsage,
  axisFull,
  axisGroupIds,
  axisRow,
  axisSnapshot,
  axisUsageWithQuick,
  axisValuesOf,
  loraSnapshot,
  presetImageCount,
  presetRow,
  presetSnapshot,
} from '../undo/parts-more-adapters'
import {
  OUTFIT_SCHEMA,
  installedLoras,
  libraryIn,
  outfitArg,
  outfitText,
  ownedAxes,
} from './parts-common'
import {
  areaList,
  assertFreeName,
  charHref,
  characterRef,


  idOrName,
  imageArg,
  itemHref,
  itemRef,
  noChange,
  ownerArg,
  pidOf,
  update,
} from './write-parts'
import {
  S,
  changedKeys,
  defineWriteTool,
  fieldLabel,
  kindLabel,
  localeOf,
  objArg,
  optName,
  optText,
  pick,
  reqName,
  resolveRef,
  schema,
  toJson,
  tr,
  withoutIndex,
} from './write-helpers'
import { ToolError } from './types'
import type { DiffEntry, Json, Locale, Obj } from './write-helpers'
import type { ChangeRecordInput, WriteTool } from './write-types'
import type { ToolCtx } from './types'
import type { OwnedAxis } from '@/lib/agent/parts-args'
import type { LoraTrigger } from '@/lib/lora-meta'
import { axisLabel, findOwnedAxis, insertAt } from '@/lib/agent/parts-args'
import { parseOutfitEntries } from '@/lib/character-parts'
import { parseHairEntry, parseSceneHair } from '@/lib/hair'
import { loraDisplayName, roundStrength } from '@/lib/loras'

const OWNER_SCHEMA = {
  type: 'object',
  description:
    'Owner of a local axis: one of characterId, characterName, itemId, itemName (omit for global axes)',
  properties: {
    characterId: S.int('Library character id'),
    characterName: S.str('Library character name'),
    itemId: S.int('Outfit item id'),
    itemName: S.str('Outfit item name'),
  },
}

const AXES_HREF = '/characters?tab=axes'
const presetHref = (id: number) => `/characters?tab=presets&id=${id}`

const created = (
  targetType: ChangeRecordInput['targetType'],
  id: number | string,
  label: string,
  after: Json | null,
): ChangeRecordInput => ({
  targetType,
  targetId: String(id),
  targetLabel: label,
  op: 'create',
  before: null,
  after,
  undoable: true,
})

const deleted = (
  targetType: ChangeRecordInput['targetType'],
  id: number | string,
  label: string,
  before: Json | null,
  undoable: boolean,
): ChangeRecordInput => ({
  targetType,
  targetId: String(id),
  targetLabel: label,
  op: 'delete',
  before,
  after: null,
  undoable,
})

/**
 * Projects whose slots / scene overrides use a library character (link) or
 * an outfit item (default or scene outfit): their open workspaces refresh.
 */
function projectsUsing(kind: 'character' | 'item', id: number): Array<number> {
  const out = new Set<number>()
  if (kind === 'character') {
    for (const r of db
      .select({ p: characters.projectId })
      .from(characters)
      .where(eq(characters.libraryCharacterId, id))
      .all())
      out.add(r.p)
    return [...out]
  }
  const has = (raw: string | null) =>
    parseOutfitEntries(raw).some((e) => e.id === id)
  for (const r of db
    .select({ p: characters.projectId, o: characters.outfitItemIds })
    .from(characters)
    .all())
    if (has(r.o)) out.add(r.p)
  for (const r of db
    .select({
      p: projectScenePacks.projectId,
      o: characterSceneOverrides.outfitItemIds,
      h: characterSceneOverrides.hair,
    })
    .from(characterSceneOverrides)
    .innerJoin(
      projectScenes,
      eq(projectScenes.id, characterSceneOverrides.projectSceneId),
    )
    .innerJoin(
      projectScenePacks,
      eq(projectScenePacks.id, projectScenes.projectScenePackId),
    )
    .all()) {
    const h = parseSceneHair(r.h)
    if (has(r.o) || (h && h !== 'none' && h.id === id)) out.add(r.p)
  }
  // Slots linked to a library character whose default hair is this item
  for (const r of db
    .select({ p: characters.projectId, h: libraryCharacters.defaultHair })
    .from(characters)
    .innerJoin(
      libraryCharacters,
      eq(libraryCharacters.id, characters.libraryCharacterId),
    )
    .where(isNotNull(libraryCharacters.defaultHair))
    .all())
    if (parseHairEntry(r.h)?.id === id) out.add(r.p)
  return [...out]
}

const projectTargets = (ids: Array<number>, screen: number | undefined) =>
  [...new Set([...ids, ...(screen ? [screen] : [])])].map((p) => ({
    type: 'project' as const,
    id: String(p),
  }))

const fragmentTotal = (owner: { characterId?: number; itemId?: number }) =>
  db
    .select({ n: count() })
    .from(fragments)
    .where(
      owner.characterId != null
        ? eq(fragments.characterId, owner.characterId)
        : eq(fragments.itemId, owner.itemId ?? -1),
    )
    .get()?.n ?? 0

const imagesReason = (l: Locale, n: number) =>
  tr(
    l,
    `${n} generated image${n === 1 ? '' : 's'} link to it; those links are lost`,
    `생성 이미지 ${n}장의 연결이 사라져요`,
  )

// ─── library characters / outfit items: delete, duplicate ─────────────────

const deleteLibraryCharacter = defineWriteTool({
  name: 'delete_library_character',
  description:
    'Delete a library character (by "id" or "name") with its fragments and local axes. Project character slots linked to it become unlinked. Undo brings it back and relinks those slots (and Quick Generate characters, while an app tab is open), unless images were linked to it (then it cannot be undone).',
  parameters: schema({
    id: S.int('Library character id'),
    name: S.str('Library character name'),
  }),
  grade: 'delete',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const c = characterRef(idOrName(o, 'library character'), pidOf(ctx))
    const target = kindLabel(l, 'libraryCharacter', c.name)
    const images = ownerImageCount('character', c.id)
    const slots =
      db
        .select({ n: count() })
        .from(characters)
        .where(eq(characters.libraryCharacterId, c.id))
        .get()?.n ?? 0
    const irreversible = images > 0
    return Promise.resolve({
      display: {
        verb: 'delete' as const,
        target,
        summary: tr(
          l,
          `${fragmentTotal({ characterId: c.id })} fragments · ${slots} linked slots`,
          `조각 ${fragmentTotal({ characterId: c.id })}개 · 연결된 캐릭터 ${slots}개`,
        ),
        href: charHref(c.id),
      },
      entries: [],
      irreversible,
      ...(irreversible && { irreversibleReason: imagesReason(l, images) }),
      run: async () => {
        const before = ownerFull('character', c.id)
        const projects = projectsUsing('character', c.id)
        await libraryWrites.deleteLibraryCharacter(c.id)
        return {
          llm: { ok: true, deleted: c.id, unlinkedSlots: slots },
          changes: [
            deleted('library-character', c.id, target, before, !irreversible),
          ],
          broadcast: [
            { type: 'library-character' as const, id: String(c.id) },
            ...projectTargets(projects, ctx.screen?.projectId),
          ],
        }
      },
    })
  },
})

const duplicateLibraryCharacter = defineWriteTool({
  name: 'duplicate_library_character',
  description:
    'Copy a library character (by "id" or "name") with its fragments, local axes and LoRAs, as "<name> (2)".',
  parameters: schema({
    id: S.int('Library character id'),
    name: S.str('Library character name'),
  }),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const c = characterRef(idOrName(o, 'library character'), pidOf(ctx))
    const target = kindLabel(l, 'libraryCharacter', c.name)
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target,
        summary: tr(l, 'duplicate', '복제'),
        href: charHref(c.id),
      },
      entries: [],
      run: async () => {
        const copy = await libraryWrites.duplicateLibraryCharacter(c.id)
        const after = {
          ...(libraryCharacterSnapshot(copy.id) ?? {}),
          '#digest': ownerDigest('character', copy.id),
        }
        return {
          llm: { ok: true, libraryCharacterId: copy.id, name: copy.name },
          changes: [
            created(
              'library-character',
              copy.id,
              kindLabel(l, 'libraryCharacter', copy.name),
              after,
            ),
          ],
        }
      },
    })
  },
})

const deleteOutfitItem = defineWriteTool({
  name: 'delete_outfit_item',
  description:
    'Delete an outfit item (by "id" or "name") with its fragments and local axes. Outfits and presets that list it skip it; a hair item set as the default hair of a library character or as the hair of a scene is cleared. Undo brings it back into those outfits / hair settings (Quick Generate outfits too, while an app tab is open), unless images were linked to it (then it cannot be undone).',
  parameters: schema({
    id: S.int('Outfit item id'),
    name: S.str('Outfit item name'),
  }),
  grade: 'delete',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const it = itemRef(idOrName(o, 'outfit item'), pidOf(ctx))
    const target = kindLabel(l, 'outfitItem', it.name)
    const images = ownerImageCount('item', it.id)
    const irreversible = images > 0
    return Promise.resolve({
      display: {
        verb: 'delete' as const,
        target,
        summary: tr(
          l,
          `${fragmentTotal({ itemId: it.id })} fragments`,
          `조각 ${fragmentTotal({ itemId: it.id })}개`,
        ),
        href: itemHref(it.id),
      },
      entries: [],
      irreversible,
      ...(irreversible && { irreversibleReason: imagesReason(l, images) }),
      run: async () => {
        const before = ownerFull('item', it.id)
        const projects = projectsUsing('item', it.id)
        await libraryWrites.deleteOutfitItem(it.id)
        return {
          llm: { ok: true, deleted: it.id },
          changes: [deleted('outfit-item', it.id, target, before, !irreversible)],
          broadcast: [
            { type: 'outfit-item' as const, id: String(it.id) },
            ...projectTargets(projects, ctx.screen?.projectId),
          ],
        }
      },
    })
  },
})

const duplicateOutfitItem = defineWriteTool({
  name: 'duplicate_outfit_item',
  description:
    'Copy an outfit item (by "id" or "name") with its fragments, local axes, conditions, cover rules and variables, as "<name> (2)".',
  parameters: schema({
    id: S.int('Outfit item id'),
    name: S.str('Outfit item name'),
  }),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const it = itemRef(idOrName(o, 'outfit item'), pidOf(ctx))
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target: kindLabel(l, 'outfitItem', it.name),
        summary: tr(l, 'duplicate', '복제'),
        href: itemHref(it.id),
      },
      entries: [],
      run: async () => {
        const copy = await libraryWrites.duplicateOutfitItem(it.id)
        const after = {
          ...(outfitItemSnapshot(copy.id) ?? {}),
          '#digest': ownerDigest('item', copy.id),
        }
        return {
          llm: { ok: true, outfitItemId: copy.id, name: copy.name },
          changes: [
            created(
              'outfit-item',
              copy.id,
              kindLabel(l, 'outfitItem', copy.name),
              after,
            ),
          ],
        }
      },
    })
  },
})

// ─── outfit presets ─────────────────────────────────────────────────────────

function presetList() {
  return db
    .select({ id: outfitPresets.id, name: outfitPresets.name })
    .from(outfitPresets)
    .orderBy(asc(outfitPresets.sortOrder), asc(outfitPresets.id))
    .all()
}

function presetRef(ref: unknown) {
  const hit = resolveRef('outfit preset', ref, presetList())
  const row = presetRow(hit.id)
  if (!row) throw new ToolError('Outfit preset not found')
  return row
}

function presetEntries(
  l: Locale,
  ctx: ToolCtx,
  before: Record<string, Json>,
  after: Record<string, Json>,
): Array<DiffEntry> {
  const lib = libraryIn(pidOf(ctx))
  const text = (k: string, v: Json | undefined) =>
    v === undefined || v === null
      ? k === 'thumbnailImageId' && k in before
        ? tr(l, '(automatic)', '(자동)')
        : null
      : k === 'entries'
        ? outfitText(parseOutfitEntries(JSON.stringify(v)), lib)
        : k === 'thumbnailImageId'
          ? `#${String(v)}`
          : typeof v === 'string'
            ? v
            : JSON.stringify(v)
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => ({
      label: fieldLabel(l, k),
      before: text(k, before[k]),
      after: text(k, after[k]),
    }))
}

const createPreset = defineWriteTool({
  name: 'create_preset',
  description:
    'Create an outfit preset (a saved outfit = ordered outfit items, each optionally with variable values) in the parts library.',
  parameters: schema(
    {
      name: S.str('Preset name'),
      description: S.str('Optional description'),
      items: OUTFIT_SCHEMA,
    },
    ['name', 'items'],
  ),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const name = reqName(o, 'name')
    assertFreeName(presetList(), 'outfit preset', name)
    const description = optText(o, 'description')
    const entries = outfitArg(o.items, libraryIn(pidOf(ctx)), [], 'items')
    const target = kindLabel(l, 'preset', name)
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target,
        summary: description ?? '',
        href: '/characters?tab=presets',
      },
      entries: presetEntries(l, ctx, {}, {
        name,
        ...(description && { description }),
        entries: toJson(entries),
      }),
      run: async () => {
        const row = await libraryWrites.createPreset({
          name,
          ...(description && { description }),
          itemIds: entries,
        })
        return {
          llm: { ok: true, presetId: row.id, name: row.name },
          changes: [
            created('outfit-preset', row.id, target, presetSnapshot(row.id)),
          ],
        }
      },
    })
  },
})

const updatePreset = defineWriteTool({
  name: 'update_preset',
  description:
    'Change an outfit preset (by "id" or "name"): newName, description, items (REPLACES the list; variable values of an item already in it are kept unless "vars" changes them), thumbnailImageId (image id, null = automatic).',
  parameters: schema({
    id: S.int('Preset id'),
    name: S.str('Preset name (to find it)'),
    newName: S.str('New name'),
    description: S.str('New description ("" clears)'),
    items: OUTFIT_SCHEMA,
    thumbnailImageId: {
      type: ['integer', 'null'],
      description:
        'Id of an image linked to it (generated with it), shown as the thumbnail; null = automatic',
    },
  }),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const p = presetRef(idOrName(o, 'outfit preset'))
    const next: Record<string, Json> = {}
    const newName = optName(o, 'newName')
    if (newName !== undefined) {
      assertFreeName(presetList(), 'outfit preset', newName, p.id)
      next.name = newName
    }
    const description = optText(o, 'description')
    if (description !== undefined) next.description = description || null
    if (o.items !== undefined)
      next.entries = toJson(
        outfitArg(
          o.items,
          libraryIn(pidOf(ctx)),
          parseOutfitEntries(p.itemIds),
          'items',
        ),
      )
    if (o.thumbnailImageId !== undefined)
      next.thumbnailImageId = imageArg(o.thumbnailImageId, {
        kind: 'preset',
        refId: p.id,
      })
    if (Object.keys(next).length === 0)
      throw new ToolError(
        'Nothing to change: pass newName, description, items or thumbnailImageId',
      )
    const cur = presetSnapshot(p.id) ?? {}
    const keys = changedKeys(pick(cur, Object.keys(next)), next)
    const target = kindLabel(l, 'preset', p.name)
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: keys.map((k) => fieldLabel(l, k)).join(', '),
        href: presetHref(p.id),
      },
      entries: presetEntries(l, ctx, pick(cur, keys), pick(next, keys)),
      note: keys.length ? undefined : noChange(l),
      run: async () => {
        if (keys.length)
          await libraryWrites.updatePreset({
            id: p.id,
            ...(keys.includes('name') && { name: String(next.name) }),
            ...(keys.includes('description') && {
              description: next.description as string | null,
            }),
            ...(keys.includes('entries') && {
              itemIds: parseOutfitEntries(JSON.stringify(next.entries)),
            }),
            ...(keys.includes('thumbnailImageId') && {
              thumbnailImageId: next.thumbnailImageId as number | null,
            }),
          })
        return {
          llm: { ok: true, presetId: p.id, changed: keys },
          changes: update('outfit-preset', p.id, target, l, keys, cur, next),
        }
      },
    })
  },
})

const deletePreset = defineWriteTool({
  name: 'delete_preset',
  description:
    'Delete an outfit preset (by "id" or "name"). Outfits that were set from it keep their items. Cannot be undone if images were linked to it.',
  parameters: schema({
    id: S.int('Preset id'),
    name: S.str('Preset name'),
  }),
  grade: 'delete',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const p = presetRef(idOrName(o, 'outfit preset'))
    const target = kindLabel(l, 'preset', p.name)
    const images = presetImageCount(p.id)
    const irreversible = images > 0
    const cur = presetSnapshot(p.id) ?? {}
    return Promise.resolve({
      display: {
        verb: 'delete' as const,
        target,
        summary: '',
        href: presetHref(p.id),
      },
      entries: presetEntries(l, ctx, pick(cur, ['entries']), {}),
      irreversible,
      ...(irreversible && { irreversibleReason: imagesReason(l, images) }),
      run: async () => {
        await libraryWrites.deletePreset(p.id)
        return {
          llm: { ok: true, deleted: p.id },
          changes: [deleted('outfit-preset', p.id, target, cur, !irreversible)],
        }
      },
    })
  },
})

// ─── axes ───────────────────────────────────────────────────────────────────

/**
 * Axis by id, by `Name (Owner)` / a unique name, or by name + "owner"
 * (local axes of library characters / outfit items in scope).
 */
function axisArg(o: Obj, ctx: ToolCtx): OwnedAxis {
  const lib = libraryIn(pidOf(ctx))
  const all = ownedAxes(lib)
  const raw = o.axis
  if (typeof raw === 'number') {
    const hit = all.find((a) => a.id === raw)
    if (hit) return hit
    const row = axisRow(raw)
    if (row)
      return {
        id: row.id,
        name: row.name,
        values: axisValuesOf(row.id),
        ...(row.ownerCharacterId != null || row.ownerItemId != null
          ? { ownerName: `#${row.ownerCharacterId ?? row.ownerItemId}` }
          : {}),
      }
    throw new ToolError(
      `Unknown axis ${raw}. Valid axes: ${all.map((a) => `${a.id}: ${axisLabel(a)}`).join(', ')}`,
    )
  }
  if (typeof raw !== 'string' || !raw.trim())
    throw new ToolError('Pass "axis": the axis id or name')
  const ownerObj = objArg(o, 'owner')
  let pool = all
  if (ownerObj) {
    const { owner } = ownerArg(ownerObj, pidOf(ctx))
    const ids = new Set(
      lib.axes
        .filter((a) =>
          owner.characterId != null
            ? a.ownerCharacterId === owner.characterId
            : a.ownerItemId === owner.itemId,
        )
        .map((a) => a.id),
    )
    pool = all.filter((a) => ids.has(a.id))
  }
  const hit = findOwnedAxis(raw, pool)
  if ('error' in hit) throw new ToolError(hit.error)
  return hit.axis
}

function axisNames(rowsOf: Array<{ id: number; name: string }>, exceptId?: number) {
  return rowsOf.filter((r) => r.id !== exceptId)
}

function groupAxes(owner: { characterId?: number; itemId?: number } | undefined) {
  const rows = db.select().from(libraryAxes).all()
  return rows
    .filter((a) =>
      owner?.characterId != null
        ? a.ownerCharacterId === owner.characterId
        : owner?.itemId != null
          ? a.ownerItemId === owner.itemId
          : a.ownerCharacterId == null && a.ownerItemId == null,
    )
    .map((a) => ({ id: a.id, name: a.name }))
}

function axisEntries(
  l: Locale,
  before: Record<string, Json>,
  after: Record<string, Json>,
): Array<DiffEntry> {
  const text = (k: string, v: Json | undefined) =>
    v === undefined || v === null
      ? null
      : k === 'values' && Array.isArray(v)
        ? (v as Array<{ name: string }>).map((x) => x.name).join(', ')
        : k === 'index' && typeof v === 'number'
          ? String(v + 1)
          : typeof v === 'string'
            ? v
            : JSON.stringify(v)
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => ({
      label: fieldLabel(l, k),
      before: text(k, before[k]),
      after: text(k, after[k]),
    }))
}

const createAxis = defineWriteTool({
  name: 'create_axis',
  description:
    'Create an axis with its values (the first value is the default). Without "owner" it is a global axis (like View / Framing, chosen per scene); with "owner" it is a local axis of that library character or outfit item (e.g. Zipper: Closed / Open, chosen per character slot or scene). Fragment conditions can then use it.',
  parameters: schema(
    {
      name: S.str('Axis name'),
      values: S.strs('Value names in order (first = default), at least one'),
      owner: OWNER_SCHEMA,
    },
    ['name', 'values'],
  ),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const name = reqName(o, 'name')
    const ownerObj = objArg(o, 'owner')
    const own = ownerObj ? ownerArg(ownerObj, pidOf(ctx)) : undefined
    assertFreeName(groupAxes(own?.owner), 'axis', name)
    const values = Array.isArray(o.values)
      ? [...new Set(o.values.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean))]
      : []
    if (values.length === 0)
      throw new ToolError('"values" needs at least one value name')
    const label = own ? `${name} (${own.name})` : name
    const target = kindLabel(l, 'axis', label)
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target,
        summary: values.join(', '),
        href: own?.href ?? AXES_HREF,
      },
      entries: [
        { label: fieldLabel(l, 'values'), before: null, after: values.join(', ') },
      ],
      run: async () => {
        const ax = await libraryWrites.createAxis({
          name,
          ...(own?.owner.characterId != null && {
            ownerCharacterId: own.owner.characterId,
          }),
          ...(own?.owner.itemId != null && { ownerItemId: own.owner.itemId }),
          values,
        })
        return {
          llm: { ok: true, axisId: ax.id, values: ax.values },
          changes: [
            created('axis', ax.id, target, withoutIndex(axisSnapshot(ax.id))),
          ],
        }
      },
    })
  },
})

const updateAxis = defineWriteTool({
  name: 'update_axis',
  description:
    'Change an axis ("axis" = id, name, or "Name (Owner)" for a local axis; or name + "owner"): newName, renameValues ({old: new}), values (all its value names in the new order — the FIRST is the default), index (position among the global axes or the owner\'s axes, 0 = first). Add values with add_axis_value, delete with delete_axis_value.',
  parameters: schema(
    {
      axis: S.idOrName('Axis id or name'),
      owner: OWNER_SCHEMA,
      newName: S.str('New axis name'),
      renameValues: S.textMap('Old value name → new name'),
      values: S.strs('All value names in the new order (first = default)'),
      index: S.int('New position (0 = first)'),
    },
    ['axis'],
  ),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const ax = axisArg(o, ctx)
    const row = axisRow(ax.id)
    if (!row) throw new ToolError('Axis not found')
    const cur = axisSnapshot(ax.id) ?? {}
    const next: Record<string, Json> = {}
    const newName = optName(o, 'newName')
    if (newName !== undefined) {
      assertFreeName(
        axisNames(
          groupAxes({
            characterId: row.ownerCharacterId ?? undefined,
            itemId: row.ownerItemId ?? undefined,
          }),
        ),
        'axis',
        newName,
        ax.id,
      )
      next.name = newName
    }
    let vals = axisValuesOf(ax.id)
    if (o.renameValues !== undefined) {
      if (!o.renameValues || typeof o.renameValues !== 'object')
        throw new ToolError('"renameValues" must be an object old → new')
      for (const [from, toRaw] of Object.entries(o.renameValues as Obj)) {
        const to = String(toRaw).trim()
        const v = vals.find((x) => x.name.toLowerCase() === from.trim().toLowerCase())
        if (!v)
          throw new ToolError(
            `Axis "${axisLabel(ax)}" has no value "${from}". Values: ${vals.map((x) => `"${x.name}"`).join(', ')}`,
          )
        if (!to) throw new ToolError(`New name of "${from}" is empty`)
        if (vals.some((x) => x.id !== v.id && x.name.toLowerCase() === to.toLowerCase()))
          throw new ToolError(`Axis "${axisLabel(ax)}" already has a value "${to}"`)
        vals = vals.map((x) => (x.id === v.id ? { ...x, name: to } : x))
      }
    }
    if (o.values !== undefined) {
      if (!Array.isArray(o.values))
        throw new ToolError('"values" must be the list of value names')
      const names = o.values.map((v) => String(v).trim().toLowerCase())
      const ordered = names.map((n) => {
        const v = vals.find((x) => x.name.toLowerCase() === n)
        if (!v)
          throw new ToolError(
            `Unknown value "${n}". Values: ${vals.map((x) => `"${x.name}"`).join(', ')}`,
          )
        return v
      })
      if (new Set(ordered.map((v) => v.id)).size !== vals.length)
        throw new ToolError(
          `"values" must list every value of "${axisLabel(ax)}" exactly once: ${vals.map((x) => `"${x.name}"`).join(', ')}`,
        )
      vals = ordered
    }
    if (o.renameValues !== undefined || o.values !== undefined)
      next.values = toJson(vals)
    if (o.index !== undefined) {
      if (typeof o.index !== 'number' || !Number.isInteger(o.index))
        throw new ToolError('"index" must be an integer')
      next.index = insertAt(axisGroupIds(row), [ax.id], o.index).indexOf(ax.id)
    }
    if (Object.keys(next).length === 0)
      throw new ToolError(
        'Nothing to change: pass newName, renameValues, values or index',
      )
    const keys = changedKeys(pick(cur, Object.keys(next)), next)
    const target = kindLabel(l, 'axis', axisLabel(ax))
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: keys.map((k) => fieldLabel(l, k)).join(', '),
        href: AXES_HREF,
      },
      entries: axisEntries(l, pick(cur, keys), pick(next, keys)),
      note: keys.length ? undefined : noChange(l),
      run: async () => {
        if (keys.includes('name'))
          await libraryWrites.renameAxis({ id: ax.id, name: String(next.name) })
        if (keys.includes('values')) {
          const before = axisValuesOf(ax.id)
          for (const v of vals) {
            const b = before.find((x) => x.id === v.id)
            if (b && b.name !== v.name)
              await libraryWrites.renameAxisValue({ id: v.id, name: v.name })
          }
          await libraryWrites.reorderAxisValues({ ids: vals.map((v) => v.id) })
        }
        if (keys.includes('index'))
          await libraryWrites.reorderAxes({
            ids: insertAt(axisGroupIds(row), [ax.id], next.index as number),
          })
        return {
          llm: { ok: true, axisId: ax.id, changed: keys },
          changes: update('axis', ax.id, target, l, keys, cur, next),
        }
      },
    })
  },
})

const deleteAxis = defineWriteTool({
  name: 'delete_axis',
  description:
    'Delete an axis and its values ("axis" = id, name or "Name (Owner)"; or name + "owner"). Conditions, cover rules and chosen values that use it are removed — then it cannot be undone (also when Quick Generate has it chosen, or no app tab is open to check).',
  parameters: schema({ axis: S.idOrName('Axis id or name'), owner: OWNER_SCHEMA }, [
    'axis',
  ]),
  grade: 'delete',
  planKind: 'library',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const ax = axisArg(o, ctx)
    const target = kindLabel(l, 'axis', axisLabel(ax))
    const reason = await axisUsageWithQuick(ax.id, undefined, true)
    return {
      display: {
        verb: 'delete' as const,
        target,
        summary: ax.values.map((v) => v.name).join(', '),
        href: AXES_HREF,
      },
      entries: [],
      irreversible: reason !== null,
      ...(reason !== null && { irreversibleReason: reason }),
      run: async () => {
        const before = axisFull(ax.id)
        await libraryWrites.deleteAxis(ax.id)
        return {
          llm: { ok: true, deleted: ax.id },
          changes: [deleted('axis', ax.id, target, before, reason === null)],
        }
      },
    }
  },
})

const deleteAxisValue = defineWriteTool({
  name: 'delete_axis_value',
  description:
    'Delete one value of an axis ("axis" = id, name or "Name (Owner)"; or name + "owner"; "value" = value name or id). Conditions and chosen values that use it are removed — then it cannot be undone (also when Quick Generate has it chosen, or no app tab is open to check). Deleting the first value makes the next one the default.',
  parameters: schema(
    {
      axis: S.idOrName('Axis id or name'),
      owner: OWNER_SCHEMA,
      value: S.idOrName('Value name or id'),
    },
    ['axis', 'value'],
  ),
  grade: 'delete',
  planKind: 'library',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const ax = axisArg(o, ctx)
    const v = resolveRef(`value of axis "${axisLabel(ax)}"`, o.value, ax.values)
    if (ax.values.length <= 1)
      throw new ToolError(
        `"${v.name}" is the only value of "${axisLabel(ax)}" — delete the axis instead`,
      )
    const target = kindLabel(l, 'axisValue', `${axisLabel(ax)} · ${v.name}`)
    const reason = await axisUsageWithQuick(ax.id, v.id, true)
    const index = ax.values.findIndex((x) => x.id === v.id)
    return {
      display: {
        verb: 'delete' as const,
        target,
        summary: axisLabel(ax),
        href: AXES_HREF,
      },
      entries: [
        {
          label: axisLabel(ax),
          before: ax.values.map((x) => x.name).join(', '),
          after: ax.values
            .filter((x) => x.id !== v.id)
            .map((x) => x.name)
            .join(', '),
        },
      ],
      irreversible: reason !== null,
      ...(reason !== null && { irreversibleReason: reason }),
      run: async () => {
        await libraryWrites.deleteAxisValue(v.id)
        return {
          llm: { ok: true, deleted: v.id },
          changes: [
            deleted(
              'axis-value',
              v.id,
              target,
              { name: v.name, axisId: ax.id, index },
              reason === null,
            ),
          ],
        }
      },
    }
  },
})

// ─── body areas ─────────────────────────────────────────────────────────────

function areaRef(ref: unknown) {
  const hit = resolveRef('body area', ref, areaList())
  const row = areaRow(hit.id)
  if (!row) throw new ToolError('Body area not found')
  return row
}

/** Parent arg: name / id → a top-level area; null = top level. */
function parentArg(v: unknown, selfId?: number): number | null {
  if (v === null) return null
  const p = areaRef(v)
  if (p.id === selfId) throw new ToolError('An area cannot be its own parent')
  if (p.parentId != null)
    throw new ToolError(
      `"${p.name}" is itself a sub-area — the parent must be a top-level area (one level only)`,
    )
  return p.id
}

function areaEntries(
  l: Locale,
  before: Record<string, Json>,
  after: Record<string, Json>,
): Array<DiffEntry> {
  const areas = areaList()
  const text = (k: string, v: Json | undefined) =>
    v === undefined
      ? null
      : k === 'parentId'
        ? v === null
          ? tr(l, '(top level)', '(최상위)')
          : (areas.find((a) => a.id === v)?.name ?? `#${String(v)}`)
        : k === 'index' && typeof v === 'number'
          ? String(v + 1)
          : v === null
            ? null
            : String(v)
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => ({
      label: fieldLabel(l, k),
      before: text(k, before[k]),
      after: text(k, after[k]),
    }))
}

const createArea = defineWriteTool({
  name: 'create_area',
  description:
    'Create a body area (used by outfit items and cover rules for occlusion). "parent" makes it a sub-area of a top-level area (one level only, e.g. Neck under Top): covering the parent also covers it.',
  parameters: schema(
    {
      name: S.str('Area name'),
      parent: S.idOrName('Top-level parent area (omit = top level)'),
    },
    ['name'],
  ),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const name = reqName(o, 'name')
    assertFreeName(areaList(), 'body area', name)
    const parentId = o.parent === undefined ? null : parentArg(o.parent)
    const target = kindLabel(l, 'area', name)
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target,
        summary: '',
        href: AXES_HREF,
      },
      entries: areaEntries(l, {}, { name, ...(parentId !== null && { parentId }) }),
      run: async () => {
        const row = await libraryWrites.createArea({ name, parentId })
        return {
          llm: { ok: true, areaId: row.id },
          changes: [
            created('area', row.id, target, withoutIndex(areaSnapshot(row.id))),
          ],
        }
      },
    })
  },
})

const updateArea = defineWriteTool({
  name: 'update_area',
  description:
    'Change a body area (by "area" id or name): newName, parent (a top-level area name/id, or null = make it top level), index (position in the list, 0 = first).',
  parameters: schema(
    {
      area: S.idOrName('Area id or name'),
      newName: S.str('New name'),
      parent: {
        type: ['integer', 'string', 'null'],
        description: 'Top-level parent area, or null = top level',
      },
      index: S.int('New position (0 = first)'),
    },
    ['area'],
  ),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const a = areaRef(o.area)
    const next: Record<string, Json> = {}
    const newName = optName(o, 'newName')
    if (newName !== undefined) {
      assertFreeName(areaList(), 'body area', newName, a.id)
      next.name = newName
    }
    if (o.parent !== undefined) {
      const parentId = parentArg(o.parent, a.id)
      if (
        parentId !== null &&
        areaList().some((x) => areaRow(x.id)?.parentId === a.id)
      )
        throw new ToolError(
          `"${a.name}" has sub-areas, so it can't go under another area (one level only)`,
        )
      next.parentId = parentId
    }
    if (o.index !== undefined) {
      if (typeof o.index !== 'number' || !Number.isInteger(o.index))
        throw new ToolError('"index" must be an integer')
      next.index = insertAt(areaOrder(), [a.id], o.index).indexOf(a.id)
    }
    if (Object.keys(next).length === 0)
      throw new ToolError('Nothing to change: pass newName, parent or index')
    const cur = areaSnapshot(a.id) ?? {}
    const keys = changedKeys(pick(cur, Object.keys(next)), next)
    const target = kindLabel(l, 'area', a.name)
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: keys.map((k) => fieldLabel(l, k)).join(', '),
        href: AXES_HREF,
      },
      entries: areaEntries(l, pick(cur, keys), pick(next, keys)),
      note: keys.length ? undefined : noChange(l),
      run: async () => {
        if (keys.includes('name'))
          await libraryWrites.renameArea({ id: a.id, name: String(next.name) })
        if (keys.includes('parentId'))
          await libraryWrites.setAreaParent({
            id: a.id,
            parentId: next.parentId as number | null,
          })
        if (keys.includes('index'))
          await libraryWrites.reorderAreas({
            ids: insertAt(areaOrder(), [a.id], next.index as number),
          })
        return {
          llm: { ok: true, areaId: a.id, changed: keys },
          changes: update('area', a.id, target, l, keys, cur, next),
        }
      },
    })
  },
})

const deleteArea = defineWriteTool({
  name: 'delete_area',
  description:
    'Delete a body area (by "area" id or name). Its sub-areas become top level; items, fragments and cover rules drop it — then it cannot be undone.',
  parameters: schema({ area: S.idOrName('Area id or name') }, ['area']),
  grade: 'delete',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const a = areaRef(o.area)
    const target = kindLabel(l, 'area', a.name)
    const reason = areaUsage(a.id)
    const before = areaSnapshot(a.id)
    return Promise.resolve({
      display: { verb: 'delete' as const, target, summary: '', href: AXES_HREF },
      entries: [],
      irreversible: reason !== null,
      ...(reason !== null && { irreversibleReason: reason }),
      run: async () => {
        await libraryWrites.deleteArea(a.id)
        return {
          llm: { ok: true, deleted: a.id },
          changes: [deleted('area', a.id, target, before, reason === null)],
        }
      },
    })
  },
})

// ─── LoRA info ──────────────────────────────────────────────────────────────

async function loraRow(given: string) {
  const installed = await installedLoras()
  const rows = db.select({ name: lorasTable.name }).from(lorasTable).all()
  const pool = [...new Set([...(installed ?? []), ...rows.map((r) => r.name)])]
  const g = given.trim()
  const hit =
    pool.find((n) => n === g) ??
    pool.find((n) => n.toLowerCase() === g.toLowerCase()) ??
    (() => {
      const d = pool.filter(
        (n) => loraDisplayName(n).toLowerCase() === g.toLowerCase(),
      )
      return d.length === 1 ? d[0] : undefined
    })()
  if (!hit)
    throw new ToolError(
      `Unknown LoRA "${given}". ${
        pool.length
          ? `LoRAs: ${pool
              .slice(0, 40)
              .map((n) => `"${n}"`)
              .join(', ')}${pool.length > 40 ? ' …' : ''}`
          : 'No LoRA list is available (ComfyUI folder not set).'
      }`,
    )
  // Opening the LoRA page creates its info row the same way
  if (!db.select().from(lorasTable).where(eq(lorasTable.name, hit)).get())
    await getLoraDetail(hit)
  const row = db.select().from(lorasTable).where(eq(lorasTable.name, hit)).get()
  if (!row) throw new ToolError(`LoRA "${hit}" has no info row`)
  return row
}

function triggersText(v: Json | undefined): string | null {
  if (!Array.isArray(v)) return null
  const list = v as Array<{ text: string; defaultOn: boolean }>
  return list.length
    ? list.map((t) => (t.defaultOn ? `✓${t.text}` : t.text)).join(', ')
    : '–'
}

const updateLora = defineWriteTool({
  name: 'update_lora',
  description:
    'Change a LoRA\'s info (LoRAs page; by "name" as listed by list_loras): keywords — either "keywords" = the full ordered list (each text or {text, on}; a keyword left out is removed), or add / remove / on / off lists (on = turned on by default when the LoRA is added somewhere) — defaultStrength (-2..2, used for new LoRA rows) and memo. Existing LoRA rows elsewhere keep their own strength and keywords.',
  parameters: schema(
    {
      name: S.str('LoRA name'),
      keywords: {
        type: 'array',
        description: 'Full ordered keyword list',
        items: {
          anyOf: [
            { type: 'string' },
            {
              type: 'object',
              properties: { text: { type: 'string' }, on: { type: 'boolean' } },
              required: ['text'],
            },
          ],
        },
      },
      add: S.strs('Keywords to add (at the end, off by default)'),
      remove: S.strs('Keywords to remove'),
      on: S.strs('Keywords to turn on by default'),
      off: S.strs('Keywords to turn off by default'),
      defaultStrength: { type: 'number', description: 'Default strength -2..2' },
      memo: S.str('Memo ("" clears)'),
    },
    ['name'],
  ),
  grade: 'write',
  planKind: 'lora',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const row = await loraRow(reqName(o, 'name'))
    const cur = loraSnapshot(row.name) ?? {}
    const curTriggers = parseTriggers(row.triggers)
    const next: Record<string, Json> = {}
    let triggers: Array<LoraTrigger> | undefined
    const find = (list: Array<LoraTrigger>, text: string) =>
      list.find((t) => t.text.toLowerCase() === text.trim().toLowerCase())
    const strs = (k: string): Array<string> | undefined => {
      const v = o[k]
      if (v === undefined) return undefined
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string'))
        throw new ToolError(`"${k}" must be a list of keywords`)
      return (v as Array<string>).map((x) => x.trim()).filter(Boolean)
    }
    if (o.keywords !== undefined) {
      if (!Array.isArray(o.keywords))
        throw new ToolError('"keywords" must be a list')
      triggers = o.keywords.map((k, i) => {
        const ko: Obj =
          k && typeof k === 'object' && !Array.isArray(k)
            ? (k as Obj)
            : { text: k }
        if (typeof ko.text !== 'string' || !ko.text.trim())
          throw new ToolError(`keywords[${i}] needs text`)
        const prev = find(curTriggers, ko.text)
        return {
          text: ko.text.trim(),
          defaultOn: typeof ko.on === 'boolean' ? ko.on : (prev?.defaultOn ?? false),
          source: prev?.source ?? 'user',
        }
      })
    }
    const add = strs('add')
    const remove = strs('remove')
    const on = strs('on')
    const off = strs('off')
    if (add || remove || on || off) {
      let list = [...(triggers ?? curTriggers)]
      for (const r of remove ?? []) {
        if (!find(list, r))
          throw new ToolError(
            `LoRA has no keyword "${r}". Keywords: ${list.map((t) => `"${t.text}"`).join(', ') || '(none)'}`,
          )
        list = list.filter((t) => t !== find(list, r))
      }
      for (const a of add ?? [])
        if (!find(list, a)) list.push({ text: a, defaultOn: false, source: 'user' })
      for (const [names, value] of [
        [on, true],
        [off, false],
      ] as const) {
        for (const n of names ?? []) {
          const t = find(list, n)
          if (!t)
            throw new ToolError(
              `LoRA has no keyword "${n}". Keywords: ${list.map((x) => `"${x.text}"`).join(', ') || '(none)'}`,
            )
          list = list.map((x) => (x === t ? { ...x, defaultOn: value } : x))
        }
      }
      triggers = list
    }
    if (triggers) {
      const seen = new Set<string>()
      triggers = triggers.filter((t) => {
        const k = t.text.toLowerCase()
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
      next.triggers = toJson(triggers)
    }
    if (o.defaultStrength !== undefined) {
      if (
        typeof o.defaultStrength !== 'number' ||
        o.defaultStrength < -2 ||
        o.defaultStrength > 2
      )
        throw new ToolError('"defaultStrength" must be a number between -2 and 2')
      next.defaultStrength = roundStrength(o.defaultStrength)
    }
    const memo = optText(o, 'memo')
    if (memo !== undefined) next.memo = memo || null
    if (Object.keys(next).length === 0)
      throw new ToolError(
        'Nothing to change: pass keywords, add, remove, on, off, defaultStrength or memo',
      )
    const keys = changedKeys(pick(cur, Object.keys(next)), next)
    const target = kindLabel(l, 'lora', loraDisplayName(row.name))
    const entries: Array<DiffEntry> = keys.map((k) => ({
      label: fieldLabel(l, k),
      before: k === 'triggers' ? triggersText(cur[k]) : cur[k] == null ? null : String(cur[k]),
      after: k === 'triggers' ? triggersText(next[k]) : next[k] == null ? null : String(next[k]),
    }))
    return {
      display: {
        verb: 'update' as const,
        target,
        summary: keys.map((k) => fieldLabel(l, k)).join(', '),
        href: `/loras?lora=${encodeURIComponent(row.name)}`,
      },
      entries,
      note: keys.length ? undefined : noChange(l),
      run: async () => {
        if (keys.length) {

          updateLoraInfo({
            name: row.name,
            ...(keys.includes('triggers') && { triggers }),
            ...(keys.includes('defaultStrength') && {
              defaultStrength: next.defaultStrength as number,
            }),
            ...(keys.includes('memo') && { memo: next.memo as string | null }),
          })
        }
        const changes = update('lora', 0, target, l, keys, cur, next).map(
          (c) => ({ ...c, targetId: row.name }),
        )
        return {
          llm: { ok: true, lora: row.name, changed: keys },
          changes,
        }
      },
    }
  },
})

export const PARTS_MORE_WRITE_TOOLS: Array<WriteTool> = [
  deleteLibraryCharacter,
  duplicateLibraryCharacter,
  deleteOutfitItem,
  duplicateOutfitItem,
  createPreset,
  updatePreset,
  deletePreset,
  createAxis,
  updateAxis,
  deleteAxis,
  deleteAxisValue,
  createArea,
  updateArea,
  deleteArea,
  updateLora,
]

