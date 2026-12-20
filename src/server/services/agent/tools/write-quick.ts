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
import type { OutfitEntry } from '@/lib/character-parts'
import type { JsonValue } from '@/lib/agent/types'
import { PARAMETER_KEYS, quickFieldsOf } from '@/lib/agent/client-actions'
import { parsePositionSpec } from '@/lib/character-positions'

const QUICK = 'Quick Generate'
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

function outfitEntries(refs: Array<unknown>): Array<OutfitEntry> {
  const lib = globalLibrary()
  return refs.map((r) => ({ id: resolveRef('outfit item', r, lib.items).id }))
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
  return diffEntries(l, b, a).map((e) => ({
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
  description: `Change Quick Generate (/generate) values in the user's open app tab: generalPrompt / negativePrompt (REPLACE the text), parameters {set, unset} (keys: ${PARAMETER_KEYS.filter((k) => k !== 'style').join(', ')}), style (style choice by name), globalAxes {axisName: valueName} (e.g. {"View": "Back"}), count (how many images Generate makes, 1–100). Needs an open app tab.`,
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
        if (
          k === 'style' ||
          !(PARAMETER_KEYS as ReadonlyArray<string>).includes(k)
        )
          throw new ToolError(
            k === 'style'
              ? 'Use the "style" argument for the style choice'
              : `Unknown parameter "${k}". Allowed: ${PARAMETER_KEYS.join(', ')}`,
          )
      action.parameters = {
        set: toJson(pset) as Record<string, JsonValue>,
        unset,
      }
    }
    const st = objArg(o, 'style')
    if (st) action.style = styleChoiceArg(st)
    const axes = textMap(o, 'globalAxes')
    if (Object.keys(axes).length) action.globalAxisValues = globalAxisIds(axes)
    const count = optInt(o, 'count')
    if (count !== undefined) {
      if (count < 1 || count > 100)
        throw new ToolError('"count" must be 1–100')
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

const quickAddCharacter = defineWriteTool({
  name: 'quick_add_character',
  description:
    "Add a character to Quick Generate in the user's open app tab. libraryCharacter (name or id) links a character-parts library character (its fragments are added to the prompt).",
  parameters: schema(
    {
      name: S.str('Character name'),
      prompt: S.str('Character prompt'),
      negative: S.str('Character negative'),
      libraryCharacter: S.idOrName('Library character name or id'),
    },
    ['name'],
  ),
  grade: 'write',
  planKind: 'quick',
  plan: (o, ctx) => {
    const l = localeOf(ctx)
    const character: QuickCharacterInput = { name: reqName(o, 'name') }
    const prompt = optText(o, 'prompt')
    const negative = optText(o, 'negative')
    if (prompt !== undefined) character.prompt = prompt
    if (negative !== undefined) character.negative = negative
    if (o.libraryCharacter !== undefined && o.libraryCharacter !== null)
      character.libraryCharacterId = libraryCharacterId(o.libraryCharacter)
    const target = `${QUICK} · ${tr(l, 'Character', '캐릭터')} "${character.name}"`
    return Promise.resolve({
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
    })
  },
})

const quickUpdateCharacter = defineWriteTool({
  name: 'quick_update_character',
  description:
    "Change a Quick Generate character (find it by 0-based index or name) in the user's open app tab: name, prompt, negative (REPLACE the text), position, libraryCharacter (name/id, null = unlink), outfit (outfit item names/ids, in order inner → outer).",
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
    outfit: {
      type: 'array',
      items: { type: ['integer', 'string'] },
      description: 'Outfit item names or ids',
    },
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
    if (o.libraryCharacter !== undefined)
      patch.libraryCharacterId = libraryCharacterId(o.libraryCharacter)
    if (o.outfit !== undefined) {
      if (!Array.isArray(o.outfit))
        throw new ToolError('"outfit" must be an array of item names/ids')
      patch.outfit = outfitEntries(o.outfit)
    }
    if (Object.keys(patch).length === 0)
      throw new ToolError('Nothing to change')
    const before = chars[index]
    const after: QChar = {
      ...before,
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.prompt !== undefined && { prompt: patch.prompt }),
      ...(patch.negative !== undefined && { negative: patch.negative }),
    }
    const entries = charDiff(l, before, after)
    const other = Object.keys(patch).filter(
      (k) => !['name', 'prompt', 'negative'].includes(k),
    )
    for (const k of other)
      entries.push({
        label: `${tr(l, 'Character', '캐릭터')} · ${k}`,
        before: null,
        after: cellText(patch[k as keyof QuickCharacterPatch]),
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

export const QUICK_WRITE_TOOLS: Array<WriteTool> = [
  quickUpdate,
  quickAddCharacter,
  quickUpdateCharacter,
  quickRemoveCharacter,
]
