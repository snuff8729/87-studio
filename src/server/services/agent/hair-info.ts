/**
 * The hair a character ends up with, for the agent's reads and screen
 * reports: `{name, source}` (source = scene | scene-outfit | slot-outfit |
 * character; `none` = the scene says "no hair", name null). Same priority as
 * generation (`resolveSlotHair`); a slot without parts (no library link,
 * empty outfit) or an Off / Replace character in the scene has no hair.
 */
import { inArray } from 'drizzle-orm'
import { db } from '../../db'
import { outfitItems } from '../../db/schema'
import type { LibraryData } from '../parts'
import type { OutfitEntry } from '@/lib/character-parts'
import type { HairSource, SceneHair } from '@/lib/hair'
import { resolveSlotHair } from '@/lib/hair'

export interface HairInfo {
  name: string | null
  source: HairSource
  vars?: Record<string, string>
}

function info(
  entry: OutfitEntry | null,
  source: HairSource | null,
  nameOf: (id: number) => string | undefined,
): HairInfo | null {
  if (!source) return null
  if (!entry) return { name: null, source }
  return {
    name: nameOf(entry.id) ?? `(missing item #${entry.id})`,
    source,
    ...(entry.vars && Object.keys(entry.vars).length > 0 && { vars: entry.vars }),
  }
}

/** Resolved hair of a slot (+ scene override values); null = no hair. */
export function slotHair(
  lib: LibraryData,
  slot: {
    libraryCharacterId: number | null
    slotOutfit: Array<OutfitEntry>
    sceneOutfit?: Array<OutfitEntry> | null
    sceneHair?: SceneHair
    /** Effective presence in the scene; off / replace → no hair */
    presence?: 'on' | 'off' | 'replace'
  },
): HairInfo | null {
  const libChar =
    slot.libraryCharacterId != null
      ? lib.characters.find((c) => c.id === slot.libraryCharacterId)
      : undefined
  const items = new Map(lib.items.map((i) => [i.id, i]))
  const r = resolveSlotHair({
    presence: slot.presence,
    linked: !!libChar,
    sceneHair: slot.sceneHair ?? null,
    sceneOutfit: slot.sceneOutfit ?? null,
    slotOutfit: slot.slotOutfit,
    characterDefault: libChar?.defaultHair ?? null,
    isHair: (id) => items.get(id)?.kind === 'hair',
  })
  return r ? info(r.entry, r.source, (id) => items.get(id)?.name) : null
}

/** Hair of composed character prompts (`hairEntry` / `hairSource`), by index. */
export function promptsHair(
  chars: ReadonlyArray<{ hairEntry?: OutfitEntry; hairSource?: HairSource }>,
): Array<HairInfo | null> {
  const ids = chars.flatMap((c) => (c.hairEntry ? [c.hairEntry.id] : []))
  const names = new Map(
    ids.length
      ? db
          .select({ id: outfitItems.id, name: outfitItems.name })
          .from(outfitItems)
          .where(inArray(outfitItems.id, ids))
          .all()
          .map((r) => [r.id, r.name])
      : [],
  )
  return chars.map((c) =>
    info(c.hairEntry ?? null, c.hairSource ?? null, (id) => names.get(id)),
  )
}
