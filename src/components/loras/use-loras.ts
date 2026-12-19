import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { LoraEntry } from '@/lib/loras'
import type { LoraListItem } from '@/server/functions/loras'
import { listLoras } from '@/server/functions/loras'

export const LORAS_KEY = ['loras']

/** LoRA library (names from ComfyUI / the loras folder + info rows). */
export function useLoraLibrary() {
  const q = useQuery({
    queryKey: LORAS_KEY,
    queryFn: () => listLoras(),
    staleTime: 30_000,
  })
  const byName = useMemo(() => {
    const map = new Map<string, LoraListItem>()
    for (const item of q.data?.items ?? []) map.set(item.name, item)
    return map
  }, [q.data])
  return {
    ...q,
    byName,
    /** The available name list is known (else: never warn "file missing") */
    known: !!q.data && q.data.available !== 'none',
  }
}

/** "File missing": only when the name list is known and the LoRA isn't in it. */
export function isLoraMissing(
  lib: ReturnType<typeof useLoraLibrary>,
  name: string,
): boolean {
  if (!lib.known) return false
  const item = lib.byName.get(name)
  return !item || item.missing
}

/** A new row for `item`: default strength + keywords on by default. */
export function newLoraEntry(item: LoraListItem): LoraEntry {
  return {
    name: item.name,
    strength: item.defaultStrength,
    triggers: item.triggers.filter((t) => t.defaultOn).map((t) => t.text),
  }
}

/**
 * Turned-on keywords in the LoRA info's keyword order; keywords no longer in
 * the list go last (kept until turned off).
 */
export function orderTriggers(
  on: Array<string>,
  infoOrder: Array<string>,
): Array<string> {
  const set = new Set(on)
  return [
    ...infoOrder.filter((t) => set.has(t)),
    ...on.filter((t) => !infoOrder.includes(t)),
  ]
}

/** `0.8` → `0.80` */
export function formatStrength(v: number): string {
  return v.toFixed(2)
}
