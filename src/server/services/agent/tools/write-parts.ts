/**
 * Write tools — character parts library (Task 8): library characters, outfit
 * items, fragments and axis values. Conditions and body areas are passed BY
 * NAME (`{"View": ["Back"]}`, `["Top"]`) and converted with
 * `@/lib/agent/condition-names`; records keep the app's ids. Writes go
 * through `services/writes/library`; adapters in `../undo/parts-adapters.ts`.
 * planKind is `library` for all of them.
 */
import { and, asc, desc, eq, isNull, or } from 'drizzle-orm'
import { db } from '../../../db'
import {
  imageLibraryLinks,
  libraryAreas,
  libraryAxes,
  libraryCharacters,
  outfitItems,
} from '../../../db/schema'
import * as libraryWrites from '../../writes/library'
import {
  axesFor,
  axisValueSnapshot,
  fragmentFull,
  fragmentRow,
  fragmentSnapshot,
  fragmentSnapshotWithIndex,
  libraryCharacterRow,
  libraryCharacterSnapshot,
  outfitItemRow,
  outfitItemSnapshot,
  ownerDigest,
  siblingIds,
} from '../undo/parts-adapters'
import {
  HAIR_ENTRY_SCHEMA,
  LORAS_SCHEMA,
  hairEntryArg,
  libraryIn,
  lorasArg,
  lorasText,
} from './parts-common'
import {
  S,
  changeLabel,
  changedKeys,
  defineWriteTool,
  fieldLabel,
  kindLabel,
  localeOf,
  objArg,
  optName,
  optText,
  pick,
  reqInt,
  reqName,
  resolveRef,
  schema,
  toJson,
  tr,
  unknownRef,
} from './write-helpers'
import { ToolError } from './types'
import type { DiffEntry, Json, Locale, Obj } from './write-helpers'
import type { ChangeRecordInput, WriteTool } from './write-types'
import type { NamedAxis } from '@/lib/agent/condition-names'
import type { Condition, CoverRule } from '@/lib/character-parts'
import type { ToolCtx } from './types'
import {
  areasFromNames,
  conditionsFromNames,
  conditionsToNames,
  findAxis,
} from '@/lib/agent/condition-names'
import {
  parseCondition,
  parseCoverRules,
  parseIdList,
  parseVariables,
} from '@/lib/character-parts'
import { parseLoras } from '@/lib/loras'
import { insertAt, planVariables } from '@/lib/agent/parts-args'
import { parseHairEntry } from '@/lib/hair'

export type Owner = { characterId?: number; itemId?: number }

export const CONDITIONS_HELP =
  'Conditions use axis and value NAMES, e.g. {"View": ["Back", "Side"], "Framing": ["Full body"]} = included only when View is Back or Side AND Framing is Full body. An empty object (or omitting it) means always included. Axes: the global ones (View, Framing, …) plus the owner\'s local axes.'

export const charHref = (id: number) => `/characters?tab=characters&id=${id}`
export const itemHref = (id: number) =>
  `/characters?tab=${outfitItemRow(id)?.kind === 'hair' ? 'hair' : 'outfits'}&id=${id}`

/** Project whose detached (project-only) library copies are in scope. */
export const pidOf = (ctx?: ToolCtx): number | null =>
  ctx?.screen?.projectId ?? null

// ─── lookups ────────────────────────────────────────────────────────────────

export function globalCharacters() {
  return db
    .select({ id: libraryCharacters.id, name: libraryCharacters.name })
    .from(libraryCharacters)
    .where(isNull(libraryCharacters.projectId))
    .orderBy(asc(libraryCharacters.sortOrder), asc(libraryCharacters.id))
    .all()
}

export function globalItems() {
  return db
    .select({ id: outfitItems.id, name: outfitItems.name })
    .from(outfitItems)
    .where(isNull(outfitItems.projectId))
    .orderBy(asc(outfitItems.sortOrder), asc(outfitItems.id))
    .all()
}

export function areaList() {
  return db
    .select({ id: libraryAreas.id, name: libraryAreas.name })
    .from(libraryAreas)
    .orderBy(asc(libraryAreas.sortOrder), asc(libraryAreas.id))
    .all()
}

/** Global rows + the project-only copies of `pid` (a name may match both). */
function scopedCharacters(pid: number | null) {
  return db
    .select({ id: libraryCharacters.id, name: libraryCharacters.name })
    .from(libraryCharacters)
    .where(
      or(
        isNull(libraryCharacters.projectId),
        eq(libraryCharacters.projectId, pid ?? -1),
      ),
    )
    .orderBy(asc(libraryCharacters.projectId), asc(libraryCharacters.sortOrder))
    .all()
}

function scopedItems(pid: number | null) {
  return db
    .select({ id: outfitItems.id, name: outfitItems.name })
    .from(outfitItems)
    .where(or(isNull(outfitItems.projectId), eq(outfitItems.projectId, pid ?? -1)))
    .orderBy(asc(outfitItems.projectId), asc(outfitItems.sortOrder))
    .all()
}

/**
 * id → any row; name → global rows, then the current project's detached
 * copies (a copy keeps its original's name, so a global row wins).
 */
export function characterRef(ref: unknown, pid: number | null = null) {
  const byId = typeof ref === 'number' ? libraryCharacterRow(ref) : undefined
  if (byId) return byId
  const pool = scopedCharacters(pid)
  const hit = resolveRef('library character', ref, dedupeByName(pool))
  const row = libraryCharacterRow(hit.id)
  if (!row) throw new ToolError('Library character not found')
  return row
}

export function itemRef(ref: unknown, pid: number | null = null) {
  const byId = typeof ref === 'number' ? outfitItemRow(ref) : undefined
  if (byId) return byId
  const hit = resolveRef('outfit item', ref, dedupeByName(scopedItems(pid)))
  const row = outfitItemRow(hit.id)
  if (!row) throw new ToolError('Outfit item not found')
  return row
}

/** First row per name (global rows sort first). */
function dedupeByName<T extends { name: string }>(rows: Array<T>): Array<T> {
  const seen = new Set<string>()
  return rows.filter((r) => {
    const k = r.name.toLowerCase()
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/**
 * Thumbnail of a library character / outfit item / outfit preset: an image
 * linked to it (`image_library_links`), null = automatic.
 */
export function imageArg(
  v: unknown,
  link: { kind: 'character' | 'item' | 'preset'; refId: number },
  key = 'thumbnailImageId',
): number | null {
  if (v === null) return null
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0)
    throw new ToolError(`"${key}" must be an image id or null (= automatic)`)
  const linked = db
    .select({ id: imageLibraryLinks.imageId })
    .from(imageLibraryLinks)
    .where(
      and(
        eq(imageLibraryLinks.kind, link.kind),
        eq(imageLibraryLinks.refId, link.refId),
      ),
    )
    .orderBy(desc(imageLibraryLinks.imageId))
    .all()
  if (linked.some((r) => r.id === v)) return v
  throw unknownRef(
    `image id (an image linked to this ${link.kind === 'item' ? 'outfit item' : link.kind === 'preset' ? 'outfit preset' : 'library character'})`,
    v,
    linked.slice(0, 11).map((r) => ({ id: r.id, name: `image #${r.id}` })),
  )
}

export function idOrName(o: Obj, what: string) {
  const ref = o.id ?? o.name
  if (ref === undefined) throw new ToolError(`Pass the ${what} "id" or "name"`)
  return ref
}

export function assertFreeName(
  rows: Array<{ id: number; name: string }>,
  what: string,
  name: string,
  exceptId?: number,
) {
  const dup = rows.find((r) => r.name.toLowerCase() === name.toLowerCase())
  if (dup && dup.id !== exceptId)
    throw new ToolError(
      `A ${what} named "${dup.name}" already exists — pick another name`,
    )
}

/** `{characterId|itemId|characterName|itemName}` → owner. */
export function ownerArg(
  o: Obj | undefined,
  pid: number | null = null,
): {
  owner: Owner
  name: string
  kind: 'libraryCharacter' | 'outfitItem'
  href: string
} {
  if (!o)
    throw new ToolError(
      'Pass "owner": {characterId | characterName | itemId | itemName}',
    )
  if (o.characterId !== undefined || o.characterName !== undefined) {
    const c = characterRef(o.characterId ?? o.characterName, pid)
    return {
      owner: { characterId: c.id },
      name: c.name,
      kind: 'libraryCharacter',
      href: charHref(c.id),
    }
  }
  if (o.itemId !== undefined || o.itemName !== undefined) {
    const it = itemRef(o.itemId ?? o.itemName, pid)
    return {
      owner: { itemId: it.id },
      name: it.name,
      kind: 'outfitItem',
      href: itemHref(it.id),
    }
  }
  throw new ToolError(
    'Pass "owner": {characterId | characterName | itemId | itemName}',
  )
}

export function conditionsArg(v: unknown, axes: Array<NamedAxis>): Condition {
  const r = conditionsFromNames(v, axes)
  if (!r.ok) throw new ToolError(r.error)
  return r.conditions
}

export function areasArg(v: unknown): Array<number> {
  const r = areasFromNames(v, areaList())
  if (!r.ok) throw new ToolError(r.error)
  return r.ids
}

export function coverRulesArg(
  v: unknown,
  axes: Array<NamedAxis>,
): Array<CoverRule> {
  if (!Array.isArray(v))
    throw new ToolError('"coverRules" must be an array of {conditions, covers}')
  return v.map((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r))
      throw new ToolError(`coverRules[${i}] must be an object`)
    const ro = r as Obj
    const areaIds = areasArg(ro.covers)
    if (areaIds.length === 0)
      throw new ToolError(`coverRules[${i}].covers needs at least one area`)
    return { conditions: conditionsArg(ro.conditions, axes), areaIds }
  })
}


// ─── display ────────────────────────────────────────────────────────────────

export function condText(
  l: Locale,
  v: Json | undefined,
  axes: Array<NamedAxis>,
): string | null {
  if (v === undefined || v === null) return null
  const cond = parseCondition(v)
  if (Object.keys(cond).length === 0) return tr(l, '(always)', '(항상)')
  return JSON.stringify(conditionsToNames(cond, axes))
}

export function areaText(v: Json | undefined): string | null {
  if (v === undefined || v === null) return null
  const areas = areaList()
  const ids = parseIdList(v)
  return ids.length
    ? ids
        .map((id) => areas.find((a) => a.id === id)?.name ?? `#${id}`)
        .join(', ')
    : '–'
}

function coverRulesText(
  l: Locale,
  v: Json | undefined,
  axes: Array<NamedAxis>,
): string | null {
  if (v === undefined || v === null) return null
  const rules = parseCoverRules(v)
  if (rules.length === 0) return '–'
  return rules
    .map(
      (r) =>
        `${condText(l, toJson(r.conditions), axes)} → ${areaText(r.areaIds)}`,
    )
    .join('; ')
}

function variablesText(v: Json | undefined): string | null {
  if (v === undefined || v === null) return null
  const vars = parseVariables(v)
  return vars.length
    ? vars.map((x) => (x.default ? `${x.name}=${x.default}` : x.name)).join(', ')
    : '–'
}

/** `Bob {color=red}`; null = `(none)` */
function defaultHairText(l: Locale, v: Json | undefined): string | null {
  if (v === undefined) return null
  const e = parseHairEntry(v)
  if (!e) return tr(l, '(none)', '(없음)')
  const name = outfitItemRow(e.id)?.name ?? `#${e.id}`
  const vars = Object.entries(e.vars ?? {})
  return vars.length
    ? `${name} {${vars.map(([k, x]) => `${k}=${x}`).join(', ')}}`
    : name
}

/** Diff rows with conditions / areas rendered by name. */
export function partsEntries(
  l: Locale,
  before: Record<string, Json>,
  after: Record<string, Json>,
  axes: Array<NamedAxis>,
): Array<DiffEntry> {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
  return keys
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => {
      const cell = (v: Json | undefined) =>
        k === 'defaultHair'
          ? defaultHairText(l, v)
          : k === 'conditions'
          ? condText(l, v, axes)
          : k === 'areaIds'
            ? areaText(v)
            : k === 'coverRules'
              ? coverRulesText(l, v, axes)
              : k === 'variables'
                ? variablesText(v)
                : k === 'loras' && v != null
                  ? lorasText(parseLoras(JSON.stringify(v)))
                  : k === 'thumbnailImageId'
                    ? v == null
                      ? tr(l, '(automatic)', '(자동)')
                      : `#${String(v)}`
                    : k === 'index' && typeof v === 'number'
                      ? String(v + 1)
                      : v === undefined || v === null
              ? null
              : typeof v === 'string'
                ? v
                : JSON.stringify(v)
      return {
        label: fieldLabel(l, k),
        before: cell(before[k]),
        after: cell(after[k]),
      }
    })
}

export const short = (s: string) => (s.length > 40 ? `${s.slice(0, 39)}…` : s)

export function fragmentLabel(l: Locale, ownerName: string, text: string) {
  return `${kindLabel(l, 'fragment', short(text) || tr(l, '(empty)', '(빈 조각)'))} · ${ownerName}`
}

export function update(
  targetType: ChangeRecordInput['targetType'],
  id: number,
  label: string,
  l: Locale,
  keys: Array<string>,
  before: Record<string, Json>,
  after: Record<string, Json>,
): Array<ChangeRecordInput> {
  return keys.length
    ? [
        {
          targetType,
          targetId: String(id),
          targetLabel: changeLabel(
            label,
            keys.map((k) => fieldLabel(l, k)),
          ),
          op: 'update',
          before: pick(before, keys),
          after: pick(after, keys),
          undoable: true,
        },
      ]
    : []
}

export const noChange = (l: Locale) => tr(l, 'No change', '바뀌는 것 없음')

// ─── library characters ─────────────────────────────────────────────────────

const createLibraryCharacter = defineWriteTool({
  name: 'create_library_character',
  description:
    'Create a character in the global parts library (Characters page). Add its prompt pieces afterwards with add_fragments. Names are unique. Optional "defaultHair": a hair item (kind hair) the character wears unless an outfit or scene picks another hair.',
  parameters: schema(
    {
      name: S.str('Character name'),
      description: S.str('Optional description'),
      defaultHair: {
        anyOf: [{ type: 'null' }, HAIR_ENTRY_SCHEMA],
        description:
          'Default hair: a hair item name / id or {item, vars}; null = none',
      },
    },
    ['name'],
  ),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const name = reqName(o, 'name')
    assertFreeName(globalCharacters(), 'library character', name)
    const description = optText(o, 'description')
    const defaultHair =
      o.defaultHair == null
        ? null
        : hairEntryArg(o.defaultHair, libraryIn(null), null, 'defaultHair')
    const target = kindLabel(l, 'libraryCharacter', name)
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target,
        summary: description ?? '',
        href: '/characters',
      },
      entries: partsEntries(
        l,
        {},
        {
          name,
          ...(description && { description }),
          ...(defaultHair && { defaultHair: toJson(defaultHair) }),
        },
        [],
      ),
      run: async () => {
        const row = await libraryWrites.createLibraryCharacter({
          name,
          ...(description && { description }),
        })
        if (defaultHair)
          await libraryWrites.updateLibraryCharacter({
            id: row.id,
            defaultHair,
          })
        return {
          llm: { ok: true, libraryCharacterId: row.id, name: row.name },
          changes: [
            {
              targetType: 'library-character' as const,
              targetId: String(row.id),
              targetLabel: target,
              op: 'create' as const,
              before: null,
              after: {
                ...(libraryCharacterSnapshot(row.id) ?? {}),
                '#digest': ownerDigest('character', row.id),
              },
              undoable: true,
            },
          ],
        }
      },
    })
  },
})

const updateLibraryCharacter = defineWriteTool({
  name: 'update_library_character',
  description:
    'Change a library character (find it by "id" or "name"; "newName" renames): description, its LoRAs (REPLACES the list; ComfyUI only), default hair (a hair item worn unless an outfit or scene picks another hair; null = none) and thumbnail (an image id, null = automatic). Its fragments are changed with add_fragments / update_fragment / delete_fragment.',
  parameters: schema({
    id: S.int('Library character id'),
    name: S.str('Library character name (to find it)'),
    newName: S.str('New name'),
    description: S.str('New description ("" clears)'),
    loras: LORAS_SCHEMA,
    defaultHair: {
      anyOf: [{ type: 'null' }, HAIR_ENTRY_SCHEMA],
      description:
        'Default hair: a hair item name / id or {item, vars}; null = none. Variable values of the same item are kept unless "vars" changes them.',
    },
    thumbnailImageId: {
      type: ['integer', 'null'],
      description:
        'Id of an image linked to it (generated with it), shown as the thumbnail; null = automatic',
    },
  }),
  grade: 'write',
  planKind: 'library',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const c = characterRef(idOrName(o, 'library character'), pidOf(ctx))
    const next: Record<string, Json> = {}
    const newName = optName(o, 'newName')
    if (newName !== undefined) {
      assertFreeName(globalCharacters(), 'library character', newName, c.id)
      next.name = newName
    }
    const description = optText(o, 'description')
    if (description !== undefined) next.description = description || null
    if (o.loras !== undefined)
      next.loras = toJson(await lorasArg(o.loras, parseLoras(c.loras)))
    if (o.defaultHair !== undefined)
      next.defaultHair =
        o.defaultHair === null
          ? null
          : toJson(
              hairEntryArg(
                o.defaultHair,
                libraryIn(c.projectId),
                parseHairEntry(c.defaultHair),
                'defaultHair',
              ),
            )
    if (o.thumbnailImageId !== undefined)
      next.thumbnailImageId = imageArg(o.thumbnailImageId, {
        kind: 'character',
        refId: c.id,
      })
    if (Object.keys(next).length === 0)
      throw new ToolError(
        'Nothing to change: pass newName, description, loras, defaultHair or thumbnailImageId',
      )
    const cur = libraryCharacterSnapshot(c.id) ?? {}
    const keys = changedKeys(pick(cur, Object.keys(next)), next)
    const target = kindLabel(l, 'libraryCharacter', c.name)
    return {
      display: {
        verb: 'update' as const,
        target,
        summary: keys.map((k) => fieldLabel(l, k)).join(', '),
        href: charHref(c.id),
      },
      entries: partsEntries(l, pick(cur, keys), pick(next, keys), []),
      note: keys.length ? undefined : noChange(l),
      run: async () => {
        if (keys.length)
          await libraryWrites.updateLibraryCharacter({
            id: c.id,
            ...('name' in next &&
              keys.includes('name') && {
                name: String(next.name),
              }),
            ...(keys.includes('description') && {
              description: next.description as string | null,
            }),
            ...(keys.includes('loras') && {
              loras: parseLoras(JSON.stringify(next.loras)),
            }),
            ...(keys.includes('defaultHair') && {
              defaultHair: parseHairEntry(next.defaultHair),
            }),
            ...(keys.includes('thumbnailImageId') && {
              thumbnailImageId: next.thumbnailImageId as number | null,
            }),
          })
        return {
          llm: { ok: true, libraryCharacterId: c.id, changed: keys },
          changes: update(
            'library-character',
            c.id,
            target,
            l,
            keys,
            cur,
            next,
          ),
        }
      },
    }
  },
})

// ─── outfit items ───────────────────────────────────────────────────────────

const createOutfitItem = defineWriteTool({
  name: 'create_outfit_item',
  description: `Create an outfit item (clothing piece) in the global parts library. kind "hair" (fixed once created) makes a hair item: a character wears at most one hair (scene pick > hair in the scene outfit > hair in the default outfit > the library character's default hair), it never covers other items and its areas default to "Hair". Optional item-level "conditions" apply to all its fragments; "areas" are the body area names it occupies (for occlusion, e.g. ["Top"]). Add its prompt pieces afterwards with add_fragments. ${CONDITIONS_HELP}`,
  parameters: schema(
    {
      name: S.str('Item name'),
      description: S.str('Optional description'),
      kind: {
        type: 'string',
        enum: ['outfit', 'hair'],
        description: 'outfit (default) or hair; cannot be changed later',
      },
      conditions: {
        type: 'object',
        additionalProperties: { type: 'array', items: { type: 'string' } },
        description: 'Axis name → allowed value names',
      },
      areas: S.strs('Body area names, e.g. ["Top"]'),
    },
    ['name'],
  ),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const name = reqName(o, 'name')
    assertFreeName(globalItems(), 'outfit item', name)
    if (o.kind !== undefined && o.kind !== 'outfit' && o.kind !== 'hair')
      throw new ToolError('"kind" must be "outfit" or "hair"')
    const kind = o.kind === 'hair' ? 'hair' : 'outfit'
    const description = optText(o, 'description')
    const axes = axesFor()
    const conditions = conditionsArg(o.conditions, axes)
    // Hair without "areas": the write picks the "Hair" area
    const areaIds =
      kind === 'hair' && o.areas === undefined ? undefined : areasArg(o.areas)
    const target = kindLabel(l, kind === 'hair' ? 'hairItem' : 'outfitItem', name)
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target,
        summary: description ?? '',
        href: `/characters?tab=${kind === 'hair' ? 'hair' : 'outfits'}`,
      },
      entries: partsEntries(
        l,
        {},
        {
          name,
          ...(kind === 'hair' && { kind }),
          ...(description && { description }),
          ...(Object.keys(conditions).length && {
            conditions: toJson(conditions),
          }),
          ...(areaIds?.length && { areaIds }),
        },
        axes,
      ),
      run: async () => {
        const row = await libraryWrites.createOutfitItem({
          name,
          ...(description && { description }),
          kind,
          conditions,
          ...(areaIds !== undefined && { areaIds }),
        })
        return {
          llm: { ok: true, outfitItemId: row.id, name: row.name },
          changes: [
            {
              targetType: 'outfit-item' as const,
              targetId: String(row.id),
              targetLabel: target,
              op: 'create' as const,
              before: null,
              after: {
                ...(outfitItemSnapshot(row.id) ?? {}),
                '#digest': ownerDigest('item', row.id),
              },
              undoable: true,
            },
          ],
        }
      },
    })
  },
})

const updateOutfitItem = defineWriteTool({
  name: 'update_outfit_item',
  description: `Change an outfit item (find it by "id" or "name"): newName, description, item-level conditions (REPLACES them), areas (body area names, REPLACES them), coverRules (REPLACES them: when the item is worn over others and a rule's conditions pass, it hides items whose areas are all covered), variables (the full ordered list of {name, default}; leaving one out deletes it, a listed one without default keeps its default), renameVariables ({old: new}; @{var:…} tokens in its fragments and the values stored in outfits / presets follow), thumbnailImageId (image id, null = automatic). ${CONDITIONS_HELP}`,
  parameters: schema({
    id: S.int('Outfit item id'),
    name: S.str('Outfit item name (to find it)'),
    newName: S.str('New name'),
    description: S.str('New description ("" clears)'),
    conditions: {
      type: 'object',
      additionalProperties: { type: 'array', items: { type: 'string' } },
      description: 'Axis name → allowed value names ({} = always)',
    },
    areas: S.strs('Body area names'),
    coverRules: {
      type: 'array',
      description:
        'Cover rules: [{"conditions": {axis: [values]} ({} = always), "covers": [body area names]}]',
      items: {
        type: 'object',
        properties: {
          conditions: {
            type: 'object',
            additionalProperties: { type: 'array', items: { type: 'string' } },
          },
          covers: { type: 'array', items: { type: 'string' } },
        },
        required: ['covers'],
      },
    },
    variables: {
      type: 'array',
      description: 'Full ordered variable list',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          default: { type: 'string' },
        },
        required: ['name'],
      },
    },
    renameVariables: S.textMap('Old variable name → new name'),
    thumbnailImageId: {
      type: ['integer', 'null'],
      description:
        'Id of an image linked to it (generated with it), shown as the thumbnail; null = automatic',
    },
  }),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const it = itemRef(idOrName(o, 'outfit item'), pidOf(ctx))
    const axes = axesFor({ itemId: it.id })
    const next: Record<string, Json> = {}
    const newName = optName(o, 'newName')
    if (newName !== undefined) {
      assertFreeName(globalItems(), 'outfit item', newName, it.id)
      next.name = newName
    }
    const description = optText(o, 'description')
    if (description !== undefined) next.description = description || null
    if (o.conditions !== undefined)
      next.conditions = toJson(conditionsArg(o.conditions, axes))
    if (o.areas !== undefined) next.areaIds = areasArg(o.areas)
    if (o.coverRules !== undefined) {
      if (it.kind === 'hair')
        throw new ToolError(
          `"${it.name}" is a hair item: hair items never cover other items (no cover rules)`,
        )
      next.coverRules = toJson(coverRulesArg(o.coverRules, axes))
    }
    let renames: Array<{ from: string; to: string }> = []
    if (o.variables !== undefined || o.renameVariables !== undefined) {
      if (o.variables !== undefined && !Array.isArray(o.variables))
        throw new ToolError('"variables" must be an array of {name, default}')
      if (
        o.renameVariables !== undefined &&
        (o.renameVariables === null || typeof o.renameVariables !== 'object')
      )
        throw new ToolError('"renameVariables" must be an object old → new')
      const plan = planVariables(parseVariables(it.variables), {
        ...(Array.isArray(o.variables) && {
          variables: o.variables as Array<{ name: string; default?: string }>,
        }),
        ...(o.renameVariables !== undefined && {
          renames: o.renameVariables as Record<string, string>,
        }),
      })
      if (!plan.ok) throw new ToolError(plan.error)
      renames = plan.renames
      next.variables = toJson(plan.variables)
    }
    if (o.thumbnailImageId !== undefined)
      next.thumbnailImageId = imageArg(o.thumbnailImageId, {
        kind: 'item',
        refId: it.id,
      })
    if (Object.keys(next).length === 0)
      throw new ToolError(
        'Nothing to change: pass newName, description, conditions, areas, coverRules, variables, renameVariables or thumbnailImageId',
      )
    const cur = outfitItemSnapshot(it.id) ?? {}
    const keys = changedKeys(pick(cur, Object.keys(next)), next)
    const target = kindLabel(l, 'outfitItem', it.name)
    const renameRows: Array<DiffEntry> = renames.map((r) => ({
      label: `${fieldLabel(l, 'variables')} · ${tr(l, 'rename', '이름 변경')}`,
      before: r.from,
      after: r.to,
    }))
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: keys.map((k) => fieldLabel(l, k)).join(', '),
        href: itemHref(it.id),
      },
      entries: [
        ...renameRows,
        ...partsEntries(l, pick(cur, keys), pick(next, keys), axes),
      ],
      note: keys.length ? undefined : noChange(l),
      run: async () => {
        if (keys.length)
          await libraryWrites.updateOutfitItem({
            id: it.id,
            ...(renames.length > 0 && { renames }),
            ...(keys.includes('coverRules') && {
              coverRules: parseCoverRules(next.coverRules),
            }),
            ...(keys.includes('variables') && {
              variables: parseVariables(next.variables),
            }),
            ...(keys.includes('thumbnailImageId') && {
              thumbnailImageId: next.thumbnailImageId as number | null,
            }),
            ...(keys.includes('name') && { name: String(next.name) }),
            ...(keys.includes('description') && {
              description: next.description as string | null,
            }),
            ...(keys.includes('conditions') && {
              conditions: parseCondition(next.conditions),
            }),
            ...(keys.includes('areaIds') && {
              areaIds: parseIdList(next.areaIds),
            }),
          })
        const changes = update('outfit-item', it.id, target, l, keys, cur, next)
        // Undo renames back (tokens + stored values) before the old list
        if (renames.length && changes[0]) {
          changes[0].before = {
            ...(changes[0].before as Record<string, Json>),
            '#renames': renames.map((r) => ({ from: r.to, to: r.from })),
          }
          changes[0].after = {
            ...(changes[0].after as Record<string, Json>),
            '#renames': renames.map((r) => ({ from: r.from, to: r.to })),
          }
        }
        return {
          llm: { ok: true, outfitItemId: it.id, changed: keys, renamed: renames },
          changes,
          // stored variable values of outfits / presets follow a rename
          broadcast: [
            { type: 'outfit-item' as const, id: String(it.id) },
            ...(renames.length && ctx.screen?.projectId
              ? [{ type: 'project' as const, id: String(ctx.screen.projectId) }]
              : []),
          ],
        }
      },
    })
  },
})

// ─── fragments ──────────────────────────────────────────────────────────────

const addFragments = defineWriteTool({
  name: 'add_fragments',
  description: `Add prompt pieces (fragments) to a library character or an outfit item, in order — appended, or inserted at "index" (0 = first). Each fragment: "text" (prompt tags), optional "conditions", optional "areas" (outfit items only: body area names this piece covers; empty = the item's areas). ${CONDITIONS_HELP}`,
  parameters: schema(
    {
      owner: {
        type: 'object',
        description:
          'Exactly one of characterId, characterName, itemId, itemName',
        properties: {
          characterId: S.int('Library character id'),
          characterName: S.str('Library character name'),
          itemId: S.int('Outfit item id'),
          itemName: S.str('Outfit item name'),
        },
      },
      fragments: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            text: S.str('Prompt text of the piece'),
            conditions: {
              type: 'object',
              additionalProperties: {
                type: 'array',
                items: { type: 'string' },
              },
              description:
                'Axis name → allowed value names, e.g. {"View": ["Back"]}; {} = always',
            },
            areas: S.strs('Body area names (outfit items only)'),
          },
          required: ['text'],
        },
      },
      index: S.int('Insert position (0 = first; omit = append)'),
    },
    ['owner', 'fragments'],
  ),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const { owner, name, kind, href } = ownerArg(objArg(o, 'owner'), pidOf(ctx))
    const index = o.index === undefined ? undefined : reqInt(o, 'index')
    const raw = o.fragments
    if (!Array.isArray(raw) || raw.length === 0)
      throw new ToolError('"fragments" must be a non-empty array')
    const axes = axesFor(owner)
    const list = raw.map((f, i) => {
      if (!f || typeof f !== 'object' || Array.isArray(f))
        throw new ToolError(`fragments[${i}] must be an object`)
      const fo = f as Obj
      if (typeof fo.text !== 'string')
        throw new ToolError(`fragments[${i}].text must be a string`)
      if (owner.characterId != null && fo.areas !== undefined)
        throw new ToolError(
          `fragments[${i}]: "areas" is only for outfit item fragments`,
        )
      return {
        text: fo.text,
        conditions: conditionsArg(fo.conditions, axes),
        areaIds: areasArg(fo.areas),
      }
    })
    const ownerLabel = kindLabel(l, kind, name)
    const entries: Array<DiffEntry> = list.map((f, i) => ({
      label: `${tr(l, 'Fragment', '조각')} ${i + 1}`,
      before: null,
      after:
        `${f.text}  ·  ${condText(l, toJson(f.conditions), axes)}` +
        (f.areaIds.length ? `  ·  ${areaText(f.areaIds)}` : ''),
    }))
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target: ownerLabel,
        summary: tr(
          l,
          `${list.length} fragment${list.length === 1 ? '' : 's'}`,
          `조각 ${list.length}개`,
        ),
        href,
      },
      entries,
      run: async () => {
        const changes: Array<ChangeRecordInput> = []
        const ids: Array<number> = []
        for (const f of list) {
          const row = await libraryWrites.createFragment({
            ...owner,
            text: f.text,
            conditions: f.conditions,
            areaIds: f.areaIds,
          })
          ids.push(row.id)
          changes.push({
            targetType: 'fragment',
            targetId: String(row.id),
            targetLabel: fragmentLabel(l, name, f.text),
            op: 'create',
            before: null,
            after: fragmentSnapshot(row.id),
            undoable: true,
          })
        }
        if (index !== undefined && ids.length) {
          const first = fragmentRow(ids[0])
          if (first)
            await libraryWrites.reorderFragments({
              ids: insertAt(siblingIds(first), ids, index),
            })
        }
        return {
          llm: { ok: true, fragmentIds: ids },
          changes,
          broadcast: [
            ...changes.map((c) => ({
              type: 'fragment' as const,
              id: c.targetId,
            })),
            owner.characterId != null
              ? {
                  type: 'library-character' as const,
                  id: String(owner.characterId),
                }
              : { type: 'outfit-item' as const, id: String(owner.itemId) },
          ],
        }
      },
    })
  },
})

function fragmentArg(o: Obj) {
  const id = reqInt(o, 'fragmentId')
  const f = fragmentRow(id)
  if (!f)
    throw new ToolError(
      `Unknown fragment ${id}. Read the owner with get_library_character / get_outfit_item to see fragment ids.`,
    )
  const ownerName =
    f.characterId != null
      ? (libraryCharacterRow(f.characterId)?.name ?? '?')
      : (outfitItemRow(f.itemId as number)?.name ?? '?')
  const owner: Owner =
    f.characterId != null
      ? { characterId: f.characterId }
      : { itemId: f.itemId as number }
  return { f, owner, ownerName }
}

const updateFragment = defineWriteTool({
  name: 'update_fragment',
  description: `Change one fragment (by "fragmentId"): text, conditions (REPLACES them), areas (outfit item fragments only, REPLACES them), index (move it; 0 = first). ${CONDITIONS_HELP}`,
  parameters: schema(
    {
      fragmentId: S.int('Fragment id'),
      text: S.str('New prompt text'),
      conditions: {
        type: 'object',
        additionalProperties: { type: 'array', items: { type: 'string' } },
        description: 'Axis name → allowed value names ({} = always)',
      },
      areas: S.strs('Body area names (outfit item fragments only)'),
      index: S.int('New position among its owner\'s fragments (0 = first)'),
    },
    ['fragmentId'],
  ),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const { f, owner, ownerName } = fragmentArg(o)
    const axes = axesFor(owner)
    const next: Record<string, Json> = {}
    const text = optText(o, 'text')
    if (text !== undefined) next.text = text
    if (o.conditions !== undefined)
      next.conditions = toJson(conditionsArg(o.conditions, axes))
    if (o.areas !== undefined) {
      if (owner.characterId != null)
        throw new ToolError('"areas" is only for outfit item fragments')
      next.areaIds = areasArg(o.areas)
    }
    if (o.index !== undefined) {
      const order = insertAt(siblingIds(f), [f.id], reqInt(o, 'index'))
      next.index = order.indexOf(f.id)
    }
    if (Object.keys(next).length === 0)
      throw new ToolError(
        'Nothing to change: pass text, conditions, areas or index',
      )
    const cur = fragmentSnapshotWithIndex(f.id) ?? {}
    const keys = changedKeys(pick(cur, Object.keys(next)), next)
    const target = fragmentLabel(l, ownerName, f.text ?? '')
    return Promise.resolve({
      display: {
        verb: 'update' as const,
        target,
        summary: keys.map((k) => fieldLabel(l, k)).join(', '),
        href:
          owner.characterId != null
            ? charHref(owner.characterId)
            : itemHref(owner.itemId as number),
      },
      entries: partsEntries(l, pick(cur, keys), pick(next, keys), axes),
      note: keys.length ? undefined : noChange(l),
      run: async () => {
        if (keys.length)
          await libraryWrites.updateFragment({
            id: f.id,
            ...(keys.includes('text') && { text: String(next.text) }),
            ...(keys.includes('conditions') && {
              conditions: parseCondition(next.conditions),
            }),
            ...(keys.includes('areaIds') && {
              areaIds: parseIdList(next.areaIds),
            }),
          })
        if (keys.includes('index'))
          await libraryWrites.reorderFragments({
            ids: insertAt(siblingIds(f), [f.id], next.index as number),
          })
        return {
          llm: { ok: true, fragmentId: f.id, changed: keys },
          changes: update('fragment', f.id, target, l, keys, cur, next),
        }
      },
    })
  },
})

const deleteFragment = defineWriteTool({
  name: 'delete_fragment',
  description:
    'Delete one fragment (by "fragmentId") from a library character or outfit item. Can be undone (text, conditions, areas and position come back).',
  parameters: schema({ fragmentId: S.int('Fragment id') }, ['fragmentId']),
  grade: 'delete',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const { f, owner, ownerName } = fragmentArg(o)
    const axes = axesFor(owner)
    const cur = fragmentSnapshot(f.id) ?? {}
    const target = fragmentLabel(l, ownerName, f.text ?? '')
    return Promise.resolve({
      display: {
        verb: 'delete' as const,
        target,
        summary: short(f.text ?? ''),
        href:
          owner.characterId != null
            ? charHref(owner.characterId)
            : itemHref(owner.itemId as number),
      },
      entries: partsEntries(l, cur, {}, axes),
      run: async () => {
        const before = fragmentFull(f.id)
        await libraryWrites.deleteFragment(f.id)
        return {
          llm: { ok: true, deleted: f.id },
          changes: [
            {
              targetType: 'fragment' as const,
              targetId: String(f.id),
              targetLabel: target,
              op: 'delete' as const,
              before,
              after: null,
              undoable: true,
            },
          ],
          broadcast: [
            { type: 'fragment' as const, id: String(f.id) },
            owner.characterId != null
              ? {
                  type: 'library-character' as const,
                  id: String(owner.characterId),
                }
              : { type: 'outfit-item' as const, id: String(owner.itemId) },
          ],
        }
      },
    })
  },
})

// ─── axis values ────────────────────────────────────────────────────────────

const addAxisValue = defineWriteTool({
  name: 'add_axis_value',
  description:
    'Add a value to an axis (e.g. "Three-quarter" to View). "axis" is the axis id or name; for a local axis of a library character / outfit item also pass "owner" ({characterName | characterId | itemName | itemId}). The first value of an axis stays its default.',
  parameters: schema(
    {
      axis: S.idOrName('Axis id or name'),
      owner: {
        type: 'object',
        description: 'Owner of a local axis (omit for global axes)',
        properties: {
          characterId: S.int('Library character id'),
          characterName: S.str('Library character name'),
          itemId: S.int('Outfit item id'),
          itemName: S.str('Outfit item name'),
        },
      },
      value: S.str('New value name'),
    },
    ['axis', 'value'],
  ),
  grade: 'write',
  planKind: 'library',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const value = reqName(o, 'value')
    const ownerObj = objArg(o, 'owner')
    const owner = ownerObj ? ownerArg(ownerObj, pidOf(ctx)).owner : undefined
    const axes = axesFor(owner)
    let axis: NamedAxis | undefined
    if (typeof o.axis === 'number') {
      const row = db
        .select()
        .from(libraryAxes)
        .all()
        .find((a) => a.id === o.axis)
      if (row)
        axis = axesFor({
          characterId: row.ownerCharacterId ?? undefined,
          itemId: row.ownerItemId ?? undefined,
        }).find((a) => a.id === row.id)
    } else if (typeof o.axis === 'string') {
      axis = findAxis(o.axis, axes)
    }
    if (!axis)
      throw new ToolError(
        `Unknown axis ${JSON.stringify(o.axis)}. Valid axes: ${
          axes.map((a) => `${a.id}: ${a.name}`).join(', ') || '(none)'
        }`,
      )
    const ax = axis
    if (ax.values.some((v) => v.name.toLowerCase() === value.toLowerCase()))
      throw new ToolError(
        `Axis "${ax.name}" already has a value "${value}". Values: ${ax.values
          .map((v) => v.name)
          .join(', ')}`,
      )
    const target = kindLabel(l, 'axisValue', `${ax.name} · ${value}`)
    return Promise.resolve({
      display: {
        verb: 'create' as const,
        target,
        summary: ax.name,
        href: '/characters?tab=axes',
      },
      entries: [
        {
          label: ax.name,
          before: ax.values.map((v) => v.name).join(', '),
          after: [...ax.values.map((v) => v.name), value].join(', '),
        },
      ],
      run: async () => {
        const row = await libraryWrites.createAxisValue({
          axisId: ax.id,
          name: value,
        })
        return {
          llm: { ok: true, axisId: ax.id, valueId: row.id, name: row.name },
          changes: [
            {
              targetType: 'axis-value' as const,
              targetId: String(row.id),
              targetLabel: target,
              op: 'create' as const,
              before: null,
              after: axisValueSnapshot(row.id),
              undoable: true,
            },
          ],
        }
      },
    })
  },
})

export const PARTS_WRITE_TOOLS: Array<WriteTool> = [
  createLibraryCharacter,
  updateLibraryCharacter,
  createOutfitItem,
  updateOutfitItem,
  addFragments,
  updateFragment,
  deleteFragment,
  addAxisValue,
]
