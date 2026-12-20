import { describe, expect, it } from 'vitest'
import { aggregateDot, sessionDot } from '../session-dot'

const s = (
  status: string,
  lastActivityAt: string | null,
  lastSeenAt: string | null,
) => ({ status, lastActivityAt, lastSeenAt })

describe('sessionDot', () => {
  it('marks error and interrupted as failed', () => {
    expect(sessionDot(s('error', '2026-01-02', '2026-01-03'))).toBe('failed')
    expect(sessionDot(s('interrupted', null, null))).toBe('failed')
  })

  it('marks running', () => {
    expect(sessionDot(s('running', '2026-01-02', '2026-01-03'))).toBe('running')
  })

  it('marks idle sessions with activity after the last visit as unseen', () => {
    expect(
      sessionDot(s('idle', '2026-01-02 10:00:01.000', '2026-01-02 10:00:00')),
    ).toBe('unseen')
    expect(sessionDot(s('idle', '2026-01-02 10:00:00', null))).toBe('unseen')
    expect(
      sessionDot(s('idle', '2026-01-02 10:00:00', '2026-01-02 10:00:00.5')),
    ).toBeNull()
    expect(sessionDot(s('idle', null, null))).toBeNull()
  })
})

describe('aggregateDot', () => {
  it('picks by priority', () => {
    expect(aggregateDot(['unseen', 'running', null])).toBe('running')
    expect(aggregateDot(['unseen', 'failed', 'running'])).toBe('failed')
    expect(aggregateDot(['failed', 'needs-input'])).toBe('needs-input')
    expect(aggregateDot(['unseen'])).toBe('unseen')
    expect(aggregateDot([null, null])).toBeNull()
    expect(aggregateDot([])).toBeNull()
  })
})
