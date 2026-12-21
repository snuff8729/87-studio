import { describe, expect, it } from 'vitest'
import {
  axisLabel,
  axisValuesFromNames,
  axisValuesToNames,
  findOwnedAxis,
  hairFirst,
  insertAt,
  mergeOutfitEntries,
  moveTo,
  planVariables,
  sceneHairKeyword,
} from '../parts-args'
import type { OwnedAxis } from '../parts-args'
import type { OutfitEntry } from '@/lib/character-parts'
import { replaceOutfitKeepHair } from '@/lib/hair'

describe('mergeOutfitEntries', () => {
  it('keeps the variable values of items already in the outfit', () => {
    const cur = [
      { id: 1, vars: { color: 'red' } },
      { id: 2 },
    ]
    expect(mergeOutfitEntries(cur, [{ id: 2 }, { id: 1 }, { id: 3 }])).toEqual(
      [{ id: 2 }, { id: 1, vars: { color: 'red' } }, { id: 3 }],
    )
  })

  it('applies vars; null or "" removes one; the same item twice pairs in order', () => {
    const cur: Array<OutfitEntry> = [
      { id: 1, vars: { color: 'red', size: 'L' } },
      { id: 1, vars: { color: 'blue' } },
    ]
    expect(
      mergeOutfitEntries(cur, [
        { id: 1, vars: { color: null, size: 'M' } },
        { id: 1, vars: { size: '' } },
      ]),
    ).toEqual([
      { id: 1, vars: { size: 'M' } },
      { id: 1, vars: { color: 'blue' } },
    ])
  })
})

describe('planVariables', () => {
  const cur = [
    { name: 'color', default: 'red' },
    { name: 'size', default: '' },
  ]

  it('renames, keeps defaults, reorders and deletes', () => {
    const r = planVariables(cur, {
      renames: { color: 'colour' },
      variables: [{ name: 'colour' }, { name: 'pattern', default: 'plain' }],
    })
    expect(r).toEqual({
      ok: true,
      renames: [{ from: 'color', to: 'colour' }],
      variables: [
        { name: 'colour', default: 'red' },
        { name: 'pattern', default: 'plain' },
      ],
    })
  })

  it('refuses unknown, colliding or invalid names', () => {
    expect(planVariables(cur, { renames: { nope: 'x' } })).toMatchObject({
      ok: false,
      error: expect.stringContaining('"color", "size"'),
    })
    expect(planVariables(cur, { renames: { color: 'size' } })).toMatchObject({
      ok: false,
    })
    expect(planVariables(cur, { renames: { color: 'a}b' } })).toMatchObject({
      ok: false,
    })
    expect(
      planVariables(cur, { variables: [{ name: 'a' }, { name: 'a' }] }),
    ).toMatchObject({ ok: false })
  })
})

describe('axes by name', () => {
  const axes: Array<OwnedAxis> = [
    {
      id: 1,
      name: 'View',
      values: [
        { id: 10, name: 'Front' },
        { id: 11, name: 'Back' },
      ],
    },
    {
      id: 2,
      name: 'Zipper',
      ownerName: 'Blazer',
      values: [
        { id: 20, name: 'Closed' },
        { id: 21, name: 'Open' },
      ],
    },
    {
      id: 3,
      name: 'Zipper',
      ownerName: 'Parka',
      values: [{ id: 30, name: 'Up' }],
    },
  ]

  it('labels local axes with their owner', () => {
    expect(axisLabel(axes[0])).toBe('View')
    expect(axisLabel(axes[1])).toBe('Zipper (Blazer)')
  })

  it('a plain name must be unique; the labelled form picks one', () => {
    expect(findOwnedAxis('view', axes)).toEqual({ axis: axes[0] })
    expect(findOwnedAxis('Zipper', axes)).toMatchObject({
      error: expect.stringContaining('"Zipper (Blazer)", "Zipper (Parka)"'),
    })
    expect(findOwnedAxis('zipper (parka)', axes)).toEqual({ axis: axes[2] })
  })

  it('names → ids (null = clear) and back', () => {
    const r = axisValuesFromNames(
      { View: 'back', 'Zipper (Blazer)': 'Open', 'Zipper (Parka)': null },
      axes,
    )
    expect(r).toEqual({ ok: true, set: { 1: 11, 2: 21 }, unset: ['3'] })
    expect(axisValuesToNames({ 1: 11, 2: 21 }, axes)).toEqual({
      View: 'Back',
      'Zipper (Blazer)': 'Open',
    })
    expect(axisValuesFromNames({ View: 'Up' }, axes)).toMatchObject({
      ok: false,
      error: expect.stringContaining('"Front", "Back"'),
    })
  })
})

describe('list moves', () => {
  it('moveTo / insertAt clamp the index', () => {
    expect(moveTo([1, 2, 3], 3, 0)).toEqual([3, 1, 2])
    expect(moveTo([1, 2, 3], 1, 99)).toEqual([2, 3, 1])
    expect(insertAt([1, 2, 3], [9, 8], 1)).toEqual([1, 9, 8, 2, 3])
    expect(insertAt([1, 2, 3, 9], [9], undefined)).toEqual([1, 2, 3, 9])
    expect(insertAt([1, 2, 3], [2], -5)).toEqual([2, 1, 3])
  })
})

describe('hair arguments', () => {
  const isHair = (id: number) => id >= 100
  const name = (id: number) =>
    id === 100 ? 'Bob' : id === 101 ? 'Twintails' : `#${id}`

  it('moves a single hair item to the front, vars kept', () => {
    const r = hairFirst(
      [{ id: 1 }, { id: 100, vars: { color: 'red' } }, { id: 2 }],
      isHair,
      name,
    )
    expect(r).toEqual({
      ok: true,
      entries: [{ id: 100, vars: { color: 'red' } }, { id: 1 }, { id: 2 }],
    })
  })

  it('leaves an outfit without hair as is', () => {
    expect(hairFirst([{ id: 1 }, { id: 2 }], isHair)).toEqual({
      ok: true,
      entries: [{ id: 1 }, { id: 2 }],
    })
  })

  it('rejects two hair items, naming them', () => {
    const r = hairFirst([{ id: 100 }, { id: 1 }, { id: 101 }], isHair, name)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toContain('Only one hair item per outfit')
      expect(r.error).toContain('"Bob"')
      expect(r.error).toContain('"Twintails"')
    }
  })

  it('scene hair keywords: default / null = follow, none = no hair', () => {
    expect(sceneHairKeyword('default')).toBeNull()
    expect(sceneHairKeyword(null)).toBeNull()
    expect(sceneHairKeyword('none')).toBe('none')
    expect(sceneHairKeyword('Bob')).toBeUndefined()
    expect(sceneHairKeyword({ item: 'Bob' })).toBeUndefined()
  })
})

describe('agent outfit write keeps the hair (merge → hairFirst → keep)', () => {
  const isHair = (id: number) => id >= 100
  const write = (
    current: Array<OutfitEntry>,
    requested: Array<{ id: number; vars?: Record<string, string | null> }>,
  ) => {
    const r = hairFirst(mergeOutfitEntries(current, requested), isHair)
    if (!r.ok) throw new Error(r.error)
    return replaceOutfitKeepHair(current, r.entries, isHair)
  }
  const current: Array<OutfitEntry> = [
    { id: 100, vars: { color: 'red' } },
    { id: 1, vars: { size: 'L' } },
  ]
  it('a hair-less list keeps the hair (with its values)', () => {
    expect(write(current, [{ id: 2 }])).toEqual([
      { id: 100, vars: { color: 'red' } },
      { id: 2 },
    ])
  })
  it('naming the same hair keeps its values; another hair replaces it', () => {
    expect(write(current, [{ id: 1 }, { id: 100 }])).toEqual([
      { id: 100, vars: { color: 'red' } },
      { id: 1, vars: { size: 'L' } },
    ])
    expect(write(current, [{ id: 101 }])).toEqual([{ id: 101 }])
  })
})
