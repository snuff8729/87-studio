/**
 * Names next to the ids of a reported screen (spec: the model should not have
 * to look up "project 3" / "outfit item 12" before it can talk about them):
 * `screen.names` maps `project`, `scene`, `character`, `libraryCharacter`,
 * `outfitItem`, `preset`, `style` and, for the Quick Generate summary,
 * `libraryCharacter:<id>`, `outfitItem:<id>`, `axis:<id>` (local axes as
 * `Name (Owner)`) and `axisValue:<id>` to names. Read-only; unknown ids are
 * left out.
 */
import { eq } from 'drizzle-orm'
import { db } from '../../db'
import {
  characters,
  outfitPresets,
  projectScenes,
  projects,
  styles,
} from '../../db/schema'
import { loadLibraryData } from '../parts'
import type { ScreenContext } from '@/lib/agent/types'
import { axisLabel } from '@/lib/agent/parts-args'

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
    return Object.keys(names).length ? { ...screen, names } : screen
  } catch {
    return screen
  }
}
