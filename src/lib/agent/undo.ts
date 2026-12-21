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
  // library ids inside snapshots (links, outfit entries, owners; hair entries
  // = library default hair, scene hair)
  'library-character': ['character', 'quick', 'fragment', 'axis'],
  'outfit-item': [
    'character',
    'override',
    'library-character',
    'outfit-preset',
    'quick',
    'fragment',
    'axis',
  ],
  // axis / value ids inside conditions, axis values and axis snapshots
  axis: [
    'axis-value',
    'fragment',
    'outfit-item',
    'character',
    'override',
    'scene',
    'quick',
  ],
  'axis-value': [
    'axis',
    'fragment',
    'outfit-item',
    'character',
    'override',
    'scene',
    'quick',
  ],
  bookmark: ['bookmark-image'],
}

type JObj = { [k: string]: JsonValue }

/** Apply `f` to every object inside `v` (children first). */
function mapObjects(v: Json, f: (o: JObj) => JObj): Json {
  if (Array.isArray(v)) return v.map((x) => mapObjects(x, f) as JsonValue)
  if (!isObj(v)) return v
  const out: JObj = {}
  for (const [k, x] of Object.entries(v)) out[k] = mapObjects(x, f) as JsonValue
  return f(out)
}

const swapNum = (x: JsonValue, o: number, n: number): JsonValue =>
  x === o ? n : x

/** Fields holding the id of `key`: `{key: old}` → `{key: new}`. */
function swapFields(v: Json, keys: Array<string>, o: number, n: number): Json {
  return mapObjects(v, (obj) => {
    let out = obj
    for (const k of keys) if (obj[k] === o) out = { ...out, [k]: n }
    return out
  })
}

/**
 * Outfit entry lists (`outfit` / `entries`, `[{id, vars?}]`) and single hair
 * entries (`defaultHair` / `hair`, `{id, vars?}`): the item id.
 */
function swapOutfitEntries(v: Json, o: number, n: number): Json {
  return mapObjects(v, (obj) => {
    let out = obj
    for (const k of ['outfit', 'entries']) {
      const list = obj[k]
      if (Array.isArray(list))
        out = {
          ...out,
          [k]: list.map((e) => (isObj(e) && e.id === o ? { ...e, id: n } : e)),
        }
    }
    for (const k of ['defaultHair', 'hair']) {
      const e = obj[k]
      if (isObj(e) && e.id === o) out = { ...out, [k]: { ...e, id: n } }
    }
    return out
  })
}

const AXIS_MAPS = ['conditions', 'axisValues', 'globalAxisValues']
const FLAT_AXIS = 'axisValues.'

/** Axis id → new: keys of conditions / axis-value maps, flat `axisValues.<id>`, `axisId`. */
function swapAxis(v: Json, o: number, n: number): Json {
  const os = String(o)
  const ns = String(n)
  return mapObjects(v, (obj) => {
    const out: JObj = {}
    for (const [k, x] of Object.entries(obj)) {
      let key = k
      let val = x
      if (k === FLAT_AXIS + os) key = FLAT_AXIS + ns
      if (k === 'axisId') val = swapNum(x, o, n)
      if (AXIS_MAPS.includes(k) && isObj(x) && os in x) {
        const m: JObj = {}
        for (const [ak, av] of Object.entries(x)) m[ak === os ? ns : ak] = av
        val = m
      }
      out[key] = val
    }
    return out
  })
}

/** Axis value id → new: inside conditions / axis-value maps / flat keys / axis `values`. */
function swapAxisValue(v: Json, o: number, n: number, axisRow: boolean): Json {
  return mapObjects(v, (obj) => {
    const out: JObj = {}
    for (const [k, x] of Object.entries(obj)) {
      let val = x
      if (k.startsWith(FLAT_AXIS)) val = swapNum(x, o, n)
      if (AXIS_MAPS.includes(k) && isObj(x)) {
        const m: JObj = {}
        for (const [ak, av] of Object.entries(x))
          m[ak] = Array.isArray(av)
            ? av.map((i) => swapNum(i, o, n))
            : swapNum(av, o, n)
        val = m
      }
      if (axisRow && k === 'values' && Array.isArray(x))
        val = x.map((e) => (isObj(e) && e.id === o ? { ...e, id: n } : e))
      out[k] = val
    }
    return out
  })
}

/** Ids of `type` embedded in a row's snapshots (`null` = none to swap). */
function swapEmbedded(
  v: Json,
  rowType: string,
  type: string,
  o: number,
  n: number,
): Json {
  switch (type) {
    case 'library-character':
      return swapFields(
        v,
        rowType === 'fragment'
          ? ['characterId']
          : rowType === 'axis'
            ? ['ownerCharacterId']
            : ['libraryCharacterId'],
        o,
        n,
      )
    case 'outfit-item':
      return rowType === 'fragment'
        ? swapFields(v, ['itemId'], o, n)
        : rowType === 'axis'
          ? swapFields(v, ['ownerItemId'], o, n)
          : swapOutfitEntries(v, o, n)
    case 'axis':
      return swapAxis(v, o, n)
    case 'axis-value':
      return swapAxisValue(v, o, n, rowType === 'axis')
    case 'bookmark':
      return swapFields(v, ['bookmarkId'], o, n)
    default:
      return v
  }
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
  if (
    type !== row.targetType &&
    (DEPENDENT_TARGETS[type] ?? []).includes(row.targetType) &&
    Number.isFinite(Number(oldId)) &&
    Number.isFinite(Number(newId))
  ) {
    const o = Number(oldId)
    const n = Number(newId)
    before = swapEmbedded(before, row.targetType, type, o, n)
    after = swapEmbedded(after, row.targetType, type, o, n)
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
