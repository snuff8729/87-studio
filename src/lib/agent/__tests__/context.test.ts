import { describe, expect, it } from 'vitest'
import {
  IMAGE_TOKENS,
  estimateTokens,
  ringLevel,
  shouldAutoCompact,
} from '../context'

describe('context', () => {
  it('estimates tokens as chars / 3', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('abcd')).toBe(2)
    expect(IMAGE_TOKENS).toBe(1000)
  })

  it('ring levels', () => {
    expect(ringLevel(69, 100)).toBe('muted')
    expect(ringLevel(70, 100)).toBe('warn')
    expect(ringLevel(90, 100)).toBe('warn')
    expect(ringLevel(91, 100)).toBe('danger')
    expect(ringLevel(10, 0)).toBe('muted')
  })

  it('auto-compacts at 80%', () => {
    expect(shouldAutoCompact(80, 100)).toBe(true)
    expect(shouldAutoCompact(79, 100)).toBe(false)
    expect(shouldAutoCompact(80, 0)).toBe(false)
  })
})
