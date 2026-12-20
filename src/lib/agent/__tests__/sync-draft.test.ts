import { describe, expect, it } from 'vitest'
import { mergeChangedKeys, syncDraft, syncFields } from '../sync-draft'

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
