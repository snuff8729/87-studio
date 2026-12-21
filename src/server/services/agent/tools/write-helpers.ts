/**
 * Shared plumbing of the phase-2 write tools (Tasks 6–8): argument parsing,
 * name → id resolution with "valid choices" errors, ko/en labels, diff
 * entries and the `defineWriteTool` factory (one `plan()` computes the
 * preview and the apply step from the current data).
 *
 * Change-record convention (spec §8-3): `before` / `after` hold only the
 * fields a call touched; map fields are FLATTENED (`placeholders.expression`,
 * `parameters.steps`) so an unrelated edit of another key never blocks undo.
 * `null` = absent.
 */
import { lastLocale } from '../locale'
import { ToolError } from './types'
import type { ToolCtx } from './types'
import type {
  ChangeRecordInput,
  PlanKind,
  WriteDisplay,
  WriteResult,
  WriteTool,
} from './write-types'
import type { JsonValue, ToolUi, WritePreview } from '@/lib/agent/types'

export type Obj = Record<string, unknown>
export type Json = JsonValue

// ─── arguments ──────────────────────────────────────────────────────────────

export function argsOf(args: unknown): Obj {
  return args && typeof args === 'object' && !Array.isArray(args)
    ? (args as Obj)
    : {}
}

function toInt(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return typeof n === 'number' && Number.isInteger(n) ? n : undefined
}

export function reqInt(o: Obj, key: string): number {
  const n = toInt(o[key])
  if (n === undefined) throw new ToolError(`"${key}" (integer) is required`)
  return n
}

export function optInt(o: Obj, key: string): number | undefined {
  if (o[key] === undefined || o[key] === null) return undefined
  const n = toInt(o[key])
  if (n === undefined) throw new ToolError(`"${key}" must be an integer`)
  return n
}

/** Text value; '' allowed (clears a prompt). */
export function optText(o: Obj, key: string): string | undefined {
  const v = o[key]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') throw new ToolError(`"${key}" must be a string`)
  return v
}

/** Non-empty trimmed name. */
export function reqName(o: Obj, key: string): string {
  const v = o[key]
  if (typeof v !== 'string' || !v.trim())
    throw new ToolError(`"${key}" (non-empty string) is required`)
  return v.trim()
}

export function optName(o: Obj, key: string): string | undefined {
  if (o[key] === undefined || o[key] === null) return undefined
  return reqName(o, key)
}

export function intList(o: Obj, key: string): Array<number> {
  const v = o[key]
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v]
  const out = list.map(toInt)
  if (out.length === 0 || out.some((n) => n === undefined))
    throw new ToolError(`"${key}" must be a non-empty array of integer ids`)
  return [...new Set(out as Array<number>)]
}

export function strList(o: Obj, key: string): Array<string> | undefined {
  const v = o[key]
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string'))
    throw new ToolError(`"${key}" must be an array of strings`)
  return v as Array<string>
}

/** `{key: string}` map (placeholder values); null values are refused. */
export function textMap(o: Obj, key: string): Record<string, string> {
  const v = o[key]
  if (v === undefined || v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v))
    throw new ToolError(`"${key}" must be an object of key → text`)
  const out: Record<string, string> = {}
  for (const [k, x] of Object.entries(v as Obj)) {
    if (typeof x !== 'string')
      throw new ToolError(`"${key}.${k}" must be a string`)
    out[k] = x
  }
  return out
}

export function objArg(o: Obj, key: string): Obj | undefined {
  const v = o[key]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'object' || Array.isArray(v))
    throw new ToolError(`"${key}" must be an object`)
  return v as Obj
}

export const schema = (properties: Obj, required: Array<string> = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})

export const S = {
  int: (description: string) => ({ type: 'integer', description }),
  str: (description: string) => ({ type: 'string', description }),
  ints: (description: string) => ({
    type: 'array',
    items: { type: 'integer' },
    description,
  }),
  strs: (description: string) => ({
    type: 'array',
    items: { type: 'string' },
    description,
  }),
  idOrName: (description: string) => ({
    type: ['integer', 'string'],
    description,
  }),
  textMap: (description: string) => ({
    type: 'object',
    additionalProperties: { type: 'string' },
    description,
  }),
}

// ─── names → ids ────────────────────────────────────────────────────────────

export interface Named {
  id: number
  name: string
}

/** ToolError listing up to 10 valid choices. */
export function unknownRef(
  what: string,
  given: unknown,
  choices: ReadonlyArray<{ id: number | string; name: string }>,
): ToolError {
  const shown = choices
    .slice(0, 10)
    .map((c) => `${c.id}: ${c.name}`)
    .join(', ')
  const more =
    choices.length > 10 ? ` (+${choices.length - 10} more; use query)` : ''
  return new ToolError(
    choices.length
      ? `Unknown ${what} ${JSON.stringify(given)}. Valid ${what}s: ${shown}${more}`
      : `Unknown ${what} ${JSON.stringify(given)} — there are none yet.`,
  )
}

const norm = (s: string) => s.trim().toLowerCase()

/** Match by id (number / numeric string) or by name (case-insensitive). */
export function resolveRef<T extends Named>(
  what: string,
  ref: unknown,
  rows: ReadonlyArray<T>,
): T {
  const id = toInt(ref)
  if (id !== undefined) {
    const hit = rows.find((r) => r.id === id)
    if (hit) return hit
  }
  if (typeof ref === 'string' && ref.trim()) {
    const exact = rows.find((r) => r.name === ref.trim())
    if (exact) return exact
    const hit = rows.find((r) => norm(r.name) === norm(ref))
    if (hit) return hit
  }
  throw unknownRef(what, ref, rows)
}

// ─── labels ─────────────────────────────────────────────────────────────────

export type Locale = 'ko' | 'en'

export function localeOf(ctx?: ToolCtx): Locale {
  return (ctx?.locale ?? lastLocale()) === 'ko' ? 'ko' : 'en'
}

export const tr = (l: Locale, en: string, ko: string) => (l === 'ko' ? ko : en)

const KINDS = {
  project: ['Project', '프로젝트'],
  character: ['Character', '캐릭터'],
  scene: ['Scene', '씬'],
  bundle: ['Bundle', '번들'],
  style: ['Style', '그림체'],
  image: ['Image', '이미지'],
  libraryCharacter: ['Library character', '라이브러리 캐릭터'],
  outfitItem: ['Outfit item', '의상'],
  hairItem: ['Hair item', '헤어'],
  fragment: ['Fragment', '조각'],
  axisValue: ['Axis value', '축 값'],
  preset: ['Outfit preset', '코디'],
  axis: ['Axis', '축'],
  area: ['Body area', '부위'],
  lora: ['LoRA', '로라'],
  pack: ['Pack', '팩'],
  reference: ['Reference', '참조 이미지'],
  bookmark: ['Bookmark', '북마크'],
  bookmarkImage: ['Bookmark image', '북마크 이미지'],
  match: ['Match', '대결'],
} as const

/** `씬 "웃음"` / `Scene "웃음"` */
export function kindLabel(l: Locale, kind: keyof typeof KINDS, name: string) {
  const [en, ko] = KINDS[kind]
  return `${tr(l, en, ko)} "${name}"`
}

const FIELDS: Record<string, [string, string]> = {
  name: ['Name', '이름'],
  description: ['Description', '설명'],
  generalPrompt: ['Prompt', '프롬프트'],
  negativePrompt: ['Negative', '네거티브'],
  charPrompt: ['Prompt', '프롬프트'],
  charNegative: ['Negative', '네거티브'],
  appearance: ['Appears in', '등장'],
  position: ['Position', '위치'],
  presence: ['In this scene', '이 씬 등장'],
  replacePrompt: ['Replace prompt', '대체 프롬프트'],
  replaceNegative: ['Replace negative', '대체 네거티브'],
  style: ['Style', '그림체'],
  packId: ['Pack', '팩'],
  content: ['Content', '내용'],
  wildcardMode: ['Wildcard mode', '와일드카드 모드'],
  kind: ['Kind', '종류'],
  prompt: ['Prompt', '프롬프트'],
  negative: ['Negative', '네거티브'],
  loras: ['LoRAs', '로라'],
  engine: ['Engine', '엔진'],
  isFavorite: ['Favorite', '즐겨찾기'],
  rating: ['Rating', '별점'],
  memo: ['Memo', '메모'],
  tags: ['Tags', '태그'],
  text: ['Text', '텍스트'],
  conditions: ['Conditions', '조건'],
  areaIds: ['Areas', '부위'],
  characters: ['Characters', '캐릭터'],
  globalAxisValues: ['Axes', '축'],
  libraryCharacterId: ['Library character', '라이브러리 캐릭터'],
  outfit: ['Outfit', '의상'],
  defaultHair: ['Default hair', '기본 헤어'],
  hair: ['Hair', '헤어'],
  coverRules: ['Cover rules', '가림 규칙'],
  variables: ['Variables', '변수'],
  loraOff: ['Project LoRAs off here', '이 씬에서 끈 프로젝트 로라'],
  values: ['Values', '값'],
  parentId: ['Parent area', '상위 부위'],
  entries: ['Items', '아이템'],
  defaultStrength: ['Default strength', '기본 강도'],
  triggers: ['Keywords', '키워드'],
  thumbnailImageId: ['Thumbnail', '썸네일'],
  index: ['Order', '순서'],
  sortOrder: ['Order', '순서'],
  strength: ['Strength', '강도'],
  informationExtracted: ['Information extracted', '정보 추출량'],
  fidelity: ['Fidelity', '충실도'],
  referenceMode: ['Reference mode', '참조 모드'],
  enabled: ['On', '사용'],
  result: ['Result', '결과'],
  count: ['Images', '장수'],
}

/** Human label of a (possibly flattened) field: `expression`, `Parameters · steps`. */
export function fieldLabel(l: Locale, key: string): string {
  const dot = key.indexOf('.')
  if (dot > 0) {
    const head = key.slice(0, dot)
    const rest = key.slice(dot + 1)
    if (head === 'placeholders') return rest
    if (head === 'parameters') return `${tr(l, 'Params', '설정')} · ${rest}`
    if (head === 'axisValues' || head === 'params')
      return `${tr(l, 'Axis', '축')} · ${rest}`
    return `${fieldLabel(l, head)} · ${rest}`
  }
  const f = FIELDS[key]
  return f ? tr(l, f[0], f[1]) : key
}

/** `씬 "웃음" · expression, background` (max 3 fields). */
export function changeLabel(target: string, fields: Array<string>): string {
  if (fields.length === 0) return target
  const shown = fields.slice(0, 3).join(', ')
  return `${target} · ${shown}${fields.length > 3 ? ` +${fields.length - 3}` : ''}`
}

// ─── values / diffs ─────────────────────────────────────────────────────────

/**
 * A create record without the position (`index`): sibling reorders / deletes
 * shift it, which must not make the created row "changed since".
 */
export function withoutIndex(
  snap: Record<string, Json> | null,
): Record<string, Json> | null {
  if (!snap) return null
  const { index: _index, ...rest } = snap
  return rest
}

export function toJson(v: unknown): Json {
  if (v === undefined) return null
  return JSON.parse(JSON.stringify(v)) as Json
}

/** Diff cell text (null = absent). */
export function cellText(v: unknown): string | null {
  if (v === null || v === undefined) return null
  if (typeof v === 'string') return v
  return JSON.stringify(v)
}

export interface DiffEntry {
  label: string
  before: string | null
  after: string | null
}

export function diffUi(entries: Array<DiffEntry>, note?: string): ToolUi {
  return { type: 'diff', entries, ...(note ? { note } : {}) }
}

/** Entries for every key of `before`/`after` that differs. */
export function diffEntries(
  l: Locale,
  before: Record<string, Json>,
  after: Record<string, Json>,
  prefix?: string,
): Array<DiffEntry> {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
  return keys
    .filter(
      (k) =>
        JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null),
    )
    .map((k) => ({
      label: prefix ? `${prefix} · ${fieldLabel(l, k)}` : fieldLabel(l, k),
      before: cellText(before[k]),
      after: cellText(after[k]),
    }))
}

/** Keys whose values differ between two flat snapshots. */
export function changedKeys(
  before: Record<string, Json>,
  after: Record<string, Json>,
): Array<string> {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (k) =>
      JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null),
  )
}

/** Pick keys from a flat snapshot (missing → null). */
export function pick(
  snap: Record<string, Json> | null,
  keys: Array<string>,
): Record<string, Json> {
  const out: Record<string, Json> = {}
  for (const k of keys) out[k] = snap?.[k] ?? null
  return out
}

/** `{a: 1}` → `{"prefix.a": 1}` */
export function flat(
  prefix: string,
  map: Record<string, unknown>,
): Record<string, Json> {
  const out: Record<string, Json> = {}
  for (const [k, v] of Object.entries(map)) out[`${prefix}.${k}`] = toJson(v)
  return out
}

/** Flattened keys with `prefix.` → `{key: value}` (only those present). */
export function unflat(
  prefix: string,
  snap: Record<string, unknown>,
): Record<string, Json> | null {
  const out: Record<string, Json> = {}
  let any = false
  for (const [k, v] of Object.entries(snap)) {
    if (k.startsWith(`${prefix}.`)) {
      out[k.slice(prefix.length + 1)] = toJson(v)
      any = true
    }
  }
  return any ? out : null
}

/** Apply `{key: value|null}` (null deletes) to a map. */
export function applyMap<T>(
  map: Record<string, T>,
  patch: Record<string, unknown>,
): Record<string, T> {
  const next = { ...map }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined) delete next[k]
    else next[k] = v as T
  }
  return next
}

export function parseObj(raw: string | null | undefined): Obj {
  if (!raw) return {}
  try {
    const v = JSON.parse(raw) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {}
  } catch {
    return {}
  }
}

export function isObj(v: unknown): v is Obj {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

// ─── tool factory ───────────────────────────────────────────────────────────

/** What one call will do, computed from the current data. */
export interface WritePlan {
  display: WriteDisplay
  entries: Array<DiffEntry>
  note?: string
  irreversible?: boolean
  irreversibleReason?: string
  /** This call's grade when it differs from the tool's (asks like that grade) */
  grade?: 'write' | 'delete' | 'cost'
  /** Run the change (existing write logic) and describe what happened */
  run: () => Promise<{
    llm: unknown
    changes: Array<ChangeRecordInput>
    broadcast?: WriteResult['broadcast']
    /** Entries for the row details after the change (default: the plan's) */
    entries?: Array<DiffEntry>
  }>
}

export function defineWriteTool(def: {
  name: string
  description: string
  parameters: Record<string, unknown>
  grade: 'write' | 'delete' | 'cost'
  planKind: PlanKind
  plan: (args: Obj, ctx: ToolCtx) => Promise<WritePlan>
}): WriteTool {
  return {
    name: def.name,
    description: def.description,
    parameters: def.parameters,
    grade: def.grade,
    planKind: def.planKind,
    async preview(args, ctx): Promise<WritePreview> {
      const p = await def.plan(argsOf(args), ctx)
      return {
        display: p.display,
        ui: diffUi(p.entries, p.note),
        irreversible: !!p.irreversible,
        ...(p.irreversibleReason && {
          irreversibleReason: p.irreversibleReason,
        }),
        ...(p.grade && p.grade !== def.grade && { grade: p.grade }),
      }
    },
    async apply(args, ctx): Promise<WriteResult> {
      const p = await def.plan(argsOf(args), ctx)
      const out = await p.run()
      return {
        llmText: JSON.stringify(out.llm),
        ui: diffUi(out.entries ?? p.entries, p.note),
        changes: out.changes,
        ...(out.broadcast && { broadcast: out.broadcast }),
      }
    },
  }
}

/** Error text of a write logic failure, unwrapped for the model. */
export function writeError(e: unknown, map: Record<string, string> = {}) {
  const msg = e instanceof Error ? e.message : String(e)
  return e instanceof ToolError ? e : new ToolError(map[msg] ?? msg)
}
