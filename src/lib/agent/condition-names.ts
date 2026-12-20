/**
 * Character-parts conditions by NAME for the agent (spec §5.3, request 2):
 * the model writes `{"View": ["Back", "Side"]}`, the app stores
 * `{axisId: [valueId]}`. Names are trimmed and case-insensitive; an axis
 * owned by the character / item wins over a global axis with the same name.
 * Pure.
 */
import type { Condition } from '@/lib/character-parts'

export interface NamedAxis {
  id: number
  name: string
  /** true = owned by the character / item (local axis) */
  local?: boolean
  values: Array<{ id: number; name: string }>
}

export type ConditionResult =
  | { ok: true; conditions: Condition }
  | { ok: false; error: string }

const norm = (s: string) => s.trim().toLowerCase()

const list = (names: Array<string>) =>
  names.length ? names.map((n) => `"${n}"`).join(', ') : '(none)'

/** Axis by name: local axes first, then global ones. */
export function findAxis(
  name: string,
  axes: ReadonlyArray<NamedAxis>,
): NamedAxis | undefined {
  const n = norm(name)
  return (
    axes.find((a) => a.local && norm(a.name) === n) ??
    axes.find((a) => norm(a.name) === n)
  )
}

/** `{"View": ["Back"]}` → `{axisId: [valueId]}`; `{}` = always included. */
export function conditionsFromNames(
  names: unknown,
  axes: ReadonlyArray<NamedAxis>,
): ConditionResult {
  if (names === undefined || names === null) return { ok: true, conditions: {} }
  if (typeof names !== 'object' || Array.isArray(names))
    return {
      ok: false,
      error:
        'conditions must be an object of axis name → value names, e.g. {"View": ["Back"]}',
    }
  const out: Condition = {}
  for (const [axisName, raw] of Object.entries(
    names as Record<string, unknown>,
  )) {
    const axis = findAxis(axisName, axes)
    if (!axis)
      return {
        ok: false,
        error: `Unknown axis "${axisName}". Valid axes: ${list([
          ...new Set(axes.map((a) => a.name)),
        ])}`,
      }
    const values = Array.isArray(raw) ? raw : [raw]
    if (values.length === 0 || values.some((v) => typeof v !== 'string'))
      return {
        ok: false,
        error: `Values of axis "${axis.name}" must be a non-empty list of value names`,
      }
    const ids: Array<number> = []
    for (const v of values as Array<string>) {
      const hit = axis.values.find((x) => norm(x.name) === norm(v))
      if (!hit)
        return {
          ok: false,
          error: `Unknown value "${v}" of axis "${axis.name}". Valid values: ${list(
            axis.values.map((x) => x.name),
          )}`,
        }
      if (!ids.includes(hit.id)) ids.push(hit.id)
    }
    out[String(axis.id)] = ids
  }
  return { ok: true, conditions: out }
}

/** Inverse: `{axisId: [valueId]}` → `{"View": ["Back"]}` (unknown ids shown as `#id`). */
export function conditionsToNames(
  cond: Condition,
  axes: ReadonlyArray<NamedAxis>,
): Record<string, Array<string>> {
  const out: Record<string, Array<string>> = {}
  for (const [axisId, valueIds] of Object.entries(cond)) {
    const axis = axes.find((a) => String(a.id) === axisId)
    out[axis?.name ?? `axis#${axisId}`] = valueIds.map(
      (v) => axis?.values.find((x) => x.id === v)?.name ?? `value#${v}`,
    )
  }
  return out
}

/** Area names → ids (case-insensitive); error lists the valid areas. */
export function areasFromNames(
  names: unknown,
  areas: ReadonlyArray<{ id: number; name: string }>,
): { ok: true; ids: Array<number> } | { ok: false; error: string } {
  if (names === undefined || names === null) return { ok: true, ids: [] }
  if (!Array.isArray(names) || names.some((n) => typeof n !== 'string'))
    return { ok: false, error: 'areas must be a list of body area names' }
  const ids: Array<number> = []
  for (const n of names as Array<string>) {
    const hit = areas.find((a) => norm(a.name) === norm(n))
    if (!hit)
      return {
        ok: false,
        error: `Unknown body area "${n}". Valid areas: ${list(areas.map((a) => a.name))}`,
      }
    if (!ids.includes(hit.id)) ids.push(hit.id)
  }
  return { ok: true, ids }
}
