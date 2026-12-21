import { describe, expect, it } from 'vitest'
import {
  findMatchingPreset,
  groupItemsByArea,
  itemMatchesTopArea,
} from '../preset-match'

describe('findMatchingPreset', () => {
  const isHair = (id: number) => id === 10 || id === 11
  const itemVars = (id: number) =>
    id === 1 ? [{ name: 'color', default: 'white' }] : undefined

  const presets = [
    {
      id: 1,
      name: 'School Uniform',
      entries: [{ id: 1, vars: { color: 'white' } }, { id: 2 }],
    },
    {
      id: 2,
      name: 'Swimsuit + Ponytail',
      entries: [{ id: 10 }, { id: 3 }],
    },
  ]

  it('matches outfit ignoring default-equal variable differences', () => {
    const match = findMatchingPreset(
      presets,
      [{ id: 1 }, { id: 2 }],
      { id: 11 },
      isHair,
      itemVars,
    )
    expect(match?.id).toBe(1)
  })

  it('requires matching hair when preset specifies one', () => {
    const noMatch = findMatchingPreset(
      presets,
      [{ id: 3 }],
      { id: 11 },
      isHair,
      itemVars,
    )
    expect(noMatch).toBeNull()

    const match = findMatchingPreset(
      presets,
      [{ id: 10 }, { id: 3 }],
      { id: 10 },
      isHair,
      itemVars,
    )
    expect(match?.id).toBe(2)
  })

  it('returns null when outfit has no items', () => {
    expect(
      findMatchingPreset(presets, [], null, isHair, itemVars),
    ).toBeNull()
  })
})

describe('groupItemsByArea & itemMatchesTopArea', () => {
  const areas = [
    { id: 1, name: 'Top', parentId: null },
    { id: 2, name: 'Chest', parentId: 1 },
    { id: 3, name: 'Bottom', parentId: null },
  ]
  const items = [
    { id: 10, name: 'Shirt', areaIds: [1] },
    { id: 11, name: 'Bra', areaIds: [2] },
    { id: 12, name: 'Skirt', areaIds: [3] },
    { id: 13, name: 'Ribbon', areaIds: [] },
  ]

  it('groups child-area items under their top-level parent and puts uncategorized last', () => {
    const groups = groupItemsByArea(items, areas)
    expect(groups.map((g) => [g.areaName, g.items.map((i) => i.name)])).toEqual(
      [
        ['Top', ['Shirt', 'Bra']],
        ['Bottom', ['Skirt']],
        [null, ['Ribbon']],
      ],
    )
  })

  it('matches child areas when filtering by parent area', () => {
    expect(itemMatchesTopArea([2], 1, areas)).toBe(true)
    expect(itemMatchesTopArea([3], 1, areas)).toBe(false)
    expect(itemMatchesTopArea([], 1, areas)).toBe(false)
  })
})
