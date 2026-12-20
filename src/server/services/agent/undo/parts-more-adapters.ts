/**
 * Undo adapters of the rest of the parts library: outfit presets, axes
 * (global + local, with their values), body areas and LoRA info. Also the
 * usage checks that decide whether deleting one of them can be undone
 * (a delete strips every reference, so a used row can't come back as it was).
 */
import { and, asc, count, eq, isNull } from 'drizzle-orm'
import { db } from '../../../db'
import {
  characterSceneOverrides,
  characters,
  fragments,
  imageAxisValues,
  imageLibraryLinks,
  libraryAreas,
  libraryAxes,
  libraryAxisValues,
  loras,
  outfitItems,
  outfitPresets,
  projectScenes,
  scenes,
} from '../../../db/schema'
import * as libraryWrites from '../../writes/library'
import {

  parseTriggers,
  updateLoraInfo,
} from '../../lora-library'
import { repointTarget } from '../changes'
import { lastLocale } from '../locale'
import { toJson, tr } from '../tools/write-helpers'
import { quickUsesAxis, readQuickLibraryRefs } from './quick-refs'
import { registerUndoAdapter } from './registry'
import type { Json, Obj } from '../tools/write-helpers'
import {
  parseAxisValues,
  parseCondition,
  parseCoverRules,
  parseIdList,
  parseOutfitEntries,
} from '@/lib/character-parts'
import { insertAt } from '@/lib/agent/parts-args'

type Snap = Record<string, Json>
const locale = () => (lastLocale() === 'ko' ? 'ko' : 'en')

// ─── outfit preset ──────────────────────────────────────────────────────────

export function presetRow(id: number) {
  return db.select().from(outfitPresets).where(eq(outfitPresets.id, id)).get()
}

export function presetSnapshot(id: number): Snap | null {
  const p = presetRow(id)
  if (!p) return null
  return {
    name: p.name,
    description: p.description ?? null,
    entries: toJson(parseOutfitEntries(p.itemIds)),
    thumbnailImageId: p.thumbnailImageId ?? null,
  }
}

export function presetImageCount(id: number): number {
  return (
    db
      .select({ n: count() })
      .from(imageLibraryLinks)
      .where(
        and(eq(imageLibraryLinks.kind, 'preset'), eq(imageLibraryLinks.refId, id)),
      )
      .get()?.n ?? 0
  )
}

const liveItemIds = () =>
  new Set(
    db
      .select({ id: outfitItems.id })
      .from(outfitItems)
      .all()
      .map((r) => r.id),
  )

const entriesOf = (v: unknown) =>
  parseOutfitEntries(JSON.stringify(v ?? []))

registerUndoAdapter('outfit-preset', {
  snapshot: (id) => Promise.resolve(presetSnapshot(Number(id))),
  restore: async (id, before) => {
    const b = (before ?? {}) as Obj
    const live = liveItemIds()
    await libraryWrites.updatePreset({
      id: Number(id),
      ...('name' in b && { name: String(b.name) }),
      ...('description' in b && {
        description: b.description == null ? null : String(b.description),
      }),
      ...('entries' in b && {
        itemIds: entriesOf(b.entries).filter((e) => live.has(e.id)),
      }),
      ...('thumbnailImageId' in b && {
        thumbnailImageId:
          typeof b.thumbnailImageId === 'number' ? b.thumbnailImageId : null,
      }),
    })
  },
  remove: (id) => libraryWrites.deletePreset(Number(id)).then(() => {}),
  recreate: async (before) => {
    const b = (before ?? {}) as Obj
    const live = liveItemIds()
    const row = await libraryWrites.createPreset({
      name: String(b.name ?? ''),
      ...(typeof b.description === 'string' && { description: b.description }),
      itemIds: entriesOf(b.entries).filter((e) => live.has(e.id)),
    })
    if (typeof b.thumbnailImageId === 'number')
      await libraryWrites.updatePreset({
        id: row.id,
        thumbnailImageId: b.thumbnailImageId,
      })
    return String(row.id)
  },
  inUse: (id) =>
    Promise.resolve(
      presetImageCount(Number(id)) > 0
        ? tr(locale(), 'images were generated since', '이후에 이미지가 생겨서')
        : null,
    ),
})

// ─── axis usage ─────────────────────────────────────────────────────────────

/**
 * Why an axis (or one of its values) can't be deleted without losing data:
 * a condition / cover rule, a slot / scene / override / template value, or
 * an image record names it. null = unused.
 */
export function axisUsage(axisId: number, valueId?: number): string | null {
  const l = locale()
  const key = String(axisId)
  const hit = (ids: Array<number> | undefined) =>
    ids !== undefined && (valueId === undefined || ids.includes(valueId))
  const inCondition =
    db
      .select({ c: fragments.conditions })
      .from(fragments)
      .all()
      .some((r) => hit(parseCondition(r.c)[key])) ||
    db
      .select({ c: outfitItems.conditions, r: outfitItems.coverRules })
      .from(outfitItems)
      .all()
      .some(
        (r) =>
          hit(parseCondition(r.c)[key]) ||
          parseCoverRules(r.r).some((rule) => hit(rule.conditions[key])),
      )
  if (inCondition) return tr(l, 'a condition uses it', '조건에서 쓰고 있어서')
  const valueHit = (raw: string | null) => {
    const v = parseAxisValues(raw)[key]
    return v !== undefined && (valueId === undefined || v === valueId)
  }
  const inValues =
    db
      .select({ v: characters.axisValues })
      .from(characters)
      .all()
      .some((r) => valueHit(r.v)) ||
    db
      .select({ v: characterSceneOverrides.axisValues })
      .from(characterSceneOverrides)
      .all()
      .some((r) => valueHit(r.v)) ||
    db
      .select({ v: projectScenes.axisValues })
      .from(projectScenes)
      .all()
      .some((r) => valueHit(r.v)) ||
    db
      .select({ v: scenes.axisValues })
      .from(scenes)
      .all()
      .some((r) => valueHit(r.v))
  if (inValues)
    return tr(l, 'characters or scenes have it set', '캐릭터나 씬에서 고른 값이라서')
  const images =
    db
      .select({ n: count() })
      .from(imageAxisValues)
      .where(
        valueId === undefined
          ? eq(imageAxisValues.axisId, axisId)
          : eq(imageAxisValues.valueId, valueId),
      )
      .get()?.n ?? 0
  if (images > 0)
    return tr(l, 'images record it', '이미지 기록에 남아 있어서')
  return null
}

/**
 * `axisUsage` + Quick Generate (browser state, asked from the latest app
 * tab). Without a tab to ask: `unknownIsUsed` → treated as used (the safe
 * choice for deletes: Quick would keep pointing at the old ids), else unused.
 */
export async function axisUsageWithQuick(
  axisId: number,
  valueId: number | undefined,
  unknownIsUsed: boolean,
): Promise<string | null> {
  const inDb = axisUsage(axisId, valueId)
  if (inDb) return inDb
  const l = locale()
  const q = await readQuickLibraryRefs()
  if (!q)
    return unknownIsUsed
      ? tr(
          l,
          'Quick Generate may have it set (no app tab open to check)',
          'Quick Generate에서 고른 값일 수 있어서 (확인할 앱 탭이 없음)',
        )
      : null
  return quickUsesAxis(q, axisId, valueId)
    ? tr(l, 'Quick Generate has it set', 'Quick Generate에서 고른 값이라서')
    : null
}

// ─── axis ───────────────────────────────────────────────────────────────────

export function axisRow(id: number) {
  return db.select().from(libraryAxes).where(eq(libraryAxes.id, id)).get()
}

/** Axes in the same group (global, or the same owner), in order. */
export function axisGroupIds(a: typeof libraryAxes.$inferSelect): Array<number> {
  const where =
    a.ownerCharacterId != null
      ? eq(libraryAxes.ownerCharacterId, a.ownerCharacterId)
      : a.ownerItemId != null
        ? eq(libraryAxes.ownerItemId, a.ownerItemId)
        : and(isNull(libraryAxes.ownerCharacterId), isNull(libraryAxes.ownerItemId))
  return db
    .select({ id: libraryAxes.id })
    .from(libraryAxes)
    .where(where)
    .orderBy(asc(libraryAxes.sortOrder), asc(libraryAxes.id))
    .all()
    .map((r) => r.id)
}

export function axisValuesOf(axisId: number) {
  return db
    .select({ id: libraryAxisValues.id, name: libraryAxisValues.name })
    .from(libraryAxisValues)
    .where(eq(libraryAxisValues.axisId, axisId))
    .orderBy(asc(libraryAxisValues.sortOrder), asc(libraryAxisValues.id))
    .all()
}

/** Name, position and ordered values (`[{id, name}]`, first = default). */
export function axisSnapshot(id: number): Snap | null {
  const a = axisRow(id)
  if (!a) return null
  return {
    name: a.name,
    index: axisGroupIds(a).indexOf(id),
    values: toJson(axisValuesOf(id)),
  }
}

/** Snapshot + owner (delete records: enough to recreate). */
export function axisFull(id: number): Snap | null {
  const a = axisRow(id)
  const snap = axisSnapshot(id)
  if (!a || !snap) return null
  return {
    ...snap,
    ownerCharacterId: a.ownerCharacterId ?? null,
    ownerItemId: a.ownerItemId ?? null,
  }
}

export async function moveAxis(id: number, index: number) {
  const a = axisRow(id)
  if (!a) return
  await libraryWrites.reorderAxes({ ids: insertAt(axisGroupIds(a), [id], index) })
}

async function restoreAxis(id: number, b: Obj) {
  if (typeof b.name === 'string')
    await libraryWrites.renameAxis({ id, name: b.name })
  if (Array.isArray(b.values)) {
    const wanted = (b.values as Array<Obj>).map((v) => ({
      id: Number(v.id),
      name: String(v.name),
    }))
    const now = axisValuesOf(id)
    const nowIds = new Set(now.map((v) => v.id))
    for (const v of wanted) {
      const cur = now.find((x) => x.id === v.id)
      if (cur && cur.name !== v.name)
        await libraryWrites.renameAxisValue({ id: v.id, name: v.name })
    }
    const order = wanted.map((v) => v.id).filter((x) => nowIds.has(x))
    const rest = now.map((v) => v.id).filter((x) => !order.includes(x))
    await libraryWrites.reorderAxisValues({ ids: [...order, ...rest] })
  }
  if (typeof b.index === 'number') await moveAxis(id, b.index)
}

registerUndoAdapter('axis', {
  snapshot: (id) => Promise.resolve(axisSnapshot(Number(id))),
  restore: (id, before) => restoreAxis(Number(id), (before ?? {}) as Obj),
  remove: (id) => libraryWrites.deleteAxis(Number(id)).then(() => {}),
  recreate: async (before) => {
    const b = (before ?? {}) as Obj
    const owner =
      typeof b.ownerCharacterId === 'number'
        ? { ownerCharacterId: b.ownerCharacterId }
        : typeof b.ownerItemId === 'number'
          ? { ownerItemId: b.ownerItemId }
          : {}
    const ax = await libraryWrites.createAxis({
      name: String(b.name ?? ''),
      ...owner,
      values: ((b.values ?? []) as Array<Obj>).map((v) => String(v.name)),
    })
    if (typeof b.index === 'number') await moveAxis(ax.id, b.index)
    // values come back with new ids (same order): follow them in other rows
    ;((b.values ?? []) as Array<Obj>).forEach((v, i) => {
      if (typeof v.id === 'number' && ax.values[i])
        repointTarget('axis-value', String(v.id), String(ax.values[i].id))
    })
    return String(ax.id)
  },
  inUse: (id) => axisUsageWithQuick(Number(id), undefined, false),
})

// ─── body area ──────────────────────────────────────────────────────────────

export function areaRow(id: number) {
  return db.select().from(libraryAreas).where(eq(libraryAreas.id, id)).get()
}

export function areaOrder(): Array<number> {
  return db
    .select({ id: libraryAreas.id })
    .from(libraryAreas)
    .orderBy(asc(libraryAreas.sortOrder), asc(libraryAreas.id))
    .all()
    .map((r) => r.id)
}

export function areaSnapshot(id: number): Snap | null {
  const a = areaRow(id)
  if (!a) return null
  return { name: a.name, parentId: a.parentId ?? null, index: areaOrder().indexOf(id) }
}

/** Why deleting an area loses data (items / fragments / rules / children). */
export function areaUsage(id: number): string | null {
  const l = locale()
  const children = db
    .select({ n: count() })
    .from(libraryAreas)
    .where(eq(libraryAreas.parentId, id))
    .get()?.n
  if (children) return tr(l, 'it has sub-areas', '하위 부위가 있어서')
  const used =
    db
      .select({ a: outfitItems.areaIds, r: outfitItems.coverRules })
      .from(outfitItems)
      .all()
      .some(
        (r) =>
          parseIdList(r.a).includes(id) ||
          parseCoverRules(r.r).some((rule) => rule.areaIds.includes(id)),
      ) ||
    db
      .select({ a: fragments.areaIds })
      .from(fragments)
      .all()
      .some((r) => parseIdList(r.a).includes(id))
  return used
    ? tr(l, 'outfit items or cover rules use it', '의상이나 가림 규칙에서 쓰고 있어서')
    : null
}

export async function moveArea(id: number, index: number) {
  await libraryWrites.reorderAreas({ ids: insertAt(areaOrder(), [id], index) })
}

registerUndoAdapter('area', {
  snapshot: (id) => Promise.resolve(areaSnapshot(Number(id))),
  restore: async (id, before) => {
    const b = (before ?? {}) as Obj
    const n = Number(id)
    if (typeof b.name === 'string')
      await libraryWrites.renameArea({ id: n, name: b.name })
    if ('parentId' in b) {
      const parent =
        typeof b.parentId === 'number' && areaRow(b.parentId) ? b.parentId : null
      if ((areaRow(n)?.parentId ?? null) !== parent)
        await libraryWrites.setAreaParent({ id: n, parentId: parent })
    }
    if (typeof b.index === 'number') await moveArea(n, b.index)
  },
  remove: (id) => libraryWrites.deleteArea(Number(id)).then(() => {}),
  recreate: async (before) => {
    const b = (before ?? {}) as Obj
    const parent =
      typeof b.parentId === 'number' && areaRow(b.parentId) ? b.parentId : null
    const row = await libraryWrites.createArea({
      name: String(b.name ?? ''),
      parentId: parent,
    })
    if (typeof b.index === 'number') await moveArea(row.id, b.index)
    return String(row.id)
  },
  inUse: (id) => Promise.resolve(areaUsage(Number(id))),
})

// ─── LoRA info (keywords, default strength, memo) ──────────────────────────

export function loraSnapshot(name: string): Snap | null {
  const r = db.select().from(loras).where(eq(loras.name, name)).get()
  if (!r) return null
  return {
    defaultStrength: r.defaultStrength,
    memo: r.memo ?? null,
    triggers: toJson(parseTriggers(r.triggers)),
  }
}



registerUndoAdapter('lora', {
  snapshot: (id) => Promise.resolve(loraSnapshot(id)),
  restore: (id, before) => {
    const b = (before ?? {}) as Obj
    updateLoraInfo({
      name: id,
      ...(typeof b.defaultStrength === 'number' && {
        defaultStrength: b.defaultStrength,
      }),
      ...('memo' in b && { memo: b.memo == null ? null : String(b.memo) }),
      ...(Array.isArray(b.triggers) && {
        triggers: b.triggers,
      }),
    })
    return Promise.resolve()
  },
})
