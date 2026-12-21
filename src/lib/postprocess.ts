/**
 * Asset postprocess configuration (background removal + character outline),
 * sanitization, hashing, and shared client/server display URL resolution.
 * Pure TypeScript — no Node or browser I/O.
 */

export interface OutlineConfig {
  enabled: boolean
  /** 6-digit hex color like `#ffffff` */
  color: string
  /** Outline thickness in pixels (1..64) */
  width: number
  /** Edge softness in pixels (0..20) */
  feather: number
  /** Opacity in percent (0..100) */
  opacity: number
}

export interface AssetPostprocessConfig {
  /** Automatically run ONNX background removal on newly generated opaque images */
  autoRemoveBackground: boolean
  /** Non-destructive character outline applied on display, preview, and ZIP export */
  outline: OutlineConfig
}

export const OUTLINE_LIMITS = {
  width: { min: 1, max: 64, default: 6 },
  feather: { min: 0, max: 20, default: 1.0 },
  opacity: { min: 0, max: 100, default: 100 },
} as const

export const DEFAULT_OUTLINE_CONFIG: OutlineConfig = {
  enabled: false,
  color: '#ffffff',
  width: OUTLINE_LIMITS.width.default,
  feather: OUTLINE_LIMITS.feather.default,
  opacity: OUTLINE_LIMITS.opacity.default,
}

export const DEFAULT_POSTPROCESS_CONFIG: AssetPostprocessConfig = {
  autoRemoveBackground: false,
  outline: { ...DEFAULT_OUTLINE_CONFIG },
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

function finiteNumber(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) ? n : fallback
}

export function sanitizeHexColor(v: unknown, fallback = '#ffffff'): string {
  if (typeof v !== 'string') return fallback
  const trimmed = v.trim()
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toLowerCase()
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed.toLowerCase()}`
  return fallback
}

export function parseHexRgb(hex: string): [number, number, number] {
  const clean = sanitizeHexColor(hex)
  return [
    parseInt(clean.slice(1, 3), 16),
    parseInt(clean.slice(3, 5), 16),
    parseInt(clean.slice(5, 7), 16),
  ]
}

export function sanitizeOutlineConfig(raw: unknown): OutlineConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_OUTLINE_CONFIG }
  const r = raw as Record<string, unknown>
  const width = Math.round(
    clamp(
      finiteNumber(r.width, OUTLINE_LIMITS.width.default),
      OUTLINE_LIMITS.width.min,
      OUTLINE_LIMITS.width.max,
    ),
  )
  const featherRaw = clamp(
    finiteNumber(r.feather, OUTLINE_LIMITS.feather.default),
    OUTLINE_LIMITS.feather.min,
    OUTLINE_LIMITS.feather.max,
  )
  const feather = Math.round(featherRaw * 10) / 10
  const opacity = Math.round(
    clamp(
      finiteNumber(r.opacity, OUTLINE_LIMITS.opacity.default),
      OUTLINE_LIMITS.opacity.min,
      OUTLINE_LIMITS.opacity.max,
    ),
  )
  return {
    enabled: r.enabled === true,
    color: sanitizeHexColor(r.color, DEFAULT_OUTLINE_CONFIG.color),
    width,
    feather,
    opacity,
  }
}

export function sanitizePostprocessConfig(
  raw: unknown,
): AssetPostprocessConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      autoRemoveBackground: false,
      outline: { ...DEFAULT_OUTLINE_CONFIG },
    }
  }
  const r = raw as Record<string, unknown>
  return {
    autoRemoveBackground: r.autoRemoveBackground === true,
    outline: sanitizeOutlineConfig(r.outline),
  }
}

/** Read postprocess config from a `projects.parameters` JSON object or string. */
export function postprocessFromProjectParams(
  params: Record<string, unknown> | string | null | undefined,
): AssetPostprocessConfig {
  if (!params) return sanitizePostprocessConfig(null)
  if (typeof params === 'string') {
    try {
      const parsed = JSON.parse(params) as Record<string, unknown>
      return sanitizePostprocessConfig(parsed?.postprocess)
    } catch {
      return sanitizePostprocessConfig(null)
    }
  }
  return sanitizePostprocessConfig(params.postprocess)
}

export function hasActivePostprocess(config: AssetPostprocessConfig): boolean {
  return config.autoRemoveBackground || config.outline.enabled
}

/** Deterministic short key for cache-busting & LRU lookup of outline parameters. */
export function outlineConfigHash(outline: OutlineConfig): string {
  const s = sanitizeOutlineConfig(outline)
  return `${s.color.slice(1)}-${s.width}-${s.feather}-${s.opacity}`
}

export interface PostprocessConfigMap {
  quick: AssetPostprocessConfig
  projects: Record<number, AssetPostprocessConfig>
}

export function configForProject(
  map: PostprocessConfigMap | null | undefined,
  projectId: number | null | undefined,
): AssetPostprocessConfig {
  if (!map) return DEFAULT_POSTPROCESS_CONFIG
  if (projectId == null) return map.quick
  return map.projects[projectId] ?? DEFAULT_POSTPROCESS_CONFIG
}

export interface ImagePostprocessFields {
  id: number
  projectId?: number | null
  filePath: string
  thumbnailPath?: string | null
  hasAlpha?: number | boolean | null
  cutoutPath?: string | null
  cutoutThumbnailPath?: string | null
}

function stripPrefix(p: string, prefix: string): string {
  return p.replace(/^\.\//, '').replace(prefix, '')
}

export function originalImageUrl(filePath: string): string {
  return `/api/images/${stripPrefix(filePath, 'data/images/')}`
}

export function originalThumbnailUrl(
  thumbnailPath: string | null | undefined,
  filePath: string,
): string {
  if (thumbnailPath) {
    return `/api/thumbnails/${stripPrefix(thumbnailPath, 'data/thumbnails/')}`
  }
  return originalImageUrl(filePath)
}

export function cutoutImageUrl(cutoutPath: string): string {
  return `/api/cutouts/${stripPrefix(cutoutPath, 'data/cutouts/')}`
}

export function cutoutThumbUrl(
  cutoutThumbnailPath: string | null | undefined,
  cutoutPath: string,
): string {
  if (cutoutThumbnailPath) {
    return `/api/cutout-thumbnails/${stripPrefix(cutoutThumbnailPath, 'data/cutout-thumbnails/')}`
  }
  return cutoutImageUrl(cutoutPath)
}

export function isImageTransparent(
  img: Pick<ImagePostprocessFields, 'hasAlpha' | 'cutoutPath'>,
): boolean {
  return Boolean(img.cutoutPath) || Boolean(img.hasAlpha)
}

export interface ResolvedDisplayImage {
  src: string
  /** True when the rendered image has a transparent background (use checkerboard) */
  isTransparent: boolean
  /** True when cutout and/or outline postprocessing is shown instead of raw original */
  isProcessed: boolean
  /** True when the image has a derived cutout that can be restored or toggled */
  hasCutout: boolean
}

export function resolveDisplayImage(
  img: ImagePostprocessFields,
  config: AssetPostprocessConfig | null | undefined,
  options?: {
    size?: 'full' | 'thumb'
    showOriginal?: boolean
    /** Optional cache-busting token when a cutout was just replaced */
    revision?: number
  },
): ResolvedDisplayImage {
  const size = options?.size ?? 'full'
  const showOriginal = options?.showOriginal === true
  const hasCutout = Boolean(img.cutoutPath)
  const originalHasAlpha = Boolean(img.hasAlpha)
  const rawSrc =
    size === 'thumb'
      ? originalThumbnailUrl(img.thumbnailPath, img.filePath)
      : originalImageUrl(img.filePath)

  if (showOriginal) {
    return {
      src: rawSrc,
      isTransparent: originalHasAlpha,
      isProcessed: false,
      hasCutout,
    }
  }

  const hasTransparentSource = hasCutout || originalHasAlpha
  const outline = config?.outline
  const outlineOn = Boolean(outline?.enabled && outline.opacity > 0)

  if (hasTransparentSource && outline && outlineOn) {
    const hash = outlineConfigHash(outline)
    const rev = options?.revision ? `&r=${options.revision}` : ''
    const src = `/api/processed-images/${img.id}?size=${size}&v=${hash}&c=${hasCutout ? '1' : '0'}${rev}`
    return {
      src,
      isTransparent: true,
      isProcessed: true,
      hasCutout,
    }
  }

  if (img.cutoutPath) {
    const base =
      size === 'thumb'
        ? cutoutThumbUrl(img.cutoutThumbnailPath, img.cutoutPath)
        : cutoutImageUrl(img.cutoutPath)
    const src = options?.revision ? `${base}?r=${options.revision}` : base
    return {
      src,
      isTransparent: true,
      isProcessed: true,
      hasCutout: true,
    }
  }

  return {
    src: rawSrc,
    isTransparent: originalHasAlpha,
    isProcessed: false,
    hasCutout: false,
  }
}
