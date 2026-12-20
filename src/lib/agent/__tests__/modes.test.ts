import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MODE,
  MODES,
  effectiveMode,
  isMode,
  modeSwitchDivider,
  needsApproval,
  nextMode,
  parseModeArg,
  toolsExposed,
} from '../modes'
import { sessionDot } from '../session-dot'
import type { AgentMode, ToolGrade } from '../modes'

const GRADES: Array<ToolGrade> = ['read', 'write', 'delete', 'cost']

describe('needsApproval', () => {
  const table: Record<AgentMode, Record<ToolGrade, boolean>> = {
    plan: { read: false, write: true, delete: true, cost: true },
    'confirm-all': { read: false, write: true, delete: true, cost: true },
    'confirm-risky': { read: false, write: false, delete: true, cost: true },
    auto: { read: false, write: false, delete: false, cost: false },
  }
  for (const mode of MODES) {
    for (const grade of GRADES) {
      it(`${mode} × ${grade}`, () => {
        expect(needsApproval(mode, grade, false, false)).toBe(
          table[mode][grade],
        )
      })
    }
  }

  it('irreversible writes need approval in every mode, auto included', () => {
    for (const mode of MODES) {
      for (const grade of ['write', 'delete', 'cost'] as const) {
        expect(needsApproval(mode, grade, true, false)).toBe(true)
        expect(needsApproval(mode, grade, true, true)).toBe(true)
      }
    }
  })

  it('reads never need approval, even when flagged irreversible', () => {
    for (const mode of MODES)
      expect(needsApproval(mode, 'read', true, false)).toBe(false)
  })

  it('an approved plan runs with the confirm-risky rule', () => {
    expect(needsApproval('plan', 'write', false, true)).toBe(false)
    expect(needsApproval('plan', 'delete', false, true)).toBe(true)
    expect(needsApproval('plan', 'cost', false, true)).toBe(true)
    // Execution in another mode also uses confirm-risky
    expect(needsApproval('auto', 'delete', false, true)).toBe(true)
    expect(needsApproval('confirm-all', 'write', false, true)).toBe(false)
  })
})

describe('toolsExposed', () => {
  it('plan mode without an approved plan exposes reads only', () => {
    const ok = toolsExposed('plan', false)
    expect(GRADES.filter(ok)).toEqual(['read'])
  })

  it('plan execution and the other modes expose everything', () => {
    expect(GRADES.filter(toolsExposed('plan', true))).toEqual(GRADES)
    for (const m of ['confirm-all', 'confirm-risky', 'auto'] as const)
      expect(GRADES.filter(toolsExposed(m, false))).toEqual(GRADES)
  })
})

describe('parseModeArg', () => {
  it('accepts ids, short forms and Korean words', () => {
    expect(parseModeArg('plan')).toBe('plan')
    expect(parseModeArg(' Confirm-All ')).toBe('confirm-all')
    expect(parseModeArg('all')).toBe('confirm-all')
    expect(parseModeArg('risky')).toBe('confirm-risky')
    expect(parseModeArg('auto')).toBe('auto')
    expect(parseModeArg('계획')).toBe('plan')
    expect(parseModeArg('모두')).toBe('confirm-all')
    expect(parseModeArg('생성삭제')).toBe('confirm-risky')
    expect(parseModeArg('생성·삭제')).toBe('confirm-risky')
    expect(parseModeArg('자동')).toBe('auto')
  })

  it('rejects anything else', () => {
    expect(parseModeArg('')).toBeNull()
    expect(parseModeArg('yolo')).toBeNull()
  })
})

describe('mode helpers', () => {
  it('effectiveMode: session → setting → default', () => {
    expect(effectiveMode('auto', 'plan')).toBe('auto')
    expect(effectiveMode(null, 'plan')).toBe('plan')
    expect(effectiveMode(null, 'bogus')).toBe(DEFAULT_MODE)
    expect(effectiveMode(null, null)).toBe('confirm-risky')
    expect(isMode('auto')).toBe(true)
    expect(isMode('read-only')).toBe(false)
  })

  it('nextMode cycles through the 4 modes', () => {
    expect(nextMode('plan')).toBe('confirm-all')
    expect(nextMode('auto')).toBe('plan')
  })

  it('modeSwitchDivider only with a conversation and a real change', () => {
    const base = { settingsMode: 'confirm-risky', hasConversation: true }
    expect(modeSwitchDivider({ ...base, before: null, after: 'auto' })).toEqual(
      { from: 'confirm-risky', to: 'auto' },
    )
    expect(
      modeSwitchDivider({ ...base, before: null, after: 'confirm-risky' }),
    ).toBeNull()
    expect(
      modeSwitchDivider({
        ...base,
        hasConversation: false,
        before: null,
        after: 'auto',
      }),
    ).toBeNull()
  })
})

describe('sessionDot needs-input', () => {
  it('wins over every other state', () => {
    expect(
      sessionDot({
        status: 'needs-input',
        lastActivityAt: null,
        lastSeenAt: null,
      }),
    ).toBe('needs-input')
    expect(
      sessionDot({
        status: 'error',
        lastActivityAt: '2026-01-02',
        lastSeenAt: null,
        pendingApprovals: 1,
      }),
    ).toBe('needs-input')
    expect(
      sessionDot({
        status: 'idle',
        lastActivityAt: null,
        lastSeenAt: null,
        pendingApprovals: 0,
      }),
    ).toBeNull()
  })
})
