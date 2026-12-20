import { describe, expect, it } from 'vitest'
import {
  axisLabel,
  axisValuesFromNames,
  axisValuesToNames,
  findOwnedAxis,
  insertAt,
  mergeOutfitEntries,
  moveTo,
  planVariables,
} from '../parts-args'
import type { OwnedAxis } from '../parts-args'
import type { OutfitEntry } from '@/lib/character-parts'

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
