import { createServerFn } from '@tanstack/react-start'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import {
  characterSceneOverrides,
  characters,
  generatedImages,
  generationJobs,
  imageAxisValues,
  imageBundles,
  imageLibraryLinks,
  libraryAxes,
  libraryAxisValues,
  libraryCharacters,
  outfitItems,
  outfitPresets,
  promptBundles,
} from '../db/schema'
import { loadLibraryData } from '../services/parts'
import * as libraryWrites from '../services/writes/library'
import type {
  Condition,
  CoverRule,
  ItemVariable,
  OutfitEntry,
} from '@/lib/character-parts'
import type { LoraEntry } from '@/lib/loras'
import type { HairSource } from '@/lib/hair'
import type { ResolvedPrompts } from '../services/prompt'
import { parseOutfitEntries } from '@/lib/character-parts'
import { parseHairEntry, parseSceneHair } from '@/lib/hair'

// ─── Read ───────────────────────────────────────────────────────────────────

export const getLibrary = createServerFn({ method: 'GET' })
  .inputValidator((data: { projectId?: number | null } | undefined) => data)
  .handler(async ({ data }) =>
    loadLibraryData(data?.projectId ?? null, { includeImageStats: true }),
  )

/** Names for specific ids regardless of project scope (gallery filter chips). */
export const getLibraryNames = createServerFn({ method: 'GET' })
  .inputValidator(
    (data: {
      characterIds?: Array<number>
      itemIds?: Array<number>
      presetIds?: Array<number>
    }) => data,
  )
  .handler(async ({ data }) => {
    const characterIds = data.characterIds ?? []
    const itemIds = data.itemIds ?? []
    const presetIds = data.presetIds ?? []
    return {
      presets: presetIds.length
        ? db
            .select({ id: outfitPresets.id, name: outfitPresets.name })
            .from(outfitPresets)
            .where(inArray(outfitPresets.id, presetIds))
            .all()
        : [],
      characters: characterIds.length
        ? db
            .select({ id: libraryCharacters.id, name: libraryCharacters.name })
            .from(libraryCharacters)
            .where(inArray(libraryCharacters.id, characterIds))
            .all()
        : [],
      items: itemIds.length
        ? db
            .select({
              id: outfitItems.id,
              name: outfitItems.name,
              kind: outfitItems.kind,
            })
            .from(outfitItems)
            .where(inArray(outfitItems.id, itemIds))
            .all()
        : [],
    }
  })

export const getLibraryUsage = createServerFn({ method: 'GET' })
  .inputValidator((data: { kind: 'character' | 'item'; id: number }) => data)
  .handler(async ({ data }) => {
    const slots = new Set<number>()
    const projectIds = new Set<number>()
    let characterCount = 0
    let sceneCount = 0
    if (data.kind === 'character') {
      for (const c of db
        .select({ id: characters.id, projectId: characters.projectId })
        .from(characters)
        .where(eq(characters.libraryCharacterId, data.id))
        .all()) {
        slots.add(c.id)
        projectIds.add(c.projectId)
      }
    } else {
      const rows = db.select().from(characters).all()
      const slotProject = new Map(rows.map((c) => [c.id, c.projectId]))
      for (const c of rows) {
        if (parseOutfitEntries(c.outfitItemIds).some((e) => e.id === data.id)) {
          slots.add(c.id)
          projectIds.add(c.projectId)
        }
      }
      for (const o of db.select().from(characterSceneOverrides).all()) {
        if (
          o.outfitItemIds &&
          parseOutfitEntries(o.outfitItemIds).some((e) => e.id === data.id)
        ) {
          const pid = slotProject.get(o.characterId)
          if (pid !== undefined) {
            slots.add(o.characterId)
            projectIds.add(pid)
          }
        }
      }
      // Hair: library characters whose default hair is this item (and the
      // slots linked to them) + scenes that picked this hair.
      const defaultOf = new Set<number>()
      for (const lc of db
        .select({
          id: libraryCharacters.id,
          defaultHair: libraryCharacters.defaultHair,
        })
        .from(libraryCharacters)
        .all()) {
        if (parseHairEntry(lc.defaultHair)?.id === data.id) defaultOf.add(lc.id)
      }
      if (defaultOf.size) {
        for (const c of rows) {
          if (
            c.libraryCharacterId != null &&
            defaultOf.has(c.libraryCharacterId)
          ) {
            slots.add(c.id)
            projectIds.add(c.projectId)
          }
        }
      }
      characterCount = defaultOf.size
      for (const o of db.select().from(characterSceneOverrides).all()) {
        const h = parseSceneHair(o.hair)
        if (!h || h === 'none' || h.id !== data.id) continue
        sceneCount++
        const pid = slotProject.get(o.characterId)
        if (pid !== undefined) {
          slots.add(o.characterId)
          projectIds.add(pid)
        }
      }
    }
    return {
      slots: slots.size,
      projects: projectIds.size,
      /** Library characters using this item as their default hair. */
      characters: characterCount,
      /** Scenes (character overrides) that picked this item as their hair. */
      scenes: sceneCount,
    }
  })

/** Latest images generated with a library character / outfit item. */
export const listLibraryImages = createServerFn({ method: 'GET' })
  .inputValidator(
    (data: {
      kind: 'character' | 'item' | 'preset'
      id: number
      limit?: number
    }) => data,
  )
  .handler(async ({ data }) => {
    return db
      .select({
        id: generatedImages.id,
        filePath: generatedImages.filePath,
        thumbnailPath: generatedImages.thumbnailPath,
        seed: generatedImages.seed,
        isFavorite: generatedImages.isFavorite,
        rating: generatedImages.rating,
        createdAt: generatedImages.createdAt,
      })
      .from(imageLibraryLinks)
      .innerJoin(
        generatedImages,
        eq(imageLibraryLinks.imageId, generatedImages.id),
      )
      .where(
        and(
          eq(imageLibraryLinks.kind, data.kind),
          eq(imageLibraryLinks.refId, data.id),
        ),
      )
      .orderBy(desc(generatedImages.createdAt), desc(generatedImages.id))
      .limit(data.limit ?? 24)
      .all()
  })

export type ImageLibraryInfo = {
  characters: Array<{ id: number; name: string; projectId: number | null }>
  items: Array<{
    id: number
    name: string
    projectId: number | null
    kind: string
  }>
  presets: Array<{ id: number; name: string }>
  axes: Array<{ axisName: string; valueName: string }>
  bundles: Array<{ id: number; name: string }>
  /** Wildcard picks stored with the image (metadata.wildcards) */
  wildcards: Array<{
    bundle: string
    mode: string
    option: string
    /** Inline `||a|b||` choice (no bundle) with all its options */
    inline?: boolean
    options?: Array<string>
  }>
  /**
   * Resolved hair per parts character (job's resolved prompts; deleted hair
   * items skipped). Absent hair / scene "no hair" → no row.
   */
  hair: Array<{
    id: number
    name: string
    projectId: number | null
    source: HairSource
    characterName: string
  }>
}

/** Library data an image was generated from (deleted library rows are skipped). */
export const getImageLibraryInfo = createServerFn({ method: 'GET' })
  .inputValidator((data: { imageId: number }) => data)
  .handler(async ({ data }): Promise<ImageLibraryInfo> => {
    const links = db
      .select()
      .from(imageLibraryLinks)
      .where(eq(imageLibraryLinks.imageId, data.imageId))
      .all()
    const idsOf = (kind: string) =>
      links.filter((l) => l.kind === kind).map((l) => l.refId)
    const charIds = idsOf('character')
    const itemIds = idsOf('item')
    const presetIds = idsOf('preset')
    const characters = charIds.length
      ? db
          .select({
            id: libraryCharacters.id,
            name: libraryCharacters.name,
            projectId: libraryCharacters.projectId,
          })
          .from(libraryCharacters)
          .where(inArray(libraryCharacters.id, charIds))
          .all()
      : []
    const items = itemIds.length
      ? db
          .select({
            id: outfitItems.id,
            name: outfitItems.name,
            projectId: outfitItems.projectId,
            kind: outfitItems.kind,
          })
          .from(outfitItems)
          .where(inArray(outfitItems.id, itemIds))
          .all()
      : []
    const presets = presetIds.length
      ? db
          .select({ id: outfitPresets.id, name: outfitPresets.name })
          .from(outfitPresets)
          .where(inArray(outfitPresets.id, presetIds))
          .all()
      : []
    const axes = db
      .select({
        axisName: libraryAxes.name,
        valueName: libraryAxisValues.name,
      })
      .from(imageAxisValues)
      .innerJoin(libraryAxes, eq(imageAxisValues.axisId, libraryAxes.id))
      .innerJoin(
        libraryAxisValues,
        eq(imageAxisValues.valueId, libraryAxisValues.id),
      )
      .where(eq(imageAxisValues.imageId, data.imageId))
      .orderBy(libraryAxes.sortOrder, libraryAxes.id)
      .all()
    const bundles = db
      .select({ id: promptBundles.id, name: promptBundles.name })
      .from(imageBundles)
      .innerJoin(promptBundles, eq(imageBundles.bundleId, promptBundles.id))
      .where(eq(imageBundles.imageId, data.imageId))
      .all()
    const row = db
      .select({
        metadata: generatedImages.metadata,
        resolvedPrompts: generationJobs.resolvedPrompts,
      })
      .from(generatedImages)
      .leftJoin(generationJobs, eq(generatedImages.jobId, generationJobs.id))
      .where(eq(generatedImages.id, data.imageId))
      .get()
    let wildcards: ImageLibraryInfo['wildcards'] = []
    try {
      const raw = (JSON.parse(row?.metadata ?? '{}') as { wildcards?: unknown })
        .wildcards
      if (Array.isArray(raw)) {
        wildcards = raw
          .filter((w) => w && typeof w.bundle === 'string')
          .map((w) => ({
            bundle: w.bundle as string,
            mode: String(w.mode ?? 'random'),
            option: String(w.option ?? ''),
            ...(w.inline === true && {
              inline: true,
              options: Array.isArray(w.options)
                ? (w.options as Array<unknown>).map(String)
                : [],
            }),
          }))
      }
    } catch {
      // unreadable metadata: no wildcard picks
    }
    return {
      characters,
      items,
      presets,
      axes,
      bundles,
      wildcards,
      hair: imageHair(row?.resolvedPrompts),
    }
  })

function imageHair(raw: string | null | undefined): ImageLibraryInfo['hair'] {
  let prompts: Partial<ResolvedPrompts> = {}
  try {
    prompts = JSON.parse(raw ?? '{}') as Partial<ResolvedPrompts>
  } catch {
    return []
  }
  const picks = (prompts.characterPrompts ?? []).flatMap((c) =>
    c.hairEntry && c.hairSource
      ? [{ id: c.hairEntry.id, source: c.hairSource, characterName: c.name }]
      : [],
  )
  if (picks.length === 0) return []
  const rows = new Map(
    db
      .select({
        id: outfitItems.id,
        name: outfitItems.name,
        projectId: outfitItems.projectId,
      })
      .from(outfitItems)
      .where(
        inArray(
          outfitItems.id,
          picks.map((p) => p.id),
        ),
      )
      .all()
      .map((r) => [r.id, r]),
  )
  return picks.flatMap((p) => {
    const r = rows.get(p.id)
    return r ? [{ ...p, name: r.name, projectId: r.projectId }] : []
  })
}

// ─── Characters ─────────────────────────────────────────────────────────────

export const createLibraryCharacter = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { name: string; description?: string; projectId?: number }) => data,
  )
  .handler(async ({ data }) => libraryWrites.createLibraryCharacter(data))

export const updateLibraryCharacter = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      id: number
      name?: string
      description?: string | null
      thumbnailImageId?: number | null
      /** Character LoRAs (follow every linked slot / Quick character) */
      loras?: Array<LoraEntry>
      /** Default hair (hair item entry); null = none */
      defaultHair?: OutfitEntry | null
    }) => data,
  )
  .handler(async ({ data }) => libraryWrites.updateLibraryCharacter(data))

export const deleteLibraryCharacter = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => libraryWrites.deleteLibraryCharacter(id))

export const duplicateLibraryCharacter = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => libraryWrites.duplicateLibraryCharacter(id))

// ─── Outfit items ───────────────────────────────────────────────────────────

export const createOutfitItem = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      name: string
      description?: string
      projectId?: number
      conditions?: Condition
      areaIds?: Array<number>
      coverRules?: Array<CoverRule>
      variables?: Array<ItemVariable>
      /** Fixed at creation */
      kind?: 'outfit' | 'hair'
    }) => data,
  )
  .handler(async ({ data }) => libraryWrites.createOutfitItem(data))

export const updateOutfitItem = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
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
    }) => data,
  )
  .handler(async ({ data }) => libraryWrites.updateOutfitItem(data))

export const deleteOutfitItem = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => libraryWrites.deleteOutfitItem(id))

export const duplicateOutfitItem = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => libraryWrites.duplicateOutfitItem(id))

// ─── Fragments ──────────────────────────────────────────────────────────────

export const createFragment = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      characterId?: number
      itemId?: number
      text?: string
      conditions?: Condition
      areaIds?: Array<number>
    }) => data,
  )
  .handler(async ({ data }) => libraryWrites.createFragment(data))

export const updateFragment = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      id: number
      text?: string
      conditions?: Condition
      areaIds?: Array<number>
    }) => data,
  )
  .handler(async ({ data }) => libraryWrites.updateFragment(data))

export const deleteFragment = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => libraryWrites.deleteFragment(id))

export const reorderFragments = createServerFn({ method: 'POST' })
  .inputValidator((data: { ids: Array<number> }) => data)
  .handler(async ({ data }) => libraryWrites.reorderFragments(data))

// ─── Axes ───────────────────────────────────────────────────────────────────

export const createAxis = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      name: string
      ownerCharacterId?: number
      ownerItemId?: number
      values: Array<string>
    }) => data,
  )
  .handler(async ({ data }) => libraryWrites.createAxis(data))

export const renameAxis = createServerFn({ method: 'POST' })
  .inputValidator((data: { id: number; name: string }) => data)
  .handler(async ({ data }) => libraryWrites.renameAxis(data))

export const deleteAxis = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => libraryWrites.deleteAxis(id))

export const reorderAxes = createServerFn({ method: 'POST' })
  .inputValidator((data: { ids: Array<number> }) => data)
  .handler(async ({ data }) => libraryWrites.reorderAxes(data))

export const createAxisValue = createServerFn({ method: 'POST' })
  .inputValidator((data: { axisId: number; name: string }) => data)
  .handler(async ({ data }) => libraryWrites.createAxisValue(data))

export const renameAxisValue = createServerFn({ method: 'POST' })
  .inputValidator((data: { id: number; name: string }) => data)
  .handler(async ({ data }) => libraryWrites.renameAxisValue(data))

export const deleteAxisValue = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => libraryWrites.deleteAxisValue(id))

export const reorderAxisValues = createServerFn({ method: 'POST' })
  .inputValidator((data: { ids: Array<number> }) => data)
  .handler(async ({ data }) => libraryWrites.reorderAxisValues(data))

// ─── Body areas ─────────────────────────────────────────────────────────────

export const createArea = createServerFn({ method: 'POST' })
  .inputValidator((data: { name: string; parentId?: number | null }) => data)
  .handler(async ({ data }) => libraryWrites.createArea(data))

/** One level only: a parent must be top-level; an area with children cannot get one. */
export const setAreaParent = createServerFn({ method: 'POST' })
  .inputValidator((data: { id: number; parentId: number | null }) => data)
  .handler(async ({ data }) => libraryWrites.setAreaParent(data))

export const renameArea = createServerFn({ method: 'POST' })
  .inputValidator((data: { id: number; name: string }) => data)
  .handler(async ({ data }) => libraryWrites.renameArea(data))

export const deleteArea = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => libraryWrites.deleteArea(id))

export const reorderAreas = createServerFn({ method: 'POST' })
  .inputValidator((data: { ids: Array<number> }) => data)
  .handler(async ({ data }) => libraryWrites.reorderAreas(data))

// ─── Presets ────────────────────────────────────────────────────────────────

export const createPreset = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      name: string
      description?: string
      /** Entries (item id + variable values) */
      itemIds?: Array<OutfitEntry>
    }) => data,
  )
  .handler(async ({ data }) => libraryWrites.createPreset(data))

export const updatePreset = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      id: number
      name?: string
      description?: string | null
      itemIds?: Array<OutfitEntry>
      thumbnailImageId?: number | null
    }) => data,
  )
  .handler(async ({ data }) => libraryWrites.updatePreset(data))

export const deletePreset = createServerFn({ method: 'POST' })
  .inputValidator((id: number) => id)
  .handler(async ({ data: id }) => libraryWrites.deletePreset(id))

// ─── Detach ─────────────────────────────────────────────────────────────────

/**
 * Make project-only copies of the slot's linked (global) character and every
 * global outfit item used by the slot (default outfit + its scene overrides),
 * and relink the slot / overrides. One transaction.
 */
export const detachCharacterSlot = createServerFn({ method: 'POST' })
  .inputValidator((data: { characterSlotId: number }) => data)
  .handler(async ({ data }) => libraryWrites.detachCharacterSlot(data))
