import { describe, expect, it } from 'vitest'
import {
  applyEffort,
  effectiveModel,
  effortKey,
  isEffortUnsupported,
  modelSwitchDivider,
  parseEffort,
  sessionOptions,
} from '../options'

describe('applyEffort', () => {
  it('adds reasoning_effort for a chosen effort', () => {
    expect(applyEffort({ model: 'm' }, 'high')).toEqual({
      model: 'm',
      reasoning_effort: 'high',
    })
  })
  it('omits the key for the default', () => {
    expect(applyEffort({ model: 'm', reasoning_effort: 'low' }, null)).toEqual({
      model: 'm',
    })
    expect(applyEffort({ model: 'm' }, undefined)).toEqual({ model: 'm' })
  })
})

describe('isEffortUnsupported', () => {
  it('detects a 400 mentioning reasoning_effort / reasoning', () => {
    expect(
      isEffortUnsupported(
        400,
        '{"error":{"message":"Unrecognized request argument supplied: reasoning_effort"}}',
      ),
    ).toBe(true)
    expect(
      isEffortUnsupported(400, 'This model does not support Reasoning'),
    ).toBe(true)
  })
  it('ignores other statuses and messages', () => {
    expect(isEffortUnsupported(500, 'reasoning_effort')).toBe(false)
    expect(isEffortUnsupported(400, 'maximum context length')).toBe(false)
  })
})

describe('effortKey', () => {
  it('normalises the base URL', () => {
    expect(effortKey('http://X/v1/', 'm')).toBe(effortKey('http://x/v1', 'm'))
    expect(effortKey('http://x/v1', 'a')).not.toBe(
      effortKey('http://x/v1', 'b'),
    )
  })
})

describe('effectiveModel / modelSwitchDivider', () => {
  it('falls back to the settings model', () => {
    expect(effectiveModel(null, 'base')).toBe('base')
    expect(effectiveModel('  ', 'base')).toBe('base')
    expect(effectiveModel('own', 'base')).toBe('own')
  })
  it('only when the effective model changes in a conversation', () => {
    const s = 'base'
    expect(
      modelSwitchDivider({
        before: null,
        after: 'pro',
        settingsModel: s,
        hasConversation: true,
      }),
    ).toEqual({ from: 'base', to: 'pro' })
    expect(
      modelSwitchDivider({
        before: 'pro',
        after: null,
        settingsModel: s,
        hasConversation: true,
      }),
    ).toEqual({ from: 'pro', to: 'base' })
    // same effective model (explicit = settings)
    expect(
      modelSwitchDivider({
        before: null,
        after: 'base',
        settingsModel: s,
        hasConversation: true,
      }),
    ).toBeNull()
    // nothing said yet
    expect(
      modelSwitchDivider({
        before: null,
        after: 'pro',
        settingsModel: s,
        hasConversation: false,
      }),
    ).toBeNull()
  })
})

describe('sessionOptions / parseEffort', () => {
  it('validates model and effort', () => {
    expect(sessionOptions({})).toEqual({})
    expect(sessionOptions({ model: ' m ', effort: 'low' })).toEqual({
      model: 'm',
      effort: 'low',
    })
    expect(sessionOptions({ model: '', effort: null })).toEqual({
      model: null,
      effort: null,
    })
    expect(() => sessionOptions({ effort: 'max' })).toThrow()
    expect(() => sessionOptions({ model: 3 })).toThrow()
    expect(() => sessionOptions({ model: 'x'.repeat(501) })).toThrow()
  })
  it('parses stored effort', () => {
    expect(parseEffort('medium')).toBe('medium')
    expect(parseEffort(null)).toBeNull()
    expect(parseEffort('weird')).toBeNull()
  })
})
