/**
 * Snapshots + undo adapters of the character parts library (Task 8):
 * library-character, outfit-item, fragment, axis-value. Conditions are
 * stored with ids (`{axisId: [valueId]}`) like the app; the tools render
 * names for the diff. All writes go through `services/writes/library`.
 */
import { and, asc, count, eq, isNotNull, or } from 'drizzle-orm'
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
import { lastLocale } from '../locale'
import { isObj, toJson, tr } from '../tools/write-helpers'
import { registerUndoAdapter } from './registry'
import type { Json, Obj } from '../tools/write-helpers'
import type { Condition } from '@/lib/character-parts'
import {
  parseCondition,
  parseCoverRules,
  parseIdList,
  parseOutfitEntries,
} from '@/lib/character-parts'

type Snap = Record<string, Json>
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
  return { name: c.name, description: c.description ?? null }
}

function libraryCharacterInUse(id: number): string | null {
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
  if (fragmentCount({ characterId: id }) > 0)
    return tr(l, 'it has fragments now', '이후에 조각이 생겨서')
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
    })
  },
  remove: (id) =>
    libraryWrites.deleteLibraryCharacter(Number(id)).then(() => {}),
  inUse: (id) => Promise.resolve(libraryCharacterInUse(Number(id))),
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
    conditions: toJson(parseCondition(it.conditions)),
    areaIds: parseIdList(it.areaIds),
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
  return lists.some((raw) => parseOutfitEntries(raw).some((e) => e.id === id))
}

function outfitItemInUse(id: number): string | null {
  const l = locale()
  if (itemInOutfits(id))
    return tr(
      l,
      'it is in an outfit or preset now',
      '이후에 의상 목록이나 코디에 들어가서',
    )
  if (linkedImages('item', id) > 0)
    return tr(l, 'images were generated since', '이후에 이미지가 생겨서')
  if (fragmentCount({ itemId: id }) > 0)
    return tr(l, 'it has fragments now', '이후에 조각이 생겨서')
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
    })
  },
  remove: (id) => libraryWrites.deleteOutfitItem(Number(id)).then(() => {}),
  inUse: (id) => Promise.resolve(outfitItemInUse(Number(id))),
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

registerUndoAdapter('fragment', {
  snapshot: (id) => Promise.resolve(fragmentSnapshot(Number(id))),
  restore: async (id, before) => {
    const b = (before ?? {}) as Obj
    await libraryWrites.updateFragment({
      id: Number(id),
      ...('text' in b && { text: String(b.text ?? '') }),
      ...('conditions' in b && { conditions: condOf(b.conditions as Json) }),
      ...('areaIds' in b && { areaIds: idsOf(b.areaIds as Json) }),
    })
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
  restore: () => Promise.resolve(),
  remove: (id) => libraryWrites.deleteAxisValue(Number(id)).then(() => {}),
  inUse: (id) => Promise.resolve(axisValueInUse(Number(id))),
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
