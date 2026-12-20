import { beforeEach, describe, expect, it } from 'vitest'
import {
  AGENT_CHANGE_SETTLE_MS,
  AGENT_CHANGE_WINDOW_MS,
  anyTarget,
  hasAgentChange,
  recordAgentChange,
  resetAgentChangeLog,
  settledAgentSeq,
  targetIs,
} from '../agent-change-log'
import { syncFields } from '../sync-draft'

beforeEach(() => resetAgentChangeLog())

describe('agent change log', () => {
  it('matches by type and id', () => {
    recordAgentChange([{ type: 'style', id: '3' }], 1000)
    expect(hasAgentChange(targetIs('style', 3), 0, 1000)).toBe(true)
    expect(hasAgentChange(targetIs('style', 4), 0, 1000)).toBe(false)
    expect(hasAgentChange(targetIs('bundle', 3), 0, 1000)).toBe(false)
    expect(
      hasAgentChange(
        anyTarget(targetIs('scene', 9), targetIs('override', '9:2')),
        0,
        1000,
      ),
    ).toBe(false)
    recordAgentChange([{ type: 'override', id: '9:2', projectId: 1 }], 1000)
    expect(
      hasAgentChange(
        anyTarget(targetIs('scene', 9), targetIs('override', '9:2')),
        0,
        1000,
      ),
    ).toBe(true)
  })

  it('only counts changes after the baseline', () => {
    recordAgentChange([{ type: 'style', id: '1' }], 0)
    const base = settledAgentSeq(AGENT_CHANGE_SETTLE_MS)
    expect(base).toBe(1)
    expect(hasAgentChange(targetIs('style', 1), base, 3000)).toBe(false)
    recordAgentChange([{ type: 'style', id: '1' }], 3000)
    expect(hasAgentChange(targetIs('style', 1), base, 3000)).toBe(true)
  })

  it('a baseline taken right after a change still counts that change', () => {
    recordAgentChange([{ type: 'project', id: '5' }], 1000)
    // the editor's values may predate the change's refetch
    const base = settledAgentSeq(1500)
    expect(base).toBe(0)
    expect(hasAgentChange(targetIs('project', 5), base, 1600)).toBe(true)
  })

  it('old changes never count', () => {
    recordAgentChange([{ type: 'style', id: '1' }], 0)
    expect(
      hasAgentChange(targetIs('style', 1), 0, AGENT_CHANGE_WINDOW_MS + 1),
    ).toBe(false)
  })
})

describe('syncFields gated by agent changes', () => {
  // The user keeps typing in a focused field; their own older save comes
  // back (or a refetch from before the save)
  const input = {
    server: { prompt: 'abc', negative: 'n' },
    lastServer: { prompt: 'ab', negative: 'n' },
    draft: { prompt: 'abcd', negative: 'n' },
    focused: (k: string) => k === 'prompt',
    dirty: (k: string) => k === 'prompt',
  }

  it('no agent change: keeps the draft, no conflict, baseline moves', () => {
    const r = syncFields({ ...input, outside: () => false })
    expect(r.conflicts).toEqual([])
    expect(r.adopted).toEqual([])
    expect(r.draft.prompt).toBe('abcd')
    expect(r.lastServer.prompt).toBe('abc')
  })

  it('no agent change: a dirty unfocused field keeps its draft too', () => {
    const r = syncFields({
      ...input,
      focused: () => false,
      outside: () => false,
    })
    expect(r.adopted).toEqual([])
    expect(r.draft.prompt).toBe('abcd')
  })

  it('no agent change: a clean field still takes the new value', () => {
    const r = syncFields({
      server: { prompt: 'x' },
      lastServer: { prompt: 'a' },
      draft: { prompt: 'a' },
      focused: () => true,
      dirty: () => false,
      outside: () => false,
    })
    expect(r.adopted).toEqual(['prompt'])
    expect(r.draft.prompt).toBe('x')
  })

  it('agent change: the focused dirty field is held (conflict)', () => {
    const r = syncFields({ ...input, outside: () => true })
    expect(r.conflicts).toEqual(['prompt'])
    expect(r.draft.prompt).toBe('abcd')
    expect(r.lastServer.prompt).toBe('abc')
  })

  it('agent change: an unfocused dirty field takes the new value', () => {
    const r = syncFields({
      ...input,
      focused: () => false,
      outside: () => true,
    })
    expect(r.adopted).toEqual(['prompt'])
    expect(r.draft.prompt).toBe('abc')
  })
})
