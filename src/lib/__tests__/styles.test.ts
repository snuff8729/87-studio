import { describe, expect, it } from 'vitest'
import {
  effectiveStyleChoice,
  prependStylePrompt,
  previewStylePrompt,
  removeStyleId,
  resolveSnapshotTexts,
  resolveStyleForImage,
  sanitizeStyleChoice,
  snapshotChoice,
  styleChoiceSummary,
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
