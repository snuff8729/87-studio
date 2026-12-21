/**
 * Snapshots + undo adapters of the character parts library (Task 8):
 * library-character, outfit-item, fragment, axis-value. Conditions are
 * stored with ids (`{axisId: [valueId]}`) like the app; the tools render
 * names for the diff. All writes go through `services/writes/library`.
 */
import { createHash } from 'node:crypto'
import { and, asc, count, eq, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { db } from '../../../db'
import {
  characterSceneOverrides,
  characters,
  fragments,
  imageAxisValues,
  imageLibraryLinks,
  libraryAxes,
  libraryAxisValues,
  libraryCharacters,
  outfitItems,
  outfitPresets,
} from '../../../db/schema'
import * as libraryWrites from '../../writes/library'
import { repointTarget } from '../changes'
import { lastLocale } from '../locale'
import { isObj, toJson, tr } from '../tools/write-helpers'
import { quickUsesAxis, readQuickLibraryRefs, relinkQuick } from './quick-refs'
import { registerUndoAdapter } from './registry'
import type { Json, Obj } from '../tools/write-helpers'
import type {
  Condition,
  CoverRule,
  OutfitEntry,
} from '@/lib/character-parts'
import {
  parseAxisValues,
  parseCondition,
  parseCoverRules,
  parseIdList,
  parseOutfitEntries,
  parseVariables,
} from '@/lib/character-parts'
import { parseLoras } from '@/lib/loras'
import { insertAt } from '@/lib/agent/parts-args'
import { parseHairEntry, parseSceneHair } from '@/lib/hair'

type Snap = Record<string, Json>

/** A hair entry whose item still exists and is a hair item, else null. */
export function liveHair(entry: OutfitEntry | null): OutfitEntry | null {
  if (!entry) return null
  const row = db
    .select({ kind: outfitItems.kind })
    .from(outfitItems)
    .where(eq(outfitItems.id, entry.id))
    .get()
  return row?.kind === 'hair' ? entry : null
}
const locale = () => (lastLocale() === 'ko' ? 'ko' : 'en')

function condOf(v: Json | undefined): Condition {
  return isObj(v) ? parseCondition(v) : {}
}
function idsOf(v: Json | undefined): Array<number> {
  return Array.isArray(v) ? parseIdList(v) : []
}

function linkedImages(kind: 'character' | 'item', id: number): number {
  return (
    db
      .select({ n: count() })
      .from(imageLibraryLinks)
      .where(
        and(eq(imageLibraryLinks.kind, kind), eq(imageLibraryLinks.refId, id)),
      )
      .get()?.n ?? 0
  )
}

function fragmentCount(owner: { characterId?: number; itemId?: number }) {
  return (
    db
      .select({ n: count() })
      .from(fragments)
      .where(
        owner.characterId != null
          ? eq(fragments.characterId, owner.characterId)
          : eq(fragments.itemId, owner.itemId as number),
      )
      .get()?.n ?? 0
  )
}

// ─── library character ─────────────────────────────────────────────────────

export function libraryCharacterRow(id: number) {
  return db
    .select()
    .from(libraryCharacters)
    .where(eq(libraryCharacters.id, id))
    .get()
}

export function libraryCharacterSnapshot(id: number): Snap | null {
  const c = libraryCharacterRow(id)
  if (!c) return null
  return {
    name: c.name,
    description: c.description ?? null,
    loras: toJson(parseLoras(c.loras)),
    defaultHair: toJson(parseHairEntry(c.defaultHair)),
    thumbnailImageId: c.thumbnailImageId ?? null,
  }
}

/** Fragments an owner had when created (`#fragments`, e.g. a duplicate). */
const createdFragments = (after: Json | null | undefined) =>
  isObj(after) && typeof after['#fragments'] === 'number'
    ? after['#fragments']
    : 0

function libraryCharacterInUse(id: number, after?: Json | null): string | null {
  const l = locale()
  const slots =
    db
      .select({ n: count() })
      .from(characters)
      .where(eq(characters.libraryCharacterId, id))
      .get()?.n ?? 0
  if (slots > 0)
    return tr(
      l,
      'character slots are linked to it now',
      '이후에 캐릭터 슬롯이 연결돼서',
    )
  if (linkedImages('character', id) > 0)
    return tr(l, 'images were generated since', '이후에 이미지가 생겨서')
  if (partsChangedSince('character', id, after))
    return tr(
      l,
      'its fragments or local axes changed since',
      '이후에 조각이나 고유 축이 바뀌어서',
    )
  return null
}

registerUndoAdapter('library-character', {
  snapshot: (id) => Promise.resolve(libraryCharacterSnapshot(Number(id))),
  restore: async (id, before) => {
    const b = (before ?? {}) as Obj
    await libraryWrites.updateLibraryCharacter({
      id: Number(id),
      ...('name' in b && { name: String(b.name) }),
      ...('description' in b && {
        description: b.description == null ? null : String(b.description),
      }),
      ...('loras' in b && { loras: parseLoras(JSON.stringify(b.loras ?? [])) }),
      // A hair item deleted since: back to no default hair
      ...('defaultHair' in b && {
        defaultHair: liveHair(parseHairEntry(b.defaultHair)),
      }),
      ...('thumbnailImageId' in b && {
        thumbnailImageId:
          typeof b.thumbnailImageId === 'number' ? b.thumbnailImageId : null,
      }),
    })
  },
  remove: (id) =>
    libraryWrites.deleteLibraryCharacter(Number(id)).then(() => {}),
  recreate: (before) => recreateOwner('character', (before ?? {}) as Obj),
  inUse: (id, after) => Promise.resolve(libraryCharacterInUse(Number(id), after)),
})

// ─── outfit item ────────────────────────────────────────────────────────────

export function outfitItemRow(id: number) {
  return db.select().from(outfitItems).where(eq(outfitItems.id, id)).get()
}

export function outfitItemSnapshot(id: number): Snap | null {
  const it = outfitItemRow(id)
  if (!it) return null
  return {
    name: it.name,
    description: it.description ?? null,
    kind: it.kind === 'hair' ? 'hair' : 'outfit',
    conditions: toJson(parseCondition(it.conditions)),
    areaIds: parseIdList(it.areaIds),
    coverRules: toJson(parseCoverRules(it.coverRules)),
    variables: toJson(parseVariables(it.variables)),
    thumbnailImageId: it.thumbnailImageId ?? null,
  }
}

function itemInOutfits(id: number): boolean {
  const lists = [
    ...db
      .select({ v: characters.outfitItemIds })
      .from(characters)
      .all()
      .map((r) => r.v),
    ...db
      .select({ v: characterSceneOverrides.outfitItemIds })
      .from(characterSceneOverrides)
      .where(isNotNull(characterSceneOverrides.outfitItemIds))
      .all()
      .map((r) => r.v),
    ...db
      .select({ v: outfitPresets.itemIds })
      .from(outfitPresets)
      .all()
      .map((r) => r.v),
  ]
  if (lists.some((raw) => parseOutfitEntries(raw).some((e) => e.id === id)))
    return true
  const hair = hairUsers(id)
  return hair.characters.length > 0 || hair.overrides.length > 0
}

/** Library default hair / scene hair entries naming a hair item. */
function hairUsers(id: number): {
  characters: Array<{ id: number; entry: OutfitEntry }>
  overrides: Array<{ id: number; entry: OutfitEntry }>
} {
  return {
    characters: db
      .select({ id: libraryCharacters.id, v: libraryCharacters.defaultHair })
      .from(libraryCharacters)
      .where(isNotNull(libraryCharacters.defaultHair))
      .all()
      .flatMap((r) => {
        const e = parseHairEntry(r.v)
        return e?.id === id ? [{ id: r.id, entry: e }] : []
      }),
    overrides: db
      .select({ id: characterSceneOverrides.id, v: characterSceneOverrides.hair })
      .from(characterSceneOverrides)
      .where(isNotNull(characterSceneOverrides.hair))
      .all()
      .flatMap((r) => {
        const e = parseSceneHair(r.v)
        return e && e !== 'none' && e.id === id ? [{ id: r.id, entry: e }] : []
      }),
  }
}

function outfitItemInUse(id: number, after?: Json | null): string | null {
  const l = locale()
  if (itemInOutfits(id))
    return tr(
      l,
      'it is in an outfit, preset or hair setting now',
      '이후에 의상 목록·코디·헤어 설정에 들어가서',
    )
  if (linkedImages('item', id) > 0)
    return tr(l, 'images were generated since', '이후에 이미지가 생겨서')
  if (partsChangedSince('item', id, after))
    return tr(
      l,
      'its fragments or local axes changed since',
      '이후에 조각이나 고유 축이 바뀌어서',
    )
  return null
}

registerUndoAdapter('outfit-item', {
  snapshot: (id) => Promise.resolve(outfitItemSnapshot(Number(id))),
  restore: async (id, before) => {
    const b = (before ?? {}) as Obj
    await libraryWrites.updateOutfitItem({
      id: Number(id),
      ...('name' in b && { name: String(b.name) }),
      ...('description' in b && {
        description: b.description == null ? null : String(b.description),
      }),
      ...('conditions' in b && { conditions: condOf(b.conditions as Json) }),
      ...('areaIds' in b && { areaIds: idsOf(b.areaIds as Json) }),
      ...('coverRules' in b && {
        coverRules: parseCoverRules(b.coverRules),
      }),
      ...('variables' in b && {
        variables: parseVariables(b.variables),
      }),
      // A variable rename is undone by renaming back (tokens + stored values)
      ...(Array.isArray(b['#renames']) && {
        renames: (b['#renames'] as Array<Obj>).map((r) => ({
          from: String(r.from),
          to: String(r.to),
        })),
      }),
      ...('thumbnailImageId' in b && {
        thumbnailImageId:
          typeof b.thumbnailImageId === 'number' ? b.thumbnailImageId : null,
      }),
    })
  },
  remove: (id) => libraryWrites.deleteOutfitItem(Number(id)).then(() => {}),
  recreate: (before) => recreateOwner('item', (before ?? {}) as Obj),
  inUse: (id, after) => Promise.resolve(outfitItemInUse(Number(id), after)),
})

// ─── fragment ───────────────────────────────────────────────────────────────

export function fragmentRow(id: number) {
  return db.select().from(fragments).where(eq(fragments.id, id)).get()
}

export function fragmentSnapshot(id: number): Snap | null {
  const f = fragmentRow(id)
  if (!f) return null
  return {
    text: f.text ?? '',
    conditions: toJson(parseCondition(f.conditions)),
    areaIds: parseIdList(f.areaIds),
  }
}

/** Sibling ids of a fragment's owner in display order. */
export function siblingIds(owner: {
  characterId: number | null
  itemId: number | null
}): Array<number> {
  return db
    .select({ id: fragments.id })
    .from(fragments)
    .where(
      owner.characterId != null
        ? eq(fragments.characterId, owner.characterId)
        : eq(fragments.itemId, owner.itemId as number),
    )
    .orderBy(asc(fragments.sortOrder), asc(fragments.id))
    .all()
    .map((r) => r.id)
}

/** Full record for delete undo: owner, content and position. */
export function fragmentFull(id: number): Snap | null {
  const f = fragmentRow(id)
  if (!f) return null
  return {
    characterId: f.characterId,
    itemId: f.itemId,
    text: f.text ?? '',
    conditions: toJson(parseCondition(f.conditions)),
    areaIds: parseIdList(f.areaIds),
    index: siblingIds(f).indexOf(id),
  }
}

async function recreateFragment(before: Obj): Promise<string> {
  const characterId =
    typeof before.characterId === 'number' ? before.characterId : undefined
  const itemId = typeof before.itemId === 'number' ? before.itemId : undefined
  const owner = characterId
    ? libraryCharacterRow(characterId)
    : itemId
      ? outfitItemRow(itemId)
      : undefined
  if (!owner)
    throw new Error(
      tr(locale(), 'its owner no longer exists', '주인이 이미 지워져서'),
    )
  const row = await libraryWrites.createFragment({
    characterId,
    itemId,
    text: typeof before.text === 'string' ? before.text : '',
    conditions: condOf(before.conditions as Json),
    areaIds: idsOf(before.areaIds as Json),
  })
  const ids = siblingIds({
    characterId: characterId ?? null,
    itemId: itemId ?? null,
  }).filter((x) => x !== row.id)
  const index = typeof before.index === 'number' ? before.index : ids.length
  ids.splice(Math.max(0, Math.min(index, ids.length)), 0, row.id)
  await libraryWrites.reorderFragments({ ids })
  return String(row.id)
}

/** Fragment snapshot + its position among the owner's fragments (moves). */
export function fragmentSnapshotWithIndex(id: number): Snap | null {
  const f = fragmentRow(id)
  const snap = fragmentSnapshot(id)
  return f && snap ? { ...snap, index: siblingIds(f).indexOf(id) } : null
}

/** Move a fragment to `index` among its owner's fragments. */
export async function moveFragment(id: number, index: number) {
  const f = fragmentRow(id)
  if (!f) return
  const ids = insertAt(siblingIds(f), [id], index)
  await libraryWrites.reorderFragments({ ids })
}

registerUndoAdapter('fragment', {
  snapshot: (id) => Promise.resolve(fragmentSnapshotWithIndex(Number(id))),
  restore: async (id, before) => {
    const b = (before ?? {}) as Obj
    if ('text' in b || 'conditions' in b || 'areaIds' in b)
      await libraryWrites.updateFragment({
        id: Number(id),
        ...('text' in b && { text: String(b.text ?? '') }),
        ...('conditions' in b && { conditions: condOf(b.conditions as Json) }),
        ...('areaIds' in b && { areaIds: idsOf(b.areaIds as Json) }),
      })
    if (typeof b.index === 'number') await moveFragment(Number(id), b.index)
  },
  remove: (id) => libraryWrites.deleteFragment(Number(id)).then(() => {}),
  recreate: (before) => recreateFragment((before ?? {}) as Obj),
  inUse: () => Promise.resolve(null),
})

// ─── axis value ─────────────────────────────────────────────────────────────

export function axisValueSnapshot(id: number): Snap | null {
  const v = db
    .select()
    .from(libraryAxisValues)
    .where(eq(libraryAxisValues.id, id))
    .get()
  return v ? { name: v.name, axisId: v.axisId } : null
}

function usesValue(raw: unknown, axisId: number, valueId: number): boolean {
  return (parseCondition(raw)[String(axisId)] ?? []).includes(valueId)
}

function axisValueInUse(id: number): string | null {
  const l = locale()
  const v = axisValueSnapshot(id)
  if (!v) return null
  const axisId = v.axisId as number
  const inCondition =
    db
      .select({ c: fragments.conditions })
      .from(fragments)
      .all()
      .some((r) => usesValue(r.c, axisId, id)) ||
    db
      .select({ c: outfitItems.conditions, r: outfitItems.coverRules })
      .from(outfitItems)
      .all()
      .some(
        (r) =>
          usesValue(r.c, axisId, id) ||
          parseCoverRules(r.r).some((rule) =>
            (rule.conditions[String(axisId)] ?? []).includes(id),
          ),
      )
  if (inCondition)
    return tr(l, 'a condition uses it now', '이후에 조건에서 쓰여서')
  const images =
    db
      .select({ n: count() })
      .from(imageAxisValues)
      .where(eq(imageAxisValues.valueId, id))
      .get()?.n ?? 0
  if (images > 0)
    return tr(l, 'images were generated since', '이후에 이미지가 생겨서')
  return null
}

registerUndoAdapter('axis-value', {
  snapshot: (id) => Promise.resolve(axisValueSnapshot(Number(id))),
  restore: async (id, before) => {
    const b = (before ?? {}) as Obj
    if (typeof b.name === 'string')
      await libraryWrites.renameAxisValue({ id: Number(id), name: b.name })
  },
  remove: (id) => libraryWrites.deleteAxisValue(Number(id)).then(() => {}),
  // delete undo: before = {name, axisId, index}
  recreate: async (before) => {
    const b = (before ?? {}) as Obj
    const axisId = Number(b.axisId)
    const v = await libraryWrites.createAxisValue({
      axisId,
      name: String(b.name ?? ''),
    })
    if (typeof b.index === 'number') {
      const ids = db
        .select({ id: libraryAxisValues.id })
        .from(libraryAxisValues)
        .where(eq(libraryAxisValues.axisId, axisId))
        .orderBy(asc(libraryAxisValues.sortOrder), asc(libraryAxisValues.id))
        .all()
        .map((r) => r.id)
      await libraryWrites.reorderAxisValues({
        ids: insertAt(ids, [v.id], b.index),
      })
    }
    return String(v.id)
  },
  inUse: async (id) => {
    const inDb = axisValueInUse(Number(id))
    if (inDb) return inDb
    const v = axisValueSnapshot(Number(id))
    const q = v ? await readQuickLibraryRefs() : null
    return q && v && quickUsesAxis(q, Number(v.axisId), Number(id))
      ? tr(locale(), 'Quick Generate has it set', 'Quick Generate에서 고른 값이라서')
      : null
  },
})

/** Axes usable by an owner: global ones + the owner's local axes. */
export function axesFor(owner?: { characterId?: number; itemId?: number }) {
  const rows = db
    .select()
    .from(libraryAxes)
    .where(
      or(
        and(
          eq(libraryAxes.ownerCharacterId, owner?.characterId ?? -1),
          isNotNull(libraryAxes.ownerCharacterId),
        ),
        and(
          eq(libraryAxes.ownerItemId, owner?.itemId ?? -1),
          isNotNull(libraryAxes.ownerItemId),
        ),
      ),
    )
    .orderBy(asc(libraryAxes.sortOrder), asc(libraryAxes.id))
    .all()
  const global = db
    .select()
    .from(libraryAxes)
    .orderBy(asc(libraryAxes.sortOrder), asc(libraryAxes.id))
    .all()
    .filter((a) => a.ownerCharacterId == null && a.ownerItemId == null)
  const values = db
    .select()
    .from(libraryAxisValues)
    .orderBy(asc(libraryAxisValues.sortOrder), asc(libraryAxisValues.id))
    .all()
  const valuesOf = (axisId: number) =>
    values
      .filter((v) => v.axisId === axisId)
      .map((v) => ({ id: v.id, name: v.name }))
  return [
    ...rows.map((a) => ({
      id: a.id,
      name: a.name,
      local: true,
      values: valuesOf(a.id),
    })),
    ...global.map((a) => ({
      id: a.id,
      name: a.name,
      local: false,
      values: valuesOf(a.id),
    })),
  ]
}

// ─── owner delete / recreate (library character, outfit item) ─────────────

type OwnerKind = 'character' | 'item'

function ownerWhere(kind: OwnerKind, id: number) {
  return kind === 'character'
    ? eq(fragments.characterId, id)
    : eq(fragments.itemId, id)
}

/** Local axes of an owner with their values (ordered). */
function localAxesOf(kind: OwnerKind, id: number) {
  const axes = db
    .select()
    .from(libraryAxes)
    .where(
      kind === 'character'
        ? eq(libraryAxes.ownerCharacterId, id)
        : eq(libraryAxes.ownerItemId, id),
    )
    .orderBy(asc(libraryAxes.sortOrder), asc(libraryAxes.id))
    .all()
  return axes.map((a) => ({
    id: a.id,
    name: a.name,
    values: db
      .select({ id: libraryAxisValues.id, name: libraryAxisValues.name })
      .from(libraryAxisValues)
      .where(eq(libraryAxisValues.axisId, a.id))
      .orderBy(asc(libraryAxisValues.sortOrder), asc(libraryAxisValues.id))
      .all(),
  }))
}

/**
 * Digest of an owner's parts (fragments text / conditions / areas in order +
 * local axes and their values). Recorded on create (`#digest`) so undo can
 * tell whether the user edited the copy since — any difference = in use.
 */
export function ownerDigest(kind: OwnerKind, id: number): string {
  // Local axes / values by position, so a recreate (new ids) digests the same
  const local = localAxesOf(kind, id)
  const axisKey = new Map<string, string>()
  const valueKey = new Map<number, string>()
  local.forEach((a, i) => {
    axisKey.set(String(a.id), `L${i}`)
    a.values.forEach((v, j) => valueKey.set(v.id, `L${i}.${j}`))
  })
  const cond = (raw: unknown) =>
    Object.entries(parseCondition(raw))
      .map(([k, ids]) => [
        axisKey.get(k) ?? k,
        ids.map((v) => valueKey.get(v) ?? v),
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  const frags = db
    .select()
    .from(fragments)
    .where(ownerWhere(kind, id))
    .orderBy(asc(fragments.sortOrder), asc(fragments.id))
    .all()
    .map((f) => [f.text ?? '', cond(f.conditions), parseIdList(f.areaIds)])
  const axes = local.map((a) => [a.name, a.values.map((v) => v.name)])
  return createHash('sha1')
    .update(JSON.stringify({ frags, axes }))
    .digest('hex')
}

/** The user changed the parts of an owner created by the agent? */
function partsChangedSince(
  kind: OwnerKind,
  id: number,
  after: Json | null | undefined,
): boolean {
  if (isObj(after) && typeof after['#digest'] === 'string')
    return ownerDigest(kind, id) !== after['#digest']
  // Older records: fragment count only
  return (
    fragmentCount(kind === 'character' ? { characterId: id } : { itemId: id }) !==
    createdFragments(after)
  )
}

/** Images linked to a library character / outfit item (lost on delete). */
export function ownerImageCount(kind: OwnerKind, id: number): number {
  return linkedImages(kind, id)
}

/**
 * Everything a deleted library character / outfit item needs to come back:
 * the row, its fragments (order), local axes + values, and who used it
 * (linked slots / outfit lists keep the old id, re-pointed on recreate).
 */
export function ownerFull(kind: OwnerKind, id: number): Snap | null {
  const row = kind === 'character' ? libraryCharacterRow(id) : outfitItemRow(id)
  if (!row) return null
  const frags = db
    .select()
    .from(fragments)
    .where(ownerWhere(kind, id))
    .orderBy(asc(fragments.sortOrder), asc(fragments.id))
    .all()
    .map((f) => ({
      id: f.id,
      text: f.text ?? '',
      conditions: toJson(parseCondition(f.conditions)),
      areaIds: parseIdList(f.areaIds),
    }))
  const slots =
    kind === 'character'
      ? db
          .select({ id: characters.id })
          .from(characters)
          .where(eq(characters.libraryCharacterId, id))
          .all()
          .map((r) => r.id)
      : []
  return toJson({
    kind,
    id,
    row,
    fragments: frags,
    axes: localAxesOf(kind, id),
    slots,
    // The delete clears default / scene hair naming a hair item; put back on recreate
    ...(kind === 'item' && { hairUsers: hairUsers(id) }),
  }) as Snap
}

const remapCond = (
  cond: Condition,
  axes: Map<number, number>,
  values: Map<number, number>,
): Condition => {
  const out: Condition = {}
  for (const [k, ids] of Object.entries(cond)) {
    const a = axes.get(Number(k))
    out[a === undefined ? k : String(a)] = ids.map((v) => values.get(v) ?? v)
  }
  return out
}

const remapValues = (
  raw: string | null,
  axes: Map<number, number>,
  values: Map<number, number>,
): string | null => {
  const cur = parseAxisValues(raw)
  let changed = false
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(cur)) {
    const a = axes.get(Number(k))
    if (a !== undefined) changed = true
    out[a === undefined ? k : String(a)] = values.get(v) ?? v
  }
  return changed ? JSON.stringify(out) : null
}

async function recreateOwner(kind: OwnerKind, before: Obj): Promise<string> {
  const row = (before.row ?? {}) as Obj
  const name = String(row.name ?? '')
  const projectId = typeof row.projectId === 'number' ? row.projectId : undefined
  const description =
    typeof row.description === 'string' ? row.description : undefined
  const oldId = Number(before.id)
  const axesMap = new Map<number, number>()
  const valuesMap = new Map<number, number>()
  const created =
    kind === 'character'
      ? await libraryWrites.createLibraryCharacter({
          name,
          description,
          projectId,
        })
      : await libraryWrites.createOutfitItem({
          name,
          description,
          projectId,
          kind: row.kind === 'hair' ? 'hair' : 'outfit',
          areaIds: parseIdList(row.areaIds),
          variables: parseVariables(row.variables),
        })
  const newId = created.id
  const owner = kind === 'character' ? { characterId: newId } : { itemId: newId }
  const fragmentMap = new Map<number, number>()
  try {
    for (const a of (before.axes ?? []) as Array<Obj>) {
      const values = (a.values ?? []) as Array<Obj>
      const ax = await libraryWrites.createAxis({
        name: String(a.name),
        ...(kind === 'character'
          ? { ownerCharacterId: newId }
          : { ownerItemId: newId }),
        values: values.map((v) => String(v.name)),
      })
      axesMap.set(Number(a.id), ax.id)
      values.forEach((v, i) => {
        if (ax.values[i]) valuesMap.set(Number(v.id), ax.values[i].id)
      })
    }
    for (const f of (before.fragments ?? []) as Array<Obj>) {
      const fr = await libraryWrites.createFragment({
        ...owner,
        text: String(f.text ?? ''),
        conditions: remapCond(condOf(f.conditions as Json), axesMap, valuesMap),
        areaIds: idsOf(f.areaIds as Json),
      })
      if (typeof f.id === 'number') fragmentMap.set(f.id, fr.id)
    }
    if (kind === 'character') {
      await libraryWrites.updateLibraryCharacter({
        id: newId,
        loras: parseLoras(typeof row.loras === 'string' ? row.loras : '[]'),
        defaultHair: liveHair(parseHairEntry(row.defaultHair)),
        thumbnailImageId:
          typeof row.thumbnailImageId === 'number' ? row.thumbnailImageId : null,
      })
    } else {
      await libraryWrites.updateOutfitItem({
        id: newId,
        conditions: remapCond(parseCondition(row.conditions), axesMap, valuesMap),
        coverRules: remapCoverRulesLocal(
          parseCoverRules(row.coverRules),
          axesMap,
          valuesMap,
        ),
        thumbnailImageId:
          typeof row.thumbnailImageId === 'number' ? row.thumbnailImageId : null,
      })
    }
    repointOwnerUses(kind, oldId, newId, before, axesMap, valuesMap)
  } catch (e) {
    try {
      if (kind === 'character') await libraryWrites.deleteLibraryCharacter(newId)
      else await libraryWrites.deleteOutfitItem(newId)
    } catch {
      /* the original error matters */
    }
    throw e
  }
  // Other change rows that name the old local axes / values / fragments
  // (agent edits before the delete) follow the new rows, so Undo all can
  // still undo them; the owner itself is re-pointed by the engine
  for (const [o, n] of axesMap) repointTarget('axis', String(o), String(n))
  for (const [o, n] of valuesMap)
    repointTarget('axis-value', String(o), String(n))
  for (const [o, n] of fragmentMap)
    repointTarget('fragment', String(o), String(n))
  // Quick Generate characters (browser state) still naming the old rows
  await relinkQuick(kind, oldId, newId, axesMap, valuesMap)
  return String(newId)
}

function remapCoverRulesLocal(
  rules: Array<CoverRule>,
  axes: Map<number, number>,
  values: Map<number, number>,
): Array<CoverRule> {
  return rules.map((r) => ({
    conditions: remapCond(r.conditions, axes, values),
    areaIds: r.areaIds,
  }))
}

/**
 * Point the users of the deleted row at the new one: linked slots (cleared to
 * null by the delete), outfit lists still holding the old item id, and local
 * axis values keyed by the old axis ids.
 */
function repointOwnerUses(
  kind: OwnerKind,
  oldId: number,
  newId: number,
  before: Obj,
  axes: Map<number, number>,
  values: Map<number, number>,
) {
  db.transaction((tx) => {
    if (kind === 'character') {
      const slots = ((before.slots ?? []) as Array<unknown>).filter(
        (x): x is number => typeof x === 'number',
      )
      if (slots.length)
        tx.update(characters)
          .set({ libraryCharacterId: newId })
          .where(
            and(
              inArray(characters.id, slots),
              sql`${characters.libraryCharacterId} IS NULL`,
            ),
          )
          .run()
    }
    const fixOutfit = (raw: string | null): string | null => {
      if (kind !== 'item' || raw === null) return null
      const entries = parseOutfitEntries(raw)
      if (!entries.some((e) => e.id === oldId)) return null
      return JSON.stringify(
        entries.map((e) => (e.id === oldId ? { ...e, id: newId } : e)),
      )
    }
    for (const c of tx.select().from(characters).all()) {
      const outfit = fixOutfit(c.outfitItemIds)
      const av = axes.size ? remapValues(c.axisValues, axes, values) : null
      if (outfit !== null || av !== null)
        tx.update(characters)
          .set({
            ...(outfit !== null && { outfitItemIds: outfit }),
            ...(av !== null && { axisValues: av }),
          })
          .where(eq(characters.id, c.id))
          .run()
    }
    for (const o of tx.select().from(characterSceneOverrides).all()) {
      const outfit = fixOutfit(o.outfitItemIds)
      const av = axes.size ? remapValues(o.axisValues, axes, values) : null
      if (outfit !== null || av !== null)
        tx.update(characterSceneOverrides)
          .set({
            ...(outfit !== null && { outfitItemIds: outfit }),
            ...(av !== null && { axisValues: av }),
          })
          .where(eq(characterSceneOverrides.id, o.id))
          .run()
    }
    if (kind === 'item') {
      // Default / scene hair the delete cleared (still unset) → the new item
      const users = isObj(before.hairUsers) ? before.hairUsers : {}
      const list = (k: string) =>
        (Array.isArray(users[k]) ? (users[k] as Array<Json>) : []).flatMap(
          (u) => {
            if (!isObj(u) || typeof u.id !== 'number') return []
            const e = parseHairEntry(u.entry)
            return e ? [{ id: u.id, entry: { ...e, id: newId } }] : []
          },
        )
      for (const u of list('characters'))
        tx.update(libraryCharacters)
          .set({ defaultHair: JSON.stringify(u.entry) })
          .where(
            and(
              eq(libraryCharacters.id, u.id),
              sql`${libraryCharacters.defaultHair} IS NULL`,
            ),
          )
          .run()
      for (const u of list('overrides'))
        tx.update(characterSceneOverrides)
          .set({ hair: JSON.stringify(u.entry) })
          .where(
            and(
              eq(characterSceneOverrides.id, u.id),
              sql`${characterSceneOverrides.hair} IS NULL`,
            ),
          )
          .run()
    }
    if (kind === 'item')
      for (const p of tx.select().from(outfitPresets).all()) {
        const outfit = fixOutfit(p.itemIds)
        if (outfit !== null)
          tx.update(outfitPresets)
            .set({ itemIds: outfit })
            .where(eq(outfitPresets.id, p.id))
            .run()
      }
  })
}
