import { describe, expect, it } from 'vitest'
import {
  areasFromNames,
  conditionsFromNames,
  conditionsToNames,
} from '../condition-names'
import type { NamedAxis } from '../condition-names'

const AXES: Array<NamedAxis> = [
  {
    id: 1,
    name: 'View',
    values: [
      { id: 11, name: 'Front' },
      { id: 12, name: 'Side' },
      { id: 13, name: 'Back' },
    ],
  },
  {
    id: 2,
    name: 'Zipper',
    values: [
      { id: 21, name: 'Open' },
      { id: 22, name: 'Closed' },
    ],
  },
]

describe('conditionsFromNames', () => {
  it('maps names to ids, case-insensitive and trimmed', () => {
    expect(
      conditionsFromNames({ ' view ': ['back', 'SIDE'], Zipper: 'open' }, AXES),
    ).toEqual({ ok: true, conditions: { '1': [13, 12], '2': [21] } })
  })

  it('empty / missing = always', () => {
    expect(conditionsFromNames({}, AXES)).toEqual({ ok: true, conditions: {} })
    expect(conditionsFromNames(undefined, AXES)).toEqual({
      ok: true,
      conditions: {},
    })
  })

  it('unknown axis lists the valid axes', () => {
    const r = conditionsFromNames({ Pose: ['Sit'] }, AXES)
    expect(r).toEqual({
      ok: false,
      error: 'Unknown axis "Pose". Valid axes: "View", "Zipper"',
    })
  })

  it('unknown value lists the valid values of that axis', () => {
    const r = conditionsFromNames({ View: ['Top'] }, AXES)
    expect(r.ok).toBe(false)
    if (!r.ok)
      expect(r.error).toBe(
        'Unknown value "Top" of axis "View". Valid values: "Front", "Side", "Back"',
      )
  })

  it('a local axis wins over a global axis with the same name', () => {
    const axes: Array<NamedAxis> = [
      ...AXES,
      { id: 9, name: 'view', local: true, values: [{ id: 91, name: 'Back' }] },
    ]
    expect(conditionsFromNames({ View: ['Back'] }, axes)).toEqual({
      ok: true,
      conditions: { '9': [91] },
    })
  })

  it('round-trips through conditionsToNames', () => {
    expect(conditionsToNames({ '1': [13], '2': [22] }, AXES)).toEqual({
      View: ['Back'],
      Zipper: ['Closed'],
    })
  })
})

describe('areasFromNames', () => {
  it('resolves names and lists valid areas on error', () => {
    const areas = [
      { id: 1, name: 'Top' },
      { id: 2, name: 'Shoes' },
    ]
    expect(areasFromNames(['top', 'Shoes'], areas)).toEqual({
      ok: true,
      ids: [1, 2],
    })
    expect(areasFromNames(['Hat'], areas)).toEqual({
      ok: false,
      error: 'Unknown body area "Hat". Valid areas: "Top", "Shoes"',
    })
  })
})
