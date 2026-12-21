/**
 * Pure SnapRef (Anima / MOSS-Image) logic for ComfyUI optional references:
 * config sanitization, backend detection, automatic single-vs-Mix mode
 * resolution, per-backend item caps/warnings, and metadata formatting.
 */
import { REF_CLASS } from './comfy-types'
import type {
  ApiPrompt,
  ComfyRefSnapshotItem,
  ComfyReferenceConfig,
  ComfyRefsSnapshot,
  ComfySnapRefStatus,
  SnapRefBackend,
  SnapRefBackendHint,
  SnapRefBackground,
  SnapRefCardMode,
} from './comfy-types'

export const SNAPREF_MAX_ANIMA = 8
export const SNAPREF_MAX_ANIMA_DUO_CHARS = 2
export const SNAPREF_MAX_MOSS = 4

export const DEFAULT_COMFY_REFERENCE: ComfyReferenceConfig = {
  enabled: false,
  fidelity: 1.0,
  strength: 1.0,
  twoCharacters: false,
  background: 'auto',
}

const VALID_MODES = new Set<SnapRefCardMode>([
  'character&style',
  'character',
  'style',
])
const VALID_BACKGROUNDS = new Set<SnapRefBackground>([
  'auto',
  'remove',
  'keep',
])

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function finiteNum(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

export function normalizeSnapRefMode(v: unknown): SnapRefCardMode {
  if (typeof v === 'string') {
    const low = v.toLowerCase()
    if (low === 'cs') return 'character&style'
    if (low === 'char') return 'character'
    if (VALID_MODES.has(low as SnapRefCardMode)) return low as SnapRefCardMode
  }
  return 'character&style'
}

export function sanitizeComfyReference(raw: unknown): ComfyReferenceConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { ...DEFAULT_COMFY_REFERENCE }
  const r = raw as Record<string, unknown>
  const bg =
    typeof r.background === 'string' &&
    VALID_BACKGROUNDS.has(r.background as SnapRefBackground)
      ? (r.background as SnapRefBackground)
      : DEFAULT_COMFY_REFERENCE.background
  const adapter =
    typeof r.adapter === 'string' && r.adapter.trim() && r.adapter !== 'auto'
      ? r.adapter.trim()
      : undefined
  return {
    enabled: Boolean(r.enabled),
    fidelity:
      Math.round(
        clamp(finiteNum(r.fidelity, DEFAULT_COMFY_REFERENCE.fidelity), 0, 1) *
          100,
      ) / 100,
    strength:
      Math.round(
        clamp(finiteNum(r.strength, DEFAULT_COMFY_REFERENCE.strength), 0, 2) *
          100,
      ) / 100,
    twoCharacters: Boolean(r.twoCharacters),
    background: bg,
    ...(adapter ? { adapter } : {}),
  }
}

export function apiHasRefNode(api: ApiPrompt | undefined | null): boolean {
  if (!api) return false
  return Object.values(api).some((n) => n?.class_type === REF_CLASS)
}

/**
 * Inspect the workflow's `Studio87Reference` node(s) to determine whether the
 * workflow targets Anima or MOSS-Image and read its default adapter widget.
 */
export function inspectApiRefNode(api: ApiPrompt | undefined | null): {
  hasRefNode: boolean
  backendHint: SnapRefBackendHint
  defaultAdapter?: string
} {
  if (!api) return { hasRefNode: false, backendHint: 'unknown' }
  const node = Object.values(api).find((n) => n?.class_type === REF_CLASS)
  if (!node) return { hasRefNode: false, backendHint: 'unknown' }
  const rawAdapter =
    typeof node.inputs?.adapter === 'string' ? node.inputs.adapter.trim() : ''
  const defaultAdapter =
    rawAdapter && rawAdapter !== 'auto' ? rawAdapter : undefined
  const clipWired = Array.isArray(node.inputs?.clip)
  const backendHint = inferBackendFromAdapter(defaultAdapter, clipWired)
  return { hasRefNode: true, backendHint, defaultAdapter }
}

/** Infer backend from adapter name prefix/substring and whether CLIP is wired. */
export function inferBackendFromAdapter(
  adapter: string | undefined,
  clipWired?: boolean,
): SnapRefBackendHint {
  if (adapter) {
    const low = adapter.toLowerCase()
    if (low.startsWith('moss:') || low.includes('moss')) return 'moss'
    if (low.startsWith('anima:') || low.includes('snapref')) return 'anima'
  }
  if (clipWired === true) return 'anima'
  if (clipWired === false) return 'moss'
  return 'unknown'
}

/**
 * Effective backend for the UI given workflow hint, user adapter override, and
 * installed ComfyUI SnapRef diagnostics. Falls back to 'anima' when unknown.
 */
export function resolveEffectiveBackend(args: {
  workflowHint?: SnapRefBackendHint
  adapterOverride?: string
  status?: ComfySnapRefStatus | null
}): SnapRefBackend {
  if (args.adapterOverride) {
    const fromOverride = inferBackendFromAdapter(args.adapterOverride)
    if (fromOverride !== 'unknown') return fromOverride
  }
  if (args.workflowHint === 'anima' || args.workflowHint === 'moss')
    return args.workflowHint
  if (args.status) {
    if (args.status.moss.installed && !args.status.anima.installed)
      return 'moss'
    if (args.status.anima.installed && !args.status.moss.installed)
      return 'anima'
  }
  return 'anima'
}

/** Strip internal `moss:` / `anima:` prefix for display or matching ComfyUI lists. */
export function stripAdapterPrefix(adapter: string | undefined): string {
  if (!adapter) return ''
  if (adapter.startsWith('moss:')) return adapter.slice('moss:'.length)
  if (adapter.startsWith('anima:')) return adapter.slice('anima:'.length)
  return adapter
}

/** Effective Anima mode derived from active cards (single mode vs auto-Mix). */
export type ResolvedAnimaMode =
  | 'character&style'
  | 'character'
  | 'style'
  | 'mix'

export function resolveAnimaMode(
  items: ReadonlyArray<{ mode: SnapRefCardMode; strength: number }>,
): ResolvedAnimaMode {
  const active = items.filter((i) => i.strength > 0)
  if (active.length === 0) return 'character&style'
  const modes = new Set(active.map((i) => normalizeSnapRefMode(i.mode)))
  if (modes.size === 1) return [...modes][0]
  return 'mix'
}

/**
 * Mark which enabled reference items will actually be applied vs skipped due to
 * backend caps (Moss max 4, Anima max 8, Anima two_characters max 2 character
 * cards + optional style cards).
 */
export function evaluateItemLimits<
  T extends { enabled: number | boolean; strength: number; mode?: string },
>(
  items: ReadonlyArray<T>,
  backend: SnapRefBackend,
  twoCharacters: boolean,
): Array<{ item: T; applied: boolean; reason?: 'zero' | 'cap' | 'duoCap' }> {
  const maxTotal = backend === 'moss' ? SNAPREF_MAX_MOSS : SNAPREF_MAX_ANIMA
  let totalUsed = 0
  let charUsed = 0
  return items.map((item) => {
    if (!item.enabled) return { item, applied: false }
    if (item.strength <= 0) return { item, applied: false, reason: 'zero' }
    if (totalUsed >= maxTotal) return { item, applied: false, reason: 'cap' }
    if (backend === 'anima' && twoCharacters) {
      const m = normalizeSnapRefMode(item.mode)
      if (m !== 'style') {
        if (charUsed >= SNAPREF_MAX_ANIMA_DUO_CHARS)
          return { item, applied: false, reason: 'duoCap' }
        charUsed++
      }
    }
    totalUsed++
    return { item, applied: true }
  })
}

export type SnapRefCapabilityWarning =
  | 'noRefNode'
  | 'nodeNotInstalled'
  | 'adapterNoStyle'
  | 'adapterNoDuo'
  | 'mossNoMatting'

/**
 * Compute non-blocking UI warnings for the current ComfyUI SnapRef setup.
 */
export function snapRefWarnings(args: {
  enabled: boolean
  hasRefNode: boolean
  backend: SnapRefBackend
  config: ComfyReferenceConfig
  items: ReadonlyArray<{
    enabled: number | boolean
    strength: number
    mode?: string
  }>
  defaultAdapter?: string
  status?: ComfySnapRefStatus | null
}): Array<SnapRefCapabilityWarning> {
  if (!args.enabled) return []
  const out: Array<SnapRefCapabilityWarning> = []
  if (!args.hasRefNode) out.push('noRefNode')
  const st = args.status
  if (!st) return out

  if (args.backend === 'anima') {
    if (!st.anima.installed) {
      out.push('nodeNotInstalled')
      return out
    }
    const active = args.items.filter((i) => i.enabled && i.strength > 0)
    const adapterName = stripAdapterPrefix(
      args.config.adapter ?? args.defaultAdapter,
    )
    const adapterKeys = Object.keys(st.anima.adapters)
    const resolvedName =
      adapterName && st.anima.adapters[adapterName]
        ? adapterName
        : adapterKeys[0]
    const info = resolvedName ? st.anima.adapters[resolvedName] : undefined
    if (info && !info.error) {
      const usesStyle = active.some(
        (i) => normalizeSnapRefMode(i.mode) === 'style',
      )
      if (usesStyle && info.style === false) out.push('adapterNoStyle')
      const animaMode = resolveAnimaMode(
        active.map((i) => ({
          mode: normalizeSnapRefMode(i.mode),
          strength: i.strength,
        })),
      )
      if (args.config.twoCharacters && animaMode !== 'style' && info.duo === false)
        out.push('adapterNoDuo')
    }
  } else {
    if (!st.moss.installed) {
      out.push('nodeNotInstalled')
      return out
    }
    if (args.config.background === 'remove' && !st.moss.mattingReady)
      out.push('mossNoMatting')
  }
  return out
}

/** Prompt writing hint key matching the current active SnapRef mode. */
export type SnapRefPromptHint = 'sceneOnly' | 'styleOnly' | 'twoCharacters'

export function snapRefPromptHint(
  backend: SnapRefBackend,
  config: ComfyReferenceConfig,
  items: ReadonlyArray<{
    enabled: number | boolean
    strength: number
    mode?: string
  }>,
): SnapRefPromptHint {
  if (backend === 'moss') return 'sceneOnly'
  const active = items
    .filter((i) => i.enabled && i.strength > 0)
    .map((i) => ({
      mode: normalizeSnapRefMode(i.mode),
      strength: i.strength,
    }))
  const mode = resolveAnimaMode(active)
  if (mode === 'style') return 'styleOnly'
  if (config.twoCharacters) return 'twoCharacters'
  return 'sceneOnly'
}

export interface StoredSnapRefMeta {
  backend: SnapRefBackend
  adapter?: string
  mode?: ResolvedAnimaMode
  fidelity: number
  strength?: number
  twoCharacters?: boolean
  background?: SnapRefBackground
  items: Array<{
    mode?: SnapRefCardMode
    strength: number
  }>
}

/** Build the compact metadata object recorded in `generated_images.metadata`. */
export function buildSnapRefImageMeta(
  snap: ComfyRefsSnapshot,
  backend: SnapRefBackend,
  defaultAdapter?: string,
): StoredSnapRefMeta | undefined {
  if (!snap.enabled || snap.items.length === 0) return undefined
  const evaluated = evaluateItemLimits(
    snap.items.map((it) => ({ ...it, enabled: true })),
    backend,
    snap.twoCharacters,
  )
  const applied = evaluated.filter((e) => e.applied).map((e) => e.item)
  if (applied.length === 0) return undefined
  if (backend === 'moss' && snap.strength <= 0) return undefined

  const adapter = stripAdapterPrefix(snap.adapter ?? defaultAdapter) || undefined
  if (backend === 'moss') {
    return {
      backend: 'moss',
      ...(adapter && { adapter }),
      fidelity: snap.fidelity,
      strength: snap.strength,
      background: snap.background,
      items: applied.map((it) => ({ strength: it.strength })),
    }
  }
  const mode = resolveAnimaMode(applied)
  return {
    backend: 'anima',
    ...(adapter && { adapter }),
    mode,
    fidelity: snap.fidelity,
    ...(snap.twoCharacters && mode !== 'style' && { twoCharacters: true }),
    items: applied.map((it) => ({
      mode: it.mode,
      strength: it.strength,
    })),
  }
}

/** Sanitize a `ComfyRefsSnapshot` read from `resolved_parameters.comfyRefs`. */
export function sanitizeComfyRefsSnapshot(
  raw: unknown,
): ComfyRefsSnapshot | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const cfg = sanitizeComfyReference(r)
  if (!cfg.enabled || !Array.isArray(r.items)) return undefined
  const items: Array<ComfyRefSnapshotItem> = []
  for (const it of r.items) {
    if (!it || typeof it !== 'object') continue
    const o = it as Record<string, unknown>
    if (typeof o.filePath !== 'string' || !o.filePath) continue
    items.push({
      id: typeof o.id === 'number' ? o.id : 0,
      filePath: o.filePath,
      thumbnailPath:
        typeof o.thumbnailPath === 'string' ? o.thumbnailPath : null,
      mode: normalizeSnapRefMode(o.mode),
      strength:
        Math.round(clamp(finiteNum(o.strength, 1.0), 0, 2) * 100) / 100,
    })
  }
  if (items.length === 0) return undefined
  return { ...cfg, items }
}
