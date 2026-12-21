import { describe, expect, it } from 'vitest'
import {
  charTextIsEmpty,
  hairIsEmpty,
  normalizeHairEntries,
  parseSceneHair,
  presetMatchesOutfit,
  replaceOutfitKeepHair,
  resolveHair,
  resolveSlotHair,
  splitHair,
  withHair,
} from '@/lib/hair'

const HAIR = new Set([100, 101])
const isHair = (id: number) => HAIR.has(id)
const vars = () => undefined

describe('parseSceneHair', () => {
  it('parses none, entry, null', () => {
    expect(parseSceneHair('"none"')).toBe('none')
    expect(parseSceneHair('{"id":100,"vars":{"c":"x"}}')).toEqual({
      id: 100,
      vars: { c: 'x' },
    })
    expect(parseSceneHair(null)).toBeNull()
    expect(parseSceneHair('garbage')).toBeNull()
  })
  it('accepts values as well as JSON strings', () => {
    expect(parseSceneHair('none')).toBe('none')
    expect(parseSceneHair({ id: 101 })).toEqual({ id: 101 })
    expect(parseSceneHair({ id: 'x' })).toBeNull()
    expect(parseSceneHair([{ id: 1 }])).toBeNull()
  })
})

describe('splitHair', () => {
  it('splitHair keeps first hair only', () => {
    expect(
      splitHair([{ id: 1 }, { id: 100 }, { id: 2 }, { id: 101 }], isHair),
    ).toEqual({ hair: { id: 100 }, outfit: [{ id: 1 }, { id: 2 }] })
  })
  it('no hair → outfit unchanged', () => {
    expect(splitHair([{ id: 1 }, { id: 2 }], isHair)).toEqual({
      hair: null,
      outfit: [{ id: 1 }, { id: 2 }],
    })
  })
  it('normalize puts hair first', () => {
    expect(normalizeHairEntries([{ id: 1 }, { id: 101 }], isHair)).toEqual([
      { id: 101 },
      { id: 1 },
    ])
  })
})

describe('resolveHair', () => {
  const base = {
    sceneHair: null,
    sceneOutfit: null,
    slotOutfit: [],
    characterDefault: null,
    isHair,
  }
  it('scene pick wins', () => {
    expect(
      resolveHair({
        ...base,
        sceneHair: { id: 101 },
        slotOutfit: [{ id: 100 }],
      }),
    ).toEqual({ entry: { id: 101 }, source: 'scene' })
  })
  it('scene none', () => {
    expect(
      resolveHair({
        ...base,
        sceneHair: 'none',
        characterDefault: { id: 100 },
      }),
    ).toEqual({ entry: null, source: 'none' })
  })
  it('scene outfit hair beats slot outfit', () => {
    expect(
      resolveHair({
        ...base,
        sceneOutfit: [{ id: 101 }],
        slotOutfit: [{ id: 100 }],
      }).source,
    ).toBe('scene-outfit')
  })
  it('scene outfit without hair falls to slot outfit hair', () => {
    expect(
      resolveHair({
        ...base,
        sceneOutfit: [{ id: 1 }],
        slotOutfit: [{ id: 100 }],
      }),
    ).toEqual({ entry: { id: 100 }, source: 'slot-outfit' })
  })
  it('character default last', () => {
    expect(
      resolveHair({
        ...base,
        slotOutfit: [{ id: 1 }],
        characterDefault: { id: 100 },
      }).source,
    ).toBe('character')
  })
  it('nothing set → null source', () => {
    expect(resolveHair(base)).toEqual({ entry: null, source: null })
  })
  it('resolveHair skips unknown ids', () => {
    expect(
      resolveHair({
        ...base,
        sceneHair: { id: 999 },
        characterDefault: { id: 100 },
      }),
    ).toEqual({ entry: { id: 100 }, source: 'character' })
    expect(resolveHair({ ...base, characterDefault: { id: 999 } })).toEqual({
      entry: null,
      source: null,
    })
  })
})

describe('presetMatchesOutfit', () => {
  it('preset without hair ignores hair', () => {
    expect(
      presetMatchesOutfit([{ id: 1 }], [{ id: 1 }], { id: 100 }, isHair, vars),
    ).toBe(true)
  })
  it('preset with hair requires same hair', () => {
    expect(
      presetMatchesOutfit(
        [{ id: 100 }, { id: 1 }],
        [{ id: 1 }],
        { id: 101 },
        isHair,
        vars,
      ),
    ).toBe(false)
    expect(
      presetMatchesOutfit(
        [{ id: 100 }, { id: 1 }],
        [{ id: 1 }],
        { id: 100 },
        isHair,
        vars,
      ),
    ).toBe(true)
    expect(
      presetMatchesOutfit(
        [{ id: 100 }, { id: 1 }],
        [{ id: 1 }],
        null,
        isHair,
        vars,
      ),
    ).toBe(false)
  })
  it('preset hair compares resolved variable values', () => {
    const itemVars = (id: number) =>
      id === 100 ? [{ name: 'color', default: 'red' }] : undefined
    const preset = [{ id: 100, vars: { color: 'red' } }, { id: 1 }]
    expect(
      presetMatchesOutfit(preset, [{ id: 1 }], { id: 100 }, isHair, itemVars),
    ).toBe(true)
    expect(
      presetMatchesOutfit(
        preset,
        [{ id: 1 }],
        { id: 100, vars: { color: 'blue' } },
        isHair,
        itemVars,
      ),
    ).toBe(false)
  })
  it('hair-only preset never matches', () => {
    expect(
      presetMatchesOutfit([{ id: 100 }], [], { id: 100 }, isHair, vars),
    ).toBe(false)
  })
})

describe('hairIsEmpty', () => {
  it('flags an empty, uncovered hair only', () => {
    expect(hairIsEmpty(5, [], [5])).toBe(true)
    expect(hairIsEmpty(5, [5], [5])).toBe(false)
    expect(hairIsEmpty(5, [], [])).toBe(false)
    expect(hairIsEmpty(undefined, [], [5])).toBe(false)
  })
})

describe('replaceOutfitKeepHair', () => {
  const cur = [{ id: 100, vars: { c: 'red' } }, { id: 1 }]
  it('keeps the current hair when the new list has none', () => {
    expect(replaceOutfitKeepHair(cur, [{ id: 2 }, { id: 3 }], isHair)).toEqual([
      { id: 100, vars: { c: 'red' } },
      { id: 2 },
      { id: 3 },
    ])
  })
  it('a new list with a hair replaces it (stored first)', () => {
    expect(
      replaceOutfitKeepHair(cur, [{ id: 2 }, { id: 101 }], isHair),
    ).toEqual([{ id: 101 }, { id: 2 }])
  })
  it('no hair anywhere → the new list', () => {
    expect(replaceOutfitKeepHair([{ id: 1 }], [{ id: 2 }], isHair)).toEqual([
      { id: 2 },
    ])
    expect(replaceOutfitKeepHair([], [], isHair)).toEqual([])
  })
  it('empty new list keeps only the hair', () => {
    expect(replaceOutfitKeepHair(cur, [], isHair)).toEqual([
      { id: 100, vars: { c: 'red' } },
    ])
  })
})

describe('withHair', () => {
  it('sets, replaces and removes the hair, keeping the outfit order', () => {
    expect(withHair([{ id: 1 }, { id: 2 }], { id: 100 }, isHair)).toEqual([
      { id: 100 },
      { id: 1 },
      { id: 2 },
    ])
    expect(withHair([{ id: 100 }, { id: 1 }], { id: 101 }, isHair)).toEqual([
      { id: 101 },
      { id: 1 },
    ])
    expect(withHair([{ id: 100 }, { id: 1 }], null, isHair)).toEqual([
      { id: 1 },
    ])
  })
})

describe('resolveSlotHair', () => {
  const base = {
    linked: true,
    sceneHair: null,
    sceneOutfit: null,
    slotOutfit: [],
    characterDefault: { id: 100 },
    isHair,
  }
  it('on / no presence → resolveHair', () => {
    expect(resolveSlotHair(base)).toEqual({
      entry: { id: 100 },
      source: 'character',
    })
    expect(resolveSlotHair({ ...base, presence: 'on' })?.source).toBe(
      'character',
    )
  })
  it('off / replace → null', () => {
    expect(resolveSlotHair({ ...base, presence: 'off' })).toBeNull()
    expect(resolveSlotHair({ ...base, presence: 'replace' })).toBeNull()
  })
  it('no parts (unlinked, empty outfit) → null', () => {
    expect(resolveSlotHair({ ...base, linked: false })).toBeNull()
    expect(
      resolveSlotHair({ ...base, linked: false, slotOutfit: [{ id: 101 }] }),
    ).toEqual({ entry: { id: 101 }, source: 'slot-outfit' })
  })
})

describe('charTextIsEmpty', () => {
  it('empty or only the @{hair} token is empty', () => {
    expect(charTextIsEmpty('')).toBe(true)
    expect(charTextIsEmpty('@{hair}')).toBe(true)
    expect(charTextIsEmpty(' , @{hair}, ')).toBe(true)
    expect(charTextIsEmpty('girl, @{hair}')).toBe(false)
    expect(charTextIsEmpty('girl')).toBe(false)
  })
})
