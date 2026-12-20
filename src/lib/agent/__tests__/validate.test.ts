import { describe, expect, it } from 'vitest'
import {
  attachments,
  nonNegInt,
  optPosInt,
  posInt,
  queuedId,
  screen,
} from '../validate'

describe('agent input validation', () => {
  it('accepts only positive safe integers as ids', () => {
    expect(posInt(3)).toBe(3)
    for (const bad of [
      '..',
      '3',
      0,
      -1,
      1.5,
      NaN,
      Infinity,
      null,
      {},
      2 ** 60,
    ]) {
      expect(() => posInt(bad), String(bad)).toThrow()
    }
    expect(optPosInt(null)).toBeNull()
    expect(optPosInt(undefined)).toBeNull()
    expect(() => optPosInt('1')).toThrow()
    expect(nonNegInt(0)).toBe(0)
    expect(() => nonNegInt(-1)).toThrow()
  })

  it('accepts only UUID queued ids', () => {
    const id = '0b6c2c1e-9c1d-4c8e-9f7a-1234567890ab'
    expect(queuedId(id)).toBe(id)
    expect(() => queuedId('../x')).toThrow()
    expect(() => queuedId(1)).toThrow()
  })

  it('checks attachments', () => {
    const up = {
      type: 'upload',
      path: 'data/agent-attachments/4/0b6c2c1e-9c1d-4c8e-9f7a-1234567890ab.png',
      width: 10,
      height: 20,
    }
    expect(
      attachments([
        { type: 'image', imageId: 5 },
        up,
        { type: 'screen', screen: { route: '/', title: 'Home' } },
      ]),
    ).toHaveLength(3)
    expect(attachments(undefined)).toEqual([])
    expect(() =>
      attachments([
        { ...up, path: 'data/agent-attachments/4/../../studio.db' },
      ]),
    ).toThrow()
    expect(() =>
      attachments([{ ...up, path: 'data/images/1/x.png' }]),
    ).toThrow()
    expect(() => attachments([{ type: 'image', imageId: '5' }])).toThrow()
    expect(() => attachments([{ type: 'file' }])).toThrow()
    expect(() =>
      attachments(new Array(17).fill({ type: 'image', imageId: 1 })),
    ).toThrow()
  })

  it('checks screen reports', () => {
    expect(screen({ route: '/gallery', title: 'Gallery' }).route).toBe(
      '/gallery',
    )
    expect(() => screen({ title: 'x' })).toThrow()
    expect(() => screen('x')).toThrow()
  })
})
