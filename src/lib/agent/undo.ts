/**
 * Undo decisions (spec §6.4). Pure. A change is undone only when the target
 * still looks exactly like the agent left it (restricted to the recorded
 * fields); anything edited since is skipped, never clobbered.
 */
import type { JsonValue, UndoOutcome, WriteVerb } from './types'

export type UndoDecision =
  | 'restore'
  | 'remove'
  | 'recreate'
  | 'skip-changed'
  | 'skip-in-use'
  | 'skip-not-undoable'

type Json = JsonValue | undefined

const isObj = (v: Json): v is { [k: string]: JsonValue } =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

/** Structural equality of JSON values (object key order ignored). */
export function deepEqual(a: Json, b: Json): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false
    return a.every((v, i) => deepEqual(v, b[i]))
  }
  if (isObj(a) && isObj(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    for (const k of keys) if (!deepEqual(a[k], b[k])) return false
    return true
  }
  return false
}

/** Snapshot keys starting with `#` are creation metadata (for `inUse`), not compared. */
export const META_KEY_PREFIX = '#'

/**
 * `current` equals `after` on the keys `after` has (objects), else fully.
 * A key missing from `current` counts as null (null = absent in snapshots).
 */
export function matchesAfter(current: Json, after: Json): boolean {
  if (isObj(after) && isObj(current)) {
    return Object.keys(after)
      .filter((k) => !k.startsWith(META_KEY_PREFIX))
      .every((k) => deepEqual(current[k] ?? null, after[k] ?? null))
  }
  return deepEqual(current, after)
}

/**
 * What undo does with one change row:
 * - update: restore `before` if the current snapshot still matches `after`
 * - create: remove the target if it still matches `after` and is not in use
 * - delete: recreate from `before` while the target is still absent
 */
export function undoDecision(
  op: WriteVerb,
  current: JsonValue | null,
  after: JsonValue | null,
  inUse: string | null,
  undoable = true,
): UndoDecision {
  if (!undoable) return 'skip-not-undoable'
  if (op === 'delete') return current === null ? 'recreate' : 'skip-changed'
  if (current === null || !matchesAfter(current, after)) return 'skip-changed'
  if (op === 'create') return inUse ? 'skip-in-use' : 'remove'
  return 'restore'
}

/** Session undo order: newest change first. */
export function orderForSessionUndo<T extends { seq: number }>(
  rows: Array<T>,
): Array<T> {
  return [...rows].sort((a, b) => b.seq - a.seq)
}

const SKIP_TEXT: Partial<Record<UndoOutcome['result'], string>> = {
  'skip-changed': 'changed since',
  'skip-in-use': 'in use',
  'skip-not-undoable': 'cannot be undone',
  error: 'failed',
}

/**
 * The undo notice text the model reads after `[Note] The user undid: `:
 * undone labels, then what was not undone and why.
 */
export function undoNoticeText(outcomes: Array<UndoOutcome>): string {
  const done = outcomes.filter((o) => o.result === 'undone').map((o) => o.label)
  const skipped = outcomes
    .filter((o) => o.result !== 'undone' && o.result !== 'already')
    .map((o) => {
      const why = SKIP_TEXT[o.result] ?? o.result
      return `${o.label} (${why}${o.reason ? `: ${o.reason}` : ''})`
    })
  const parts: Array<string> = []
  parts.push(done.length ? `${done.join('; ')}.` : 'nothing.')
  if (skipped.length) parts.push(`Not undone: ${skipped.join('; ')}.`)
  return parts.join(' ')
}

/** i18n key (under `agent.undo.*`) + params for one outcome toast/line. */
export function outcomeMessage(o: UndoOutcome): {
  key:
    | 'undone'
    | 'already'
    | 'skipChanged'
    | 'skipInUse'
    | 'skipNotUndoable'
    | 'failed'
  params?: Record<string, string>
} {
  switch (o.result) {
    case 'undone':
      return { key: 'undone' }
    case 'already':
      return { key: 'already' }
    case 'skip-changed':
      return { key: 'skipChanged' }
    case 'skip-in-use':
      return { key: 'skipInUse', params: { reason: o.reason ?? '' } }
    case 'skip-not-undoable':
      return { key: 'skipNotUndoable' }
    case 'error':
      return { key: 'failed' }
  }
}

/** Counts for the session-undo toast; already-undone rows are not counted. */
export function summarizeOutcomes(outcomes: Array<UndoOutcome>): {
  done: number
  skipped: number
} {
  let done = 0
  let skipped = 0
  for (const o of outcomes) {
    if (o.result === 'undone') done++
    else if (o.result !== 'already') skipped++
  }
  return { done, skipped }
}

// ─── re-point after a recreate ─────────────────────────────────────────────

/** Change-row target types whose rows can refer to a recreated `type`. */
export const DEPENDENT_TARGETS: Partial<Record<string, Array<string>>> = {
  character: ['override'],
  scene: ['override', 'reserve'],
  style: ['project', 'scene', 'quick'],
}

/** Swap `oldId` → `newId` in every style choice (`{mode, ids}`) inside a snapshot. */
function swapStyleIds(v: Json, oldId: number, newId: number): Json {
  if (Array.isArray(v))
    return v.map((x) => swapStyleIds(x, oldId, newId) as JsonValue)
  if (!isObj(v)) return v
  const out: { [k: string]: JsonValue } = {}
  for (const [k, x] of Object.entries(v)) {
    out[k] = swapStyleIds(x, oldId, newId) as JsonValue
  }
  if (typeof v.mode === 'string' && Array.isArray(v.ids)) {
    out.ids = v.ids.map((i) => (i === oldId ? newId : i))
  }
  return out
}

/** Reserve snapshot `{counts: {sceneId: n}}`: the old scene key → new. */
function swapCountKey(v: Json, oldId: string, newId: string): Json {
  if (!isObj(v) || !isObj(v.counts) || !(oldId in v.counts)) return v
  const counts: { [k: string]: JsonValue } = {}
  for (const [k, x] of Object.entries(v.counts)) {
    counts[k === oldId ? newId : k] = x
  }
  return { ...v, counts }
}

/**
 * A deleted `type` target came back as `newId`: what changes on another
 * change row so later undos still find (and match) it — same-type rows,
 * scene × character overrides, reserve targets keyed by scene id, style ids
 * inside project / scene / Quick snapshots. `null` = row unaffected.
 */
export function repointRow(
  row: { targetType: string; targetId: string; before: Json; after: Json },
  type: string,
  oldId: string,
  newId: string,
): { targetId: string; before: Json; after: Json } | null {
  let { targetId, before, after } = row
  if (row.targetType === type && targetId === oldId) targetId = newId
  if (row.targetType === 'override') {
    const [s, c] = targetId.split(':')
    if (type === 'character' && c === oldId) targetId = `${s}:${newId}`
    if (type === 'scene' && s === oldId) targetId = `${newId}:${c}`
  }
  if (row.targetType === 'reserve' && type === 'scene') {
    const parts = targetId.split(':')
    const ids = (parts[1] ?? '').split(',')
    if (ids.includes(oldId)) {
      parts[1] = ids.map((i) => (i === oldId ? newId : i)).join(',')
      targetId = parts.join(':')
    }
    before = swapCountKey(before, oldId, newId)
    after = swapCountKey(after, oldId, newId)
  }
  if (type === 'style' && row.targetType !== 'style') {
    const o = Number(oldId)
    const n = Number(newId)
    before = swapStyleIds(before, o, n)
    after = swapStyleIds(after, o, n)
  }
  return targetId === row.targetId &&
    deepEqual(before, row.before) &&
    deepEqual(after, row.after)
    ? null
    : { targetId, before, after }
}
