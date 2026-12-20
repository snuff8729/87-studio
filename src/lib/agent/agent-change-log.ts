/**
 * What the agent changed recently, as seen by this tab (`changed` broadcasts
 * from the client channel — agent writes and undo from the agent window).
 *
 * Editors use it to tell a real outside change from their own save coming
 * back late (or a refetch from before the save): only a server value change
 * with a matching agent change since the field was last synced may hold the
 * field and show "Agent changed this — Load". Anything else keeps the user's
 * text silently.
 */
export interface AgentChangeTarget {
  type: string
  id?: string
  projectId?: number
}

/** Which broadcast targets touch an editor's data. */
export type AgentTargetMatch = (t: AgentChangeTarget) => boolean

interface Entry {
  seq: number
  at: number
  target: AgentChangeTarget
}

/** An agent change older than this never counts (its refetch landed long ago). */
export const AGENT_CHANGE_WINDOW_MS = 15_000
/**
 * A starting baseline skips only changes older than this: a change that just
 * arrived may not be in the values the editor started from yet.
 */
export const AGENT_CHANGE_SETTLE_MS = 2_000
const MAX_ENTRIES = 500

let entries: Array<Entry> = []
let seq = 0

/** Record the targets of one `changed` broadcast. */
export function recordAgentChange(
  targets: ReadonlyArray<AgentChangeTarget>,
  now = Date.now(),
): void {
  if (targets.length === 0) return
  seq += 1
  for (const target of targets) entries.push({ seq, at: now, target })
  if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES)
}

/**
 * The baseline to compare later changes with: the newest change that
 * arrived at least `AGENT_CHANGE_SETTLE_MS` ago (newer ones still count).
 */
export function settledAgentSeq(now = Date.now()): number {
  let out = 0
  for (const e of entries) {
    if (now - e.at >= AGENT_CHANGE_SETTLE_MS && e.seq > out) out = e.seq
  }
  return out
}

/** A matching agent change arrived after `sinceSeq` (and not too long ago). */
export function hasAgentChange(
  match: AgentTargetMatch,
  sinceSeq: number,
  now = Date.now(),
): boolean {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]
    if (e.seq <= sinceSeq) break
    if (now - e.at > AGENT_CHANGE_WINDOW_MS) continue
    if (match(e.target)) return true
  }
  return false
}

/** Matches targets of `type` (and `id`, when given). */
export function targetIs(type: string, id?: string | number): AgentTargetMatch {
  const sid = id === undefined ? undefined : String(id)
  return (t) => t.type === type && (sid === undefined || t.id === sid)
}

/** Matches when any of `matches` does. */
export function anyTarget(
  ...matches: Array<AgentTargetMatch>
): AgentTargetMatch {
  return (t) => matches.some((m) => m(t))
}

/** Tests only. */
export function resetAgentChangeLog(): void {
  entries = []
  seq = 0
}

/**
 * Window event the client channel dispatches for every `changed` broadcast
 * (`detail: {targets}`), for views that keep fetched data in local state
 * instead of a query (tag bookmarks, …).
 */
export const AGENT_CHANGED_EVENT = '87studio:agent-changed'
