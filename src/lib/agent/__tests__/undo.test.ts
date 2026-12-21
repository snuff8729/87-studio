import { describe, expect, it } from 'vitest'
import {
  deepEqual,
  matchesAfter,
  orderForSessionUndo,
  outcomeMessage,
  repointRow,
  summarizeOutcomes,
  undoDecision,
  undoNoticeText,
} from '../undo'
import type { JsonValue } from '../types'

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

describe('repointRow: library ids inside snapshots', () => {
  const r = (targetType: string, before: JsonValue, after: JsonValue) => ({
    targetType,
    targetId: '1',
    before,
    after,
  })
  it('library character: slot link, fragment owner, local axis owner', () => {
    expect(
      repointRow(
        r('character', { libraryCharacterId: 5 }, { libraryCharacterId: 7 }),
        'library-character',
        '5',
        '9',
      ),
    ).toEqual({
      targetId: '1',
      before: { libraryCharacterId: 9 },
      after: { libraryCharacterId: 7 },
    })
    expect(
      repointRow(
        r('fragment', { characterId: 5, itemId: null }, null),
        'library-character',
        '5',
        '9',
      )?.before,
    ).toEqual({ characterId: 9, itemId: null })
    expect(
      repointRow(
        r('axis', { ownerCharacterId: 5 }, null),
        'library-character',
        '5',
        '9',
      )?.before,
    ).toEqual({ ownerCharacterId: 9 })
  })
  it('outfit item: entries in outfits and presets', () => {
    expect(
      repointRow(
        r(
          'override',
          { outfit: [{ id: 5, vars: { c: 'x' } }, { id: 6 }] },
          { outfit: null },
        ),
        'outfit-item',
        '5',
        '9',
      )?.before,
    ).toEqual({ outfit: [{ id: 9, vars: { c: 'x' } }, { id: 6 }] })
    expect(
      repointRow(
        r('outfit-preset', null, { entries: [{ id: 5 }] }),
        'outfit-item',
        '5',
        '9',
      )?.after,
    ).toEqual({ entries: [{ id: 9 }] })
  })
  it('outfit item: library default hair and scene hair entries', () => {
    expect(
      repointRow(
        r(
          'library-character',
          { defaultHair: { id: 5, vars: { c: 'x' } } },
          { defaultHair: null },
        ),
        'outfit-item',
        '5',
        '9',
      ),
    ).toEqual({
      targetId: '1',
      before: { defaultHair: { id: 9, vars: { c: 'x' } } },
      after: { defaultHair: null },
    })
    expect(
      repointRow(
        r('override', { hair: 'none' }, { hair: { id: 5 } }),
        'outfit-item',
        '5',
        '9',
      )?.after,
    ).toEqual({ hair: { id: 9 } })
    expect(
      repointRow(
        r('override', { hair: { id: 6 } }, { hair: 'none' }),
        'outfit-item',
        '5',
        '9',
      ),
    ).toBeNull()
  })
  it('axis and axis value: conditions, flat axis values, axis value rows', () => {
    const frag = r('fragment', null, {
      text: 't',
      conditions: { '3': [10, 11], '4': [20] },
    })
    const a = repointRow(frag, 'axis', '3', '30')!
    expect(a.after).toEqual({
      text: 't',
      conditions: { '30': [10, 11], '4': [20] },
    })
    const v = repointRow(
      { ...frag, after: a.after },
      'axis-value',
      '11',
      '110',
    )!
    expect(v.after).toEqual({
      text: 't',
      conditions: { '30': [10, 110], '4': [20] },
    })
    expect(
      repointRow(
        r('character', { 'axisValues.3': 11 }, { 'axisValues.3': 10 }),
        'axis',
        '3',
        '30',
      ),
    ).toMatchObject({
      before: { 'axisValues.30': 11 },
      after: { 'axisValues.30': 10 },
    })
    expect(
      repointRow(
        r('character', { 'axisValues.3': 11 }, null),
        'axis-value',
        '11',
        '110',
      )?.before,
    ).toEqual({ 'axisValues.3': 110 })
    expect(
      repointRow(
        r('axis-value', null, { name: 'Open', axisId: 3 }),
        'axis',
        '3',
        '30',
      )?.after,
    ).toEqual({ name: 'Open', axisId: 30 })
    expect(
      repointRow(
        r('axis', null, { name: 'Z', values: [{ id: 11, name: 'Open' }] }),
        'axis-value',
        '11',
        '110',
      )?.after,
    ).toEqual({ name: 'Z', values: [{ id: 110, name: 'Open' }] })
    expect(
      repointRow(
        r('outfit-item', null, {
          coverRules: [{ conditions: { '3': [11] }, areaIds: [1] }],
        }),
        'axis',
        '3',
        '30',
      )?.after,
    ).toEqual({ coverRules: [{ conditions: { '30': [11] }, areaIds: [1] }] })
  })
  it('bookmark: its image rows', () => {
    expect(
      repointRow(
        r('bookmark-image', null, { bookmarkId: 5, galleryImageId: 2 }),
        'bookmark',
        '5',
        '9',
      )?.after,
    ).toEqual({ bookmarkId: 9, galleryImageId: 2 })
  })
  it('unrelated rows are untouched', () => {
    expect(
      repointRow(
        r('project', { libraryCharacterId: 5 }, null),
        'library-character',
        '5',
        '9',
      ),
    ).toBeNull()
  })
})

describe('repointRow', () => {
  const row = (
    targetType: string,
    targetId: string,
    before: JsonValue = null,
    after: JsonValue = null,
  ) => ({
    targetType,
    targetId,
    before,
    after,
  })
  it('re-points same-type rows and overrides of a recreated character / scene', () => {
    expect(
      repointRow(row('character', '5'), 'character', '5', '9'),
    ).toMatchObject({ targetId: '9' })
    expect(
      repointRow(row('override', '3:5'), 'character', '5', '9'),
    ).toMatchObject({ targetId: '3:9' })
    expect(repointRow(row('override', '5:3'), 'character', '5', '9')).toBeNull()
    expect(repointRow(row('override', '5:3'), 'scene', '5', '9')).toMatchObject(
      { targetId: '9:3' },
    )
  })
  it('reserve targets and their count keys follow a recreated scene', () => {
    const r = repointRow(
      row(
        'reserve',
        '1:4,5:default',
        { counts: { '5': null } },
        { counts: { '5': 3 }, defaultCount: 2 },
      ),
      'scene',
      '5',
      '9',
    )
    expect(r).toEqual({
      targetId: '1:4,9:default',
      before: { counts: { '9': null } },
      after: { counts: { '9': 3 }, defaultCount: 2 },
    })
  })
  it('style ids inside project / scene / quick snapshots follow a recreated style', () => {
    const r = repointRow(
      row(
        'project',
        '1',
        { 'parameters.style': null },
        { 'parameters.style': { mode: 'multi', ids: [7, 2], pick: 'random' } },
      ),
      'style',
      '7',
      '11',
    )
    expect(r?.after).toEqual({
      'parameters.style': { mode: 'multi', ids: [11, 2], pick: 'random' },
    })
    expect(r?.targetId).toBe('1')
    expect(repointRow(row('bundle', '7'), 'style', '7', '11')).toBeNull()
  })
})

describe('matchesAfter meta keys', () => {
  it('ignores `#` creation metadata', () => {
    expect(matchesAfter({ name: 'A' }, { name: 'A', '#overrides': [1] })).toBe(
      true,
    )
  })
})
