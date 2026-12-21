/**
 * Write tools — Quick Generate state (Task 7). The state lives in the open
 * browser tab (localStorage), so every tool asks the tab through the client
 * channel (`requestClientAction`; no tab → ToolError `no-tab`). Names of
 * styles / library characters / outfit items / axes are resolved to ids here.
 * Undo adapter `quick` (targetId = JSON of the touched fields) in
 * `../undo/library-text-adapters.ts`.
 */
import { loadLibraryData } from '../../parts'
import { requestClientAction } from '../client-channel'
import {
  CHARACTER_HAIR_SCHEMA,
  CHARACTER_OUTFIT_SCHEMA,
  LORAS_SCHEMA,
  axesArg,
  isHairItem,
  localAxesOf,
  lorasArg,
  lorasText,
  outfitArg,
  outfitWithHairArg,
} from './parts-common'
import { AXES_SCHEMA, partsDiff } from './slot-parts'
import {
  S,
  cellText,
  defineWriteTool,
  diffEntries,
  fieldLabel,
  localeOf,
  objArg,
  optInt,
  optName,
  optText,
  reqName,
  resolveRef,
  schema,
  strList,
  textMap,
  toJson,
  tr,
} from './write-helpers'
import { styleChoiceArg } from './write-project'
import { ToolError } from './types'
import type { DiffEntry, Json, Locale, Obj } from './write-helpers'
import type { WriteTool } from './write-types'
import type {
  ClientAction,
  QuickCharacterInput,
  QuickCharacterPatch,
  QuickFields,
  QuickSnapshot,
} from '@/lib/agent/client-actions'
import type { AxisValues, OutfitEntry } from '@/lib/character-parts'
import type { JsonValue } from '@/lib/agent/types'
import type { LoraEntry } from '@/lib/loras'
import { parseOutfitEntries } from '@/lib/character-parts'
import { parseLoras } from '@/lib/loras'
import { splitHair } from '@/lib/hair'
import { PARAMETER_KEYS, quickFieldsOf } from '@/lib/agent/client-actions'
import { parsePositionSpec } from '@/lib/character-positions'

const QUICK = 'Quick Generate'
/** Raw parameter keys (style and LoRAs have their own arguments). */
const QUICK_PARAM_KEYS = PARAMETER_KEYS.filter(
  (k) => k !== 'style' && k !== 'loras',
)
const HREF = '/generate'

async function readQuick(fields: QuickFields): Promise<QuickSnapshot> {
  const { after } = await requestClientAction({ type: 'quick.read', fields })
  return (after ?? {}) as QuickSnapshot
}

/** Run one action and record it as one `quick` change. */
async function runQuick(action: ClientAction, label: string, llm: unknown) {
  const res = await requestClientAction(action)
  const after = (res.after ?? {}) as QuickSnapshot
  return {
    llm,
    changes: [
      {
        targetType: 'quick' as const,
        targetId: JSON.stringify(quickFieldsOf(after)),
        targetLabel: label,
        op: 'update' as const,
        before: res.before,
        after: res.after,
        undoable: true,
      },
    ],
    broadcast: [{ type: 'quick' as const }],
  }
}

// ─── name resolution ────────────────────────────────────────────────────────

function globalLibrary() {
  return loadLibraryData(null)
}

function libraryCharacterId(ref: unknown): number | null {
  if (ref === null) return null
  const lib = globalLibrary()
  return resolveRef('library character', ref, lib.characters).id
}


function globalAxisIds(names: Record<string, string>): Record<string, number> {
  const globals = globalLibrary().axes.filter(
    (a) => a.ownerCharacterId === null && a.ownerItemId === null,
  )
  const out: Record<string, number> = {}
  for (const [axisName, valueName] of Object.entries(names)) {
    const axis = resolveRef('global axis', axisName, globals)
    out[String(axis.id)] = resolveRef(
      `value of axis ${axis.name}`,
      valueName,
      axis.values,
    ).id
  }
  return out
}

interface QChar {
  name?: string
  prompt?: string
  negative?: string
  libraryCharacterId?: number | null
  outfit?: Array<OutfitEntry>
  axisValues?: AxisValues
  loras?: Array<LoraEntry>
}

/** Flat parts view of a Quick character (for diffs). */
function partsFlat(c: QChar | null): Record<string, Json> {
  if (!c) return {}
  const out: Record<string, Json> = {
    libraryCharacterId: c.libraryCharacterId ?? null,
    outfit: toJson(parseOutfitEntries(JSON.stringify(c.outfit ?? []))),
    loras: toJson(parseLoras(JSON.stringify(c.loras ?? []))),
  }
  for (const [k, v] of Object.entries(c.axisValues ?? {}))
    out[`axisValues.${k}`] = v
  return out
}

/**
 * Parts args of a Quick character (global library only): libraryCharacter,
 * outfit (variable values kept unless changed), axes (local axes of the
 * linked character / outfit items; null clears), loras.
 */
async function quickPartsArgs(o: Obj, cur: QChar | null) {
  const lib = globalLibrary()
  const patch: QuickCharacterPatch = {}
  let linked = cur?.libraryCharacterId ?? null
  if (o.libraryCharacter !== undefined) {
    linked = libraryCharacterId(o.libraryCharacter)
    patch.libraryCharacterId = linked
  }
  let outfit = parseOutfitEntries(JSON.stringify(cur?.outfit ?? []))
  if (o.outfit !== undefined) {
    outfit = outfitArg(o.outfit, lib, outfit, 'outfit', {
      keepHairFrom: outfit,
    })
    patch.outfit = outfit
  }
  if (o.hair !== undefined) {
    outfit = outfitWithHairArg(o.hair, lib, outfit)
    patch.outfit = outfit
  }
  if (o.axes !== undefined) {
    // + local axes of the hair that applies (outfit hair, else the linked
    // character's default hair)
    const isHair = (id: number) => isHairItem(lib, id)
    const libHair = lib.characters.find((x) => x.id === linked)?.defaultHair
    const split = splitHair(outfit, isHair)
    const hair = split.hair ?? libHair ?? null
    const local = localAxesOf(lib, linked, [
      ...(hair ? [hair] : []),
      ...split.outfit,
    ])
    if (local.length === 0)
      throw new ToolError(
        'This character has no local axes (they come from its linked library character and outfit items). Global axes like View are set with quick_update globalAxes.',
      )
    const { set, unset } = axesArg(o.axes, local)
    const next: AxisValues = { ...(cur?.axisValues ?? {}), ...set }
    for (const id of unset) delete next[id]
    patch.axisValues = next
  }
  if (o.loras !== undefined)
    patch.loras = await lorasArg(
      o.loras,
      parseLoras(JSON.stringify(cur?.loras ?? [])),
    )
  return { patch, lib }
}

/** `index` or `name` → index into the tab's characters. */
function characterIndex(o: Obj, chars: Array<QChar>): number {
  const list = chars.map((c, i) => ({ id: i, name: c.name ?? `#${i}` }))
  const ref = o.index ?? o.name
  if (ref === undefined)
    throw new ToolError('Pass the character "index" (0-based) or "name"')
  return resolveRef('Quick Generate character', ref, list).id
}

function charDiff(
  l: Locale,
  before: QChar | null,
  after: QChar | null,
): Array<DiffEntry> {
  const b: Record<string, Json> = {}
  const a: Record<string, Json> = {}
  for (const k of ['name', 'prompt', 'negative'] as const) {
    if (before) b[k] = before[k] ?? ''
    if (after) a[k] = after[k] ?? ''
  }
  const lib = globalLibrary()
  const pb = partsFlat(before)
  const pa = partsFlat(after)
  // a new / removed character shows only the parts it has
  const drop = (m: Record<string, Json>) =>
    Object.fromEntries(
      Object.entries(m).filter(
        ([, v]) => v !== null && !(Array.isArray(v) && v.length === 0),
      ),
    )
  return [
    ...diffEntries(l, b, a),
    ...partsDiff(l, before ? pb : {}, after ? (before ? pa : drop(pa)) : {}, lib),
  ].map((e) => ({
    ...e,
    label: `${tr(l, 'Character', '캐릭터')} · ${e.label}`,
  }))
}

// ─── tools ──────────────────────────────────────────────────────────────────

const STYLE_SCHEMA = {
  type: 'object',
  description:
    'Style choice: {"mode":"none"} | {"mode":"single","styles":["Watercolor"]} | {"mode":"multi","styles":[…],"pick":"random"|"sequential"}',
  properties: {
    mode: { type: 'string', enum: ['none', 'single', 'multi'] },
    styles: { type: 'array', items: { type: ['integer', 'string'] } },
    pick: { type: 'string', enum: ['random', 'sequential'] },
  },
  required: ['mode'],
}

const quickUpdate = defineWriteTool({
  name: 'quick_update',
  description: `Change Quick Generate (/generate) values in the user's open app tab: generalPrompt / negativePrompt (REPLACE the text), parameters {set, unset} (keys: ${QUICK_PARAM_KEYS.join(', ')}), style (style choice by name), loras (Quick LoRAs, REPLACES the list; ComfyUI only), globalAxes {axisName: valueName} (e.g. {"View": "Back"}), count (how many images Generate makes, 1–100). Needs an open app tab.`,
  parameters: schema({
    generalPrompt: S.str('Full new prompt'),
    negativePrompt: S.str('Full new negative'),
    parameters: {
      type: 'object',
      properties: {
        set: { type: 'object' },
        unset: S.strs('Parameter keys to remove'),
      },
    },
    style: STYLE_SCHEMA,
    loras: LORAS_SCHEMA,
    globalAxes: S.textMap('global axis name → value name'),
    count: S.int('Number of images Generate makes (1–100)'),
  }),
  grade: 'write',
  planKind: 'quick',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const action: Extract<ClientAction, { type: 'quick.update' }> = {
      type: 'quick.update',
    }
    const set: { generalPrompt?: string; negativePrompt?: string } = {}
    const gp = optText(o, 'generalPrompt')
    const np = optText(o, 'negativePrompt')
    if (gp !== undefined) set.generalPrompt = gp
    if (np !== undefined) set.negativePrompt = np
    if (Object.keys(set).length) action.set = set
    const p = objArg(o, 'parameters')
    if (p) {
      const pset = objArg(p, 'set') ?? {}
      const unset = strList(p, 'unset') ?? []
      for (const k of [...Object.keys(pset), ...unset])
        if (!(QUICK_PARAM_KEYS as ReadonlyArray<string>).includes(k))
          throw new ToolError(
            k === 'style'
              ? 'Use the "style" argument for the style choice'
              : k === 'loras'
                ? 'Use the "loras" argument for LoRAs'
                : `Unknown parameter "${k}". Allowed: ${QUICK_PARAM_KEYS.join(', ')}`,
          )
      action.parameters = {
        set: toJson(pset) as Record<string, JsonValue>,
        unset,
      }
    }
    const st = objArg(o, 'style')
    if (st) action.style = styleChoiceArg(st)
    if (o.loras !== undefined) {
      const curLoras = await readQuick({ parameters: ['loras'] })
      const list = await lorasArg(
        o.loras,
        parseLoras(JSON.stringify(curLoras.parameters?.loras ?? [])),
      )
      action.parameters = {
        set: {
          ...(action.parameters?.set ?? {}),
          ...(list.length && { loras: toJson(list) }),
        },
        unset: [...(action.parameters?.unset ?? []), ...(list.length ? [] : ['loras'])],
      }
    }
    const axes = textMap(o, 'globalAxes')
    if (Object.keys(axes).length) action.globalAxisValues = globalAxisIds(axes)
    const count = optInt(o, 'count')
    if (count !== undefined) {
      if (count < 1 || count > 100) throw new ToolError('"count" must be 1–100')
      action.count = count
    }
    const fields: QuickFields = {
      ...(set.generalPrompt !== undefined && { generalPrompt: true }),
      ...(set.negativePrompt !== undefined && { negativePrompt: true }),
      ...((action.parameters || action.style) && {
        parameters: [
          ...Object.keys(action.parameters?.set ?? {}),
          ...(action.parameters?.unset ?? []),
          ...(action.style ? ['style'] : []),
        ],
      }),
      ...(action.globalAxisValues && { globalAxisValues: true }),
      ...(action.count !== undefined && { count: true }),
    }
    if (Object.keys(fields).length === 0)
      throw new ToolError(
        'Nothing to change: pass generalPrompt, negativePrompt, parameters, style, globalAxes or count',
      )
    const cur = await readQuick(fields)
    const entries: Array<DiffEntry> = []
    if (set.generalPrompt !== undefined)
      entries.push({
        label: fieldLabel(l, 'generalPrompt'),
        before: cur.generalPrompt ?? '',
        after: set.generalPrompt,
      })
    if (set.negativePrompt !== undefined)
      entries.push({
        label: fieldLabel(l, 'negativePrompt'),
        before: cur.negativePrompt ?? '',
        after: set.negativePrompt,
      })
    for (const k of fields.parameters ?? []) {
      if (k === 'loras') {
        const nextLoras = action.parameters?.set?.loras
        entries.push({
          label: fieldLabel(l, 'loras'),
          before: lorasText(parseLoras(JSON.stringify(cur.parameters?.loras ?? []))),
          after: lorasText(parseLoras(JSON.stringify(nextLoras ?? []))),
        })
        continue
      }
      const next =
        k === 'style'
          ? toJson(action.style)
          : (action.parameters?.unset ?? []).includes(k)
            ? null
            : (action.parameters?.set?.[k] ?? null)
      entries.push({
        label: fieldLabel(l, `parameters.${k}`),
        before: cellText(cur.parameters?.[k]),
        after: cellText(next),
      })
    }
    if (action.globalAxisValues)
      entries.push({
        label: fieldLabel(l, 'globalAxisValues'),
        before: cellText(cur.globalAxisValues),
        after: Object.entries(axes)
          .map(([a, v]) => `${a}: ${v}`)
          .join(', '),
      })
    if (action.count !== undefined)
      entries.push({
        label: fieldLabel(l, 'count'),
        before: cellText(cur.count),
        after: String(action.count),
      })
    const summary = entries.map((e) => e.label).join(', ')
    return {
      display: { verb: 'update' as const, target: QUICK, summary, href: HREF },
      entries,
      run: () =>
        runQuick(action, `${QUICK} · ${summary}`, {
          ok: true,
          changed: entries.map((e) => e.label),
        }),
    }
  },
})

const POSITION_SCHEMA = {
  type: ['object', 'null'],
  description:
    'Position: {"mode":"ai"} | {"mode":"random"} | {"mode":"fixed","x":0–1,"y":0–1}; null = AI',
  properties: {
    mode: { type: 'string', enum: ['ai', 'random', 'fixed'] },
    x: { type: 'number' },
    y: { type: 'number' },
  },
}

const POSITION_SCHEMA_Q = POSITION_SCHEMA

const quickAddCharacter = defineWriteTool({
  name: 'quick_add_character',
  description:
    "Add a character to Quick Generate in the user's open app tab. libraryCharacter (name or id) links a character-parts library character (its fragments are added to the prompt); outfit, hair, axes (local axes of the linked character / outfit items) and loras as in quick_update_character; position.",
  parameters: schema(
    {
      name: S.str('Character name'),
      prompt: S.str('Character prompt'),
      negative: S.str('Character negative'),
      position: POSITION_SCHEMA_Q,
      libraryCharacter: S.idOrName('Library character name or id'),
      outfit: CHARACTER_OUTFIT_SCHEMA,
      hair: CHARACTER_HAIR_SCHEMA,
      axes: AXES_SCHEMA,
      loras: LORAS_SCHEMA,
    },
    ['name'],
  ),
  grade: 'write',
  planKind: 'quick',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const character: QuickCharacterInput = { name: reqName(o, 'name') }
    const prompt = optText(o, 'prompt')
    const negative = optText(o, 'negative')
    if (prompt !== undefined) character.prompt = prompt
    if (negative !== undefined) character.negative = negative
    if (o.position !== undefined && o.position !== null) {
      const pos = parsePositionSpec(o.position)
      if (!pos) throw new ToolError('Invalid position')
      character.position = pos
    }
    const { patch } = await quickPartsArgs(
      o.libraryCharacter === null ? { ...o, libraryCharacter: undefined } : o,
      null,
    )
    if (patch.libraryCharacterId != null)
      character.libraryCharacterId = patch.libraryCharacterId
    if (patch.outfit) character.outfit = patch.outfit
    if (patch.axisValues) character.axisValues = patch.axisValues
    if (patch.loras) character.loras = patch.loras
    const target = `${QUICK} · ${tr(l, 'Character', '캐릭터')} "${character.name}"`
    return {
      display: {
        verb: 'create' as const,
        target,
        summary: '',
        href: HREF,
      },
      entries: charDiff(l, null, character),
      run: () =>
        runQuick({ type: 'quick.character.add', character }, target, {
          ok: true,
          added: character.name,
        }),
    }
  },
})

const quickUpdateCharacter = defineWriteTool({
  name: 'quick_update_character',
  description:
    "Change a Quick Generate character (find it by 0-based index or name) in the user's open app tab: name, prompt, negative (REPLACE the text), position, libraryCharacter (name/id, null = unlink), outfit (REPLACES the list, inner → outer; variable values of items already in it are kept unless \"vars\" changes them; a list without a hair item keeps the current hair), hair (a hair item, or null to remove it), axes (local axes of the linked character / outfit items: {axis: value}, null = default), loras (REPLACES the list).",
  parameters: schema({
    index: S.int('0-based character index'),
    name: S.str('Character name (to find it)'),
    newName: S.str('New name'),
    prompt: S.str('Full new prompt'),
    negative: S.str('Full new negative'),
    position: POSITION_SCHEMA,
    libraryCharacter: {
      type: ['integer', 'string', 'null'],
      description: 'Library character name/id; null = unlink',
    },
    outfit: CHARACTER_OUTFIT_SCHEMA,
    hair: CHARACTER_HAIR_SCHEMA,
    axes: AXES_SCHEMA,
    loras: LORAS_SCHEMA,
  }),
  grade: 'write',
  planKind: 'quick',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const cur = await readQuick({ characters: true })
    const chars = (cur.characters ?? []) as Array<QChar>
    const index = characterIndex(o, chars)
    const patch: QuickCharacterPatch = {}
    const newName = optName(o, 'newName')
    if (newName !== undefined) patch.name = newName
    const prompt = optText(o, 'prompt')
    const negative = optText(o, 'negative')
    if (prompt !== undefined) patch.prompt = prompt
    if (negative !== undefined) patch.negative = negative
    if (o.position !== undefined) {
      if (o.position === null) patch.position = null
      else {
        const p = parsePositionSpec(o.position)
        if (!p) throw new ToolError('Invalid position')
        patch.position = p
      }
    }
    const before = chars[index]
    const parts = await quickPartsArgs(o, before)
    Object.assign(patch, parts.patch)
    if (Object.keys(patch).length === 0)
      throw new ToolError('Nothing to change')
    const after: QChar = {
      ...before,
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.prompt !== undefined && { prompt: patch.prompt }),
      ...(patch.negative !== undefined && { negative: patch.negative }),
      ...(patch.libraryCharacterId !== undefined && {
        libraryCharacterId: patch.libraryCharacterId,
      }),
      ...(patch.outfit !== undefined && { outfit: patch.outfit }),
      ...(patch.axisValues !== undefined && { axisValues: patch.axisValues }),
      ...(patch.loras !== undefined && { loras: patch.loras }),
    }
    const entries = charDiff(l, before, after)
    if (patch.position !== undefined)
      entries.push({
        label: `${tr(l, 'Character', '캐릭터')} · ${fieldLabel(l, 'position')}`,
        before: cellText((before as Obj).position),
        after: cellText(toJson(patch.position)) ?? 'ai',
      })
    const target = `${QUICK} · ${tr(l, 'Character', '캐릭터')} "${before.name ?? index}"`
    return {
      display: {
        verb: 'update' as const,
        target,
        summary: Object.keys(patch).join(', '),
        href: HREF,
      },
      entries,
      run: () =>
        runQuick({ type: 'quick.character.update', index, patch }, target, {
          ok: true,
          index,
          changed: Object.keys(patch),
        }),
    }
  },
})

const quickRemoveCharacter = defineWriteTool({
  name: 'quick_remove_character',
  description:
    "Remove a Quick Generate character (by 0-based index or name) in the user's open app tab. Can be undone.",
  parameters: schema({
    index: S.int('0-based character index'),
    name: S.str('Character name'),
  }),
  grade: 'delete',
  planKind: 'quick',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const cur = await readQuick({ characters: true })
    const chars = (cur.characters ?? []) as Array<QChar>
    const index = characterIndex(o, chars)
    const target = `${QUICK} · ${tr(l, 'Character', '캐릭터')} "${chars[index].name ?? index}"`
    return {
      display: { verb: 'delete' as const, target, summary: '', href: HREF },
      entries: charDiff(l, chars[index], null),
      run: () =>
        runQuick({ type: 'quick.character.remove', index }, target, {
          ok: true,
          removed: index,
        }),
    }
  },
})

const quickDuplicateCharacter = defineWriteTool({
  name: 'quick_duplicate_character',
  description:
    "Copy a Quick Generate character (by 0-based index or name) with all its values, added at the end as \"<name> copy\". Needs an open app tab.",
  parameters: schema({
    index: S.int('0-based character index'),
    name: S.str('Character name'),
  }),
  grade: 'write',
  planKind: 'quick',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const cur = await readQuick({ characters: true })
    const chars = (cur.characters ?? []) as Array<QChar>
    const index = characterIndex(o, chars)
    const target = `${QUICK} · ${tr(l, 'Character', '캐릭터')} "${chars[index].name ?? index}"`
    return {
      display: {
        verb: 'create' as const,
        target,
        summary: tr(l, 'duplicate', '복제'),
        href: HREF,
      },
      entries: charDiff(l, null, chars[index]),
      run: () =>
        runQuick({ type: 'quick.character.duplicate', index }, target, {
          ok: true,
          duplicated: index,
          newIndex: chars.length,
        }),
    }
  },
})

const quickMoveCharacter = defineWriteTool({
  name: 'quick_move_character',
  description:
    'Move a Quick Generate character (by 0-based index or name) to position "to" (0-based; the character order is the order in the image prompt). Needs an open app tab.',
  parameters: schema(
    {
      index: S.int('0-based character index'),
      name: S.str('Character name'),
      to: S.int('New 0-based position'),
    },
    ['to'],
  ),
  grade: 'write',
  planKind: 'quick',
  plan: async (o, ctx) => {
    const l = localeOf(ctx)
    const cur = await readQuick({ characters: true })
    const chars = (cur.characters ?? []) as Array<QChar>
    const index = characterIndex(o, chars)
    if (typeof o.to !== 'number' || !Number.isInteger(o.to))
      throw new ToolError('"to" must be an integer')
    const to = Math.max(0, Math.min(o.to, chars.length - 1))
    const names = chars.map((c, i) => c.name ?? `#${i}`)
    const moved = [...names]
    const [x] = moved.splice(index, 1)
    moved.splice(to, 0, x)
    const target = `${QUICK} · ${tr(l, 'Character', '캐릭터')} "${names[index]}"`
    return {
      display: {
        verb: 'update' as const,
        target,
        summary: `${index + 1} → ${to + 1}`,
        href: HREF,
      },
      entries: [
        {
          label: tr(l, 'Character order', '캐릭터 순서'),
          before: names.join(', '),
          after: moved.join(', '),
        },
      ],
      note: to === index ? tr(l, 'No change', '바뀌는 것 없음') : undefined,
      run: () =>
        runQuick({ type: 'quick.character.move', index, to }, target, {
          ok: true,
          from: index,
          to,
        }),
    }
  },
})

export const QUICK_WRITE_TOOLS: Array<WriteTool> = [
  quickUpdate,
  quickAddCharacter,
  quickUpdateCharacter,
  quickRemoveCharacter,
  quickDuplicateCharacter,
  quickMoveCharacter,
]
