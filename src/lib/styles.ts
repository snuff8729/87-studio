/**
 * Styles (그림체): a prompt + negative + settings + LoRAs, picked explicitly in
 * Params (project / Quick) or per scene — no longer a bundle kind. Pure logic
 * shared by synthesis, the generation loop and the UI (spec
 * `2026-12-20-styles-split-design.md` §3.2–3.4).
 */
import type { LoraEntry } from '@/lib/loras'
import type { StyleEngine, StyleInfo, StyleParams } from '@/lib/style-bundles'

export type StyleChoiceMode = 'none' | 'single' | 'multi'
export type StylePick = 'random' | 'sequential'

/** Stored in `parameters.style` (project / Quick) and `project_scenes.style`. */
export type StyleChoice = {
  mode: StyleChoiceMode
  ids: Array<number>
  pick: StylePick
}

export const NO_STYLE: StyleChoice = { mode: 'none', ids: [], pick: 'random' }

/**
 * Validate an untrusted choice: ids = positive integers, unique, in order;
 * `single` keeps only the first id; no ids (or invalid value) → none.
 */
export function sanitizeStyleChoice(v: unknown): StyleChoice {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ...NO_STYLE }
  const rec = v as Record<string, unknown>
  const pick: StylePick = rec.pick === 'sequential' ? 'sequential' : 'random'
  const mode = rec.mode
  if (mode !== 'single' && mode !== 'multi') return { ...NO_STYLE, pick }
  const ids: Array<number> = []
  if (Array.isArray(rec.ids)) {
    for (const id of rec.ids) {
      if (typeof id === 'number' && Number.isInteger(id) && id > 0) {
        if (!ids.includes(id)) ids.push(id)
      }
    }
  }
  if (ids.length === 0) return { ...NO_STYLE, pick }
  return { mode, ids: mode === 'single' ? ids.slice(0, 1) : ids, pick }
}

/** Stored scene column (TEXT JSON, NULL = follow the project). */
export function parseSceneStyle(
  json: string | null | undefined,
): StyleChoice | null {
  if (json == null || json === '') return null
  try {
    return sanitizeStyleChoice(JSON.parse(json))
  } catch {
    return null
  }
}

/** Scene value (null = follow) ?? project value. */
export function effectiveStyleChoice(
  scene: StyleChoice | null,
  project: StyleChoice,
): StyleChoice {
  return scene ?? project
}

/** Same choice (mode, ids in order, pick — pick ignored unless multi). */
export function sameStyleChoice(a: StyleChoice, b: StyleChoice): boolean {
  if (a.mode !== b.mode) return false
  if (a.mode === 'none') return true
  if (a.ids.length !== b.ids.length || a.ids.some((id, i) => id !== b.ids[i]))
    return false
  return a.mode !== 'multi' || a.pick === b.pick
}

/** A style copied into a job at Generate time. */
export interface StyleSnapshot {
  id: number
  name: string
  prompt: string
  negative: string
  params: StyleParams
  loras: Array<LoraEntry>
  /** The style's engine (absent in old jobs = fits any engine) */
  engine?: StyleEngine
}

/** `ResolvedPrompts.styleChoice`: the styles one image picks from. */
export interface StyleChoiceSnapshot {
  pick: 'single' | 'random' | 'sequential'
  styles: Array<StyleSnapshot>
}

/** Snapshot of a choice (deleted ids dropped; nothing left → undefined). */
export function snapshotChoice(
  choice: StyleChoice,
  byId: Map<number, StyleSnapshot>,
): StyleChoiceSnapshot | undefined {
  if (choice.mode === 'none') return undefined
  const styles = choice.ids.flatMap((id) => {
    const s = byId.get(id)
    return s ? [s] : []
  })
  if (styles.length === 0) return undefined
  return {
    pick: choice.mode === 'single' ? 'single' : choice.pick,
    styles: choice.mode === 'single' ? styles.slice(0, 1) : styles,
  }
}

/**
 * The style of the image at `index` (0-based within the job; restart-safe):
 * single → the one, sequential → `index % n`, random → `random()`.
 */
export function resolveStyleForImage(
  snap: StyleChoiceSnapshot | undefined,
  index: number,
  random: () => number,
): StyleSnapshot | null {
  const n = snap?.styles.length ?? 0
  if (!snap || n === 0) return null
  if (snap.pick === 'single') return snap.styles[0]
  if (snap.pick === 'sequential') return snap.styles[Math.max(0, index) % n]
  return snap.styles[Math.min(n - 1, Math.max(0, Math.floor(random() * n)))]
}

/** `style prompt, general` (empty parts dropped). */
export function prependStylePrompt(
  general: string,
  stylePrompt: string,
): string {
  const s = stylePrompt.trim().replace(/,\s*$/, '').trim()
  if (!s) return general
  const g = general.trim()
  return g ? `${s}, ${general.trimStart()}` : s
}

/** The negative / settings part of a snapshot in the shape the old helpers take. */
export function snapshotToStyleInfo(style: StyleSnapshot): StyleInfo {
  return {
    bundleId: style.id,
    name: style.name,
    negative: style.negative,
    params: style.params,
  }
}

/**
 * Preview text of a choice's prompt: single → its prompt, multi → `{그림체: a | b}`
 * (the label is `prefix`).
 */
export function previewStylePrompt(
  snap: StyleChoiceSnapshot | undefined,
  prefix = '그림체',
): string {
  if (!snap || snap.styles.length === 0) return ''
  if (snap.pick === 'single') return snap.styles[0].prompt
  const body = snap.styles.map((s) => s.prompt.trim() || s.name).join(' | ')
  return `{${prefix}: ${body}}`
}

export interface StyleSummaryLabels {
  others: (count: number) => string
  random: string
  sequential: string
}

const KO_SUMMARY: StyleSummaryLabels = {
  others: (n) => ` 외 ${n}`,
  random: '랜덤',
  sequential: '순서대로',
}

/**
 * Display text: `수채화` (single) / `수채화 외 1 · 랜덤` (multi); '' for none.
 * Unknown (deleted) ids are skipped.
 */
export function styleChoiceSummary(
  choice: StyleChoice,
  names: Map<number, string>,
  labels: StyleSummaryLabels = KO_SUMMARY,
): string {
  if (choice.mode === 'none') return ''
  const known = choice.ids.flatMap((id) => {
    const n = names.get(id)
    return n !== undefined ? [n] : []
  })
  if (known.length === 0) return ''
  if (choice.mode === 'single') return known[0]
  const head =
    known.length > 1
      ? `${known[0]}${labels.others(known.length - 1)}`
      : known[0]
  return `${head} · ${choice.pick === 'sequential' ? labels.sequential : labels.random}`
}

/** Remove one id from a choice (style deleted): single → none. */
export function removeStyleId(choice: StyleChoice, id: number): StyleChoice {
  if (!choice.ids.includes(id)) return choice
  return sanitizeStyleChoice({
    ...choice,
    ids: choice.ids.filter((x) => x !== id),
  })
}

/**
 * A snapshot with each style's prompt and negative passed through `resolve`
 * (bundle references / slots resolved at Generate time, so the job keeps the
 * final text).
 */
export function resolveSnapshotTexts(
  snap: StyleChoiceSnapshot,
  resolve: (text: string, field: 'prompt' | 'negative') => string,
): StyleChoiceSnapshot {
  return {
    ...snap,
    styles: snap.styles.map((s) => ({
      ...s,
      prompt: resolve(s.prompt, 'prompt'),
      negative: resolve(s.negative, 'negative'),
    })),
  }
}

/** Does a style of `styleEngine` apply to `engine`? (unknown = old job → yes) */
export function styleFitsEngine(
  styleEngine: StyleEngine | undefined,
  engine: StyleEngine,
): boolean {
  return styleEngine === undefined || styleEngine === engine
}

/** The engine a Params object uses (`engine: 'comfyui'`, else NovelAI). */
export function paramsEngine(params: Record<string, unknown>): StyleEngine {
  return params.engine === 'comfyui' ? 'comfyui' : 'nai'
}

/** Styles a picker offers for this engine (list order kept). */
export function stylesForEngine<T extends { engine: StyleEngine }>(
  styles: ReadonlyArray<T>,
  engine: StyleEngine,
): Array<T> {
  return styles.filter((s) => s.engine === engine)
}

/**
 * Ids in a choice whose style is made for the other engine: kept in the
 * choice, shown as "다른 엔진용 — 적용 안 됨" and skipped when generating.
 * Unknown (deleted / not loaded) ids are not reported.
 */
export function otherEngineIds(
  choice: StyleChoice,
  engineOf: (id: number) => StyleEngine | undefined,
  engine: StyleEngine,
): Array<number> {
  return choice.ids.filter((id) => {
    const e = engineOf(id)
    return e !== undefined && e !== engine
  })
}

/**
 * The part of a choice copy a job of `engine` uses: styles of the other
 * engine are dropped (old copies without an engine stay); nothing left →
 * undefined (no style).
 */
export function snapshotForEngine(
  snap: StyleChoiceSnapshot | undefined,
  engine: StyleEngine,
): StyleChoiceSnapshot | undefined {
  if (!snap) return undefined
  const styles = snap.styles.filter((s) => styleFitsEngine(s.engine, engine))
  if (styles.length === 0) return undefined
  if (styles.length === snap.styles.length) return snap
  return { ...snap, styles }
}

/**
 * What switching a style to `to` would clear: the other engine's sampler /
 * scheduler and (to NovelAI) its LoRAs.
 */
export function engineSwitchLosses(
  style: { params: StyleParams; loras: ReadonlyArray<unknown> },
  to: StyleEngine,
): { sampler: boolean; loras: number } {
  const p = style.params
  const sampler =
    to === 'comfyui'
      ? !!(p.sampler || p.scheduler)
      : !!(p.comfySampler || p.comfyScheduler)
  return { sampler, loras: to === 'nai' ? style.loras.length : 0 }
}

/**
 * Engine of a style made before styles had one (migration 0030 rule):
 * LoRAs or ComfyUI sampler names → ComfyUI, else NovelAI.
 */
export function inferStyleEngine(
  params: StyleParams,
  loraCount: number,
): StyleEngine {
  return loraCount > 0 || params.comfySampler || params.comfyScheduler
    ? 'comfyui'
    : 'nai'
}
