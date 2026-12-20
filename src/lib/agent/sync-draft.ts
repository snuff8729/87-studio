/**
 * Open editors follow outside (agent) changes without losing the user's text
 * (spec §6.6, plan Task 9 "Editor protection").
 *
 * `server` = the value the server has now, `lastServer` = the server value the
 * draft was last synced with, `draft` = what the editor shows.
 *
 * - server unchanged → nothing to do
 * - draft already equals the new server value → just remember it
 * - not dirty → adopt the server value
 * - dirty, not focused → adopt the server value (the caller drops the
 *   field's pending save so the old text is not written back)
 * - dirty and focused → keep the draft, report a conflict (the caller shows
 *   `ExternalChangeBar` and holds the field's save until [Load])
 *
 * `dirty` defaults to `draft ≠ lastServer`; editors pass "or typed during
 * this focus" so an autosaved but still-being-typed field is protected too.
 */
import { deepEqual } from './undo'
import type { JsonValue } from './types'

export interface SyncDraftInput<T> {
  server: T
  lastServer: T
  draft: T
  focused: boolean
  dirty?: boolean
}

export interface SyncDraftResult<T> {
  draft: T
  lastServer: T
  conflict: boolean
}

export function sameValue(a: unknown, b: unknown): boolean {
  return deepEqual(a as JsonValue, b as JsonValue)
}

export function syncDraft<T>({
  server,
  lastServer,
  draft,
  focused,
  dirty,
}: SyncDraftInput<T>): SyncDraftResult<T> {
  if (sameValue(server, lastServer)) {
    return { draft, lastServer, conflict: false }
  }
  if (sameValue(draft, server)) {
    return { draft, lastServer: server, conflict: false }
  }
  const isDirty = dirty ?? !sameValue(draft, lastServer)
  if (isDirty && focused) {
    return { draft, lastServer: server, conflict: true }
  }
  return { draft: server, lastServer: server, conflict: false }
}

export interface SyncFieldsResult<T extends object> {
  draft: T
  lastServer: T
  /** Fields that took the server value (their pending saves must be dropped). */
  adopted: Array<keyof T & string>
  /** Fields kept because they are being edited. */
  conflicts: Array<keyof T & string>
}

/**
 * `syncDraft` per field, so an outside change to one field (a parameter key)
 * does not touch the draft of another (the prompt) and vice versa.
 */
export function syncFields<T extends object>(input: {
  server: T
  lastServer: T
  draft: T
  focused: (field: string) => boolean
  dirty?: (field: string) => boolean
}): SyncFieldsResult<T> {
  const server = input.server as Record<string, unknown>
  const lastServerIn = input.lastServer as Record<string, unknown>
  const draftIn = input.draft as Record<string, unknown>
  const keys = new Set([
    ...Object.keys(server),
    ...Object.keys(lastServerIn),
    ...Object.keys(draftIn),
  ])
  const draft: Record<string, unknown> = {}
  const lastServer: Record<string, unknown> = {}
  const adopted: Array<string> = []
  const conflicts: Array<string> = []
  for (const k of keys) {
    const before = draftIn[k]
    const r = syncDraft({
      server: server[k],
      lastServer: lastServerIn[k],
      draft: before,
      focused: input.focused(k),
      dirty: input.dirty?.(k),
    })
    if (r.draft !== undefined) draft[k] = r.draft
    if (r.lastServer !== undefined) lastServer[k] = r.lastServer
    if (r.conflict) conflicts.push(k)
    else if (!sameValue(r.draft, before)) adopted.push(k)
  }
  return {
    draft: draft as T,
    lastServer: lastServer as T,
    adopted: adopted as SyncFieldsResult<T>['adopted'],
    conflicts: conflicts as SyncFieldsResult<T>['conflicts'],
  }
}

/**
 * The parameters to save: the latest server parameters plus only the keys
 * the user changed locally (`draft` vs `base`, the server value the draft
 * started from). Keys the user removed are removed.
 */
export function mergeChangedKeys(
  latestServer: Record<string, unknown>,
  base: Record<string, unknown>,
  draft: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...latestServer }
  const keys = new Set([...Object.keys(base), ...Object.keys(draft)])
  for (const k of keys) {
    if (sameValue(base[k], draft[k])) continue
    if (draft[k] === undefined) delete out[k]
    else out[k] = draft[k]
  }
  return out
}
