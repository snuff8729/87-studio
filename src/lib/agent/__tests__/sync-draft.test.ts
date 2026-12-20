import { describe, expect, it } from 'vitest'
import {
  changedKeys,
  dropStaleEchoes,
  mergeChangedKeys,
  mergeKeys,
  syncDraft,
  syncFields,
} from '../sync-draft'

describe('syncDraft', () => {
  it('does nothing when the server value did not change', () => {
    expect(
      syncDraft({
        server: 'a',
        lastServer: 'a',
        draft: 'typed',
        focused: true,
      }),
    ).toEqual({ draft: 'typed', lastServer: 'a', conflict: false })
  })

  it('adopts the server value when the draft is clean', () => {
    expect(
      syncDraft({ server: 'b', lastServer: 'a', draft: 'a', focused: true }),
    ).toEqual({ draft: 'b', lastServer: 'b', conflict: false })
  })

  it('adopts the server value when dirty but not focused', () => {
    expect(
      syncDraft({ server: 'b', lastServer: 'a', draft: 'x', focused: false }),
    ).toEqual({ draft: 'b', lastServer: 'b', conflict: false })
  })

  it('keeps a dirty focused draft and reports a conflict', () => {
    expect(
      syncDraft({ server: 'b', lastServer: 'a', draft: 'x', focused: true }),
    ).toEqual({ draft: 'x', lastServer: 'b', conflict: true })
  })

  it('does not conflict when the draft already equals the new server value', () => {
    expect(
      syncDraft({ server: 'x', lastServer: 'a', draft: 'x', focused: true }),
    ).toEqual({ draft: 'x', lastServer: 'x', conflict: false })
  })

  it('honours an explicit dirty flag (typed during this focus)', () => {
    // autosaved text: draft equals lastServer, but the user is still typing
    expect(
      syncDraft({
        server: 'b',
        lastServer: 'x',
        draft: 'x',
        focused: true,
        dirty: true,
      }).conflict,
    ).toBe(true)
  })

  it('compares objects by value', () => {
    const r = syncDraft({
      server: { a: 1 },
      lastServer: { a: 1 },
      draft: { a: 2 },
      focused: false,
    })
    expect(r.draft).toEqual({ a: 2 })
  })
})

describe('syncFields', () => {
  it('applies per field: an outside param change keeps the prompt draft', () => {
    const r = syncFields({
      server: { prompt: 'p0', steps: 40 },
      lastServer: { prompt: 'p0', steps: 28 },
      draft: { prompt: 'typed', steps: 28 },
      focused: (f) => f === 'prompt',
    })
    expect(r.draft).toEqual({ prompt: 'typed', steps: 40 })
    expect(r.adopted).toEqual(['steps'])
    expect(r.conflicts).toEqual([])
  })

  it('an outside prompt change does not touch a param draft', () => {
    const r = syncFields({
      server: { prompt: 'agent', steps: 28 },
      lastServer: { prompt: 'p0', steps: 28 },
      draft: { prompt: 'typed', steps: 30 },
      focused: (f) => f === 'prompt',
    })
    expect(r.draft).toEqual({ prompt: 'typed', steps: 30 })
    expect(r.conflicts).toEqual(['prompt'])
    expect(r.lastServer).toEqual({ prompt: 'agent', steps: 28 })
  })

  it('handles added and removed keys', () => {
    const r = syncFields<Record<string, unknown>>({
      server: { b: 2 },
      lastServer: { a: 1 },
      draft: { a: 1 },
      focused: () => false,
    })
    expect(r.draft).toEqual({ b: 2 })
  })
})

describe('mergeChangedKeys', () => {
  it('sends only the keys the user changed over the latest server value', () => {
    expect(
      mergeChangedKeys(
        { steps: 40, scale: 5, model: 'm' },
        { steps: 28, scale: 5, model: 'm' },
        { steps: 28, scale: 6, model: 'm' },
      ),
    ).toEqual({ steps: 40, scale: 6, model: 'm' })
  })

  it('removes keys the user removed', () => {
    expect(mergeChangedKeys({ a: 1, b: 2 }, { a: 1, b: 2 }, { a: 1 })).toEqual({
      a: 1,
    })
  })
})

describe('mergeKeys / changedKeys (workspace parameters)', () => {
  it('writes only the keys changed here over the latest server value', () => {
    const latest = { steps: 30, scale: 7, sampler: 'euler' } // agent set scale 7
    const local = { steps: 32, scale: 5, sampler: 'euler' } // user: steps only
    const keys = changedKeys({ steps: 30, scale: 5, sampler: 'euler' }, local)
    expect(keys).toEqual(['steps'])
    expect(mergeKeys(latest, local, keys)).toEqual({
      steps: 32,
      scale: 7,
      sampler: 'euler',
    })
  })
  it('a key removed here is removed; untouched keys stay', () => {
    expect(mergeKeys({ a: 1, b: 2 }, { b: 2 }, ['a'])).toEqual({ b: 2 })
    expect(changedKeys({ a: 1 }, { a: 1, b: 2 })).toEqual(['b'])
  })
})

describe('dropStaleEchoes', () => {
  it('Steps 30→32: a refetch started before the save still shows 30 → kept at 32', () => {
    const last = { 'param:steps': 32 } // baseline advanced after the save
    const echoes = new Map([['param:steps', { before: 30, saved: 32 }]])
    const stale = dropStaleEchoes({ 'param:steps': 30 }, last, echoes)
    expect(stale.server).toEqual({ 'param:steps': 32 })
    expect(stale.echoes.size).toBe(1)
    // the save's own refetch arrives → no longer watched
    const landed = dropStaleEchoes({ 'param:steps': 32 }, last, stale.echoes)
    expect(landed.server).toEqual({ 'param:steps': 32 })
    expect(landed.echoes.size).toBe(0)
    // afterwards 30 is a real outside change again
    expect(
      dropStaleEchoes({ 'param:steps': 30 }, last, landed.echoes).server,
    ).toEqual({ 'param:steps': 30 })
  })
  it('a different value is an outside change at once', () => {
    const echoes = new Map([['p', { before: 'a', saved: 'b' }]])
    const r = dropStaleEchoes({ p: 'agent' }, { p: 'b' }, echoes)
    expect(r.server).toEqual({ p: 'agent' })
    expect(r.echoes.size).toBe(0)
  })
})
