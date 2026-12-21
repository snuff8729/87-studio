/**
 * Character-parts arguments of the agent's write tools (pure): outfit entries
 * with per-entry variable values, outfit item variables (define / rename /
 * default / delete / reorder), axis values by NAME (local axes labelled with
 * their owner so two "Zipper" axes stay apart) and list moves.
 */
import type {
  AxisValues,
  ItemVariable,
  OutfitEntry,
} from '@/lib/character-parts'
import { normalizeHairEntries } from '@/lib/hair'

const norm = (s: string) => s.trim().toLowerCase()

// ─── outfit entries ─────────────────────────────────────────────────────────

/** A requested entry: `vars` sets values (`null` / '' removes one); absent = keep. */
export interface RequestedEntry {
  id: number
  vars?: Record<string, string | null>
}

/**
 * The new outfit list in the requested order. Each requested entry takes the
 * variable values of the first not-yet-used current entry of the same item
 * (so re-sending a list without `vars` never drops stored values), then
 * applies its own `vars`.
 */
export function mergeOutfitEntries(
  current: ReadonlyArray<OutfitEntry>,
  requested: ReadonlyArray<RequestedEntry>,
): Array<OutfitEntry> {
  const used = new Set<number>()
  return requested.map((r) => {
    const i = current.findIndex((c, k) => c.id === r.id && !used.has(k))
    if (i >= 0) used.add(i)
    const vars: Record<string, string> = { ...(current[i]?.vars ?? {}) }
    for (const [k, v] of Object.entries(r.vars ?? {})) {
      if (v === null || v === '') delete vars[k]
      else vars[k] = v
    }
    return Object.keys(vars).length > 0 ? { id: r.id, vars } : { id: r.id }
  })
}

// ─── hair ───────────────────────────────────────────────────────────────────

/**
 * An outfit list may hold one hair item: it moves to the front (storage
 * form). Two or more hair items are an error (`name` labels them).
 */
export function hairFirst(
  entries: ReadonlyArray<OutfitEntry>,
  isHair: (id: number) => boolean,
  name: (id: number) => string = (id) => `#${id}`,
): { ok: true; entries: Array<OutfitEntry> } | { ok: false; error: string } {
  const hairs = entries.filter((e) => isHair(e.id))
  if (hairs.length > 1)
    return {
      ok: false,
      error: `Only one hair item per outfit (got ${hairs
        .map((e) => `"${name(e.id)}"`)
        .join(', ')}). Keep one; a scene's hair can also be set with set_character_scene_parts "hair".`,
    }
  return { ok: true, entries: normalizeHairEntries([...entries], isHair) }
}

/**
 * Scene hair keyword: `"default"` / null = follow (null), `"none"` = no hair
 * in the scene; anything else (`undefined` here) is an item entry to resolve.
 */
export function sceneHairKeyword(raw: unknown): null | 'none' | undefined {
  if (raw === null || raw === 'default') return null
  if (raw === 'none') return 'none'
  return undefined
}

// ─── item variables ─────────────────────────────────────────────────────────

export type VariablePlan =
  | {
      ok: true
      variables: Array<ItemVariable>
      renames: Array<{ from: string; to: string }>
    }
  | { ok: false; error: string }

const badName = (n: string) => !n || /[{}]/.test(n)

/**
 * Apply `renames` (old → new: fragment tokens and stored entry values follow)
 * then, when given, `variables` as the full new ordered list (define, change a
 * default, delete by leaving it out, reorder). A listed variable without
 * `default` keeps its current default ('' for a new one).
 */
export function planVariables(
  current: ReadonlyArray<ItemVariable>,
  change: {
    variables?: ReadonlyArray<{ name: string; default?: string }>
    renames?: Record<string, string>
  },
): VariablePlan {
  const renames: Array<{ from: string; to: string }> = []
  let list = current.map((v) => ({ ...v }))
  const names = current.map((v) => v.name)
  for (const [fromRaw, toRaw] of Object.entries(change.renames ?? {})) {
    const from = fromRaw.trim()
    const to = String(toRaw).trim()
    if (!names.includes(from))
      return {
        ok: false,
        error: `Unknown variable "${from}". Variables: ${names.length ? names.map((n) => `"${n}"`).join(', ') : '(none)'}`,
      }
    if (badName(to))
      return { ok: false, error: `Invalid variable name "${to}"` }
    if (from === to) continue
    if (names.includes(to) || renames.some((r) => r.to === to))
      return {
        ok: false,
        error: `A variable named "${to}" already exists — pick another name`,
      }
    renames.push({ from, to })
    list = list.map((v) => (v.name === from ? { ...v, name: to } : v))
  }
  if (change.variables === undefined) return { ok: true, variables: list, renames }
  const out: Array<ItemVariable> = []
  for (const v of change.variables) {
    const name = typeof v.name === 'string' ? v.name.trim() : ''
    if (badName(name))
      return { ok: false, error: `Invalid variable name "${name}"` }
    if (out.some((o) => o.name === name))
      return { ok: false, error: `Variable "${name}" is listed twice` }
    if (v.default !== undefined && typeof v.default !== 'string')
      return { ok: false, error: `Default of "${name}" must be text` }
    const prev = list.find((x) => x.name === name)
    out.push({ name, default: v.default ?? prev?.default ?? '' })
  }
  return { ok: true, variables: out, renames }
}

// ─── axes by name ───────────────────────────────────────────────────────────

export interface OwnedAxis {
  id: number
  name: string
  /** Owner of a local axis (library character / outfit item name) */
  ownerName?: string
  values: Array<{ id: number; name: string }>
}

/** `View` (global) / `Zipper (Blazer)` (local axis of Blazer). */
export function axisLabel(a: { name: string; ownerName?: string }): string {
  return a.ownerName !== undefined ? `${a.name} (${a.ownerName})` : a.name
}

/** Axis by `Name (Owner)` or by a plain name that only one axis has. */
export function findOwnedAxis(
  key: string,
  axes: ReadonlyArray<OwnedAxis>,
): { axis: OwnedAxis } | { error: string } {
  const k = norm(key)
  const labelled = axes.find((a) => norm(axisLabel(a)) === k)
  if (labelled) return { axis: labelled }
  const named = axes.filter((a) => norm(a.name) === k)
  if (named.length === 1) return { axis: named[0] }
  const valid = axes.map((a) => `"${axisLabel(a)}"`).join(', ') || '(none)'
  return named.length > 1
    ? {
        error: `Several axes are named "${key}" — use one of ${named.map((a) => `"${axisLabel(a)}"`).join(', ')}`,
      }
    : { error: `Unknown axis "${key}". Valid axes: ${valid}` }
}

/**
 * `{"View": "Back", "Zipper (Blazer)": null}` → ids to set and axes to clear
 * (`null` = remove the value / inherit).
 */
export function axisValuesFromNames(
  arg: Record<string, unknown>,
  axes: ReadonlyArray<OwnedAxis>,
):
  | { ok: true; set: AxisValues; unset: Array<string> }
  | { ok: false; error: string } {
  const set: AxisValues = {}
  const unset: Array<string> = []
  for (const [key, raw] of Object.entries(arg)) {
    const hit = findOwnedAxis(key, axes)
    if ('error' in hit) return { ok: false, error: hit.error }
    const axis = hit.axis
    if (raw === null) {
      unset.push(String(axis.id))
      continue
    }
    if (typeof raw !== 'string')
      return {
        ok: false,
        error: `Value of axis "${axisLabel(axis)}" must be a value name or null`,
      }
    const v = axis.values.find((x) => norm(x.name) === norm(raw))
    if (!v)
      return {
        ok: false,
        error: `Unknown value "${raw}" of axis "${axisLabel(axis)}". Valid values: ${axis.values.map((x) => `"${x.name}"`).join(', ') || '(none)'}`,
      }
    set[String(axis.id)] = v.id
  }
  return { ok: true, set, unset }
}

/** `{axisId: valueId}` → `{"View": "Back", "Zipper (Blazer)": "Open"}`. */
export function axisValuesToNames(
  values: AxisValues,
  axes: ReadonlyArray<OwnedAxis>,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [axisId, valueId] of Object.entries(values)) {
    const axis = axes.find((a) => String(a.id) === axisId)
    out[axis ? axisLabel(axis) : `axis#${axisId}`] =
      axis?.values.find((v) => v.id === valueId)?.name ?? `value#${valueId}`
  }
  return out
}

// ─── lists ──────────────────────────────────────────────────────────────────

/** Move `item` to `index` (clamped); other items keep their order. */
export function moveTo<T>(list: ReadonlyArray<T>, item: T, index: number): Array<T> {
  const rest = list.filter((x) => x !== item)
  const i = Math.max(0, Math.min(Math.trunc(index), rest.length))
  rest.splice(i, 0, item)
  return rest
}

/** Insert `items` at `index` (clamped; undefined = end). */
export function insertAt<T>(
  list: ReadonlyArray<T>,
  items: ReadonlyArray<T>,
  index: number | undefined,
): Array<T> {
  const rest = list.filter((x) => !items.includes(x))
  const i =
    index === undefined
      ? rest.length
      : Math.max(0, Math.min(Math.trunc(index), rest.length))
  rest.splice(i, 0, ...items)
  return rest
}
