/**
 * One-time migration of style bundles (`prompt_bundles.kind = 'style'`) into
 * styles (spec `2026-12-20-styles-split-design.md` §3.8). Pure planner: the
 * server runner feeds it the DB rows and applies the plan in one transaction;
 * the Quick Generate client replays the same rules on its local state with
 * the stored record (`migrateQuickState`).
 *
 * Rules (mirroring today's "image style" = first style in the general prompt):
 * - Per scene, read the general prompt in text order with slot values
 *   expanded at the slot's position; the first candidate is that scene's
 *   style: a style-bundle reference (→ single) or a reference to a wildcard
 *   whose every option line is one style reference (→ multi, pick = the
 *   reference's effective mode; one option → single). A fixed option
 *   reference (`@{bundle:wc:수채화}`) to a style line → that style (single).
 * - Project style = the most frequent scene result (ties → first scene).
 *   Scenes with another result keep it as the scene value.
 * - Adopted references are removed (comma clean-up); every other style
 *   reference anywhere (general / negative / characters / slot values /
 *   templates / text and wildcard bundle contents) becomes the style's prompt
 *   text — what it already produced as text before.
 * - A reference in the general prompt adopted by at least one scene is
 *   removed from the general prompt (it is shared by every scene). Scenes
 *   that adopted an earlier slot-value reference instead lost that text, so
 *   their adopted slot reference is replaced by it (position changes, text
 *   kept). Characters whose prompts use that slot without their own value get
 *   the original slot value (style references as text) as an override.
 * - Rule: after the migration every scene's final text holds the same style
 *   texts as before — one as the style, the rest as plain text.
 * - Covered texts: project general / negative, scene slot values, character
 *   prompt / negative, character scene overrides (slot values, Replace prompt /
 *   negative, outfit entry variable values), character outfit entries,
 *   library fragments, outfit item variable defaults, outfit preset entries,
 *   global scene templates, text / wildcard bundle contents and the styles'
 *   own prompt / negative.
 */
import type { BundleDef, ParsedBundleRef } from '@/lib/wildcard'
import type { StyleChoice } from '@/lib/styles'
import { stripStyleMarkers } from '@/lib/loras'
import {
  BUNDLE_REF_SRC,
  MODE_SUFFIXES,
  effectiveMode,
  normalizeKind,
  normalizeMode,
  parseBundleRef,
  parseWildcardOptions,
} from '@/lib/wildcard'
import { extractPlaceholders } from '@/lib/placeholder'
import { NO_STYLE, sameStyleChoice, sanitizeStyleChoice } from '@/lib/styles'

export interface MigrationBundle {
  id: number
  name: string
  kind: string
  content: string
  negative: string
  styleParams: string | null
  loras: string
  wildcardMode: string
  thumbnailImageId: number | null
  previewPath: string | null
}

export interface MigrationProject {
  id: number
  generalPrompt: string
  negativePrompt: string
  parameters: string
  characters: Array<MigrationCharacter>
  /** In display order (pack order, then scene order) — ties pick the first */
  scenes: Array<{ id: number; placeholders: string }>
  /** Character scene overrides (char-prompt slot values, Replace prompts) */
  overrides?: Array<MigrationOverride>
}

export interface MigrationCharacter {
  id: number
  charPrompt: string
  charNegative: string
  /** Outfit entries JSON (`[{id, vars?}]`; variable values may hold refs) */
  outfitItemIds?: string | null
}

export interface MigrationOverride {
  id: number
  projectSceneId: number
  characterId: number
  placeholders: string
  replacePrompt: string | null
  replaceNegative: string | null
  outfitItemIds?: string | null
}

export interface MigrationInput {
  bundles: Array<MigrationBundle>
  projects: Array<MigrationProject>
  globalScenes: Array<{ id: number; placeholders: string }>
  /** Library fragments (character / outfit item text) */
  fragments?: Array<{ id: number; text: string }>
  /** Outfit items' variables JSON (`[{name, default}]`) */
  outfitItems?: Array<{ id: number; variables: string }>
  /** Outfit presets' entries JSON */
  outfitPresets?: Array<{ id: number; itemIds: string }>
}

export type WildcardRecord =
  | { allStyle: true; ids: Array<number>; mode: 'random' | 'sequential' }
  | { allStyle: false }

export interface MigrationRecord {
  /** Style bundle name → new style id + its prompt */
  styles: Record<string, { styleId: number; prompt: string }>
  /** Wildcard bundle name → whether every option is one style reference */
  wildcards: Record<string, WildcardRecord>
}

export interface MigrationPlan {
  record: MigrationRecord
  projects: Array<{
    id: number
    generalPrompt: string
    negativePrompt: string
    style: StyleChoice
    characters: Array<{
      id: number
      charPrompt: string
      charNegative: string
      outfitItemIds: string | null
    }>
    scenes: Array<{
      id: number
      placeholders: string
      style: StyleChoice | null
    }>
    overrides: Array<{
      id: number
      placeholders: string
      replacePrompt: string | null
      replaceNegative: string | null
      outfitItemIds: string | null
    }>
    /** Override rows to create (character keeps a slot's original text) */
    newOverrides: Array<{
      projectSceneId: number
      characterId: number
      placeholders: string
    }>
  }>
  globalScenes: Array<{ id: number; placeholders: string }>
  /** Non-style bundles whose content changed */
  bundles: Array<{ id: number; content: string }>
  /** Styles (by bundle name) whose prompt / negative held style references */
  styleTexts: Array<{ name: string; prompt: string; negative: string }>
  /** Changed rows only */
  fragments: Array<{ id: number; text: string }>
  outfitItems: Array<{ id: number; variables: string }>
  outfitPresets: Array<{ id: number; itemIds: string }>
  /** Style references with LoRAs turned into plain text (LoRAs no longer apply) */
  lostLoraRefs: number
}

// ─── Shared text helpers ───────────────────────────────────────────────────

/** Temporary marker for removals; `stripStyleMarkers` removes it with commas */
const REMOVE = '@{sl:0}'

type RefAction = { keep: true } | { remove: true } | { text: string }

/**
 * Rewrite every `@{bundle:...}` occurrence of `text` (occurrence index `k`,
 * counted over all bundle refs in order). Removals / empty texts drop the
 * reference with its comma.
 */
function rewriteRefs(
  text: string,
  action: (raw: string, match: string, k: number) => RefAction,
): string {
  if (!text.includes('@{bundle:')) return text
  let k = 0
  let removed = false
  const out = text.replace(
    new RegExp(BUNDLE_REF_SRC, 'g'),
    (match, raw: string) => {
      const a = action(raw, match, k++)
      if ('keep' in a) return match
      if ('remove' in a || a.text.trim() === '') {
        removed = true
        return REMOVE
      }
      return a.text
    },
  )
  return removed ? stripStyleMarkers(out) : out
}

function parseJsonRecord(
  json: string | null | undefined,
): Record<string, string> {
  try {
    const v = JSON.parse(json || '{}') as unknown
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [
        k,
        typeof x === 'string' ? x : String(x ?? ''),
      ]),
    )
  } catch {
    return {}
  }
}

const SINGLE_REF_RE = /^@\{bundle:([^}]+)\}$/

// ─── Planner ───────────────────────────────────────────────────────────────

interface Candidate {
  choice: StyleChoice
  /** null = the general prompt itself, else the slot key whose value held it */
  where: string | null
  /** Occurrence index of the reference in that text */
  occ: number
}

export function planStyleMigration(
  input: MigrationInput,
  styleIdFor: (bundleName: string) => number,
): MigrationPlan {
  const defs = new Map<string, BundleDef & { lorasJson: string }>()
  for (const b of input.bundles) {
    defs.set(b.name, {
      id: b.id,
      name: b.name,
      content: b.content,
      kind: normalizeKind(b.kind),
      wildcardMode: normalizeMode(b.wildcardMode),
      lorasJson: b.loras,
    })
  }
  const lookup = (name: string) => defs.get(name)
  const hasLoras = (name: string) => {
    try {
      const v = JSON.parse(defs.get(name)?.lorasJson || '[]') as unknown
      return Array.isArray(v) && v.length > 0
    } catch {
      return false
    }
  }

  // Record
  const record: MigrationRecord = { styles: {}, wildcards: {} }
  for (const b of input.bundles) {
    if (normalizeKind(b.kind) === 'style') {
      record.styles[b.name] = { styleId: styleIdFor(b.name), prompt: b.content }
    }
  }
  /** Style bundle of an option line that is exactly one style reference */
  const lineStyle = (line: string): string | null => {
    const m = SINGLE_REF_RE.exec(line.trim())
    if (!m) return null
    const ref = parseBundleRef(m[1], lookup)
    return ref && ref.bundle.kind === 'style' ? ref.bundle.name : null
  }
  for (const b of input.bundles) {
    if (normalizeKind(b.kind) !== 'wildcard') continue
    const options = parseWildcardOptions(b.content)
    const names = options.map(lineStyle)
    if (options.length > 0 && names.every((n) => n !== null)) {
      const ids: Array<number> = []
      for (const n of names) {
        const id = record.styles[n].styleId
        if (!ids.includes(id)) ids.push(id)
      }
      record.wildcards[b.name] = {
        allStyle: true,
        ids,
        mode: normalizeMode(b.wildcardMode),
      }
    } else {
      record.wildcards[b.name] = { allStyle: false }
    }
  }

  let lostLoraRefs = 0

  /** Style name a reference stands for as text (style ref / fixed style line) */
  const styleOfRef = (ref: ParsedBundleRef): string | null => {
    if (ref.bundle.kind === 'style') return ref.bundle.name
    if (ref.bundle.kind === 'wildcard' && ref.fixed) {
      return lineStyle(ref.fixed.option)
    }
    return null
  }

  const candidateOf = (ref: ParsedBundleRef): StyleChoice | null => {
    const style = styleOfRef(ref)
    if (style) {
      return {
        mode: 'single',
        ids: [record.styles[style].styleId],
        pick: 'random',
      }
    }
    if (ref.bundle.kind !== 'wildcard' || ref.fixed) return null
    const w = record.wildcards[ref.bundle.name]
    if (!w?.allStyle) return null
    const mode = effectiveMode(ref)
    return sanitizeStyleChoice({
      mode: w.ids.length === 1 ? 'single' : 'multi',
      ids: w.ids,
      pick: mode === 'sequential' ? 'sequential' : 'random',
    })
  }

  /** Style references → their prompt text (other references unchanged) */
  const toText = (text: string, countLoras: boolean, oneLine = false) =>
    rewriteRefs(text, (raw) => {
      const ref = parseBundleRef(raw, lookup)
      const style = ref ? styleOfRef(ref) : null
      if (!style) return { keep: true }
      if (countLoras && hasLoras(style)) lostLoraRefs++
      const prompt = record.styles[style].prompt
      return { text: oneLine ? prompt.replace(/\s*\r?\n\s*/g, ' ') : prompt }
    })

  // Styles' own texts (a style bundle could reference another one); the
  // record then carries the converted prompt
  const styleTexts: MigrationPlan['styleTexts'] = []
  for (const b of input.bundles) {
    if (normalizeKind(b.kind) !== 'style') continue
    const prompt = toText(b.content, true)
    const negative = toText(b.negative, false)
    if (prompt !== b.content || negative !== b.negative) {
      styleTexts.push({ name: b.name, prompt, negative })
    }
  }
  for (const s of styleTexts) record.styles[s.name].prompt = s.prompt

  /** A text mentions `@{slot:key}` directly or through a referenced bundle */
  const mentionsSlot = (text: string | null | undefined, key: string) => {
    if (!text) return false
    const token = `@{slot:${key}}`
    if (text.includes(token)) return true
    for (const m of text.matchAll(new RegExp(BUNDLE_REF_SRC, 'g'))) {
      const ref = parseBundleRef(m[1], lookup)
      if (ref && ref.bundle.content.includes(token)) return true
    }
    return false
  }

  const firstCandidate = (
    general: string,
    values: Record<string, string>,
  ): Candidate | null => {
    const processed = new Set<string>()
    const fromSlot = (key: string): Candidate | null => {
      if (processed.has(key)) return null
      processed.add(key)
      const v = values[key]
      if (!v?.includes('@{bundle:')) return null
      let occ = 0
      for (const m of v.matchAll(new RegExp(BUNDLE_REF_SRC, 'g'))) {
        const ref = parseBundleRef(m[1], lookup)
        const c = ref ? candidateOf(ref) : null
        if (c) return { choice: c, where: key, occ }
        occ++
      }
      return null
    }
    let occ = 0
    const textContents: Array<string> = []
    for (const m of general.matchAll(/@\{(bundle|slot):([^}]+)\}/g)) {
      if (m[1] === 'slot') {
        const c = fromSlot(m[2])
        if (c) return c
        continue
      }
      const ref = parseBundleRef(m[2], lookup)
      const c = ref ? candidateOf(ref) : null
      if (c) return { choice: c, where: null, occ }
      if (ref && ref.bundle.kind === 'text')
        textContents.push(ref.bundle.content)
      occ++
    }
    // Slots that only appear through text-bundle content come last
    for (const content of textContents) {
      for (const key of extractPlaceholders(content)) {
        const c = fromSlot(key)
        if (c) return c
      }
    }
    return null
  }

  const projects: MigrationPlan['projects'] = input.projects.map((p) => {
    const sceneValues = p.scenes.map((s) => parseJsonRecord(s.placeholders))
    const sceneCands = p.scenes.map((_, i) =>
      firstCandidate(p.generalPrompt, sceneValues[i]),
    )
    const generalOnly =
      p.scenes.length === 0 ? firstCandidate(p.generalPrompt, {}) : null

    // Project style = most frequent scene result (ties → first scene)
    let projectStyle: StyleChoice = { ...NO_STYLE }
    if (p.scenes.length === 0) {
      projectStyle = generalOnly?.choice ?? { ...NO_STYLE }
    } else {
      const results = sceneCands.map((c) => c?.choice ?? { ...NO_STYLE })
      let best = -1
      for (const r of results) {
        const count = results.filter((x) => sameStyleChoice(x, r)).length
        if (count > best) {
          best = count
          projectStyle = r
        }
      }
    }

    // General-prompt references adopted by any scene are removed
    const adoptedGeneral = new Set<number>()
    for (const c of p.scenes.length === 0 ? [generalOnly] : sceneCands) {
      if (c && c.where === null) adoptedGeneral.add(c.occ)
    }
    const rewriteAdopting = (text: string, isAdopted: (k: number) => boolean) =>
      rewriteRefs(text, (raw, _m, k) => {
        if (isAdopted(k)) return { remove: true }
        const ref = parseBundleRef(raw, lookup)
        const style = ref ? styleOfRef(ref) : null
        if (!style) return { keep: true }
        if (hasLoras(style)) lostLoraRefs++
        return { text: record.styles[style].prompt }
      })

    const generalPrompt = rewriteAdopting(p.generalPrompt, (k) =>
      adoptedGeneral.has(k),
    )

    // What the removed general reference(s) produced as text: a style ref →
    // its prompt; an all-style wildcard ref stays a reference (its option
    // lines become text). Used where a scene adopted a slot reference instead.
    const generalRefs = [
      ...p.generalPrompt.matchAll(new RegExp(BUNDLE_REF_SRC, 'g')),
    ]
    const removedGeneral = [...adoptedGeneral]
      .sort((a, b) => a - b)
      .map((k) => {
        const m = generalRefs[k] as RegExpMatchArray | undefined
        if (!m) return { text: '', style: null as string | null }
        const ref = parseBundleRef(m[1], lookup)
        const style = ref ? styleOfRef(ref) : null
        return style
          ? { text: record.styles[style].prompt, style }
          : { text: m[0], style: null }
      })
      .filter((r) => r.text.trim() !== '')
    const removedGeneralText = removedGeneral.map((r) => r.text).join(', ')
    let countedRemoved = false

    const overridesOf = new Map(
      (p.overrides ?? []).map((o) => [
        `${o.projectSceneId}:${o.characterId}`,
        o,
      ]),
    )
    /** `${sceneId}:${charId}` → slot values the character must keep */
    const charKeeps = new Map<string, Record<string, string>>()

    const scenes = p.scenes.map((s, i) => {
      const cand = sceneCands[i]
      const values = sceneValues[i]
      const slotKey = cand && cand.where !== null ? cand.where : null
      const replacement = slotKey !== null ? removedGeneralText : ''
      let changed = false
      const next: Record<string, string> = {}
      for (const [key, value] of Object.entries(values)) {
        const v = rewriteRefs(value, (raw, _m, k) => {
          if (key === slotKey && cand?.occ === k) {
            return replacement ? { text: replacement } : { remove: true }
          }
          const ref = parseBundleRef(raw, lookup)
          const style = ref ? styleOfRef(ref) : null
          if (!style) return { keep: true }
          if (hasLoras(style)) lostLoraRefs++
          return { text: record.styles[style].prompt }
        })
        if (v !== value) changed = true
        next[key] = v
      }
      if (slotKey !== null && replacement && !countedRemoved) {
        countedRemoved = true
        for (const r of removedGeneral) {
          if (r.style && hasLoras(r.style)) lostLoraRefs++
        }
      }
      // Characters fall back to the scene's slot values: those using the
      // adopted slot (without their own value) keep the original text
      if (slotKey !== null) {
        const keep = toText(values[slotKey], false)
        if (keep !== next[slotKey]) {
          for (const c of p.characters) {
            const o = overridesOf.get(`${s.id}:${c.id}`)
            const uses =
              mentionsSlot(c.charPrompt, slotKey) ||
              mentionsSlot(c.charNegative, slotKey) ||
              mentionsSlot(o?.replacePrompt, slotKey) ||
              mentionsSlot(o?.replaceNegative, slotKey)
            if (!uses) continue
            if (o && parseJsonRecord(o.placeholders)[slotKey]) continue
            charKeeps.set(`${s.id}:${c.id}`, { [slotKey]: keep })
          }
        }
      }
      const result = cand?.choice ?? { ...NO_STYLE }
      return {
        id: s.id,
        placeholders: changed ? JSON.stringify(next) : s.placeholders,
        style: sameStyleChoice(result, projectStyle) ? null : result,
      }
    })

    const entriesToText = (json: string | null | undefined) =>
      json == null ? null : rewriteOutfitEntries(json, (v) => toText(v, true))

    const overrides = (p.overrides ?? []).map((o) => {
      let placeholders = rewritePlaceholders(o.placeholders, (v) =>
        toText(v, true),
      )
      const keep = charKeeps.get(`${o.projectSceneId}:${o.characterId}`)
      if (keep) {
        placeholders = JSON.stringify({
          ...parseJsonRecord(placeholders),
          ...keep,
        })
        charKeeps.delete(`${o.projectSceneId}:${o.characterId}`)
      }
      return {
        id: o.id,
        placeholders,
        replacePrompt:
          o.replacePrompt == null ? null : toText(o.replacePrompt, true),
        replaceNegative:
          o.replaceNegative == null ? null : toText(o.replaceNegative, false),
        outfitItemIds: entriesToText(o.outfitItemIds),
      }
    })
    const newOverrides = [...charKeeps].map(([k, values]) => {
      const [sceneId, charId] = k.split(':').map(Number)
      return {
        projectSceneId: sceneId,
        characterId: charId,
        placeholders: JSON.stringify(values),
      }
    })

    return {
      id: p.id,
      generalPrompt,
      negativePrompt: toText(p.negativePrompt, false),
      style: projectStyle,
      characters: p.characters.map((c) => ({
        id: c.id,
        charPrompt: toText(c.charPrompt, true),
        charNegative: toText(c.charNegative, false),
        outfitItemIds: entriesToText(c.outfitItemIds),
      })),
      scenes,
      overrides,
      newOverrides,
    }
  })

  const globalScenes = input.globalScenes.map((s) => ({
    id: s.id,
    placeholders: rewritePlaceholders(s.placeholders, (v) => toText(v, true)),
  }))

  const bundles: MigrationPlan['bundles'] = []
  for (const b of input.bundles) {
    const kind = normalizeKind(b.kind)
    if (kind === 'style') continue
    const content = toText(b.content, true, kind === 'wildcard')
    if (content !== b.content) bundles.push({ id: b.id, content })
  }

  // Character parts library
  const fragments: MigrationPlan['fragments'] = []
  for (const f of input.fragments ?? []) {
    const text = toText(f.text, true)
    if (text !== f.text) fragments.push({ id: f.id, text })
  }
  const outfitItems: MigrationPlan['outfitItems'] = []
  for (const it of input.outfitItems ?? []) {
    const variables = rewriteVariables(it.variables, (v) => toText(v, true))
    if (variables !== it.variables) outfitItems.push({ id: it.id, variables })
  }
  const outfitPresets: MigrationPlan['outfitPresets'] = []
  for (const pr of input.outfitPresets ?? []) {
    const itemIds = rewriteOutfitEntries(pr.itemIds, (v) => toText(v, true))
    if (itemIds !== pr.itemIds) outfitPresets.push({ id: pr.id, itemIds })
  }

  return {
    record,
    projects,
    globalScenes,
    bundles,
    styleTexts,
    fragments,
    outfitItems,
    outfitPresets,
    lostLoraRefs,
  }
}

/**
 * Rewrite the variable values of outfit entries JSON (`[{id, vars?}]`, old
 * `number[]` kept); unchanged → the original string.
 */
function rewriteOutfitEntries(
  json: string,
  rewrite: (value: string) => string,
): string {
  if (!json.includes('@{bundle:')) return json
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return json
  }
  if (!Array.isArray(parsed)) return json
  let changed = false
  const next = parsed.map((e: unknown) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return e
    const entry = e as Record<string, unknown>
    const vars = entry.vars
    if (!vars || typeof vars !== 'object' || Array.isArray(vars)) return e
    const out: Record<string, unknown> = {}
    let entryChanged = false
    for (const [k, v] of Object.entries(vars as Record<string, unknown>)) {
      const nv = typeof v === 'string' ? rewrite(v) : v
      if (nv !== v) entryChanged = true
      out[k] = nv
    }
    if (!entryChanged) return e
    changed = true
    return { ...entry, vars: out }
  })
  return changed ? JSON.stringify(next) : json
}

/** Rewrite outfit item variable defaults (`[{name, default}]`). */
function rewriteVariables(
  json: string,
  rewrite: (value: string) => string,
): string {
  if (!json.includes('@{bundle:')) return json
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return json
  }
  if (!Array.isArray(parsed)) return json
  let changed = false
  const next = parsed.map((v: unknown) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v
    const d = (v as Record<string, unknown>).default
    if (typeof d !== 'string') return v
    const nd = rewrite(d)
    if (nd === d) return v
    changed = true
    return { ...(v as Record<string, unknown>), default: nd }
  })
  return changed ? JSON.stringify(next) : json
}

/** Rewrite each value of a placeholders JSON; unchanged → the original string */
function rewritePlaceholders(
  json: string,
  rewrite: (value: string) => string,
): string {
  if (!json.includes('@{bundle:')) return json
  const values = parseJsonRecord(json)
  let changed = false
  const next: Record<string, string> = {}
  for (const [k, v] of Object.entries(values)) {
    next[k] = rewrite(v)
    if (next[k] !== v) changed = true
  }
  return changed ? JSON.stringify(next) : json
}

// ─── Quick Generate local state ────────────────────────────────────────────

type QuickRef =
  | { type: 'style'; name: string }
  | { type: 'wildcard'; name: string; override?: 'random' | 'sequential' }
  | null

/** Classify a raw reference name with the record only (no bundle list). */
function classifyQuickRef(raw: string, record: MigrationRecord): QuickRef {
  if (raw in record.styles) return { type: 'style', name: raw }
  if (raw in record.wildcards) return { type: 'wildcard', name: raw }
  const idx = raw.lastIndexOf(':')
  if (idx <= 0) return null
  const base = raw.slice(0, idx)
  const suffix = raw.slice(idx + 1).trim()
  const mode = MODE_SUFFIXES[suffix.toLowerCase()]
  if (base in record.styles) return mode ? { type: 'style', name: base } : null
  if (base in record.wildcards) {
    if (mode) return { type: 'wildcard', name: base, override: mode }
    // Fixed option naming a style line → that style
    const q = suffix.toLowerCase()
    const style = Object.keys(record.styles).find((n) => n.toLowerCase() === q)
    return style ? { type: 'style', name: style } : null
  }
  return null
}

/**
 * Apply the migration to the Quick Generate local state (general / negative
 * prompts, characters' prompt / negative / outfit variable values); the first candidate in the general
 * prompt becomes `parameters.style`. Nothing to change → `changed: false`
 * (the same object back).
 */
export function migrateQuickState(
  state: unknown,
  record: MigrationRecord,
): { state: unknown; changed: boolean } {
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    return { state, changed: false }
  }
  const s = state as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' ? v : '')

  const candidateOf = (ref: QuickRef): StyleChoice | null => {
    if (!ref) return null
    if (ref.type === 'style') {
      const st = record.styles[ref.name]
      return { mode: 'single', ids: [st.styleId], pick: 'random' }
    }
    const w = record.wildcards[ref.name]
    if (!w.allStyle) return null
    const mode = ref.override ?? w.mode
    return sanitizeStyleChoice({
      mode: w.ids.length === 1 ? 'single' : 'multi',
      ids: w.ids,
      pick: mode,
    })
  }

  // First candidate in the general prompt
  const general = str(s.generalPrompt)
  let adopted: { occ: number; choice: StyleChoice } | null = null
  let occ = 0
  for (const m of general.matchAll(new RegExp(BUNDLE_REF_SRC, 'g'))) {
    const c = candidateOf(classifyQuickRef(m[1], record))
    if (c) {
      adopted = { occ, choice: c }
      break
    }
    occ++
  }

  const toText = (
    text: string,
    isAdopted: (k: number) => boolean = () => false,
  ) =>
    rewriteRefs(text, (raw, _m, k) => {
      if (isAdopted(k)) return { remove: true }
      const ref = classifyQuickRef(raw, record)
      if (ref?.type !== 'style') return { keep: true }
      return { text: record.styles[ref.name].prompt }
    })

  let changed = false
  const out: Record<string, unknown> = { ...s }
  const set = (key: string, value: string, original: unknown) => {
    if (typeof original === 'string' && value !== original) {
      out[key] = value
      changed = true
    }
  }
  set(
    'generalPrompt',
    toText(general, (k) => adopted?.occ === k),
    s.generalPrompt,
  )
  set('negativePrompt', toText(str(s.negativePrompt)), s.negativePrompt)
  if (Array.isArray(s.characters)) {
    const chars = s.characters.map((c: unknown) => {
      if (!c || typeof c !== 'object') return c
      const ch = c as Record<string, unknown>
      const prompt = toText(str(ch.prompt))
      const negative = toText(str(ch.negative))
      const next = { ...ch }
      let ok = false
      if (typeof ch.prompt === 'string' && prompt !== ch.prompt) {
        next.prompt = prompt
        ok = true
      }
      if (typeof ch.negative === 'string' && negative !== ch.negative) {
        next.negative = negative
        ok = true
      }
      // Outfit entry variable values
      if (Array.isArray(ch.outfit)) {
        const json = JSON.stringify(ch.outfit)
        const out = rewriteOutfitEntries(json, (v) => toText(v))
        if (out !== json) {
          next.outfit = JSON.parse(out) as unknown
          ok = true
        }
      }
      if (ok) changed = true
      return ok ? next : c
    })
    if (changed) out.characters = chars
  }
  if (adopted) {
    const params =
      s.parameters &&
      typeof s.parameters === 'object' &&
      !Array.isArray(s.parameters)
        ? (s.parameters as Record<string, unknown>)
        : {}
    out.parameters = { ...params, style: adopted.choice }
    changed = true
  }
  return changed ? { state: out, changed: true } : { state, changed: false }
}
