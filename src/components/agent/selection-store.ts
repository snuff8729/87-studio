/**
 * Tiny global store for "what the user has selected right now" (gallery
 * selection mode), included in the agent's current-screen context.
 */
import { useSyncExternalStore } from 'react'

let selection: Array<number> = []
const listeners = new Set<() => void>()

export function setAgentSelection(ids: ReadonlyArray<number>) {
  const next = [...ids]
  if (
    next.length === selection.length &&
    next.every((id, i) => id === selection[i])
  )
    return
  selection = next
  for (const l of listeners) l()
}

export function getAgentSelection(): Array<number> {
  return selection
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function useAgentSelection(): Array<number> {
  return useSyncExternalStore(subscribe, getAgentSelection, () => selection)
}
