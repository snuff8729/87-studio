import { describe, expect, it } from 'vitest'
import { tokenize, wordDiff } from '../word-diff'

const join = (parts: ReturnType<typeof wordDiff>, kind: 'add' | 'del') =>
  parts
    .filter((p) => p.kind !== kind)
    .map((p) => p.text)
    .join('')

describe('wordDiff', () => {
  it('keeps separators so both sides rebuild', () => {
    expect(tokenize('a, b c').join('')).toBe('a, b c')
    const before = 'smiling, happy, warm light'
    const after = 'crying, happy, cold light'
    const d = wordDiff(before, after)
    expect(join(d, 'add')).toBe(before)
    expect(join(d, 'del')).toBe(after)
    expect(d.find((p) => p.kind === 'del')?.text).toBe('smiling')
    expect(d.find((p) => p.kind === 'add')?.text).toBe('crying')
  })

  it('handles empty sides and equal text', () => {
    expect(wordDiff('', 'x y')).toEqual([{ kind: 'add', text: 'x y' }])
    expect(wordDiff('x', '')).toEqual([{ kind: 'del', text: 'x' }])
    expect(wordDiff('same', 'same')).toEqual([{ kind: 'same', text: 'same' }])
    expect(wordDiff('', '')).toEqual([])
  })

  it('falls back for huge texts', () => {
    const a = Array.from({ length: 600 }, (_, i) => `a${i}`).join(' ')
    const b = Array.from({ length: 600 }, (_, i) => `b${i}`).join(' ')
    expect(wordDiff(a, b)).toEqual([
      { kind: 'del', text: a },
      { kind: 'add', text: b },
    ])
  })
})
