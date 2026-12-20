/** Geometry helpers for floating windows (Tag Search, Agent) (pure). */

export interface WindowRect {
  x: number
  y: number
  w: number
  h: number
}

export interface WindowSize {
  w: number
  h: number
}

export const MIN_W = 320
export const MIN_H = 360
const DEFAULT_W = 440
const DEFAULT_H = 560
const MARGIN = 16

/** Keep the rect inside the viewport (size first, then position). */
export function clampRect(
  r: WindowRect,
  vw: number,
  vh: number,
  min: WindowSize = { w: MIN_W, h: MIN_H },
): WindowRect {
  const w = Math.round(Math.min(Math.max(r.w, Math.min(min.w, vw)), vw))
  const h = Math.round(Math.min(Math.max(r.h, Math.min(min.h, vh)), vh))
  const x = Math.round(Math.min(Math.max(r.x, 0), Math.max(vw - w, 0)))
  const y = Math.round(Math.min(Math.max(r.y, 0), Math.max(vh - h, 0)))
  return { x, y, w, h }
}

/** Bottom-right default (~440x560 unless `size`), clamped for small viewports. */
export function defaultRect(
  vw: number,
  vh: number,
  size: WindowSize = { w: DEFAULT_W, h: DEFAULT_H },
  min?: WindowSize,
): WindowRect {
  const w = Math.min(size.w, vw - MARGIN * 2)
  const h = Math.min(size.h, vh - MARGIN * 2)
  return clampRect(
    { x: vw - w - MARGIN, y: vh - h - MARGIN, w, h },
    vw,
    vh,
    min,
  )
}

export function parseRect(json: string | null): WindowRect | null {
  if (!json) return null
  try {
    return toRect(JSON.parse(json))
  } catch {
    return null
  }
}

/** A parsed value → rect when it has four finite numbers. */
export function toRect(v: unknown): WindowRect | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Partial<WindowRect>
  return [r.x, r.y, r.w, r.h].every(
    (n) => typeof n === 'number' && Number.isFinite(n),
  )
    ? (r as WindowRect)
    : null
}
