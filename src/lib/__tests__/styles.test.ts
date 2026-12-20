import { describe, expect, it } from 'vitest'
import {
  effectiveStyleChoice,
  engineSwitchLosses,
  inferStyleEngine,
  otherEngineIds,
  paramsEngine,
  prependStylePrompt,
  previewStylePrompt,
  removeStyleId,
  resolveSnapshotTexts,
  resolveStyleForImage,
  sanitizeStyleChoice,
  snapshotChoice,
  snapshotForEngine,
  styleChoiceSummary,
  styleFitsEngine,
  stylesForEngine,
} from '../styles'
import type { StyleSnapshot } from '../styles'

const snap = (id: number, name: string): StyleSnapshot => ({
  id,
  name,
  prompt: `${name} prompt`,
  negative: '',
  params: {},
  loras: [],
})
const a = snap(1, 'a')
const b = snap(2, 'b')

describe('sanitizeStyleChoice', () => {
  it('invalid → none', () => {
    expect(sanitizeStyleChoice('x').mode).toBe('none')
    expect(sanitizeStyleChoice(null).mode).toBe('none')
    expect(sanitizeStyleChoice({ mode: 'single', ids: [] }).mode).toBe('none')
  })
  it('single keeps one id, ids deduped', () => {
    expect(sanitizeStyleChoice({ mode: 'single', ids: [3, 4] })).toEqual({
      mode: 'single',
      ids: [3],
      pick: 'random',
    })
    expect(
      sanitizeStyleChoice({
        mode: 'multi',
        ids: [3, 3, 'x', 1.5, 4],
        pick: 'sequential',
      }),
    ).toEqual({ mode: 'multi', ids: [3, 4], pick: 'sequential' })
  })
})

describe('effectiveStyleChoice', () => {
  it('scene null follows the project', () => {
    const project = sanitizeStyleChoice({ mode: 'single', ids: [1] })
    expect(effectiveStyleChoice(null, project)).toBe(project)
    const none = sanitizeStyleChoice(null)
    expect(effectiveStyleChoice(none, project)).toBe(none)
  })
})

describe('snapshotChoice', () => {
  const byId = new Map([
    [1, a],
    [2, b],
  ])
  it('drops deleted ids', () => {
    expect(
      snapshotChoice(
        { mode: 'multi', ids: [9, 2, 1], pick: 'sequential' },
        byId,
      ),
    ).toEqual({ pick: 'sequential', styles: [b, a] })
  })
  it('all deleted / none → undefined', () => {
    expect(
      snapshotChoice({ mode: 'single', ids: [9], pick: 'random' }, byId),
    ).toBeUndefined()
    expect(
      snapshotChoice({ mode: 'none', ids: [], pick: 'random' }, byId),
    ).toBeUndefined()
  })
})

describe('resolveStyleForImage', () => {
  it('single', () => {
    expect(
      resolveStyleForImage({ pick: 'single', styles: [a] }, 5, () => 0),
    ).toBe(a)
  })
  it('random uses the rng', () => {
    const s = { pick: 'random' as const, styles: [a, b] }
    expect(resolveStyleForImage(s, 0, () => 0.99)).toBe(b)
    expect(resolveStyleForImage(s, 0, () => 0)).toBe(a)
  })
  it('sequential follows the image index (restart-safe)', () => {
    const s = { pick: 'sequential' as const, styles: [a, b] }
    expect([0, 1, 2].map((i) => resolveStyleForImage(s, i, () => 0))).toEqual([
      a,
      b,
      a,
    ])
  })
  it('undefined → null', () => {
    expect(resolveStyleForImage(undefined, 0, () => 0)).toBeNull()
  })
})

describe('prependStylePrompt / preview / summary', () => {
  it('prepends with a comma, empty parts dropped', () => {
    expect(prependStylePrompt('1girl', 'watercolor')).toBe('watercolor, 1girl')
    expect(prependStylePrompt('', 'watercolor, ')).toBe('watercolor')
    expect(prependStylePrompt('1girl', '  ')).toBe('1girl')
  })
  it('preview', () => {
    expect(previewStylePrompt({ pick: 'single', styles: [a] })).toBe('a prompt')
    expect(previewStylePrompt({ pick: 'random', styles: [a, b] })).toBe(
      '{그림체: a prompt | b prompt}',
    )
  })
  it('summary', () => {
    const names = new Map([
      [1, '수채화'],
      [2, '유화'],
    ])
    expect(
      styleChoiceSummary({ mode: 'single', ids: [1], pick: 'random' }, names),
    ).toBe('수채화')
    expect(
      styleChoiceSummary({ mode: 'multi', ids: [1, 2], pick: 'random' }, names),
    ).toBe('수채화 외 1 · 랜덤')
    expect(
      styleChoiceSummary({ mode: 'none', ids: [], pick: 'random' }, names),
    ).toBe('')
  })
  it('removeStyleId: single → none', () => {
    expect(
      removeStyleId({ mode: 'single', ids: [1], pick: 'random' }, 1).mode,
    ).toBe('none')
    expect(
      removeStyleId({ mode: 'multi', ids: [1, 2], pick: 'random' }, 1).ids,
    ).toEqual([2])
  })
})

describe('resolveSnapshotTexts', () => {
  it('passes each prompt and negative through the resolver', () => {
    const s = { ...snap(1, 'a'), prompt: '@{slot:x}, oil', negative: 'bad' }
    const out = resolveSnapshotTexts(
      { pick: 'random', styles: [s, b] },
      (text, field) => `${field}:${text.replace('@{slot:x}', 'X')}`,
    )
    expect(out.pick).toBe('random')
    expect(out.styles.map((x) => [x.prompt, x.negative])).toEqual([
      ['prompt:X, oil', 'negative:bad'],
      ['prompt:b prompt', 'negative:'],
    ])
    expect(s.prompt).toBe('@{slot:x}, oil')
  })
})

describe('one engine per style', () => {
  const nai = { ...snap(1, 'n'), engine: 'nai' as const }
  const comfy = { ...snap(2, 'c'), engine: 'comfyui' as const }
  const old = snap(3, 'old') // copy from an old job (no engine)

  it('styleFitsEngine / paramsEngine', () => {
    expect(styleFitsEngine('nai', 'nai')).toBe(true)
    expect(styleFitsEngine('comfyui', 'nai')).toBe(false)
    expect(styleFitsEngine(undefined, 'comfyui')).toBe(true)
    expect(paramsEngine({ engine: 'comfyui' })).toBe('comfyui')
    expect(paramsEngine({})).toBe('nai')
    expect(paramsEngine({ engine: 'x' })).toBe('nai')
  })

  it('stylesForEngine keeps the order of one engine', () => {
    const list = [
      { id: 1, engine: 'nai' as const },
      { id: 2, engine: 'comfyui' as const },
      { id: 3, engine: 'nai' as const },
    ]
    expect(stylesForEngine(list, 'nai').map((s) => s.id)).toEqual([1, 3])
    expect(stylesForEngine(list, 'comfyui').map((s) => s.id)).toEqual([2])
  })

  it('otherEngineIds reports only known styles of the other engine', () => {
    const engines = new Map([
      [1, 'nai' as const],
      [2, 'comfyui' as const],
    ])
    const choice = {
      mode: 'multi' as const,
      ids: [1, 2, 9],
      pick: 'random' as const,
    }
    expect(otherEngineIds(choice, (id) => engines.get(id), 'nai')).toEqual([2])
    expect(otherEngineIds(choice, (id) => engines.get(id), 'comfyui')).toEqual([
      1,
    ])
  })

  it('snapshotForEngine drops the other engine; empty → no style', () => {
    const s = { pick: 'random' as const, styles: [nai, comfy, old] }
    expect(snapshotForEngine(s, 'nai')?.styles.map((x) => x.id)).toEqual([1, 3])
    expect(snapshotForEngine(s, 'comfyui')?.styles.map((x) => x.id)).toEqual([
      2, 3,
    ])
    const onlyComfy = { pick: 'single' as const, styles: [comfy] }
    expect(snapshotForEngine(onlyComfy, 'nai')).toBeUndefined()
    expect(snapshotForEngine(onlyComfy, 'comfyui')).toBe(onlyComfy)
    expect(snapshotForEngine(undefined, 'nai')).toBeUndefined()
  })

  it('engineSwitchLosses lists what the switch clears', () => {
    const p = { steps: 20, comfySampler: 'euler' }
    expect(engineSwitchLosses({ params: p, loras: [1, 2] }, 'nai')).toEqual({
      sampler: true,
      loras: 2,
    })
    expect(
      engineSwitchLosses(
        { params: { sampler: 'k_euler' }, loras: [] },
        'comfyui',
      ),
    ).toEqual({ sampler: true, loras: 0 })
    expect(
      engineSwitchLosses({ params: { steps: 20 }, loras: [] }, 'nai'),
    ).toEqual({
      sampler: false,
      loras: 0,
    })
  })

  it('inferStyleEngine: LoRAs or ComfyUI names → ComfyUI', () => {
    expect(inferStyleEngine({}, 1)).toBe('comfyui')
    expect(inferStyleEngine({ comfyScheduler: 'simple' }, 0)).toBe('comfyui')
    expect(inferStyleEngine({ sampler: 'k_euler' }, 0)).toBe('nai')
    expect(inferStyleEngine({}, 0)).toBe('nai')
  })
})
