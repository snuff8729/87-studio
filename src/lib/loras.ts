/**
 * LoRA rows (project / character / scene / style bundle) — pure logic:
 * sanitising stored values, style-bundle markers, trigger insertion and the
 * per-image merge (spec `2026-12-20-comfy-loras-design.md` §3.5, §3.6).
 */

/** One LoRA row as stored in every location. `triggers` = keywords turned on. */
export type LoraEntry = {
  name: string
  strength: number
  triggers: Array<string>
}

export type LoraSource = 'project' | 'character' | 'scene' | 'style'

/** A LoRA applied to one image (recorded in image metadata `loras`). */
export type AppliedLora = LoraEntry & {
  from: LoraSource
  character?: string
  bundle?: string
}

export const LORA_STRENGTH_MIN = -2
export const LORA_STRENGTH_MAX = 2

/** Clamp to LORA_STRENGTH_MIN..MAX and round to 2 decimals. */
export function roundStrength(v: number): number {
  const c = Math.min(LORA_STRENGTH_MAX, Math.max(LORA_STRENGTH_MIN, v))
  return Math.round(c * 100) / 100
}

/** Text the strength input accepts while typing (partial decimals: `-`, `0.`, `.5`). */
export const STRENGTH_DRAFT_RE = /^-?\d*\.?\d*$/

/**
 * Strength input text → clamped, 2-decimal value; null while the text is not
 * (yet) a number (`''`, `-`, `.`, `-.`, invalid).
 */
export function parseStrengthDraft(text: string): number | null {
  const t = text.trim()
  if (!STRENGTH_DRAFT_RE.test(t) || !/\d/.test(t)) return null
  const n = Number(t)
  if (!Number.isFinite(n)) return null
  return roundStrength(n) + 0 // +0 turns -0 into 0
}

/** Normalise an unknown value into LoRA rows (invalid parts dropped). */
export function sanitizeLoras(value: unknown): Array<LoraEntry> {
  if (!Array.isArray(value)) return []
  const out: Array<LoraEntry> = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const name = typeof rec.name === 'string' ? rec.name : ''
    if (!name || seen.has(name)) continue
    seen.add(name)
    const s = rec.strength
    const strength =
      typeof s === 'number' && Number.isFinite(s) ? roundStrength(s) : 1
    const triggers: Array<string> = []
    if (Array.isArray(rec.triggers)) {
      for (const t of rec.triggers) {
        if (typeof t !== 'string') continue
        const v = t.trim()
        if (v && !triggers.includes(v)) triggers.push(v)
      }
    }
    out.push({ name, strength, triggers })
  }
  return out
}

/** Parse a stored JSON column / parameters value. */
export function parseLoras(json: string | null | undefined): Array<LoraEntry> {
  if (!json) return []
  try {
    return sanitizeLoras(JSON.parse(json))
  } catch {
    return []
  }
}

/** `Moss\bibi\bibi_v6.safetensors` → `bibi_v6` */
export function loraDisplayName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

/** `Moss\bibi\bibi_v6.safetensors` → `Moss / bibi` ('' at the root) */
export function loraFolder(name: string): string {
  const parts = name.split(/[\\/]/).filter(Boolean)
  return parts.slice(0, -1).join(' / ')
}

// ─── Style bundle markers ──────────────────────────────────────────────────

/**
 * Marker left where a style with LoRAs is expanded: a style bundle id (old
 * jobs) or `s<styleId>` for a style (`@/lib/styles`).
 */
export function styleMarker(key: number | string): string {
  return `@{sl:${key}}`
}

export const STYLE_MARKER_RE = /@\{sl:(s?\d+)\}/g

/** Marker keys in `texts` (`"5"`, `"s3"`), in order of appearance, unique. */
export function collectStyleMarkers(texts: Array<string>): Array<string> {
  const out: Array<string> = []
  for (const t of texts) {
    if (!t) continue
    for (const m of t.matchAll(STYLE_MARKER_RE)) {
      const id = m[1]
      if (!out.includes(id)) out.push(id)
    }
  }
  return out
}

/**
 * Replace each marker with `insert(id)` (keywords text, may be '').
 * Non-empty insert → `insert, ` before the following content (or just
 * `insert` when nothing follows). Empty insert → the marker is removed; a
 * marker standing alone between commas also takes one comma with it.
 */
function replaceMarkers(text: string, insert: (key: string) => string): string {
  if (!text.includes('@{sl:')) return text
  const re = /@\{sl:(s?\d+)\}/
  let out = ''
  let rest = text
  for (;;) {
    const m = re.exec(rest)
    if (!m) {
      out += rest
      break
    }
    out += rest.slice(0, m.index)
    let after = rest.slice(m.index + m[0].length)
    const afterTrim = after.trimStart()
    const contentEmpty = afterTrim === '' || afterTrim.startsWith(',')
    const ins = insert(m[1])
    if (ins) {
      if (contentEmpty) out += ins
      else {
        out += `${ins}, `
        after = afterTrim
      }
    } else if (contentEmpty) {
      const outTrim = out.trimEnd()
      if (afterTrim === '') {
        out = outTrim.replace(/,$/, '')
        after = ''
      } else if (outTrim === '' || outTrim.endsWith(',')) {
        // `a, @{sl:1}, b` → `a, b`
        after = afterTrim.slice(1).trimStart()
      }
    }
    rest = after
  }
  return out
}

/** Remove style markers (NAI engine, previews). */
export function stripStyleMarkers(text: string): string {
  return replaceMarkers(text, () => '')
}

/** Stored wildcard picks without style markers in `option` (image metadata). */
export function stripPickMarkers<T extends { option: string }>(
  picks: Array<T>,
): Array<T> {
  return picks.map((p) => ({ ...p, option: stripStyleMarkers(p.option) }))
}

/** Wildcard entries without style markers in their options (image metadata). */
export function stripWildcardOptionMarkers<
  T extends { options: Array<string> },
>(wildcards: Array<T> | undefined): Array<T> | undefined {
  return wildcards?.map((w) => ({
    ...w,
    options: w.options.map(stripStyleMarkers),
  }))
}

// ─── Triggers ──────────────────────────────────────────────────────────────

const tokenKey = (s: string) => s.trim().toLowerCase()

function tokensOf(text: string): Set<string> {
  return new Set(
    text
      .split(',')
      .map(tokenKey)
      .filter((t) => t !== ''),
  )
}

/** Keywords not yet in `existing` (case-insensitive), unique, in order. */
function newKeywords(triggers: Array<string>, existing: Set<string>) {
  const out: Array<string> = []
  for (const t of triggers) {
    const v = t.trim()
    const k = tokenKey(v)
    if (!k || existing.has(k)) continue
    existing.add(k)
    out.push(v)
  }
  return out
}

/** `t1, t2, text` — keywords already in `text` (comma tokens) are skipped. */
export function prependTriggers(text: string, triggers: Array<string>): string {
  const kept = newKeywords(triggers, tokensOf(text))
  if (kept.length === 0) return text
  return text.trim() === '' ? kept.join(', ') : `${kept.join(', ')}, ${text}`
}

// ─── Merge ─────────────────────────────────────────────────────────────────

const RANK: Record<LoraSource, number> = {
  project: 1,
  style: 2,
  character: 3,
  scene: 4,
}

/**
 * LoRAs for one image: project (minus the ones turned off in the scene) →
 * characters (in order) → scene → style bundles. A name appears once, at its
 * first position; strength (and `from`) come from the most specific
 * location: scene > character > style > project (ties: first one).
 * Triggers = union of the keywords turned on wherever it appears.
 */
export function mergeLoras(layers: {
  project: Array<LoraEntry>
  projectOff: Array<string>
  characters: Array<{ name: string; loras: Array<LoraEntry> }>
  scene: Array<LoraEntry>
  styles: Array<{ bundle: string; loras: Array<LoraEntry> }>
}): Array<AppliedLora> {
  const off = new Set(layers.projectOff)
  const items: Array<AppliedLora> = []
  for (const l of layers.project)
    if (!off.has(l.name)) items.push({ ...l, from: 'project' })
  for (const c of layers.characters)
    for (const l of c.loras)
      items.push({ ...l, from: 'character', character: c.name })
  for (const l of layers.scene) items.push({ ...l, from: 'scene' })
  for (const s of layers.styles)
    for (const l of s.loras)
      items.push({ ...l, from: 'style', bundle: s.bundle })

  const order: Array<string> = []
  const best = new Map<string, AppliedLora>()
  const triggers = new Map<string, Array<string>>()
  for (const it of items) {
    const cur = best.get(it.name)
    if (!cur) {
      order.push(it.name)
      best.set(it.name, it)
      triggers.set(it.name, [...it.triggers])
      continue
    }
    if (RANK[it.from] > RANK[cur.from]) best.set(it.name, it)
    const t = triggers.get(it.name)!
    for (const k of it.triggers) if (!t.includes(k)) t.push(k)
  }
  return order.map((name) => {
    const b = best.get(name)!
    const out: AppliedLora = {
      name,
      strength: b.strength,
      triggers: triggers.get(name)!,
      from: b.from,
    }
    if (b.character !== undefined) out.character = b.character
    if (b.bundle !== undefined) out.bundle = b.bundle
    return out
  })
}

/**
 * Final per-image texts and LoRAs (after the wildcard pick). NAI (`comfy`
 * false): markers removed, no keywords, no LoRAs. ComfyUI: each style marker
 * becomes that bundle's keywords (before its content), project + scene
 * keywords go in front of the general prompt, each character's keywords in
 * front of its prompt; LoRAs merged by `mergeLoras` (style bundles in marker
 * order, general prompt first).
 */
export function applyLorasToImage(args: {
  general: string
  characters: Array<{ prompt: string; loras: Array<LoraEntry>; name: string }>
  project: Array<LoraEntry>
  projectOff: Array<string>
  scene: Array<LoraEntry>
  styleLoras: Record<string, { bundle: string; loras: Array<LoraEntry> }>
  comfy: boolean
}): { general: string; characters: Array<string>; loras: Array<AppliedLora> } {
  if (!args.comfy) {
    return {
      general: stripStyleMarkers(args.general),
      characters: args.characters.map((c) => stripStyleMarkers(c.prompt)),
      loras: [],
    }
  }
  const styleIds = collectStyleMarkers([
    args.general,
    ...args.characters.map((c) => c.prompt),
  ])
  const withStyles = (text: string) => {
    const existing = tokensOf(stripStyleMarkers(text))
    return replaceMarkers(text, (id) => {
      const s = args.styleLoras[id]
      if (!s) return ''
      return newKeywords(
        s.loras.flatMap((l) => l.triggers),
        existing,
      ).join(', ')
    })
  }
  const off = new Set(args.projectOff)
  const general = prependTriggers(withStyles(args.general), [
    ...args.project.filter((l) => !off.has(l.name)).flatMap((l) => l.triggers),
    ...args.scene.flatMap((l) => l.triggers),
  ])
  const characters = args.characters.map((c) =>
    prependTriggers(
      withStyles(c.prompt),
      c.loras.flatMap((l) => l.triggers),
    ),
  )
  const loras = mergeLoras({
    project: args.project,
    projectOff: args.projectOff,
    characters: args.characters.map((c) => ({ name: c.name, loras: c.loras })),
    scene: args.scene,
    styles: styleIds.flatMap((id) => {
      const s = args.styleLoras[id]
      return s ? [s] : []
    }),
  })
  return { general, characters, loras }
}

// ─── A1111 parameters text ─────────────────────────────────────────────────

const fmtStrength = (x: number) => String(Number(x.toFixed(2)))

/** A1111-compatible `parameters` text chunk for a ComfyUI image. */
export function buildA1111Parameters(a: {
  prompt: string
  negative: string
  steps?: number
  sampler?: string
  scheduler?: string
  cfg?: number
  seed?: number
  width: number
  height: number
  loras: Array<AppliedLora>
  workflowName?: string
}): string {
  const loraTags = a.loras
    .map((l) => `<lora:${loraDisplayName(l.name)}:${fmtStrength(l.strength)}>`)
    .join(' ')
  const first = loraTags ? `${a.prompt} ${loraTags}`.trim() : a.prompt
  const params: Array<string> = []
  if (a.steps !== undefined) params.push(`Steps: ${a.steps}`)
  if (a.sampler) params.push(`Sampler: ${a.sampler}`)
  if (a.scheduler) params.push(`Schedule type: ${a.scheduler}`)
  if (a.cfg !== undefined) params.push(`CFG scale: ${a.cfg}`)
  if (a.seed !== undefined) params.push(`Seed: ${a.seed}`)
  params.push(`Size: ${a.width}x${a.height}`)
  if (a.workflowName) params.push(`Workflow: ${a.workflowName}`)
  return `${first}\nNegative prompt: ${a.negative}\n${params.join(', ')}`
}

/** Stored `project_scenes.lora_off` → names (invalid → []). */
export function parseLoraOff(json: string | null | undefined): Array<string> {
  if (!json) return []
  try {
    const v = JSON.parse(json) as unknown
    if (!Array.isArray(v)) return []
    return [
      ...new Set(
        v.filter((x): x is string => typeof x === 'string' && x !== ''),
      ),
    ]
  } catch {
    return []
  }
}

/**
 * Bulk change of scene LoRAs (selection mode): `add` sets rows (an existing
 * row of the same LoRA is replaced in place, new ones go to the end),
 * `remove` drops rows by name, `projectOff` turns project LoRAs off/on.
 */
export function applyBulkSceneLoras(
  scene: { loras: Array<LoraEntry>; loraOff: Array<string> },
  change: {
    add?: Array<LoraEntry>
    remove?: Array<string>
    projectOff?: Array<{ name: string; off: boolean }>
  },
): { loras: Array<LoraEntry>; loraOff: Array<string> } {
  let loras = [...scene.loras]
  for (const entry of sanitizeLoras(change.add ?? [])) {
    const i = loras.findIndex((l) => l.name === entry.name)
    if (i >= 0) loras[i] = entry
    else loras.push(entry)
  }
  const remove = new Set(change.remove ?? [])
  loras = loras.filter((l) => !remove.has(l.name))
  const off = [...scene.loraOff]
  for (const { name, off: on } of change.projectOff ?? []) {
    const i = off.indexOf(name)
    if (on && i < 0) off.push(name)
    if (!on && i >= 0) off.splice(i, 1)
  }
  return { loras, loraOff: off }
}
