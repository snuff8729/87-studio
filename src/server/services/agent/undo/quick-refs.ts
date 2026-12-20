/**
 * Quick Generate's references to the parts library live in the browser
 * (localStorage), not in the DB: linked library characters, outfit entries,
 * local axis values per character and the global axis values. Read / relink
 * them through the client channel (latest connected app tab).
 */
import { createLogger } from '../../logger'
import { requestClientAction } from '../client-channel'
import type { QuickCharacter } from '@/lib/agent/client-actions'
import type { JsonValue } from '@/lib/agent/types'

const log = createLogger('agent.quick-refs')

export interface QuickLibraryRefs {
  characters: Array<QuickCharacter>
  globalAxisValues: Record<string, number>
}

/** Quick characters + global axis values of the latest app tab; null = no tab / no answer. */
export async function readQuickLibraryRefs(): Promise<QuickLibraryRefs | null> {
  try {
    const { after } = await requestClientAction({
      type: 'quick.read',
      fields: { characters: true, globalAxisValues: true },
    })
    const a = (after ?? {}) as {
      characters?: Array<QuickCharacter>
      globalAxisValues?: Record<string, number> | null
    }
    return {
      characters: Array.isArray(a.characters) ? a.characters : [],
      globalAxisValues: a.globalAxisValues ?? {},
    }
  } catch {
    return null
  }
}

/** Does Quick Generate have this axis (or this value of it) chosen? */
export function quickUsesAxis(
  q: QuickLibraryRefs,
  axisId: number,
  valueId?: number,
): boolean {
  const key = String(axisId)
  const hit = (m: Record<string, number> | undefined) => {
    const v = m?.[key]
    return v !== undefined && (valueId === undefined || v === valueId)
  }
  return hit(q.globalAxisValues) || q.characters.some((c) => hit(c.axisValues))
}

/**
 * A deleted library character / outfit item came back with new ids: point
 * the Quick characters that still name the old ones at the new rows (link,
 * outfit entries, local axis values). Best effort: without an app tab the
 * Quick characters stay unlinked ("연결 끊김") — returns false then.
 */
export async function relinkQuick(
  kind: 'character' | 'item',
  oldId: number,
  newId: number,
  axes: Map<number, number>,
  values: Map<number, number>,
): Promise<boolean> {
  const q = await readQuickLibraryRefs()
  if (!q) return false
  let changed = false
  const characters = q.characters.map((c) => {
    const next: QuickCharacter = { ...c }
    if (kind === 'character' && c.libraryCharacterId === oldId) {
      next.libraryCharacterId = newId
      changed = true
    }
    if (kind === 'item' && c.outfit?.some((e) => e.id === oldId)) {
      next.outfit = c.outfit.map((e) =>
        e.id === oldId ? { ...e, id: newId } : e,
      )
      changed = true
    }
    if (c.axisValues && axes.size > 0) {
      const av: Record<string, number> = {}
      for (const [k, v] of Object.entries(c.axisValues)) {
        const a = axes.get(Number(k))
        if (a !== undefined) changed = true
        av[a === undefined ? k : String(a)] =
          a === undefined ? v : (values.get(v) ?? v)
      }
      next.axisValues = av
    }
    return next
  })
  if (!changed) return true
  try {
    await requestClientAction({
      type: 'quick.restore',
      state: { characters: characters as unknown as Array<JsonValue> },
    })
    return true
  } catch (e) {
    log.warn('relink', 'Quick relink failed', {
      error: e instanceof Error ? e.message : String(e),
    })
    return false
  }
}
