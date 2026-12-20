import { describe, expect, it } from 'vitest'
import {
  deepEqual,
  matchesAfter,
  orderForSessionUndo,
  outcomeMessage,
  summarizeOutcomes,
  undoDecision,
  undoNoticeText,
} from '../undo'

describe('undoDecision', () => {
  it('update: restores when the current value still equals `after`', () => {
    expect(
      undoDecision('update', { prompt: 'b', other: 1 }, { prompt: 'b' }, null),
    ).toBe('restore')
  })

  it('update: skips when the value changed since', () => {
    expect(undoDecision('update', { prompt: 'c' }, { prompt: 'b' }, null)).toBe(
      'skip-changed',
    )
    // Target gone
    expect(undoDecision('update', null, { prompt: 'b' }, null)).toBe(
      'skip-changed',
    )
  })

  it('create: removes, unless in use or changed', () => {
    expect(undoDecision('create', { name: 'x' }, { name: 'x' }, null)).toBe(
      'remove',
    )
    expect(
      undoDecision('create', { name: 'x' }, { name: 'x' }, 'has images'),
    ).toBe('skip-in-use')
    expect(undoDecision('create', { name: 'y' }, { name: 'x' }, null)).toBe(
      'skip-changed',
    )
    expect(undoDecision('create', null, { name: 'x' }, null)).toBe(
      'skip-changed',
    )
  })

  it('delete: recreates only while the target is still absent', () => {
    expect(undoDecision('delete', null, null, null)).toBe('recreate')
    expect(undoDecision('delete', { name: 'x' }, null, null)).toBe(
      'skip-changed',
    )
  })

  it('a not-undoable row is skipped', () => {
    expect(undoDecision('delete', null, null, null, false)).toBe(
      'skip-not-undoable',
    )
    expect(undoDecision('update', { a: 1 }, { a: 1 }, null, false)).toBe(
      'skip-not-undoable',
    )
  })
})

describe('helpers', () => {
  it('deepEqual ignores key order', () => {
    expect(
      deepEqual({ a: [1, { b: 2 }], c: null }, { c: null, a: [1, { b: 2 }] }),
    ).toBe(true)
    expect(deepEqual({ a: [1, 2] }, { a: [2, 1] })).toBe(false)
  })

  it('matchesAfter compares only the keys of after', () => {
    expect(matchesAfter({ a: 1, b: 2 }, { a: 1 })).toBe(true)
    expect(matchesAfter({ a: 1 }, { a: 1, b: undefined as never })).toBe(true)
    expect(matchesAfter({ a: 2 }, { a: 1 })).toBe(false)
    // a key missing from current = null (flattened map keys that were removed)
    expect(matchesAfter({ a: 1 }, { 'p.x': null })).toBe(true)
    expect(matchesAfter({ a: 1 }, { 'p.x': 'v' })).toBe(false)
    expect(matchesAfter(['x'], ['x'])).toBe(true)
  })

  it('orderForSessionUndo goes newest first', () => {
    expect(
      orderForSessionUndo([{ seq: 1 }, { seq: 3 }, { seq: 2 }]).map(
        (r) => r.seq,
      ),
    ).toEqual([3, 2, 1])
  })

  it('undoNoticeText lists undone and skipped changes', () => {
    expect(
      undoNoticeText([
        { changeId: 1, label: 'Scene A · x', result: 'undone' },
        { changeId: 2, label: 'Project P · prompt', result: 'skip-changed' },
        {
          changeId: 3,
          label: 'Scene B',
          result: 'skip-in-use',
          reason: 'has images',
        },
      ]),
    ).toBe(
      'Scene A · x. Not undone: Project P · prompt (changed since); Scene B (in use: has images).',
    )
  })
})

describe('undo outcome messages', () => {
  it('maps results to i18n keys and counts', () => {
    expect(
      outcomeMessage({
        changeId: 1,
        label: 'x',
        result: 'skip-in-use',
        reason: 'has images',
      }),
    ).toEqual({ key: 'skipInUse', params: { reason: 'has images' } })
    expect(
      outcomeMessage({ changeId: 1, label: 'x', result: 'undone' }).key,
    ).toBe('undone')
    expect(
      summarizeOutcomes([
        { changeId: 1, label: 'a', result: 'undone' },
        { changeId: 2, label: 'b', result: 'already' },
        { changeId: 3, label: 'c', result: 'skip-changed' },
        { changeId: 4, label: 'd', result: 'error', reason: 'x' },
      ]),
    ).toEqual({ done: 1, skipped: 2 })
  })
})
