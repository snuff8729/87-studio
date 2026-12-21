/**
 * Pure helpers for visual wardrobe UI:
 * - Matching a slot / scene outfit against saved presets (so the UI can show
 *   the active preset name without changing the stored entry-array format).
 * - Grouping outfit items by top-level body area for wardrobe browsing / pickers.
 */
import { presetMatchesOutfit, splitHair } from './hair'
import type { ItemVariable, OutfitEntry } from './character-parts'

export interface PresetLike {
  id: number
  name: string
  entries: Array<OutfitEntry>
  thumbnailPath?: string | null
}

/**
 * Find the first preset whose outfit (and hair, if the preset specifies one)
 * matches the given outfit entries and resolved hair.
 */
export function findMatchingPreset<T extends PresetLike>(
  presets: ReadonlyArray<T>,
  outfitEntries: Array<OutfitEntry>,
  resolvedHair: OutfitEntry | null,
  isHair: (id: number) => boolean,
  itemVars: (id: number) => Array<ItemVariable> | undefined,
): T | null {
  const { outfit } = splitHair(outfitEntries, isHair)
  if (outfit.length === 0) return null
  for (const preset of presets) {
    if (
      presetMatchesOutfit(preset.entries, outfit, resolvedHair, isHair, itemVars)
    ) {
      return preset
    }
  }
  return null
}

export interface AreaLike {
  id: number
  name: string
  parentId?: number | null
}

/**
 * Resolve an area id to its top-level ancestor area id (1-level hierarchy).
 */
export function topLevelAreaId(
  areaId: number,
  areasById: Map<number, AreaLike>,
): number {
  const area = areasById.get(areaId)
  if (!area) return areaId
  return area.parentId != null && areasById.has(area.parentId)
    ? area.parentId
    : area.id
}

export interface AreaItemGroup<T> {
  /** Top-level area id, or null for items with no body areas assigned */
  areaId: number | null
  areaName: string | null
  items: Array<T>
}

/**
 * Group outfit items by their first top-level body area (preserving area order,
 * with uncategorized items placed last). An item appears once under its primary
 * top-level area so pickers stay scannable without duplicates.
 */
export function groupItemsByArea<T extends { areaIds?: Array<number> }>(
  items: ReadonlyArray<T>,
  areas: ReadonlyArray<AreaLike>,
): Array<AreaItemGroup<T>> {
  const areasById = new Map(areas.map((a) => [a.id, a]))
  const topAreas = areas.filter((a) => a.parentId == null)
  const buckets = new Map<number, Array<T>>()
  const uncategorized: Array<T> = []

  for (const item of items) {
    const firstArea = item.areaIds?.[0]
    if (firstArea == null || !areasById.has(firstArea)) {
      uncategorized.push(item)
      continue
    }
    const topId = topLevelAreaId(firstArea, areasById)
    const list = buckets.get(topId) ?? []
    list.push(item)
    buckets.set(topId, list)
  }

  const groups: Array<AreaItemGroup<T>> = []
  for (const area of topAreas) {
    const list = buckets.get(area.id)
    if (list && list.length > 0) {
      groups.push({ areaId: area.id, areaName: area.name, items: list })
    }
  }
  // Any bucket whose parent wasn't in topAreas (defensive)
  for (const [id, list] of buckets) {
    if (!topAreas.some((a) => a.id === id) && list.length > 0) {
      groups.push({
        areaId: id,
        areaName: areasById.get(id)?.name ?? null,
        items: list,
      })
    }
  }
  if (uncategorized.length > 0) {
    groups.push({ areaId: null, areaName: null, items: uncategorized })
  }
  return groups
}

/**
 * Check if an item belongs to a given top-level area filter (matches either
 * the top-level area directly or any child area under it).
 */
export function itemMatchesTopArea(
  itemAreaIds: ReadonlyArray<number> | undefined,
  topAreaId: number,
  areas: ReadonlyArray<AreaLike>,
): boolean {
  if (!itemAreaIds || itemAreaIds.length === 0) return false
  const areasById = new Map(areas.map((a) => [a.id, a]))
  return itemAreaIds.some((id) => topLevelAreaId(id, areasById) === topAreaId)
}
