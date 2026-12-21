/**
 * Character parts library writes shared by the server fns (functions/library.ts) and the agent tools.
 */
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../../db'
import {
  characterSceneOverrides,
  characters,
  fragments,
  imageLibraryLinks,
  libraryAreas,
  libraryAxes,
  libraryAxisValues,
  libraryCharacters,
  outfitItems,
  outfitPresets,
} from '../../db/schema'
import {
  cleanAreas,
  cleanConditions,
  copyOwnerContents,
  fragmentOut,
  itemKind,
  remapAxisValues,
  remapHairEntry,
  remapOutfitEntries,
  renameItemVariable,
} from '../parts'
import { createLogger } from '../logger'
import type {
  Condition,
  CoverRule,
  ItemVariable,
  OutfitEntry,
} from '@/lib/character-parts'
import type { LoraEntry } from '@/lib/loras'
import {
  canSetParent,
  parseAxisValues,
  parseCoverRules,
  parseOutfitEntries,
  parseVariables,
  stringifyOutfitEntries,
} from '@/lib/character-parts'
import { sanitizeLoras } from '@/lib/loras'
import {
  normalizeHairEntries,
  parseHairEntry,
  parseSceneHair,
} from '@/lib/hair'
import { nextCopyName } from '@/lib/scene-templates'

const outfitEntryIdsOf = (raw: string | null) =>
  parseOutfitEntries(raw).map((e) => e.id)

const log = createLogger('fn.library')

type Reader = Pick<typeof db, 'select'>

/** Ids of hair items (kind = 'hair'). */
export function hairItemIds(tx: Reader = db): Set<number> {
  return new Set(
    tx
      .select({ id: outfitItems.id })
      .from(outfitItems)
      .where(eq(outfitItems.kind, 'hair'))
      .all()
      .map((r) => r.id),
  )
}

/** Outfit entries in storage form: at most one hair, first (`[hair?, ...outfit]`). */
export function normalizeOutfitForStorage(
  entries: ReadonlyArray<OutfitEntry>,
  tx: Reader = db,
): Array<OutfitEntry> {
  const hair = hairItemIds(tx)
  return normalizeHairEntries(parseOutfitEntries(entries), (id) =>
    hair.has(id),
  )
}

/** Clean hair entry, or throws `NOT_A_HAIR_ITEM` when the id is not a hair item. */
export function validHairEntry(
  entry: OutfitEntry,
  tx: Reader = db,
): OutfitEntry {
  const clean = parseHairEntry(entry)
  if (!clean || !hairItemIds(tx).has(clean.id))
    throw new Error('NOT_A_HAIR_ITEM')
  return clean
}

/** Clean hair entry, or null when the id is not (or no longer) a hair item. */
export function sceneHairEntryOrNull(
  entry: OutfitEntry,
  tx: Reader = db,
): OutfitEntry | null {
  const clean = parseHairEntry(entry)
  return clean && hairItemIds(tx).has(clean.id) ? clean : null
}

/** Id of the seeded "Hair" body area (none → null). */
function hairAreaId(): number | null {
  return (
    db
      .select({ id: libraryAreas.id })
      .from(libraryAreas)
      .where(eq(libraryAreas.name, 'Hair'))
      .get()?.id ?? null
  )
}

export function nextSort(
  table:
    | 'library_characters'
    | 'outfit_items'
    | 'outfit_presets'
    | 'library_areas',
): number {
  const row = db.get<{ n: number }>(
    sql.raw(`select coalesce(max(sort_order), -1) + 1 as n from ${table}`),
  )
  return row?.n ?? 0
}

export const now = () => new Date().toISOString()

// ─── Characters ─────────────────────────────────────────────────────────────
export async function createLibraryCharacter(data: {
  name: string
  description?: string
  projectId?: number
}) {
  const row = db
    .insert(libraryCharacters)
    .values({
      name: data.name,
      description: data.description ?? null,
      projectId: data.projectId ?? null,
      sortOrder: nextSort('library_characters'),
    })
    .returning()
    .get()
  log.info('createCharacter', 'Library character created', { id: row.id })
  return row
}

export async function updateLibraryCharacter(data: {
  id: number
  name?: string
  description?: string | null
  thumbnailImageId?: number | null
  /** Character LoRAs (follow every linked slot / Quick character) */
  loras?: Array<LoraEntry>
  /** Default hair (a hair item entry); null = none */
  defaultHair?: OutfitEntry | null
}) {
  const { id, loras, defaultHair, ...updates } = data
  const hair =
    defaultHair === undefined
      ? undefined
      : defaultHair === null
        ? null
        : JSON.stringify(validHairEntry(defaultHair))
  db.update(libraryCharacters)
    .set({
      ...updates,
      ...(loras !== undefined
        ? { loras: JSON.stringify(sanitizeLoras(loras)) }
        : {}),
      ...(hair !== undefined ? { defaultHair: hair } : {}),
      updatedAt: now(),
    })
    .where(eq(libraryCharacters.id, id))
    .run()
  return { success: true }
}

export async function deleteLibraryCharacter(id: number) {
  db.transaction((tx) => {
    tx.delete(imageLibraryLinks)
      .where(
        and(
          eq(imageLibraryLinks.kind, 'character'),
          eq(imageLibraryLinks.refId, id),
        ),
      )
      .run()
    tx.delete(libraryCharacters).where(eq(libraryCharacters.id, id)).run()
  })
  return { success: true }
}

// ─── Outfit items ───────────────────────────────────────────────────────────
export async function createOutfitItem(data: {
  name: string
  description?: string
  projectId?: number
  conditions?: Condition
  areaIds?: Array<number>
  coverRules?: Array<CoverRule>
  variables?: Array<ItemVariable>
  /** Fixed at creation. Hair: no cover rules, default area "Hair" */
  kind?: 'outfit' | 'hair'
}) {
  const kind = itemKind(data.kind)
  const hairArea = kind === 'hair' ? hairAreaId() : null
  const areaIds =
    data.areaIds ?? (kind === 'hair' && hairArea != null ? [hairArea] : [])
  return db
    .insert(outfitItems)
    .values({
      name: data.name,
      description: data.description ?? null,
      projectId: data.projectId ?? null,
      kind,
      conditions: JSON.stringify(data.conditions ?? {}),
      areaIds: JSON.stringify(areaIds),
      coverRules: JSON.stringify(
        kind === 'hair' ? [] : (data.coverRules ?? []),
      ),
      variables: JSON.stringify(parseVariables(data.variables ?? [])),
      sortOrder: nextSort('outfit_items'),
    })
    .returning()
    .get()
}

export async function updateOutfitItem(data: {
  id: number
  name?: string
  description?: string | null
  thumbnailImageId?: number | null
  conditions?: Condition
  areaIds?: Array<number>
  coverRules?: Array<CoverRule>
  variables?: Array<ItemVariable>
  /** Variable renames: fragment tokens + stored entry values follow */
  renames?: Array<{ from: string; to: string }>
}) {
  const {
    id,
    conditions,
    areaIds,
    coverRules: inputCoverRules,
    variables,
    renames,
    ...rest
  } = data
  db.transaction((tx) => {
    const row = tx
      .select({ kind: outfitItems.kind })
      .from(outfitItems)
      .where(eq(outfitItems.id, id))
      .get()
    // Hair items never cover
    const coverRules =
      itemKind(row?.kind) === 'hair' ? undefined : inputCoverRules
    for (const r of renames ?? []) {
      if (r.from !== r.to) renameItemVariable(tx, id, r.from, r.to)
    }
    tx.update(outfitItems)
      .set({
        ...rest,
        ...(variables !== undefined
          ? { variables: JSON.stringify(parseVariables(variables)) }
          : {}),
        ...(conditions !== undefined
          ? { conditions: JSON.stringify(conditions) }
          : {}),
        ...(areaIds !== undefined ? { areaIds: JSON.stringify(areaIds) } : {}),
        ...(coverRules !== undefined
          ? { coverRules: JSON.stringify(parseCoverRules(coverRules)) }
          : {}),
        updatedAt: now(),
      })
      .where(eq(outfitItems.id, id))
      .run()
  })
  return { success: true }
}

export async function deleteOutfitItem(id: number) {
  db.transaction((tx) => {
    tx.delete(imageLibraryLinks)
      .where(
        and(
          eq(imageLibraryLinks.kind, 'item'),
          eq(imageLibraryLinks.refId, id),
        ),
      )
      .run()
    const row = tx
      .select({ kind: outfitItems.kind })
      .from(outfitItems)
      .where(eq(outfitItems.id, id))
      .get()
    if (itemKind(row?.kind) === 'hair') clearHairReferences(tx, id)
    tx.delete(outfitItems).where(eq(outfitItems.id, id)).run()
  })
  return { success: true }
}

/** Library default hair / scene hair pointing at a deleted hair item → NULL. */
function clearHairReferences(
  tx: Pick<typeof db, 'select' | 'update'>,
  itemId: number,
): void {
  for (const c of tx
    .select({
      id: libraryCharacters.id,
      defaultHair: libraryCharacters.defaultHair,
    })
    .from(libraryCharacters)
    .all()) {
    if (parseHairEntry(c.defaultHair)?.id !== itemId) continue
    tx.update(libraryCharacters)
      .set({ defaultHair: null, updatedAt: now() })
      .where(eq(libraryCharacters.id, c.id))
      .run()
  }
  for (const o of tx
    .select({
      id: characterSceneOverrides.id,
      hair: characterSceneOverrides.hair,
    })
    .from(characterSceneOverrides)
    .all()) {
    const h = parseSceneHair(o.hair)
    if (!h || h === 'none' || h.id !== itemId) continue
    tx.update(characterSceneOverrides)
      .set({ hair: null })
      .where(eq(characterSceneOverrides.id, o.id))
      .run()
  }
}

// ─── Fragments ──────────────────────────────────────────────────────────────
export async function createFragment(data: {
  characterId?: number
  itemId?: number
  text?: string
  conditions?: Condition
  areaIds?: Array<number>
}) {
  if ((data.characterId == null) === (data.itemId == null)) {
    throw new Error('Exactly one of characterId / itemId is required')
  }
  const owner =
    data.characterId != null
      ? eq(fragments.characterId, data.characterId)
      : eq(fragments.itemId, data.itemId as number)
  const maxSort = db
    .select({
      max: sql<number>`coalesce(max(${fragments.sortOrder}), -1)`,
    })
    .from(fragments)
    .where(owner)
    .get()
  const row = db
    .insert(fragments)
    .values({
      characterId: data.characterId ?? null,
      itemId: data.itemId ?? null,
      text: data.text ?? '',
      conditions: JSON.stringify(data.conditions ?? {}),
      areaIds: JSON.stringify(data.itemId != null ? (data.areaIds ?? []) : []),
      sortOrder: (maxSort?.max ?? -1) + 1,
    })
    .returning()
    .get()
  return fragmentOut(row)
}

export async function updateFragment(data: {
  id: number
  text?: string
  conditions?: Condition
  areaIds?: Array<number>
}) {
  db.update(fragments)
    .set({
      ...(data.text !== undefined ? { text: data.text } : {}),
      ...(data.areaIds !== undefined
        ? { areaIds: JSON.stringify([...new Set(data.areaIds)]) }
        : {}),
      ...(data.conditions !== undefined
        ? { conditions: JSON.stringify(data.conditions) }
        : {}),
      updatedAt: now(),
    })
    .where(eq(fragments.id, data.id))
    .run()
  return { success: true }
}

export async function deleteFragment(id: number) {
  db.delete(fragments).where(eq(fragments.id, id)).run()
  return { success: true }
}

export async function reorderFragments(data: { ids: Array<number> }) {
  db.transaction((tx) => {
    data.ids.forEach((id, i) => {
      tx.update(fragments)
        .set({ sortOrder: i })
        .where(eq(fragments.id, id))
        .run()
    })
  })
  return { success: true }
}

export async function createAxisValue(data: { axisId: number; name: string }) {
  const maxSort = db
    .select({
      max: sql<number>`coalesce(max(${libraryAxisValues.sortOrder}), -1)`,
    })
    .from(libraryAxisValues)
    .where(eq(libraryAxisValues.axisId, data.axisId))
    .get()
  const row = db
    .insert(libraryAxisValues)
    .values({
      axisId: data.axisId,
      name: data.name,
      sortOrder: (maxSort?.max ?? -1) + 1,
    })
    .returning()
    .get()
  return { id: row.id, name: row.name }
}

export async function deleteAxisValue(id: number) {
  db.transaction((tx) => {
    const v = tx
      .select()
      .from(libraryAxisValues)
      .where(eq(libraryAxisValues.id, id))
      .get()
    if (!v) return
    cleanConditions(tx, v.axisId, id)
    tx.delete(libraryAxisValues).where(eq(libraryAxisValues.id, id)).run()
  })
  return { success: true }
}

// ─── Duplicate ──────────────────────────────────────────────────────────────

export async function duplicateLibraryCharacter(id: number) {
  return db.transaction((tx) => {
    const src = tx
      .select()
      .from(libraryCharacters)
      .where(eq(libraryCharacters.id, id))
      .get()
    if (!src) throw new Error('Library character not found')
    const names = tx
      .select({ name: libraryCharacters.name })
      .from(libraryCharacters)
      .all()
      .map((r) => r.name)
    const copy = tx
      .insert(libraryCharacters)
      .values({
        name: nextCopyName(src.name, names),
        description: src.description,
        projectId: src.projectId,
        thumbnailImageId: null,
        sortOrder: (src.sortOrder ?? 0) + 1,
        loras: src.loras,
        defaultHair: src.defaultHair,
      })
      .returning()
      .get()
    copyOwnerContents(tx, { characterId: src.id }, { characterId: copy.id })
    return copy
  })
}

export async function duplicateOutfitItem(id: number) {
  return db.transaction((tx) => {
    const src = tx.select().from(outfitItems).where(eq(outfitItems.id, id)).get()
    if (!src) throw new Error('Outfit item not found')
    const names = tx
      .select({ name: outfitItems.name })
      .from(outfitItems)
      .all()
      .map((r) => r.name)
    const copy = tx
      .insert(outfitItems)
      .values({
        name: nextCopyName(src.name, names),
        description: src.description,
        projectId: src.projectId,
        thumbnailImageId: null,
        kind: src.kind,
        conditions: '{}',
        areaIds: src.areaIds ?? '[]',
        variables: src.variables ?? '[]',
        sortOrder: (src.sortOrder ?? 0) + 1,
      })
      .returning()
      .get()
    const { itemConditions, coverRules } = copyOwnerContents(
      tx,
      { itemId: src.id },
      { itemId: copy.id },
      JSON.parse(src.conditions || '{}') as Condition,
      parseCoverRules(src.coverRules),
    )
    tx.update(outfitItems)
      .set({
        conditions: JSON.stringify(itemConditions),
        coverRules: JSON.stringify(coverRules),
      })
      .where(eq(outfitItems.id, copy.id))
      .run()
    return {
      ...copy,
      conditions: JSON.stringify(itemConditions),
      coverRules: JSON.stringify(coverRules),
    }
  })
}

// ─── Axes ───────────────────────────────────────────────────────────────────

export async function createAxis(data: {
  name: string
  ownerCharacterId?: number
  ownerItemId?: number
  values: Array<string>
}) {
  return db.transaction((tx) => {
    const maxSort = tx
      .select({
        max: sql<number>`coalesce(max(${libraryAxes.sortOrder}), -1)`,
      })
      .from(libraryAxes)
      .all()
    const axis = tx
      .insert(libraryAxes)
      .values({
        name: data.name,
        ownerCharacterId: data.ownerCharacterId ?? null,
        ownerItemId: data.ownerItemId ?? null,
        sortOrder: (maxSort[0]?.max ?? -1) + 1,
      })
      .returning()
      .get()
    const values = data.values
      .map((v) => v.trim())
      .filter(Boolean)
      .map((name, i) =>
        tx
          .insert(libraryAxisValues)
          .values({ axisId: axis.id, name, sortOrder: i })
          .returning()
          .get(),
      )
    return {
      id: axis.id,
      name: axis.name,
      ownerCharacterId: axis.ownerCharacterId,
      ownerItemId: axis.ownerItemId,
      sortOrder: axis.sortOrder ?? 0,
      values: values.map((v) => ({ id: v.id, name: v.name })),
    }
  })
}

export async function renameAxis(data: { id: number; name: string }) {
  db.update(libraryAxes)
    .set({ name: data.name })
    .where(eq(libraryAxes.id, data.id))
    .run()
  return { success: true }
}

export async function deleteAxis(id: number) {
  db.transaction((tx) => {
    cleanConditions(tx, id)
    tx.delete(libraryAxes).where(eq(libraryAxes.id, id)).run()
  })
  return { success: true }
}

export async function reorderAxes(data: { ids: Array<number> }) {
  db.transaction((tx) => {
    data.ids.forEach((id, i) => {
      tx.update(libraryAxes)
        .set({ sortOrder: i })
        .where(eq(libraryAxes.id, id))
        .run()
    })
  })
  return { success: true }
}

export async function renameAxisValue(data: { id: number; name: string }) {
  db.update(libraryAxisValues)
    .set({ name: data.name })
    .where(eq(libraryAxisValues.id, data.id))
    .run()
  return { success: true }
}

export async function reorderAxisValues(data: { ids: Array<number> }) {
  db.transaction((tx) => {
    data.ids.forEach((id, i) => {
      tx.update(libraryAxisValues)
        .set({ sortOrder: i })
        .where(eq(libraryAxisValues.id, id))
        .run()
    })
  })
  return { success: true }
}

// ─── Body areas ─────────────────────────────────────────────────────────────

export async function createArea(data: {
  name: string
  parentId?: number | null
}) {
  const parentId = data.parentId ?? null
  if (parentId !== null) {
    const parent = db
      .select()
      .from(libraryAreas)
      .where(eq(libraryAreas.id, parentId))
      .get()
    if (!parent || parent.parentId != null)
      throw new Error('Parent must be a top-level area')
  }
  const row = db
    .insert(libraryAreas)
    .values({
      name: data.name.trim(),
      parentId,
      sortOrder: nextSort('library_areas'),
    })
    .returning()
    .get()
  return {
    id: row.id,
    name: row.name,
    parentId: row.parentId,
    sortOrder: row.sortOrder ?? 0,
  }
}

/** One level only: a parent must be top-level; an area with children cannot get one. */
export async function setAreaParent(data: {
  id: number
  parentId: number | null
}) {
  const all = db.select().from(libraryAreas).all()
  if (!canSetParent(all, data.id, data.parentId))
    throw new Error('Invalid parent (one level only)')
  db.update(libraryAreas)
    .set({ parentId: data.parentId })
    .where(eq(libraryAreas.id, data.id))
    .run()
  return { success: true }
}

export async function renameArea(data: { id: number; name: string }) {
  db.update(libraryAreas)
    .set({ name: data.name.trim() })
    .where(eq(libraryAreas.id, data.id))
    .run()
  return { success: true }
}

export async function deleteArea(id: number) {
  db.transaction((tx) => {
    cleanAreas(tx, id)
    tx.delete(libraryAreas).where(eq(libraryAreas.id, id)).run()
  })
  return { success: true }
}

export async function reorderAreas(data: { ids: Array<number> }) {
  db.transaction((tx) => {
    data.ids.forEach((id, i) => {
      tx.update(libraryAreas)
        .set({ sortOrder: i })
        .where(eq(libraryAreas.id, id))
        .run()
    })
  })
  return { success: true }
}

// ─── Presets ────────────────────────────────────────────────────────────────

export async function createPreset(data: {
  name: string
  description?: string
  /** Entries (item id + variable values) */
  itemIds?: Array<OutfitEntry>
}) {
  const entries = normalizeOutfitForStorage(data.itemIds ?? [])
  const row = db
    .insert(outfitPresets)
    .values({
      name: data.name,
      description: data.description ?? null,
      itemIds: stringifyOutfitEntries(entries),
      sortOrder: nextSort('outfit_presets'),
    })
    .returning()
    .get()
  return { ...row, itemIds: entries.map((e) => e.id), entries }
}

export async function updatePreset(data: {
  id: number
  name?: string
  description?: string | null
  itemIds?: Array<OutfitEntry>
  thumbnailImageId?: number | null
}) {
  const { id, itemIds, ...rest } = data
  db.update(outfitPresets)
    .set({
      ...rest,
      ...(itemIds !== undefined
        ? {
            itemIds: stringifyOutfitEntries(normalizeOutfitForStorage(itemIds)),
          }
        : {}),
      updatedAt: now(),
    })
    .where(eq(outfitPresets.id, id))
    .run()
  return { success: true }
}

export async function deletePreset(id: number) {
  db.transaction((tx) => {
    tx.delete(imageLibraryLinks)
      .where(
        and(
          eq(imageLibraryLinks.kind, 'preset'),
          eq(imageLibraryLinks.refId, id),
        ),
      )
      .run()
    tx.delete(outfitPresets).where(eq(outfitPresets.id, id)).run()
  })
  return { success: true }
}

// ─── Detach ─────────────────────────────────────────────────────────────────

/**
 * Make project-only copies of the slot's linked (global) character and every
 * global outfit item used by the slot (default outfit + its scene overrides),
 * and relink the slot / overrides. One transaction.
 */
export async function detachCharacterSlot(data: { characterSlotId: number }) {
    return db.transaction((tx) => {
      const slot = tx
        .select()
        .from(characters)
        .where(eq(characters.id, data.characterSlotId))
        .get()
      if (!slot) throw new Error('Character not found')

      const maps = {
        axes: new Map<number, number>(),
        values: new Map<number, number>(),
      }
      let libraryCharacterId = slot.libraryCharacterId
      let libCopy: { id: number; defaultHair: string | null } | null = null
      let libDefaultHairId: number | null = null

      // 1) character
      if (slot.libraryCharacterId != null) {
        const lib = tx
          .select()
          .from(libraryCharacters)
          .where(eq(libraryCharacters.id, slot.libraryCharacterId))
          .get()
        if (lib && lib.projectId == null) {
          const copy = tx
            .insert(libraryCharacters)
            .values({
              name: lib.name,
              description: lib.description,
              projectId: slot.projectId,
              sourceId: lib.id,
              thumbnailImageId: null,
              sortOrder: lib.sortOrder,
              loras: lib.loras,
              defaultHair: lib.defaultHair,
            })
            .returning()
            .get()
          libCopy = copy
          libDefaultHairId = parseHairEntry(lib.defaultHair)?.id ?? null
          const r = copyOwnerContents(
            tx,
            { characterId: lib.id },
            { characterId: copy.id },
          )
          r.maps.axes.forEach((v, k) => maps.axes.set(k, v))
          r.maps.values.forEach((v, k) => maps.values.set(k, v))
          libraryCharacterId = copy.id
        }
      }

      // 2) items used by the slot
      const overrides = tx
        .select()
        .from(characterSceneOverrides)
        .where(eq(characterSceneOverrides.characterId, slot.id))
        .all()
      const usedIds = new Set<number>(outfitEntryIdsOf(slot.outfitItemIds))
      if (libDefaultHairId != null) usedIds.add(libDefaultHairId)
      for (const o of overrides) {
        if (o.outfitItemIds) {
          outfitEntryIdsOf(o.outfitItemIds).forEach((i) => usedIds.add(i))
        }
        const h = parseSceneHair(o.hair)
        if (h && h !== 'none') usedIds.add(h.id)
      }
      const itemMap = new Map<number, number>()
      const used = [...usedIds]
      const itemRows = used.length
        ? tx
            .select()
            .from(outfitItems)
            .where(inArray(outfitItems.id, used))
            .all()
        : []
      for (const item of itemRows) {
        if (item.projectId != null) continue
        const copy = tx
          .insert(outfitItems)
          .values({
            name: item.name,
            description: item.description,
            projectId: slot.projectId,
            sourceId: item.id,
            thumbnailImageId: null,
            kind: item.kind,
            conditions: '{}',
            areaIds: item.areaIds ?? '[]',
            variables: item.variables ?? '[]',
            sortOrder: item.sortOrder,
          })
          .returning()
          .get()
        const r = copyOwnerContents(
          tx,
          { itemId: item.id },
          { itemId: copy.id },
          JSON.parse(item.conditions || '{}') as Condition,
          parseCoverRules(item.coverRules),
        )
        tx.update(outfitItems)
          .set({
            conditions: JSON.stringify(r.itemConditions),
            coverRules: JSON.stringify(r.coverRules),
          })
          .where(eq(outfitItems.id, copy.id))
          .run()
        r.maps.axes.forEach((v, k) => maps.axes.set(k, v))
        r.maps.values.forEach((v, k) => maps.values.set(k, v))
        itemMap.set(item.id, copy.id)
      }
      // 3) relink EVERY slot of the project (and its scene overrides) that
      // uses the same global character / copied items, with one shared id map
      const charMap = new Map<number, number>()
      if (
        slot.libraryCharacterId != null &&
        libraryCharacterId != null &&
        libraryCharacterId !== slot.libraryCharacterId
      ) {
        charMap.set(slot.libraryCharacterId, libraryCharacterId)
      }
      const mapIds = (raw: string | null) => remapOutfitEntries(raw, itemMap)
      const mapHair = (raw: string | null) => remapHairEntry(raw, itemMap)
      if (libCopy && libCopy.defaultHair) {
        const next = mapHair(libCopy.defaultHair)
        if (next !== libCopy.defaultHair)
          tx.update(libraryCharacters)
            .set({ defaultHair: next })
            .where(eq(libraryCharacters.id, libCopy.id))
            .run()
      }
      const mapAxes = (raw: string | null) =>
        JSON.stringify(remapAxisValues(parseAxisValues(raw), maps))
      const projectSlots = tx
        .select()
        .from(characters)
        .where(eq(characters.projectId, slot.projectId))
        .all()
      for (const c of projectSlots) {
        const nextLib =
          c.libraryCharacterId != null
            ? (charMap.get(c.libraryCharacterId) ?? c.libraryCharacterId)
            : null
        const nextOutfit = mapIds(c.outfitItemIds)
        const nextAxes = mapAxes(c.axisValues)
        if (
          nextLib !== c.libraryCharacterId ||
          nextOutfit !== (c.outfitItemIds ?? '[]') ||
          nextAxes !== (c.axisValues ?? '{}')
        ) {
          tx.update(characters)
            .set({
              libraryCharacterId: nextLib,
              outfitItemIds: nextOutfit,
              axisValues: nextAxes,
              updatedAt: now(),
            })
            .where(eq(characters.id, c.id))
            .run()
        }
        const slotOverrides =
          c.id === slot.id
            ? overrides
            : tx
                .select()
                .from(characterSceneOverrides)
                .where(eq(characterSceneOverrides.characterId, c.id))
                .all()
        for (const o of slotOverrides) {
          const oOutfit = o.outfitItemIds ? mapIds(o.outfitItemIds) : null
          const oAxes = mapAxes(o.axisValues)
          const oHair = mapHair(o.hair)
          if (
            oOutfit === o.outfitItemIds &&
            oAxes === (o.axisValues ?? '{}') &&
            oHair === o.hair
          )
            continue
          tx.update(characterSceneOverrides)
            .set({ axisValues: oAxes, outfitItemIds: oOutfit, hair: oHair })
            .where(eq(characterSceneOverrides.id, o.id))
            .run()
        }
      }

      log.info('detach', 'Character slot detached', {
        slotId: slot.id,
        libraryCharacterId,
        items: itemMap.size,
      })
      return {
        libraryCharacterId,
        itemIdMap: Object.fromEntries(itemMap),
      }
    })
}
