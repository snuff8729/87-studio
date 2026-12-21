import { describe, expect, it } from 'vitest'
import {
  analyzeAlpha,
  applyCharacterOutline,
  computeEuclideanDistanceField,
} from '../outline'
import { DEFAULT_OUTLINE_CONFIG } from '../postprocess'

function makeRgba(w: number, h: number, fillAlpha = 0): Uint8Array {
  const buf = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    buf[i * 4 + 3] = fillAlpha
  }
  return buf
}

function setRect(
  buf: Uint8Array,
  w: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  r: number,
  g: number,
  b: number,
  a: number,
) {
  for (let y = y0; y < y0 + rh; y++) {
    for (let x = x0; x < x0 + rw; x++) {
      const p = (y * w + x) * 4
      buf[p] = r
      buf[p + 1] = g
      buf[p + 2] = b
      buf[p + 3] = a
    }
  }
}

function pixelAt(buf: Uint8Array, w: number, x: number, y: number) {
  const p = (y * w + x) * 4
  return [buf[p], buf[p + 1], buf[p + 2], buf[p + 3]]
}

describe('analyzeAlpha', () => {
  it('treats opaque RGB-like buffer as non-transparent', () => {
    const buf = makeRgba(20, 20, 255)
    const res = analyzeAlpha(buf, 20, 20)
    expect(res.hasMeaningfulAlpha).toBe(false)
    expect(res.transparentRatio).toBe(0)
  })

  it('detects meaningful transparency when >= 0.1% pixels are transparent', () => {
    const buf = makeRgba(20, 20, 0)
    setRect(buf, 20, 5, 5, 10, 10, 200, 50, 50, 255)
    const res = analyzeAlpha(buf, 20, 20)
    expect(res.hasMeaningfulAlpha).toBe(true)
    expect(res.transparentRatio).toBeCloseTo(0.75)
  })
})

describe('computeEuclideanDistanceField', () => {
  it('computes exact cardinal and diagonal distances', () => {
    const w = 7
    const h = 7
    const fg = new Uint8Array(w * h)
    fg[3 * w + 3] = 1
    const dist = computeEuclideanDistanceField(fg, w, h)
    expect(dist[3 * w + 3]).toBeCloseTo(0, 5)
    expect(dist[3 * w + 4]).toBeCloseTo(1, 5)
    expect(dist[4 * w + 4]).toBeCloseTo(Math.SQRT2, 4)
    expect(dist[0 * w + 0]).toBeCloseTo(Math.hypot(3, 3), 4)
  })
})

describe('applyCharacterOutline', () => {
  it('skips opaque images', () => {
    const buf = makeRgba(32, 32, 255)
    const res = applyCharacterOutline(buf, 32, 32, {
      ...DEFAULT_OUTLINE_CONFIG,
      enabled: true,
    })
    expect(res.applied).toBe(false)
    expect(res.data).toBe(buf)
  })

  it('draws a hard outline behind foreground and preserves opaque interior', () => {
    const w = 32
    const h = 32
    const buf = makeRgba(w, h, 0)
    // 10x10 red square (100px >= 16px noise threshold)
    setRect(buf, w, 11, 11, 10, 10, 200, 20, 20, 255)

    const res = applyCharacterOutline(buf, w, h, {
      enabled: true,
      color: '#00ff00',
      width: 3,
      feather: 0,
      opacity: 100,
    })

    expect(res.applied).toBe(true)
    // Interior pixel unchanged
    expect(pixelAt(res.data, w, 15, 15)).toEqual([200, 20, 20, 255])
    // 2px outside square (distance = 2 <= 3): full green outline
    expect(pixelAt(res.data, w, 9, 15)).toEqual([0, 255, 0, 255])
    // 5px outside square (distance = 5 > 3.5): stays transparent
    expect(pixelAt(res.data, w, 6, 15)).toEqual([0, 0, 0, 0])
  })

  it('removes tiny alpha specks (< 16px) so they do not get outlined', () => {
    const w = 32
    const h = 32
    const buf = makeRgba(w, h, 0)
    // Main character block (6x6 = 36px)
    setRect(buf, w, 2, 2, 6, 6, 255, 0, 0, 255)
    // Tiny 2x2 speck (4px < 16px) far away at (25, 25)
    setRect(buf, w, 25, 25, 2, 2, 255, 0, 0, 255)

    const res = applyCharacterOutline(buf, w, h, {
      enabled: true,
      color: '#ffffff',
      width: 3,
      feather: 0,
      opacity: 100,
    })

    expect(res.applied).toBe(true)
    // Main block gets outlined at (9, 5) (distance = 2)
    expect(pixelAt(res.data, w, 9, 5)[3]).toBe(255)
    // Neighbor of tiny speck at (24, 25) stays transparent
    expect(pixelAt(res.data, w, 24, 25)[3]).toBe(0)
  })

  it('blends semi-transparent foreground edges behind the foreground (destination-over)', () => {
    const w = 32
    const h = 32
    const buf = makeRgba(w, h, 0)
    // Solid core (6x6 = 36px)
    setRect(buf, w, 12, 12, 6, 6, 200, 0, 0, 255)
    // Semi-transparent edge pixel right next to core (alpha = 128 ~ 0.502, red = 200)
    setRect(buf, w, 11, 15, 1, 1, 200, 0, 0, 128)

    const res = applyCharacterOutline(buf, w, h, {
      enabled: true,
      color: '#0000ff',
      width: 4,
      feather: 0,
      opacity: 100,
    })

    expect(res.applied).toBe(true)
    const [r, g, b, a] = pixelAt(res.data, w, 11, 15)
    expect(a).toBe(255)
    // Half red (200 * 0.5) + half blue (255 * 0.5)
    expect(r).toBeGreaterThan(95)
    expect(r).toBeLessThan(105)
    expect(g).toBe(0)
    expect(b).toBeGreaterThan(120)
    expect(b).toBeLessThan(135)
  })

  it('produces smooth falloff with feather > 0 and respects opacity', () => {
    const w = 40
    const h = 40
    const buf = makeRgba(w, h, 0)
    setRect(buf, w, 16, 16, 8, 8, 255, 255, 255, 255)

    const res = applyCharacterOutline(buf, w, h, {
      enabled: true,
      color: '#ffffff',
      width: 4,
      feather: 4,
      opacity: 50,
    })

    expect(res.applied).toBe(true)
    const aNear = pixelAt(res.data, w, 15, 20)[3] // dist 1 (full coverage * 50%)
    const aMid = pixelAt(res.data, w, 12, 20)[3] // dist 4 (at boundary = 0.5 smoothstep * 50%)
    const aFar = pixelAt(res.data, w, 9, 20)[3] // dist 7 (> w + f/2 = 6 -> 0)
    expect(aNear).toBeCloseTo(128, -1)
    expect(aMid).toBeGreaterThan(20)
    expect(aMid).toBeLessThan(aNear)
    expect(aFar).toBe(0)
  })
})
