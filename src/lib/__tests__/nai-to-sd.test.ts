import { describe, expect, it } from 'vitest'
import { naiToSd } from '../nai-to-sd'
import { convertSdPrompt } from '../sd-to-nai'

describe('naiToSd', () => {
  it('converts numeric weights', () => {
    expect(naiToSd('1.2::red hair::, smile')).toBe('(red hair:1.2), smile')
    expect(naiToSd('0.8::a::')).toBe('(a:0.8)')
  })
  it('converts braces and brackets (nested multiply, 3 decimals)', () => {
    expect(naiToSd('{smile}')).toBe('(smile:1.05)')
    expect(naiToSd('{{smile}}')).toBe('(smile:1.103)')
    expect(naiToSd('[smile]')).toBe('(smile:0.952)')
    expect(naiToSd('{[smile]}')).toBe('smile')
  })
  it('escapes literal parentheses and keeps existing escapes', () => {
    expect(naiToSd('hatsune miku (cosplay)')).toBe('hatsune miku \\(cosplay\\)')
    expect(naiToSd('a \\(b\\)')).toBe('a \\(b\\)')
    expect(naiToSd('1.2::miku (cosplay)::')).toBe('(miku \\(cosplay\\):1.2)')
  })
  it('drops negative / zero weight sections and tidies commas', () => {
    expect(naiToSd('-1::bad::, good')).toBe('good')
    expect(naiToSd('a, -1::bad::, good')).toBe('a, good')
    expect(naiToSd('a, 0::x::')).toBe('a')
  })
  it('splits weighted sections per comma and multiplies inner brackets', () => {
    expect(naiToSd('1.5::a, {b}::')).toBe('(a:1.5), (b:1.575)')
  })
  it('handles weights inside a sentence segment', () => {
    expect(naiToSd('a {b} c')).toBe('a (b:1.05) c')
  })
  it('unclosed numeric weight runs to the end; stray :: is dropped', () => {
    expect(naiToSd('x, 1.3::a, b')).toBe('x, (a:1.3), (b:1.3)')
    expect(naiToSd('a:: b')).toBe('a b')
  })
  it('does not treat tags starting with digits as weights', () => {
    expect(naiToSd('1girl, 2boys')).toBe('1girl, 2boys')
  })
  it('keeps unresolved @{…} tokens verbatim', () => {
    expect(naiToSd('a, @{slot:x}')).toBe('a, @{slot:x}')
  })
  it('empty string', () => {
    expect(naiToSd('')).toBe('')
  })
  it('round trips SD → NAI → SD with the same weights', () => {
    const rt = (sd: string) => naiToSd(convertSdPrompt(sd).text)
    expect(rt('(red hair:1.2), smile')).toBe('(red hair:1.2), smile')
    expect(rt('(a, (b:1.5):1.2)')).toBe('(a:1.2), (b:1.8)')
    expect(rt('hatsune miku \\(cosplay\\), (smile:0.8)')).toBe(
      'hatsune miku \\(cosplay\\), (smile:0.8)',
    )
  })
})
