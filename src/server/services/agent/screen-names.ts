/**
 * Names next to the ids of a reported screen (spec: the model should not have
 * to look up "project 3" / "outfit item 12" before it can talk about them):
 * `screen.names` maps `project`, `scene`, `character`, `libraryCharacter`,
 * `outfitItem`, `preset`, `style` and, for the Quick Generate summary,
 * `libraryCharacter:<id>`, `outfitItem:<id>`, `axis:<id>` (local axes as
 * `Name (Owner)`) and `axisValue:<id>` to names. Read-only; unknown ids are
 * left out. `screen.hair` = the hair the parts characters on screen end up
 * with (`{character, name, source}`).
 */
import { asc, eq } from 'drizzle-orm'
import { db } from '../../db'
import {
  characterSceneOverrides,
  characters,
  outfitPresets,
  projectScenes,
  projects,
  styles,
} from '../../db/schema'
import { loadLibraryData } from '../parts'
import { slotHair } from './hair-info'
import type { HairInfo } from './hair-info'
import type { ScreenContext } from '@/lib/agent/types'
import { axisLabel } from '@/lib/agent/parts-args'
import { parseOutfitEntries } from '@/lib/character-parts'
import { parseSceneHair } from '@/lib/hair'
import { effectivePresence } from '@/lib/scene-characters'

type Obj = Record<string, unknown>

export function enrichScreen(screen: ScreenContext): ScreenContext {
  try {
    const names: Record<string, string> = {}
    const one = <T extends { name: string } | undefined>(
      key: string,
      row: T,
    ) => {
      if (row) names[key] = row.name
    }
    if (screen.projectId)
      one(
        'project',
        db
          .select({ name: projects.name })
          .from(projects)
          .where(eq(projects.id, screen.projectId))
          .get(),
      )
    if (screen.sceneId)
      one(
        'scene',
        db
          .select({ name: projectScenes.name })
          .from(projectScenes)
          .where(eq(projectScenes.id, screen.sceneId))
          .get(),
      )
    if (screen.characterId)
      one(
        'character',
        db
          .select({ name: characters.name })
          .from(characters)
          .where(eq(characters.id, screen.characterId))
          .get(),
      )
    if (screen.presetId)
      one(
        'preset',
        db
          .select({ name: outfitPresets.name })
          .from(outfitPresets)
          .where(eq(outfitPresets.id, screen.presetId))
          .get(),
      )
    if (screen.styleId)
      one(
        'style',
        db
          .select({ name: styles.name })
          .from(styles)
          .where(eq(styles.id, screen.styleId))
          .get(),
      )
    const quickChars = (screen.quick?.characters ?? []) as Array<Obj>
    const needsLibrary =
      screen.libraryCharacterId ||
      screen.outfitItemId ||
      quickChars.some(
        (c) =>
          c.libraryCharacterId != null ||
          (Array.isArray(c.outfit) && c.outfit.length > 0) ||
          c.axisValues != null,
      ) ||
      screen.quick?.globalAxisValues != null
    if (needsLibrary) {
      const lib = loadLibraryData(screen.projectId ?? null)
      const charName = (id: unknown) =>
        lib.characters.find((c) => c.id === id)?.name
      const itemName = (id: unknown) => lib.items.find((i) => i.id === id)?.name
      if (screen.libraryCharacterId) {
        const n = charName(screen.libraryCharacterId)
        if (n) names.libraryCharacter = n
      }
      if (screen.outfitItemId) {
        const n = itemName(screen.outfitItemId)
        if (n) names.outfitItem = n
      }
      const axis = (axisId: string, valueId: unknown) => {
        const a = lib.axes.find((x) => String(x.id) === axisId)
        if (!a) return
        const owner =
          a.ownerCharacterId != null
            ? charName(a.ownerCharacterId)
            : a.ownerItemId != null
              ? itemName(a.ownerItemId)
              : undefined
        names[`axis:${a.id}`] = axisLabel({
          name: a.name,
          ...(owner !== undefined && { ownerName: owner }),
        })
        const v = a.values.find((x) => x.id === valueId)
        if (v) names[`axisValue:${v.id}`] = v.name
      }
      for (const c of quickChars) {
        const lc = charName(c.libraryCharacterId)
        if (lc) names[`libraryCharacter:${String(c.libraryCharacterId)}`] = lc
        for (const e of Array.isArray(c.outfit) ? (c.outfit as Array<Obj>) : []) {
          const n = itemName(e.id)
          if (n) names[`outfitItem:${String(e.id)}`] = n
        }
        if (c.axisValues && typeof c.axisValues === 'object')
          for (const [k, v] of Object.entries(c.axisValues as Obj)) axis(k, v)
      }
      const g = screen.quick?.globalAxisValues
      if (g && typeof g === 'object' && !Array.isArray(g))
        for (const [k, v] of Object.entries(g)) axis(k, v)
    }
    const hair = screenHair(screen, quickChars)
    if (Object.keys(names).length === 0 && hair.length === 0) return screen
    return {
      ...screen,
      ...(Object.keys(names).length > 0 && { names }),
      ...(hair.length > 0 && { hair }),
    }
  } catch {
    return screen
  }
}

/**
 * Resolved hair of the parts characters on screen: every character of the
 * open scene (scene settings applied), else the selected workspace character
 * (no scene), and the Quick Generate characters.
 */
function screenHair(
  screen: ScreenContext,
  quickChars: Array<Obj>,
): NonNullable<ScreenContext['hair']> {
  const out: NonNullable<ScreenContext['hair']> = []
  let lib: ReturnType<typeof loadLibraryData> | null = null
  const library = () => (lib ??= loadLibraryData(screen.projectId ?? null))
  const push = (character: string, h: HairInfo | null) => {
    if (h) out.push({ character, name: h.name, source: h.source })
  }
  const parts = (c: { libraryCharacterId: number | null; outfitItemIds: string | null }) =>
    c.libraryCharacterId != null || parseOutfitEntries(c.outfitItemIds).length > 0
  if (screen.projectId && (screen.sceneId || screen.characterId)) {
    const slots = db
      .select()
      .from(characters)
      .where(eq(characters.projectId, screen.projectId))
      .orderBy(asc(characters.slotIndex))
      .all()
      .filter(
        (c) => parts(c) && (screen.sceneId || c.id === screen.characterId),
      )
    const overrides = screen.sceneId
      ? db
          .select()
          .from(characterSceneOverrides)
          .where(eq(characterSceneOverrides.projectSceneId, screen.sceneId))
          .all()
      : []
    for (const c of slots) {
      const o = overrides.find((x) => x.characterId === c.id)
      push(
        c.name,
        slotHair(library(), {
          libraryCharacterId: c.libraryCharacterId,
          slotOutfit: parseOutfitEntries(c.outfitItemIds),
          sceneOutfit:
            o?.outfitItemIds != null ? parseOutfitEntries(o.outfitItemIds) : null,
          sceneHair: parseSceneHair(o?.hair ?? null),
          // In a scene: Off / Replace characters get no hair
          ...(screen.sceneId && {
            presence: effectivePresence(c.appearance, o?.presence ?? null),
          }),
        }),
      )
    }
  }
  for (const c of quickChars) {
    const outfit = Array.isArray(c.outfit) ? parseOutfitEntries(c.outfit) : []
    const linked =
      typeof c.libraryCharacterId === 'number' ? c.libraryCharacterId : null
    if (linked == null && outfit.length === 0) continue
    push(
      typeof c.name === 'string' ? c.name : '',
      slotHair(library(), { libraryCharacterId: linked, slotOutfit: outfit }),
    )
  }
  return out
}
