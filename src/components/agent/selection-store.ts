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

// ─── Focused character (Chars tab) ─────────────────────────────────────────

/** The character selected in a Chars tab (workspace: number id; Quick: string id). */
export interface CharacterFocus {
  id: number | string
  name: string
  index: number
}

let focus: CharacterFocus | null = null
const focusListeners = new Set<() => void>()

export function setAgentCharacterFocus(next: CharacterFocus | null) {
  if (
    focus === next ||
    (focus &&
      next &&
      focus.id === next.id &&
      focus.name === next.name &&
      focus.index === next.index)
  )
    return
  focus = next
  for (const l of focusListeners) l()
}

export function getAgentCharacterFocus(): CharacterFocus | null {
  return focus
}

export function useAgentCharacterFocus(): CharacterFocus | null {
  return useSyncExternalStore(
    (fn) => {
      focusListeners.add(fn)
      return () => {
        focusListeners.delete(fn)
      }
    },
    getAgentCharacterFocus,
    () => null,
  )
}
