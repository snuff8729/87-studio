import { describe, expect, it } from 'vitest'
import {
  ClientActionError,
  applyQuickAction,
  applyReserveAction,
  invalidationFor,
  parseQuickState,
  quickFieldsOf,
} from '../client-actions'
import type { QuickState } from '../client-actions'

const base = (): QuickState => ({
  generalPrompt: 'a, b',
  negativePrompt: 'bad',
  characters: [
    { id: 'c1', name: 'Alice', prompt: 'girl', negative: '' },
    { id: 'c2', name: 'Bob', prompt: 'boy', negative: '' },
  ],
  parameters: { steps: 28, sampler: 'k_euler' },
  count: 4,
})

describe('applyQuickAction', () => {
  it('quick.update touches only the given fields', () => {
    const r = applyQuickAction(base(), {
      type: 'quick.update',
      set: { generalPrompt: 'x' },
      parameters: { set: { steps: 40, width: 832 }, unset: ['sampler'] },
    })
    expect(r.state.generalPrompt).toBe('x')
    expect(r.state.negativePrompt).toBe('bad')
    expect(r.state.parameters).toEqual({ steps: 40, width: 832 })
    expect(r.before).toEqual({
      generalPrompt: 'a, b',
      parameters: { steps: 28, width: null, sampler: 'k_euler' },
    })
    expect(r.after).toEqual({
      generalPrompt: 'x',
      parameters: { steps: 40, width: 832, sampler: null },
    })
  })

  it('style shortcut and global axes', () => {
    const r = applyQuickAction(base(), {
      type: 'quick.update',
      style: { mode: 'single', ids: [3], pick: 'random' },
      globalAxisValues: { '1': 2 },
    })
    expect(r.state.parameters.style).toEqual({
      mode: 'single',
      ids: [3],
      pick: 'random',
    })
    expect(r.before).toEqual({
      parameters: { style: null },
      globalAxisValues: null,
    })
    expect(r.after.globalAxisValues).toEqual({ '1': 2 })
  })

  it('rejects unknown parameter keys and empty updates', () => {
    expect(() =>
      applyQuickAction(base(), {
        type: 'quick.update',
        parameters: { set: { apiKey: 'x' } },
      }),
    ).toThrow(ClientActionError)
    expect(() => applyQuickAction(base(), { type: 'quick.update' })).toThrow(
      /Nothing/,
    )
  })

  it('characters: add, update, remove with index checks', () => {
    const add = applyQuickAction(
      base(),
      {
        type: 'quick.character.add',
        character: { name: ' Cat ', prompt: 'cat' },
      },
      () => 'new',
    )
    expect(add.state.characters.at(-1)).toEqual({
      id: 'new',
      name: 'Cat',
      prompt: 'cat',
      negative: '',
    })
    expect((add.before.characters ?? []).length).toBe(2)
    expect((add.after.characters ?? []).length).toBe(3)

    const upd = applyQuickAction(base(), {
      type: 'quick.character.update',
      index: 1,
      patch: { prompt: 'man', position: { mode: 'fixed', x: 0.2, y: 0.5 } },
    })
    expect(upd.state.characters[1]).toMatchObject({
      name: 'Bob',
      prompt: 'man',
      position: { mode: 'fixed', x: 0.2, y: 0.5 },
    })
    const ai = applyQuickAction(upd.state, {
      type: 'quick.character.update',
      index: 1,
      patch: { position: null },
    })
    expect('position' in ai.state.characters[1]).toBe(false)

    const rm = applyQuickAction(base(), {
      type: 'quick.character.remove',
      index: 0,
    })
    expect(rm.state.characters.map((c) => c.name)).toEqual(['Bob'])
    expect(() =>
      applyQuickAction(base(), { type: 'quick.character.remove', index: 2 }),
    ).toThrow(/out of range/)
    expect(() =>
      applyQuickAction(base(), {
        type: 'quick.character.add',
        character: { name: ' ' },
      }),
    ).toThrow(ClientActionError)
  })

  it('restore puts back exactly the before snapshot', () => {
    const s = base()
    const r = applyQuickAction(s, {
      type: 'quick.update',
      set: { negativePrompt: 'n' },
      parameters: { set: { width: 1 }, unset: ['steps'] },
    })
    const back = applyQuickAction(r.state, {
      type: 'quick.restore',
      state: r.before,
    })
    expect(back.state).toEqual(s)
    expect(back.before).toEqual(r.after)
    const read = applyQuickAction(back.state, {
      type: 'quick.read',
      fields: quickFieldsOf(r.after),
    })
    expect(read.before).toEqual(r.before)
    expect(read.state).toBe(back.state)
  })

  it('parses stored state with defaults', () => {
    expect(parseQuickState(null).count).toBe(4)
    expect(parseQuickState('{bad').characters).toEqual([])
    expect(parseQuickState('{"generalPrompt":"x"}').generalPrompt).toBe('x')
  })
})

describe('applyReserveAction', () => {
  const v = () => ({ counts: { 1: 4, 2: 0 }, defaultCount: 2 })

  it('sets counts and default, snapshots only touched keys', () => {
    const r = applyReserveAction(v(), {
      type: 'reserve.set',
      projectId: 9,
      counts: { '1': 10, '3': 5, '2': null },
      defaultCount: 1,
    })
    expect(r.value).toEqual({ counts: { 1: 10, 3: 5 }, defaultCount: 1 })
    expect(r.before).toEqual({
      counts: { '1': 4, '3': null, '2': 0 },
      defaultCount: 2,
    })
    const back = applyReserveAction(r.value, {
      type: 'reserve.restore',
      projectId: 9,
      value: r.before,
    })
    expect(back.value).toEqual(v())
  })

  it('validates counts', () => {
    expect(() =>
      applyReserveAction(v(), {
        type: 'reserve.set',
        projectId: 9,
        counts: { '1': 1000 },
      }),
    ).toThrow(/0–999/)
    expect(() =>
      applyReserveAction(v(), {
        type: 'reserve.set',
        projectId: 9,
        counts: { '1': 1.5 },
      }),
    ).toThrow(ClientActionError)
    expect(() =>
      applyReserveAction(v(), {
        type: 'reserve.set',
        projectId: 9,
        counts: {},
      }),
    ).toThrow(/Nothing/)
  })

  it('reads the requested scenes', () => {
    const r = applyReserveAction(v(), {
      type: 'reserve.read',
      projectId: 9,
      sceneIds: [1, 5],
    })
    expect(r.before).toEqual({ counts: { '1': 4, '5': null }, defaultCount: 2 })
  })
})

describe('invalidationFor', () => {
  it('maps target types to router + query keys', () => {
    expect(
      invalidationFor([
        { type: 'scene', id: '3' },
        { type: 'override', id: '9' },
      ]),
    ).toEqual({ router: true, queryKeys: [['library'], ['scene-preview']] })
    expect(invalidationFor([{ type: 'style', id: '4' }])).toEqual({
      router: false,
      queryKeys: [['styles'], ['style', 4]],
    })
    expect(invalidationFor([{ type: 'fragment' }])).toEqual({
      router: false,
      queryKeys: [['library']],
    })
    expect(invalidationFor([{ type: 'quick' }, { type: 'reserve' }])).toEqual({
      router: false,
      queryKeys: [],
    })
    expect(invalidationFor([{ type: 'image', id: '1' }]).router).toBe(true)
  })
})

describe('Quick characters: duplicate, move, LoRAs', () => {
  it('duplicate copies every value under a new id and name', () => {
    const s = base()
    s.characters[0] = {
      ...s.characters[0],
      outfit: [{ id: 3, vars: { color: 'red' } }],
      axisValues: { 7: 70 },
    }
    const r = applyQuickAction(
      s,
      { type: 'quick.character.duplicate', index: 0 },
      () => 'new1',
    )
    expect(r.state.characters).toHaveLength(3)
    expect(r.state.characters[2]).toEqual({
      ...s.characters[0],
      id: 'new1',
      name: 'Alice copy',
    })
    // a deep copy: editing the copy leaves the source alone
    r.state.characters[2].outfit![0].vars!.color = 'blue'
    expect(s.characters[0].outfit![0].vars!.color).toBe('red')
  })

  it('move clamps the target and checks the index', () => {
    const r = applyQuickAction(base(), {
      type: 'quick.character.move',
      index: 0,
      to: 9,
    })
    expect(r.state.characters.map((c) => c.name)).toEqual(['Bob', 'Alice'])
    expect(() =>
      applyQuickAction(base(), { type: 'quick.character.move', index: 5, to: 0 }),
    ).toThrow(ClientActionError)
  })

  it('character LoRAs are sanitized; an empty list removes the field', () => {
    const r = applyQuickAction(base(), {
      type: 'quick.character.update',
      index: 1,
      patch: {
        loras: [{ name: 'a.safetensors', strength: 0.555, triggers: ['k'] }],
      },
    })
    expect(r.state.characters[1].loras).toEqual([
      { name: 'a.safetensors', strength: 0.56, triggers: ['k'] },
    ])
    const r2 = applyQuickAction(r.state, {
      type: 'quick.character.update',
      index: 1,
      patch: { loras: [] },
    })
    expect('loras' in r2.state.characters[1]).toBe(false)
  })

  it('new parts targets refresh the library / LoRA queries', () => {
    expect(
      invalidationFor([
        { type: 'outfit-preset', id: '1' },
        { type: 'axis', id: '2' },
        { type: 'area', id: '3' },
      ]),
    ).toEqual({ router: false, queryKeys: [['library']] })
    expect(invalidationFor([{ type: 'lora', id: 'x.safetensors' }])).toEqual({
      router: false,
      queryKeys: [['loras'], ['lora', 'x.safetensors']],
    })
  })
})
