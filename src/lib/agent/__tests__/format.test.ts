import { describe, expect, it } from 'vitest'
import { clock, durationParts, parseDbTime, relativeParts } from '../format'

describe('format', () => {
  it('parses DB timestamps as UTC', () => {
    expect(parseDbTime('2026-12-20 10:00:00.500')).toBe(
      Date.UTC(2026, 11, 20, 10, 0, 0, 500),
    )
    expect(parseDbTime('2026-12-20T10:00:00Z')).toBe(
      Date.UTC(2026, 11, 20, 10, 0, 0),
    )
    expect(parseDbTime(null)).toBeNaN()
  })

  it('formats clocks and durations', () => {
    expect(clock(0)).toBe('0:00')
    expect(clock(83_400)).toBe('1:23')
    expect(durationParts(83_400)).toEqual({ m: 1, s: 23 })
    expect(durationParts(200)).toEqual({ m: 0, s: 1 })
  })

  it('formats relative times', () => {
    const now = 10 * 86_400_000
    expect(relativeParts(now - 30_000, now)).toEqual({ unit: 'now', n: 0 })
    expect(relativeParts(now - 5 * 60_000, now)).toEqual({
      unit: 'minutes',
      n: 5,
    })
    expect(relativeParts(now - 3 * 3_600_000, now)).toEqual({
      unit: 'hours',
      n: 3,
    })
    expect(relativeParts(now - 2 * 86_400_000, now)).toEqual({
      unit: 'days',
      n: 2,
    })
  })
})
