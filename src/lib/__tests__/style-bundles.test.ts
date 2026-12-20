import { describe, expect, it } from 'vitest'
import {
  appendStyleNegative,
  applyStyleToParams,
  formatStyleSummary,
  hasStyleSampler,
  jitterDelay,
  normalizeStyleFollow,
  parseStyleParams,
  pickImageStyle,
  sanitizeStyleParams,
  styleItemValue,
} from '../style-bundles'
import type { StyleInfo } from '../style-bundles'
import type { WildcardEntry } from '../wildcard'

const style = (id: number, name: string, extra: Partial<StyleInfo> = {}) => ({
  bundleId: id,
  name,
  negative: `neg-${name}`,
  params: { width: 1024, height: 1024, steps: 20, scale: 6 },
  ...extra,
})

const wc = (over: Partial<WildcardEntry>): WildcardEntry => ({
  id: 0,
  bundleId: 9,
  bundle: 'wc',
  mode: 'sequential',
  options: ['a', 'b'],
  ...over,
})

describe('normalizeStyleFollow', () => {
  it('treats missing keys as true and only false as off', () => {
    expect(normalizeStyleFollow(undefined)).toEqual({
      resolution: true,
      steps: true,
      scale: true,
      cfgRescale: true,
      sampler: true,
    })
    expect(normalizeStyleFollow({ steps: false, scale: 0 }).steps).toBe(false)
    expect(normalizeStyleFollow({ steps: false, scale: 0 }).scale).toBe(true)
  })
})

describe('pickImageStyle', () => {
  const a = style(1, 'A')
  const b = style(2, 'B')

  it('returns null with no slots', () => {
    expect(pickImageStyle([], [], [])).toBeNull()
  })

  it('first static slot wins', () => {
    const slots = [
      { kind: 'static' as const, style: a },
      { kind: 'static' as const, style: b },
    ]
    expect(pickImageStyle(slots, [], [])).toBe(a)
  })

  it('uses the picked wildcard option style', () => {
    const entries = [wc({ optionStyles: [a, b] })]
    const slots = [{ kind: 'wildcard' as const, wildcardId: 0 }]
    expect(pickImageStyle(slots, entries, [{ id: 0, index: 1 }])).toBe(b)
    expect(pickImageStyle(slots, entries, [{ id: 0, index: 0 }])).toBe(a)
  })

  it('falls through to the next slot when the picked option has no style', () => {
    const entries = [wc({ optionStyles: [a, null] })]
    const slots = [
      { kind: 'wildcard' as const, wildcardId: 0 },
      { kind: 'static' as const, style: b },
    ]
    expect(pickImageStyle(slots, entries, [{ id: 0, index: 0 }])).toBe(a)
    expect(pickImageStyle(slots, entries, [{ id: 0, index: 1 }])).toBe(b)
  })

  it('a fixed wildcard uses its single option', () => {
    const entries = [wc({ mode: 'fixed', options: ['x'], optionStyles: [b] })]
    const slots = [{ kind: 'wildcard' as const, wildcardId: 0 }]
    expect(pickImageStyle(slots, entries, [{ id: 0, index: 5 }])).toBe(b)
  })

  it('static before wildcard wins', () => {
    const entries = [wc({ optionStyles: [b, b] })]
    const slots = [
      { kind: 'static' as const, style: a },
      { kind: 'wildcard' as const, wildcardId: 0 },
    ]
    expect(pickImageStyle(slots, entries, [{ id: 0, index: 0 }])).toBe(a)
  })
})

describe('applyStyleToParams', () => {
  const follow = normalizeStyleFollow(undefined)
  const base = {
    width: 832,
    height: 1216,
    steps: 28,
    scale: 5,
    cfgRescale: 0,
    sampler: 'k_euler',
    scheduler: 'native',
  }

  it('no style leaves params untouched', () => {
    const r = applyStyleToParams(base, null, follow)
    expect(r.parameters).toBe(base)
    expect(r.applied).toEqual([])
  })

  it('overrides only followed items that the style has', () => {
    const s = style(1, 'A', {
      params: { width: 1024, height: 1024, steps: 20, sampler: 'k_dpmpp_2m' },
    })
    const r = applyStyleToParams(base, s, { ...follow, steps: false })
    expect(r.parameters).toMatchObject({
      width: 1024,
      height: 1024,
      steps: 28,
      scale: 5,
      sampler: 'k_dpmpp_2m',
      scheduler: 'native',
    })
    expect(r.applied).toEqual(['resolution', 'sampler'])
  })

  it('random resolution beats the style resolution', () => {
    const r = applyStyleToParams(
      { ...base, randomResolution: true },
      style(1, 'A'),
      follow,
    )
    expect(r.parameters.width).toBe(832)
    expect(r.applied).not.toContain('resolution')
  })

  it('ignores style items without a value', () => {
    const r = applyStyleToParams(base, style(1, 'A', { params: {} }), follow)
    expect(r.parameters).toEqual(base)
    expect(r.applied).toEqual([])
  })

  it('NovelAI jobs ignore the ComfyUI names', () => {
    const s = style(1, 'A', {
      params: { comfySampler: 'euler', comfyScheduler: 'karras' },
    })
    const r = applyStyleToParams(base, s, follow, 'nai')
    expect(r.parameters).toEqual(base)
    expect(r.applied).toEqual([])
  })

  it('ComfyUI jobs set the ComfyUI names only', () => {
    const comfyOnly = style(1, 'A', {
      params: { comfySampler: 'euler', comfyScheduler: 'simple' },
    })
    const r = applyStyleToParams(base, comfyOnly, follow, 'comfyui')
    expect(r.applied).toEqual(['sampler'])
    expect(r.parameters).toEqual({
      ...base,
      comfySampler: 'euler',
      comfyScheduler: 'simple',
    })
    // NovelAI names are never turned into ComfyUI names
    const naiOnly = style(1, 'A', { params: { sampler: 'k_dpmpp_2m' } })
    const r2 = applyStyleToParams(base, naiOnly, follow, 'comfyui')
    expect(r2.applied).toEqual([])
    expect(r2.parameters).toEqual(base)
    const off = applyStyleToParams(
      base,
      comfyOnly,
      { ...follow, sampler: false },
      'comfyui',
    )
    expect(off.applied).toEqual([])
  })
})

describe('hasStyleSampler', () => {
  it('counts the names of the engine', () => {
    expect(hasStyleSampler({ comfySampler: 'euler' }, 'nai')).toBe(false)
    expect(hasStyleSampler({ comfyScheduler: 'karras' }, 'comfyui')).toBe(true)
    expect(hasStyleSampler({ scheduler: 'native' }, 'comfyui')).toBe(false)
    expect(hasStyleSampler({ scheduler: 'native' }, 'nai')).toBe(true)
    expect(hasStyleSampler({}, 'comfyui')).toBe(false)
  })
})

describe('styleItemValue (sampler)', () => {
  const p = {
    sampler: 'k_euler_ancestral',
    scheduler: 'native',
    comfySampler: 'dpmpp_2m',
  }
  it('shows the names of the engine', () => {
    expect(styleItemValue(p, 'sampler')).toBe('Euler a / native')
    expect(styleItemValue(p, 'sampler', 'nai')).toBe('Euler a / native')
    expect(styleItemValue(p, 'sampler', 'comfyui')).toBe('dpmpp_2m')
  })
  it('is undefined when the engine has nothing', () => {
    expect(styleItemValue({ comfySampler: 'euler' }, 'sampler')).toBeUndefined()
    expect(styleItemValue({}, 'sampler', 'comfyui')).toBeUndefined()
    expect(
      styleItemValue({ sampler: 'k_euler' }, 'sampler', 'comfyui'),
    ).toBeUndefined()
  })
})

describe('appendStyleNegative', () => {
  it('joins with a comma', () => {
    expect(appendStyleNegative('bad hands', style(1, 'A'))).toBe(
      'bad hands, neg-A',
    )
  })
  it('handles empty parts and trailing commas', () => {
    expect(appendStyleNegative('', style(1, 'A'))).toBe('neg-A')
    expect(appendStyleNegative('x,', style(1, 'A'))).toBe('x, neg-A')
    expect(appendStyleNegative('x', style(1, 'A', { negative: ' ' }))).toBe('x')
    expect(appendStyleNegative('x', null)).toBe('x')
  })
})

describe('jitterDelay', () => {
  it('is unchanged when disabled', () => {
    expect(jitterDelay(500, false, () => 0.9)).toBe(500)
  })
  it('spans 0.5x to 1.5x', () => {
    expect(jitterDelay(1000, true, () => 0)).toBe(500)
    expect(jitterDelay(1000, true, () => 0.5)).toBe(1000)
    expect(jitterDelay(1000, true, () => 0.999)).toBe(1499)
  })
  it('stays in range for random inputs', () => {
    for (let i = 0; i < 200; i++) {
      const d = jitterDelay(800, true)
      expect(d).toBeGreaterThanOrEqual(400)
      expect(d).toBeLessThanOrEqual(1200)
    }
  })
})

describe('style params parsing', () => {
  it('sanitizes invalid values', () => {
    expect(
      sanitizeStyleParams({
        width: 832.4,
        steps: 999,
        scale: 'x',
        cfgRescale: 0.456,
        sampler: ' k_euler ',
        scheduler: '',
        extra: 1,
      }),
    ).toEqual({ width: 832, steps: 50, cfgRescale: 0.46, sampler: 'k_euler' })
  })
  it('keeps ComfyUI sampler / scheduler names', () => {
    expect(
      sanitizeStyleParams({
        comfySampler: ' euler_ancestral ',
        comfyScheduler: '  ',
        sampler: 3,
      }),
    ).toEqual({ comfySampler: 'euler_ancestral' })
    expect(
      parseStyleParams('{"comfySampler":"dpmpp_2m","comfyScheduler":"karras"}'),
    ).toEqual({ comfySampler: 'dpmpp_2m', comfyScheduler: 'karras' })
  })
  it('rounds sizes to multiples of 64 within 64..4096', () => {
    expect(sanitizeStyleParams({ width: 1000, height: 10 })).toEqual({
      width: 1024,
      height: 64,
    })
    expect(sanitizeStyleParams({ width: 99999 }).width).toBe(4096)
  })
  it('parseStyleParams tolerates null / bad JSON', () => {
    expect(parseStyleParams(null)).toEqual({})
    expect(parseStyleParams('{oops')).toEqual({})
    expect(parseStyleParams('{"steps":30}')).toEqual({ steps: 30 })
  })
})

describe('formatStyleSummary', () => {
  it('formats all items', () => {
    expect(
      formatStyleSummary({
        width: 832,
        height: 1216,
        steps: 28,
        scale: 5,
        cfgRescale: 0,
        sampler: 'k_euler_ancestral',
        scheduler: 'karras',
      }),
    ).toBe('832×1216 · 28 steps · CFG 5 · Rescale 0 · Euler a / karras')
  })
  it("shows only the style's own engine names", () => {
    const p = {
      steps: 20,
      sampler: 'k_euler',
      comfySampler: 'euler',
      comfyScheduler: 'karras',
    }
    expect(formatStyleSummary(p)).toBe('20 steps · Euler')
    expect(formatStyleSummary(p, 'nai')).toBe('20 steps · Euler')
    expect(formatStyleSummary(p, 'comfyui')).toBe('20 steps · euler / karras')
    expect(formatStyleSummary({ comfyScheduler: 'simple' }, 'comfyui')).toBe(
      'simple',
    )
    expect(formatStyleSummary({ comfyScheduler: 'simple' })).toBe('')
  })
  it('omits missing items', () => {
    expect(formatStyleSummary({ steps: 20 })).toBe('20 steps')
    expect(formatStyleSummary({})).toBe('')
  })
})
