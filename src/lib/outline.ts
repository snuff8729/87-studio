/**
 * Pure TypeScript character outline algorithm matching the distance-transform
 * destination-over pipeline:
 *   1. Transparency check (>= 0.1% pixels with alpha < 255)
 *   2. Foreground mask (alpha >= 96)
 *   3. 8-connected noise removal (< 16px islands)
 *   4. Exact 2D Euclidean Distance Transform (Felzenszwalb-Huttenlocher, O(W*H))
 *   5. Coverage (linear 1px AA when feather = 0, smoothstep when feather > 0)
 *   6. Un-premultiplied destination-over composite behind the character
 */
import { parseHexRgb, sanitizeOutlineConfig } from './postprocess'
import type { OutlineConfig } from './postprocess'

const MIN_TRANSPARENT_RATIO = 0.001 // 0.1%
const FOREGROUND_ALPHA_THRESHOLD = 96
const MIN_COMPONENT_PIXELS = 16
const INF = 1e20

export interface AlphaAnalysis {
  hasMeaningfulAlpha: boolean
  transparentRatio: number
  maxAlpha: number
  minAlpha: number
}

/** Analyze raw 4-channel RGBA buffer transparency. */
export function analyzeAlpha(
  rgba: Uint8Array,
  width: number,
  height: number,
): AlphaAnalysis {
  const total = width * height
  if (total <= 0 || rgba.length < total * 4) {
    return {
      hasMeaningfulAlpha: false,
      transparentRatio: 0,
      maxAlpha: 0,
      minAlpha: 0,
    }
  }
  let transparent = 0
  let maxAlpha = 0
  let minAlpha = 255
  for (let i = 3; i < total * 4; i += 4) {
    const a = rgba[i]
    if (a < 255) transparent++
    if (a > maxAlpha) maxAlpha = a
    if (a < minAlpha) minAlpha = a
  }
  const transparentRatio = transparent / total
  return {
    hasMeaningfulAlpha: transparentRatio >= MIN_TRANSPARENT_RATIO && maxAlpha > 10,
    transparentRatio,
    maxAlpha,
    minAlpha,
  }
}

/**
 * Remove 8-connected foreground components smaller than `minPixels` in-place.
 * Returns total remaining foreground pixels.
 */
function removeSmallComponents(
  fg: Uint8Array,
  width: number,
  height: number,
  minPixels: number,
): number {
  const total = width * height
  const visited = new Uint8Array(total)
  const queue = new Int32Array(total)
  let remaining = 0

  for (let start = 0; start < total; start++) {
    if (fg[start] === 0 || visited[start] === 1) continue
    let head = 0
    let tail = 0
    queue[tail++] = start
    visited[start] = 1

    while (head < tail) {
      const idx = queue[head++]
      const y = (idx / width) | 0
      const x = idx - y * width
      const y0 = y > 0 ? y - 1 : 0
      const y1 = y + 1 < height ? y + 1 : height - 1
      const x0 = x > 0 ? x - 1 : 0
      const x1 = x + 1 < width ? x + 1 : width - 1
      for (let ny = y0; ny <= y1; ny++) {
        const row = ny * width
        for (let nx = x0; nx <= x1; nx++) {
          const nIdx = row + nx
          if (fg[nIdx] === 1 && visited[nIdx] === 0) {
            visited[nIdx] = 1
            queue[tail++] = nIdx
          }
        }
      }
    }

    if (tail < minPixels) {
      for (let k = 0; k < tail; k++) fg[queue[k]] = 0
    } else {
      remaining += tail
    }
  }
  return remaining
}

/**
 * 1D squared Euclidean distance transform (Felzenszwalb & Huttenlocher, 2012).
 * `f` has length >= n; result is written into `d` of length >= n.
 * `v` (Int32Array, len >= n) and `z` (Float64Array, len >= n + 1) are scratch buffers.
 */
function edt1d(
  f: Float64Array,
  n: number,
  d: Float64Array,
  v: Int32Array,
  z: Float64Array,
): void {
  let k = 0
  v[0] = 0
  z[0] = -INF
  z[1] = INF
  for (let q = 1; q < n; q++) {
    const fq = f[q]
    let s: number
    for (;;) {
      const vk = v[k]
      s = (fq + q * q - (f[vk] + vk * vk)) / (2 * q - 2 * vk)
      if (s <= z[k]) {
        k--
        if (k < 0) {
          k = 0
          v[0] = q
          z[0] = -INF
          z[1] = INF
          break
        }
      } else {
        k++
        v[k] = q
        z[k] = s
        z[k + 1] = INF
        break
      }
    }
  }
  k = 0
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++
    const diff = q - v[k]
    d[q] = diff * diff + f[v[k]]
  }
}

/** Compute exact 2D Euclidean distance from each pixel to the nearest pixel with `fg[i] === 1`. */
export function computeEuclideanDistanceField(
  fg: Uint8Array,
  width: number,
  height: number,
): Float32Array {
  const total = width * height
  const maxDim = Math.max(width, height)
  const f = new Float64Array(maxDim)
  const d = new Float64Array(maxDim)
  const v = new Int32Array(maxDim)
  const z = new Float64Array(maxDim + 1)
  const intermediate = new Float64Array(total)

  // Pass 1: transform along columns
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      f[y] = fg[y * width + x] === 1 ? 0 : INF
    }
    edt1d(f, height, d, v, z)
    for (let y = 0; y < height; y++) {
      intermediate[y * width + x] = d[y]
    }
  }

  // Pass 2: transform along rows
  const dist = new Float32Array(total)
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      f[x] = intermediate[row + x]
    }
    edt1d(f, width, d, v, z)
    for (let x = 0; x < width; x++) {
      dist[row + x] = Math.sqrt(d[x])
    }
  }
  return dist
}

export interface OutlineResult {
  data: Uint8Array
  applied: boolean
}

/**
 * Apply character outline behind an RGBA image buffer.
 * Returns a new Uint8Array when applied, or the original buffer with `applied: false`
 * when skipped (disabled, opaque image, zero opacity, or empty foreground).
 */
export function applyCharacterOutline(
  rgba: Uint8Array,
  width: number,
  height: number,
  rawConfig: OutlineConfig,
): OutlineResult {
  const cfg = sanitizeOutlineConfig(rawConfig)
  if (!cfg.enabled || cfg.opacity <= 0) {
    return { data: rgba, applied: false }
  }

  const analysis = analyzeAlpha(rgba, width, height)
  if (!analysis.hasMeaningfulAlpha) {
    return { data: rgba, applied: false }
  }

  const total = width * height
  const fg = new Uint8Array(total)
  for (let i = 0; i < total; i++) {
    if (rgba[i * 4 + 3] >= FOREGROUND_ALPHA_THRESHOLD) fg[i] = 1
  }

  const remaining = removeSmallComponents(
    fg,
    width,
    height,
    MIN_COMPONENT_PIXELS,
  )
  if (remaining === 0) {
    return { data: rgba, applied: false }
  }

  const dist = computeEuclideanDistanceField(fg, width, height)
  const [lr, lg, lb] = parseHexRgb(cfg.color)
  const w = cfg.width
  const f = cfg.feather
  const o = cfg.opacity / 100
  const invFeather = f > 0 ? 1 / Math.max(1, f) : 0
  const halfFeather = f * 0.5
  const maxDist = f > 0 ? w + halfFeather : w + 0.5

  const out = new Uint8Array(rgba.length)

  for (let i = 0; i < total; i++) {
    const p = i * 4
    const d = dist[i]
    const aByte = rgba[p + 3]

    // Fast path: outside outline reach or fully opaque foreground
    if (d >= maxDist || aByte === 255) {
      out[p] = rgba[p]
      out[p + 1] = rgba[p + 1]
      out[p + 2] = rgba[p + 2]
      out[p + 3] = aByte
      continue
    }

    let c: number
    if (f <= 0) {
      c = w + 0.5 - d
      if (c < 0) c = 0
      else if (c > 1) c = 1
    } else {
      let t = (w + halfFeather - d) * invFeather
      if (t < 0) t = 0
      else if (t > 1) t = 1
      c = t * t * (3 - 2 * t)
    }

    const lineA = c * o
    if (lineA <= 0) {
      out[p] = rgba[p]
      out[p + 1] = rgba[p + 1]
      out[p + 2] = rgba[p + 2]
      out[p + 3] = aByte
      continue
    }

    const a = aByte / 255
    const behind = lineA * (1 - a)
    const aOut = a + behind
    if (aOut <= 1e-6) {
      out[p] = 0
      out[p + 1] = 0
      out[p + 2] = 0
      out[p + 3] = 0
      continue
    }

    const invAOut = 1 / aOut
    out[p] = Math.round((rgba[p] * a + lr * behind) * invAOut)
    out[p + 1] = Math.round((rgba[p + 1] * a + lg * behind) * invAOut)
    out[p + 2] = Math.round((rgba[p + 2] * a + lb * behind) * invAOut)
    out[p + 3] = Math.round(aOut * 255)
  }

  return { data: out, applied: true }
}
