/**
 * Character parts library writes shared by the server fns (functions/library.ts) and the agent tools.
 */
import { and, eq, sql } from 'drizzle-orm'
import { db } from '../../db'
import {
  fragments,
  imageLibraryLinks,
  libraryAxisValues,
  libraryCharacters,
  outfitItems,
} from '../../db/schema'
import { cleanConditions, fragmentOut, renameItemVariable } from '../parts'
import { createLogger } from '../logger'
import type { Condition, CoverRule, ItemVariable } from '@/lib/character-parts'
import type { LoraEntry } from '@/lib/loras'
import { parseCoverRules, parseVariables } from '@/lib/character-parts'
import { sanitizeLoras } from '@/lib/loras'

const log = createLogger('fn.library')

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
}) {
  const { id, loras, ...updates } = data
  db.update(libraryCharacters)
    .set({
      ...updates,
      ...(loras !== undefined
        ? { loras: JSON.stringify(sanitizeLoras(loras)) }
        : {}),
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
}) {
  return db
    .insert(outfitItems)
    .values({
      name: data.name,
      description: data.description ?? null,
      projectId: data.projectId ?? null,
      conditions: JSON.stringify(data.conditions ?? {}),
      areaIds: JSON.stringify(data.areaIds ?? []),
      coverRules: JSON.stringify(data.coverRules ?? []),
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
  const { id, conditions, areaIds, coverRules, variables, renames, ...rest } =
    data
  db.transaction((tx) => {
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
    tx.delete(outfitItems).where(eq(outfitItems.id, id)).run()
  })
  return { success: true }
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
