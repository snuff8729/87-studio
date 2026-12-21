/**
 * Shared argument parsing of the character-parts / LoRA write tools: the
 * parts library in scope (global + the project's detached copies), outfit
 * entries with variable values, axis values by name and LoRA lists validated
 * against the installed LoRAs. Pure merging rules live in
 * `@/lib/agent/parts-args`.
 */
import { eq } from 'drizzle-orm'
import { db } from '../../../db'
import { loras as lorasTable } from '../../../db/schema'
import { getLoraDetail, getLoraNameList, parseTriggers } from '../../lora-library'
import { loadLibraryData } from '../../parts'
import { isObj, resolveRef, unknownRef } from './write-helpers'
import { ToolError } from './types'
import type { LibraryData } from '../../parts'
import type { OwnedAxis, RequestedEntry } from '@/lib/agent/parts-args'
import type { AxisValues, OutfitEntry } from '@/lib/character-parts'
import type { LoraEntry } from '@/lib/loras'
import {
  axisLabel,
  axisValuesFromNames,
  hairFirst,
  mergeOutfitEntries,
} from '@/lib/agent/parts-args'
import { loraDisplayName, roundStrength, sanitizeLoras } from '@/lib/loras'
import { replaceOutfitKeepHair, splitHair, withHair } from '@/lib/hair'

// ─── library scope ──────────────────────────────────────────────────────────

/** Global library + the project-only (detached) copies of `projectId`. */
export function libraryIn(projectId: number | null | undefined): LibraryData {
  return loadLibraryData(projectId ?? null)
}

function ownerName(lib: LibraryData, a: LibraryData['axes'][number]) {
  if (a.ownerCharacterId != null)
    return (
      lib.characters.find((c) => c.id === a.ownerCharacterId)?.name ??
      `character#${a.ownerCharacterId}`
    )
  if (a.ownerItemId != null)
    return (
      lib.items.find((i) => i.id === a.ownerItemId)?.name ??
      `item#${a.ownerItemId}`
    )
  return undefined
}

/** Every axis of the library as an OwnedAxis (local axes carry their owner). */
export function ownedAxes(lib: LibraryData): Array<OwnedAxis> {
  return lib.axes.map((a) => ({
    id: a.id,
    name: a.name,
    ...(ownerName(lib, a) !== undefined && { ownerName: ownerName(lib, a) }),
    values: a.values.map((v) => ({ id: v.id, name: v.name })),
  }))
}

export function globalAxesOf(lib: LibraryData): Array<OwnedAxis> {
  return ownedAxes(lib).filter((a) => a.ownerName === undefined)
}

/** Local axes of a linked character and the items of an outfit. */
export function localAxesOf(
  lib: LibraryData,
  libraryCharacterId: number | null | undefined,
  outfit: ReadonlyArray<OutfitEntry>,
): Array<OwnedAxis> {
  const items = new Set(outfit.map((e) => e.id))
  const ids = new Set(
    lib.axes
      .filter(
        (a) =>
          (libraryCharacterId != null &&
            a.ownerCharacterId === libraryCharacterId) ||
          (a.ownerItemId != null && items.has(a.ownerItemId)),
      )
      .map((a) => a.id),
  )
  return ownedAxes(lib).filter((a) => ids.has(a.id))
}

/** `{axis label: value name | null}` → ids (ToolError lists valid names). */
export function axesArg(
  raw: unknown,
  axes: ReadonlyArray<OwnedAxis>,
  key = 'axes',
): { set: AxisValues; unset: Array<string> } {
  if (!isObj(raw))
    throw new ToolError(
      `"${key}" must be an object of axis name → value name (null = clear)`,
    )
  const r = axisValuesFromNames(raw, axes)
  if (!r.ok) throw new ToolError(r.error)
  return { set: r.set, unset: r.unset }
}

/** `{axisId: valueId}` → `View: Back, Zipper (Blazer): Open`. */
export function axisValuesText(
  values: AxisValues,
  axes: ReadonlyArray<OwnedAxis>,
): string {
  const parts = Object.entries(values).map(([axisId, valueId]) => {
    const a = axes.find((x) => String(x.id) === axisId)
    return `${a ? axisLabel(a) : `axis#${axisId}`}: ${
      a?.values.find((v) => v.id === valueId)?.name ?? `value#${valueId}`
    }`
  })
  return parts.length ? parts.join(', ') : '–'
}

// ─── outfit entries ─────────────────────────────────────────────────────────

export const OUTFIT_SCHEMA = {
  type: 'array',
  description:
    'Outfit items in order (inner → outer). Each: an item name or id, or {"item": name|id, "vars": {variableName: value}}. Variable values of an item already in the outfit are kept unless "vars" changes them (null or "" removes a value = back to the item default). At most ONE hair item (kind hair) per list: it becomes the character\'s hair and is stored first.',
  items: {
    anyOf: [
      { type: ['string', 'integer'] },
      {
        type: 'object',
        properties: {
          item: { type: ['string', 'integer'] },
          vars: {
            type: 'object',
            additionalProperties: { type: ['string', 'null'] },
          },
        },
        required: ['item'],
      },
    ],
  },
}

/**
 * Outfit arg → entries merged with `current` (vars kept unless changed).
 * `keepHairFrom`: a character outfit — the hair of that list is kept when the
 * new list names no hair item.
 */
export function outfitArg(
  raw: unknown,
  lib: LibraryData,
  current: ReadonlyArray<OutfitEntry>,
  key = 'outfit',
  opts?: { keepHairFrom?: ReadonlyArray<OutfitEntry> },
): Array<OutfitEntry> {
  if (!Array.isArray(raw))
    throw new ToolError(`"${key}" must be an array of outfit items`)
  const requested: Array<RequestedEntry> = raw.map((e, i) => {
    const ref = isObj(e) ? e.item : e
    if (ref === undefined)
      throw new ToolError(`${key}[${i}]: pass the item name or id`)
    const item = resolveRef('outfit item', ref, lib.items)
    const vars = isObj(e) ? e.vars : undefined
    if (vars === undefined || vars === null) return { id: item.id }
    if (!isObj(vars))
      throw new ToolError(`${key}[${i}].vars must be an object name → value`)
    const out: Record<string, string | null> = {}
    const defs = lib.items.find((x) => x.id === item.id)?.variables ?? []
    for (const [name, v] of Object.entries(vars)) {
      if (!defs.some((d) => d.name === name))
        throw new ToolError(
          `Outfit item "${item.name}" has no variable "${name}". Variables: ${
            defs.map((d) => `"${d.name}"`).join(', ') || '(none)'
          }`,
        )
      if (v !== null && typeof v !== 'string')
        throw new ToolError(`${key}[${i}].vars.${name} must be text or null`)
      out[name] = v
    }
    return { id: item.id, vars: out }
  })
  const r = hairFirst(
    mergeOutfitEntries(current, requested),
    (id) => isHairItem(lib, id),
    (id) => lib.items.find((x) => x.id === id)?.name ?? `#${id}`,
  )
  if (!r.ok) throw new ToolError(r.error)
  // Replacing a character's outfit never silently drops its hair: a list
  // without a hair item keeps the hair of `keepHairFrom`.
  if (opts?.keepHairFrom)
    return replaceOutfitKeepHair([...opts.keepHairFrom], r.entries, (id) =>
      isHairItem(lib, id),
    )
  return r.entries
}

export const isHairItem = (lib: LibraryData, id: number) =>
  lib.items.find((x) => x.id === id)?.kind === 'hair'

/** One hair entry: a hair item name / id or {"item", "vars"}. */
export const HAIR_ENTRY_SCHEMA = {
  anyOf: [
    { type: ['string', 'integer'] },
    {
      type: 'object',
      properties: {
        item: { type: ['string', 'integer'] },
        vars: {
          type: 'object',
          additionalProperties: { type: ['string', 'null'] },
        },
      },
      required: ['item'],
    },
  ],
}

/**
 * Hair entry arg (a hair item with optional variable values) → entry; the
 * variable values of `current` are kept when it is the same item. ToolError
 * when the item is not a hair item (lists the hair items).
 */
export function hairEntryArg(
  raw: unknown,
  lib: LibraryData,
  current: OutfitEntry | null,
  key: string,
): OutfitEntry {
  const ref = isObj(raw) ? raw.item : raw
  if (ref === undefined || ref === null)
    throw new ToolError(`"${key}": pass the hair item name or id`)
  const hairs = lib.items.filter((i) => i.kind === 'hair')
  const item = resolveRef('hair item', ref, lib.items)
  if (!isHairItem(lib, item.id))
    throw new ToolError(
      `"${item.name}" is an outfit item, not a hair item. Hair items: ${
        hairs.map((h) => `${h.id}: ${h.name}`).join(', ') ||
        '(none yet — create one with create_outfit_item kind "hair")'
      }`,
    )
  const [entry] = outfitArg(
    [isObj(raw) ? { ...raw, item: item.id } : item.id],
    lib,
    current ? [current] : [],
    key,
  )
  return entry
}

/** Outfit list of a character (slot default / Quick): keeps the hair. */
export const CHARACTER_OUTFIT_SCHEMA = {
  ...OUTFIT_SCHEMA,
  description: `${OUTFIT_SCHEMA.description} A list WITHOUT a hair item keeps the character's current hair (changing clothes never drops it); use "hair" to change or remove it.`,
}

/** `hair` arg of a character outfit: a hair item entry or null (no hair). */
export const CHARACTER_HAIR_SCHEMA = {
  anyOf: [{ type: 'null' }, HAIR_ENTRY_SCHEMA],
  description:
    'The hair in this character\'s outfit list: a hair item name / id or {"item", "vars"}; null removes it (then a linked library character\'s default hair applies). Applied after "outfit".',
}

/**
 * Apply a `hair` arg (entry | null) to an outfit list: replaces / removes its
 * hair (variable values kept when the same hair item stays).
 */
export function outfitWithHairArg(
  raw: unknown,
  lib: LibraryData,
  outfit: Array<OutfitEntry>,
  key = 'hair',
): Array<OutfitEntry> {
  const isHair = (id: number) => isHairItem(lib, id)
  if (raw === null) return withHair(outfit, null, isHair)
  const current = splitHair(outfit, isHair).hair
  return withHair(outfit, hairEntryArg(raw, lib, current, key), isHair)
}

/** `Bob {color=red}` · `(no hair)` · `–` */
export function hairText(
  entry: OutfitEntry | 'none' | null,
  lib: LibraryData,
): string {
  if (entry === 'none') return '(no hair)'
  if (entry === null) return '–'
  return outfitText([entry], lib)
}

/** `Blazer {color=red}, Skirt` */
export function outfitText(
  entries: ReadonlyArray<OutfitEntry> | null,
  lib: LibraryData,
): string {
  if (entries === null) return 'default'
  if (entries.length === 0) return '–'
  return entries
    .map((e) => {
      const name =
        lib.items.find((i) => i.id === e.id)?.name ?? `(missing #${e.id})`
      const vars = Object.entries(e.vars ?? {})
      return vars.length
        ? `${name} {${vars.map(([k, v]) => `${k}=${v}`).join(', ')}}`
        : name
    })
    .join(', ')
}

/** Library character (id or name) within the library scope. */
export function libraryCharacterArg(
  ref: unknown,
  lib: LibraryData,
): { id: number; name: string } {
  return resolveRef('library character', ref, lib.characters)
}

// ─── LoRAs ──────────────────────────────────────────────────────────────────

export const LORAS_SCHEMA = {
  type: 'array',
  description:
    'LoRAs in order. Each: a LoRA name (as listed by list_loras; the file name without folder also works) or {"name", "strength" (-2..2, default = the LoRA\'s default strength), "keywords" (trigger keywords to turn on; default = its default-on keywords)}. An entry for a LoRA already in the list keeps its strength / keywords unless given.',
  items: {
    anyOf: [
      { type: 'string' },
      {
        type: 'object',
        properties: {
          name: { type: 'string' },
          strength: { type: 'number' },
          keywords: { type: 'array', items: { type: 'string' } },
        },
        required: ['name'],
      },
    ],
  },
}

interface LoraInfo {
  triggers: Array<{ text: string; defaultOn: boolean }>
  defaultStrength: number
}

async function loraInfo(name: string, installed: boolean): Promise<LoraInfo> {
  const row = db
    .select()
    .from(lorasTable)
    .where(eq(lorasTable.name, name))
    .get()
  if (row)
    return {
      triggers: parseTriggers(row.triggers),
      defaultStrength: row.defaultStrength,
    }
  if (!installed) return { triggers: [], defaultStrength: 1 }
  try {
    const d = await getLoraDetail(name)
    return { triggers: d.triggers, defaultStrength: d.defaultStrength }
  } catch {
    return { triggers: [], defaultStrength: 1 }
  }
}

/** Installed LoRA names (null = unknown: ComfyUI off and no loras folder). */
export async function installedLoras(): Promise<Array<string> | null> {
  try {
    return await getLoraNameList()
  } catch {
    return null
  }
}

function resolveLoraName(
  given: string,
  installed: Array<string> | null,
  extra: Array<string>,
): string {
  const pool = [...new Set([...(installed ?? []), ...extra])]
  const exact = pool.find((n) => n === given)
  if (exact) return exact
  const ci = pool.filter((n) => n.toLowerCase() === given.toLowerCase())
  if (ci.length === 1) return ci[0]
  const disp = pool.filter(
    (n) => loraDisplayName(n).toLowerCase() === given.trim().toLowerCase(),
  )
  if (disp.length === 1) return disp[0]
  if (installed === null) return given
  throw unknownRef(
    'LoRA',
    given,
    pool.map((n) => ({ id: loraDisplayName(n), name: n })),
  )
}

/**
 * LoRA list arg → sanitized entries. Names must be installed when the list is
 * known; strength / keywords default to the current entry, else the LoRA's
 * default strength and default-on keywords; keywords must be the LoRA's.
 */
export async function lorasArg(
  raw: unknown,
  current: ReadonlyArray<LoraEntry>,
  key = 'loras',
): Promise<Array<LoraEntry>> {
  if (!Array.isArray(raw))
    throw new ToolError(`"${key}" must be an array of LoRAs`)
  const installed = await installedLoras()
  const out: Array<LoraEntry> = []
  for (const [i, e] of raw.entries()) {
    const o: Record<string, unknown> = isObj(e) ? e : { name: e }
    if (typeof o.name !== 'string' || !o.name.trim())
      throw new ToolError(`${key}[${i}]: "name" is required`)
    const name = resolveLoraName(
      o.name.trim(),
      installed,
      current.map((c) => c.name),
    )
    if (out.some((x) => x.name === name))
      throw new ToolError(`LoRA "${name}" is listed twice`)
    const cur = current.find((c) => c.name === name)
    const info = await loraInfo(name, installed?.includes(name) ?? false)
    let strength = cur?.strength ?? info.defaultStrength
    if (o.strength !== undefined) {
      if (typeof o.strength !== 'number' || !Number.isFinite(o.strength))
        throw new ToolError(`${key}[${i}].strength must be a number`)
      if (o.strength < -2 || o.strength > 2)
        throw new ToolError(`${key}[${i}].strength must be between -2 and 2`)
      strength = roundStrength(o.strength)
    }
    const order = info.triggers.map((t) => t.text)
    let triggers =
      cur?.triggers ?? info.triggers.filter((t) => t.defaultOn).map((t) => t.text)
    if (o.keywords !== undefined) {
      if (
        !Array.isArray(o.keywords) ||
        o.keywords.some((k) => typeof k !== 'string')
      )
        throw new ToolError(`${key}[${i}].keywords must be a list of text`)
      const allowed = [...order, ...(cur?.triggers ?? [])]
      for (const k of o.keywords as Array<string>) {
        if (!allowed.includes(k.trim()))
          throw new ToolError(
            `LoRA "${loraDisplayName(name)}" has no keyword "${k}". Keywords: ${
              order.map((t) => `"${t}"`).join(', ') || '(none)'
            } (add one with update_lora)`,
          )
      }
      triggers = (o.keywords as Array<string>).map((k) => k.trim())
    }
    const set = new Set(triggers)
    triggers = [
      ...order.filter((t) => set.has(t)),
      ...triggers.filter((t) => !order.includes(t)),
    ]
    out.push({ name, strength, triggers })
  }
  return sanitizeLoras(out)
}

/** `bibi_v6 0.80 [bibi], other 1.00` */
export function lorasText(list: ReadonlyArray<LoraEntry>): string {
  if (list.length === 0) return '–'
  return list
    .map(
      (l) =>
        `${loraDisplayName(l.name)} ${l.strength.toFixed(2)}${
          l.triggers.length ? ` [${l.triggers.join(', ')}]` : ''
        }`,
    )
    .join(', ')
}
