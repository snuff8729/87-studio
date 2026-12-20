import { describe, expect, it, vi } from 'vitest'
import { TRUNCATION_NOTE, truncateForLlm } from '../tools/registry'

vi.mock('../tools/read-tools', () => ({ READ_TOOLS: [] }))

describe('truncateForLlm', () => {
  it('keeps short text', () => {
    expect(truncateForLlm('abc', 10)).toBe('abc')
  })

  it('cuts long text and appends the note', () => {
    const out = truncateForLlm('x'.repeat(30000))
    expect(out.endsWith('…(truncated; narrow the query)')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(24000 + TRUNCATION_NOTE.length)
  })
})
