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
 * `outside` = an agent change to this data arrived since the field was last
 * synced (`agent-change-log.ts`). When it is false the new server value is
 * not the agent's — it is this editor's own save coming back late or a
 * refetch from before a save — so a dirty field silently keeps the draft
 * (no conflict, no adopt; its pending save still goes out). Clean fields
 * take the value either way. Omitted = treat as outside.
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
  outside?: boolean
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
  outside = true,
}: SyncDraftInput<T>): SyncDraftResult<T> {
  if (sameValue(server, lastServer)) {
    return { draft, lastServer, conflict: false }
  }
  if (sameValue(draft, server)) {
    return { draft, lastServer: server, conflict: false }
  }
  const isDirty = dirty ?? !sameValue(draft, lastServer)
  if (isDirty && !outside) {
    return { draft, lastServer: server, conflict: false }
  }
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
  /** See `syncDraft`'s `outside`; omitted = every change is outside. */
  outside?: (field: string) => boolean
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
      outside: input.outside?.(k),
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

/** Keys whose values differ between two objects (added, removed or changed). */
export function changedKeys(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): Array<string> {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].filter((k) => !sameValue(a[k], b[k]))
}

/**
 * The object to save: the latest server value with ONLY `keys` (changed
 * here) taken from `local` — a key missing from `local` is removed. Keys
 * the agent / another tab changed meanwhile are never written back.
 */
export function mergeKeys(
  latest: Record<string, unknown>,
  local: Record<string, unknown>,
  keys: Iterable<string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...latest }
  for (const k of keys) {
    if (local[k] === undefined) delete out[k]
    else out[k] = local[k]
  }
  return out
}

/** A field this editor saved: the server value before, and what was saved. */
export interface SavedEcho {
  before: unknown
  saved: unknown
}

/**
 * A refetch that started before our save landed still shows the old value —
 * that is not an outside change. While a saved field shows its pre-save
 * value it keeps `last`'s value; once the server shows the saved value (or
 * anything else = a real outside change) the field is no longer watched.
 */
export function dropStaleEchoes<T extends object>(
  server: T,
  last: T,
  echoes: ReadonlyMap<string, SavedEcho>,
): { server: T; echoes: Map<string, SavedEcho> } {
  const sv = { ...(server as Record<string, unknown>) }
  const lv = last as Record<string, unknown>
  const next = new Map(echoes)
  for (const [k, e] of echoes) {
    if (sameValue(sv[k], e.saved)) next.delete(k)
    else if (sameValue(sv[k], e.before)) {
      if (lv[k] === undefined) delete sv[k]
      else sv[k] = lv[k]
    } else next.delete(k)
  }
  return { server: sv as T, echoes: next }
}
