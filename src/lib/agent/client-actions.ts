/**
 * Agent → browser-tab actions (spec §6.5): Quick Generate state and the
 * workspace reserve counts live in the tab's localStorage, so the server
 * asks the latest tab to change them. Pure reducers + types; the tab only
 * reads storage, applies, writes back and replies with before/after.
 *
 * Snapshots (`before` / `after`) hold ONLY the touched fields so undo can
 * compare and restore exactly those:
 * - Quick: `{generalPrompt?, negativePrompt?, parameters?: {key: value|null},
 *   characters?: [...], globalAxisValues?: {...}|null}` — a parameter `null`
 *   means "not set" (restoring it deletes the key).
 * - Reserve: `{counts?: {sceneId: n|null}, defaultCount?}` — `null` = no
 *   override for that scene.
 */
import type { AxisValues, OutfitEntry } from '@/lib/character-parts'
import type { PositionSpec } from '@/lib/character-positions'
import type { StyleChoice } from '@/lib/styles'
import type { JsonValue } from './types'

export const QUICK_STORAGE_KEY = '87studio-quick-generate'
export const reserveStorageKey = (projectId: number) =>
  `87studio-scene-reserve:${projectId}`
/** Same-tab notification after a write (other tabs get `storage`). */
export const LOCAL_STATE_EVENT = '87studio:local-state'

/** Quick Generate `parameters` keys the agent may set/unset. */
export const PARAMETER_KEYS = [
  'cfgRescale',
  'comfySampler',
  'comfyScheduler',
  'comfyWorkflowId',
  'decrisp',
  'engine',
  'filenameTemplate',
  'height',
  'loras',
  'model',
  'randomResolution',
  'sampler',
  'scale',
  'scheduler',
  'seed',
  'smea',
  'smeaDyn',
  'steps',
  'style',
  'styleFollow',
  'ucPreset',
  'varietyPlus',
  'width',
] as const
export type ParameterKey = (typeof PARAMETER_KEYS)[number]

export interface QuickCharacter {
  id: string
  name: string
  prompt: string
  negative: string
  position?: PositionSpec
  libraryCharacterId?: number | null
  outfit?: Array<OutfitEntry>
  axisValues?: AxisValues
  loras?: Array<unknown>
}

/** Structural twin of `QuickGenerateState` (components/quick-generate/types). */
export interface QuickState {
  generalPrompt: string
  negativePrompt: string
  characters: Array<QuickCharacter>
  parameters: Record<string, unknown>
  count: number
  globalAxisValues?: AxisValues
}

export interface QuickCharacterInput {
  name: string
  prompt?: string
  negative?: string
  position?: PositionSpec
  libraryCharacterId?: number | null
  outfit?: Array<OutfitEntry>
  axisValues?: AxisValues
}

/** `null` clears position / library link (position null = AI). */
export interface QuickCharacterPatch {
  name?: string
  prompt?: string
  negative?: string
  position?: PositionSpec | null
  libraryCharacterId?: number | null
  outfit?: Array<OutfitEntry>
  axisValues?: AxisValues
}

/** Which Quick fields a snapshot covers (`quick.read`). */
export interface QuickFields {
  generalPrompt?: boolean
  negativePrompt?: boolean
  parameters?: Array<string>
  characters?: boolean
  globalAxisValues?: boolean
  /** Number of images Generate makes */
  count?: boolean
}

export type QuickSnapshot = {
  generalPrompt?: string
  negativePrompt?: string
  parameters?: Record<string, JsonValue>
  characters?: Array<JsonValue>
  globalAxisValues?: Record<string, number> | null
  count?: number
}

export interface ReservePrefsValue {
  counts: Record<number, number>
  defaultCount: number
}

export type ReserveSnapshot = {
  counts?: Record<string, number | null>
  defaultCount?: number
}

export type ClientAction =
  | { type: 'quick.read'; fields: QuickFields }
  | {
      type: 'quick.update'
      set?: { generalPrompt?: string; negativePrompt?: string }
      parameters?: { set?: Record<string, JsonValue>; unset?: Array<string> }
      /** Shortcut for `parameters.style` (null = no style) */
      style?: StyleChoice | null
      globalAxisValues?: Record<string, number>
      /** Number of images (1–100) */
      count?: number
    }
  | { type: 'quick.character.add'; character: QuickCharacterInput }
  | {
      type: 'quick.character.update'
      index: number
      patch: QuickCharacterPatch
    }
  | { type: 'quick.character.remove'; index: number }
  /** Undo: put back the touched fields of a snapshot */
  | { type: 'quick.restore'; state: QuickSnapshot }
  | { type: 'reserve.read'; projectId: number; sceneIds?: Array<number> }
  | {
      type: 'reserve.set'
      projectId: number
      /** sceneId → count (0–999), null = remove the override */
      counts: Record<string, number | null>
      defaultCount?: number
    }
  | { type: 'reserve.restore'; projectId: number; value: ReserveSnapshot }

export type QuickActionType = Extract<ClientAction['type'], `quick.${string}`>
export type ReserveActionType = Extract<
  ClientAction['type'],
  `reserve.${string}`
>

export function isQuickAction(
  a: ClientAction,
): a is Extract<ClientAction, { type: QuickActionType }> {
  return a.type.startsWith('quick.')
}

/** localStorage key an action works on. */
export function actionStorageKey(a: ClientAction): string {
  return isQuickAction(a)
    ? QUICK_STORAGE_KEY
    : reserveStorageKey((a as { projectId: number }).projectId)
}

/** Validation failure (the tab replies `ok: false` with the message). */
export class ClientActionError extends Error {}

const fail = (msg: string): never => {
  throw new ClientActionError(msg)
}

const isCount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 999

/** Quick Generate image count (the page's stepper: 1–100). */
const isQuickCount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 100

function toJson(v: unknown): JsonValue {
  if (v === undefined) return null
  return JSON.parse(JSON.stringify(v)) as JsonValue
}

// ─── Quick ─────────────────────────────────────────────────────────────────

export const EMPTY_QUICK: QuickState = {
  generalPrompt: '',
  negativePrompt: '',
  characters: [],
  parameters: {},
  count: 4,
}

/** Parse stored Quick state (same defaults as the /generate page). */
export function parseQuickState(raw: string | null): QuickState {
  if (!raw) return { ...EMPTY_QUICK, characters: [], parameters: {} }
  try {
    const s = JSON.parse(raw) as Partial<QuickState>
    return {
      ...EMPTY_QUICK,
      ...s,
      characters: Array.isArray(s.characters) ? s.characters : [],
      parameters:
        s.parameters && typeof s.parameters === 'object' ? s.parameters : {},
    }
  } catch {
    return { ...EMPTY_QUICK, characters: [], parameters: {} }
  }
}

/** Snapshot of the given Quick fields (missing parameters → null). */
export function quickSnapshot(
  state: QuickState,
  fields: QuickFields,
): QuickSnapshot {
  const out: QuickSnapshot = {}
  if (fields.generalPrompt) out.generalPrompt = state.generalPrompt
  if (fields.negativePrompt) out.negativePrompt = state.negativePrompt
  if (fields.parameters) {
    const p: Record<string, JsonValue> = {}
    for (const k of fields.parameters) p[k] = toJson(state.parameters[k])
    out.parameters = p
  }
  if (fields.characters) out.characters = state.characters.map((c) => toJson(c))
  if (fields.globalAxisValues)
    out.globalAxisValues = state.globalAxisValues
      ? { ...state.globalAxisValues }
      : null
  if (fields.count) out.count = state.count
  return out
}

/** Fields a snapshot covers (used to read the same fields again for undo). */
export function quickFieldsOf(s: QuickSnapshot): QuickFields {
  return {
    generalPrompt: 'generalPrompt' in s || undefined,
    negativePrompt: 'negativePrompt' in s || undefined,
    parameters: s.parameters ? Object.keys(s.parameters) : undefined,
    characters: 'characters' in s || undefined,
    globalAxisValues: 'globalAxisValues' in s || undefined,
    count: 'count' in s || undefined,
  }
}

function checkParamKey(k: string) {
  if (!(PARAMETER_KEYS as ReadonlyArray<string>).includes(k))
    fail(`Unknown parameter "${k}". Known: ${PARAMETER_KEYS.join(', ')}`)
}

function checkIndex(state: QuickState, index: number) {
  if (!Number.isInteger(index) || index < 0 || index >= state.characters.length)
    fail(
      state.characters.length === 0
        ? 'There are no Quick Generate characters'
        : `Character index ${index} is out of range (0–${state.characters.length - 1})`,
    )
}

function checkText(v: unknown, what: string) {
  if (v !== undefined && typeof v !== 'string') fail(`${what} must be text`)
}

function checkAxes(v: unknown, what: string) {
  if (v === undefined) return
  if (!v || typeof v !== 'object' || Array.isArray(v))
    fail(`${what} must be an object of axis id → value id`)
  for (const n of Object.values(v as Record<string, unknown>))
    if (typeof n !== 'number' || !Number.isInteger(n))
      fail(`${what} values must be integer value ids`)
}

function applyCharPatch(
  c: QuickCharacter,
  patch: QuickCharacterPatch,
): QuickCharacter {
  checkText(patch.name, 'name')
  checkText(patch.prompt, 'prompt')
  checkText(patch.negative, 'negative')
  checkAxes(patch.axisValues, 'axisValues')
  const next: QuickCharacter = { ...c }
  if (patch.name !== undefined) next.name = patch.name
  if (patch.prompt !== undefined) next.prompt = patch.prompt
  if (patch.negative !== undefined) next.negative = patch.negative
  if (patch.position !== undefined) {
    if (patch.position === null || patch.position.mode === 'ai')
      delete next.position
    else next.position = patch.position
  }
  if (patch.libraryCharacterId !== undefined)
    next.libraryCharacterId = patch.libraryCharacterId
  if (patch.outfit !== undefined) next.outfit = patch.outfit
  if (patch.axisValues !== undefined) next.axisValues = patch.axisValues
  return next
}

export interface QuickResult {
  state: QuickState
  before: QuickSnapshot
  after: QuickSnapshot
}

/**
 * Apply one Quick action. Throws `ClientActionError` on invalid input;
 * `newId` makes character ids for adds (crypto.randomUUID in the tab).
 */
export function applyQuickAction(
  state: QuickState,
  action: Extract<ClientAction, { type: QuickActionType }>,
  newId: () => string = () => crypto.randomUUID(),
): QuickResult {
  switch (action.type) {
    case 'quick.read': {
      const snap = quickSnapshot(state, action.fields)
      return { state, before: snap, after: snap }
    }
    case 'quick.update': {
      const fields: QuickFields = {}
      const set = action.set ?? {}
      checkText(set.generalPrompt, 'generalPrompt')
      checkText(set.negativePrompt, 'negativePrompt')
      if (set.generalPrompt !== undefined) fields.generalPrompt = true
      if (set.negativePrompt !== undefined) fields.negativePrompt = true
      const pSet: Record<string, JsonValue> = {
        ...(action.parameters?.set ?? {}),
      }
      if (action.style !== undefined)
        pSet.style = action.style === null ? null : toJson(action.style)
      const pUnset = action.parameters?.unset ?? []
      for (const k of [...Object.keys(pSet), ...pUnset]) checkParamKey(k)
      const pKeys = [...new Set([...Object.keys(pSet), ...pUnset])]
      if (pKeys.length) fields.parameters = pKeys
      checkAxes(action.globalAxisValues, 'globalAxisValues')
      if (action.globalAxisValues !== undefined) fields.globalAxisValues = true
      if (action.count !== undefined) {
        if (!isQuickCount(action.count))
          fail('count must be an integer 1–100')
        fields.count = true
      }
      if (Object.keys(fields).length === 0) fail('Nothing to change')

      const before = quickSnapshot(state, fields)
      const parameters = { ...state.parameters }
      for (const k of pUnset) delete parameters[k]
      for (const [k, v] of Object.entries(pSet)) {
        // null = not set (same meaning as in snapshots)
        if (v === null) delete parameters[k]
        else parameters[k] = v
      }
      const next: QuickState = {
        ...state,
        ...(set.generalPrompt !== undefined
          ? { generalPrompt: set.generalPrompt }
          : {}),
        ...(set.negativePrompt !== undefined
          ? { negativePrompt: set.negativePrompt }
          : {}),
        parameters,
        ...(action.globalAxisValues !== undefined
          ? {
              globalAxisValues: {
                ...(state.globalAxisValues ?? {}),
                ...action.globalAxisValues,
              },
            }
          : {}),
        ...(action.count !== undefined ? { count: action.count } : {}),
      }
      return { state: next, before, after: quickSnapshot(next, fields) }
    }
    case 'quick.character.add': {
      const c = action.character
      if (typeof c.name !== 'string' || !c.name.trim())
        fail('A character needs a name')
      const added = applyCharPatch(
        { id: newId(), name: c.name.trim(), prompt: '', negative: '' },
        {
          prompt: c.prompt,
          negative: c.negative,
          position: c.position,
          libraryCharacterId: c.libraryCharacterId,
          outfit: c.outfit,
          axisValues: c.axisValues,
        },
      )
      const fields = { characters: true }
      const next = { ...state, characters: [...state.characters, added] }
      return {
        state: next,
        before: quickSnapshot(state, fields),
        after: quickSnapshot(next, fields),
      }
    }
    case 'quick.character.update': {
      checkIndex(state, action.index)
      const characters = state.characters.map((c, i) =>
        i === action.index ? applyCharPatch(c, action.patch) : c,
      )
      const fields = { characters: true }
      const next = { ...state, characters }
      return {
        state: next,
        before: quickSnapshot(state, fields),
        after: quickSnapshot(next, fields),
      }
    }
    case 'quick.character.remove': {
      checkIndex(state, action.index)
      const fields = { characters: true }
      const next = {
        ...state,
        characters: state.characters.filter((_, i) => i !== action.index),
      }
      return {
        state: next,
        before: quickSnapshot(state, fields),
        after: quickSnapshot(next, fields),
      }
    }
    case 'quick.restore': {
      const s = action.state
      const fields = quickFieldsOf(s)
      const before = quickSnapshot(state, fields)
      const next: QuickState = { ...state }
      if (s.generalPrompt !== undefined) next.generalPrompt = s.generalPrompt
      if (s.negativePrompt !== undefined) next.negativePrompt = s.negativePrompt
      if (s.parameters) {
        const parameters = { ...state.parameters }
        for (const [k, v] of Object.entries(s.parameters)) {
          if (v === null) delete parameters[k]
          else parameters[k] = v
        }
        next.parameters = parameters
      }
      if (s.characters)
        next.characters = s.characters as unknown as Array<QuickCharacter>
      if ('globalAxisValues' in s) {
        if (s.globalAxisValues) next.globalAxisValues = s.globalAxisValues
        else delete next.globalAxisValues
      }
      if (s.count !== undefined && isQuickCount(s.count)) next.count = s.count
      return { state: next, before, after: quickSnapshot(next, fields) }
    }
  }
}

// ─── Reserve ───────────────────────────────────────────────────────────────

export interface ReserveResult {
  value: ReservePrefsValue
  before: ReserveSnapshot
  after: ReserveSnapshot
}

function reserveSnapshot(
  v: ReservePrefsValue,
  sceneIds: Array<string>,
  withDefault: boolean,
): ReserveSnapshot {
  const out: ReserveSnapshot = {}
  if (sceneIds.length) {
    const counts: Record<string, number | null> = {}
    for (const id of sceneIds) counts[id] = v.counts[Number(id)] ?? null
    out.counts = counts
  }
  if (withDefault) out.defaultCount = v.defaultCount
  return out
}

function setCounts(
  value: ReservePrefsValue,
  counts: Record<string, number | null>,
  defaultCount: number | undefined,
): ReservePrefsValue {
  const next: ReservePrefsValue = {
    counts: { ...value.counts },
    defaultCount: value.defaultCount,
  }
  for (const [k, n] of Object.entries(counts)) {
    const id = Number(k)
    if (!Number.isInteger(id) || id <= 0) fail(`Invalid scene id "${k}"`)
    if (n === null) delete next.counts[id]
    else if (!isCount(n)) fail(`Count for scene ${k} must be an integer 0–999`)
    else next.counts[id] = n
  }
  if (defaultCount !== undefined) {
    if (!isCount(defaultCount)) fail('defaultCount must be an integer 0–999')
    next.defaultCount = defaultCount
  }
  return next
}

export function applyReserveAction(
  value: ReservePrefsValue,
  action: Extract<ClientAction, { type: ReserveActionType }>,
): ReserveResult {
  switch (action.type) {
    case 'reserve.read': {
      const ids = (
        action.sceneIds ?? Object.keys(value.counts).map(Number)
      ).map(String)
      const snap = reserveSnapshot(value, ids, true)
      return { value, before: snap, after: snap }
    }
    case 'reserve.set':
    case 'reserve.restore': {
      const counts =
        action.type === 'reserve.set'
          ? action.counts
          : (action.value.counts ?? {})
      const def =
        action.type === 'reserve.set'
          ? action.defaultCount
          : action.value.defaultCount
      const ids = Object.keys(counts)
      if (ids.length === 0 && def === undefined) fail('Nothing to change')
      const next = setCounts(value, counts, def)
      return {
        value: next,
        before: reserveSnapshot(value, ids, def !== undefined),
        after: reserveSnapshot(next, ids, def !== undefined),
      }
    }
  }
}

// ─── Change broadcast → what an open tab refetches ─────────────────────────

/**
 * Query keys (prefixes) and whether to `router.invalidate()` for the
 * targets of a `changed` event. Quick/reserve live in localStorage (the
 * tab gets a local-state event instead), so they map to nothing.
 */
export function invalidationFor(
  targets: Array<{ type: string; id?: string }>,
): { router: boolean; queryKeys: Array<Array<string | number>> } {
  let router = false
  const keys = new Map<string, Array<string | number>>()
  const add = (k: Array<string | number>) => keys.set(JSON.stringify(k), k)
  for (const t of targets) {
    switch (t.type) {
      case 'project':
      case 'character':
      case 'scene':
      case 'override':
        router = true
        add(['library'])
        add(['scene-preview'])
        break
      case 'bundle':
        router = true
        add(['bundleNames'])
        break
      case 'style':
        add(['styles'])
        if (t.id !== undefined) {
          const n = Number(t.id)
          add(['style', Number.isFinite(n) ? n : t.id])
        }
        break
      case 'library-character':
      case 'outfit-item':
      case 'fragment':
      case 'axis-value':
        add(['library'])
        break
      case 'image':
        router = true
        add(['image-library-info'])
        break
      case 'pack':
        router = true
        add(['scene-preview'])
        break
      case 'reference':
        add(['references'])
        break
      // Tag bookmarks: /tags loader (the panel also listens for the event)
      case 'bookmark':
      case 'bookmark-image':
        router = true
        break
      // Wins / losses show in the scene grid and the gallery
      case 'match':
        router = true
        add(['image-library-info'])
        break
    }
  }
  return { router, queryKeys: [...keys.values()] }
}
