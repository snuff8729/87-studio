import { describe, expect, it } from 'vitest'
import {
  duplicateUids,
  refreshedPendingParams,
  resolveWorkflowFile,
  stableJson,
} from '../comfy-sync'

describe('resolveWorkflowFile', () => {
  it('prefers lastPath when it still has the uid', () => {
    const entries = [
      { path: 'a.json', mtimeMs: 1, uid: 'u1' },
      { path: 'copy.json', mtimeMs: 9, uid: 'u1' },
    ]
    expect(resolveWorkflowFile(entries, 'u1', 'a.json')).toEqual({
      path: 'a.json',
    })
  })
  it('follows a rename/move (uid only at another path)', () => {
    const entries = [
      { path: 'a.json', mtimeMs: 1, uid: 'other' },
      { path: 'sub/b.json', mtimeMs: 2, uid: 'u1' },
    ]
    expect(resolveWorkflowFile(entries, 'u1', 'a.json')).toEqual({
      path: 'sub/b.json',
    })
  })
  it('picks the newest file when the uid is in two files and lastPath is gone', () => {
    const entries = [
      { path: 'x.json', mtimeMs: 5, uid: 'u1' },
      { path: 'y.json', mtimeMs: 7, uid: 'u1' },
      { path: 'z.json', mtimeMs: 9, uid: null },
    ]
    expect(resolveWorkflowFile(entries, 'u1', 'gone.json')).toEqual({
      path: 'y.json',
    })
  })
  it('returns null when no file has the uid', () => {
    expect(
      resolveWorkflowFile(
        [{ path: 'a.json', mtimeMs: 1, uid: null }],
        'u1',
        'a.json',
      ),
    ).toBeNull()
    expect(resolveWorkflowFile([], 'u1', 'a.json')).toBeNull()
  })
})

describe('duplicateUids', () => {
  it('returns uids found in 2+ files', () => {
    const d = duplicateUids([
      { path: 'a.json', mtimeMs: 1, uid: 'u1' },
      { path: 'b.json', mtimeMs: 1, uid: 'u1' },
      { path: 'c.json', mtimeMs: 1, uid: 'u2' },
      { path: 'd.json', mtimeMs: 1, uid: null },
      { path: 'e.json', mtimeMs: 1, uid: null },
    ])
    expect([...d]).toEqual(['u1'])
  })
})

describe('stableJson', () => {
  it('ignores key order (nested), keeps array order', () => {
    expect(stableJson({ b: 1, a: { d: [2, 1], c: 0 } })).toBe(
      stableJson({ a: { c: 0, d: [2, 1] }, b: 1 }),
    )
    expect(stableJson([1, 2])).not.toBe(stableJson([2, 1]))
  })
})

describe('refreshedPendingParams', () => {
  const oldApi = {
    '8': { class_type: 'KSampler', inputs: { steps: 20, cfg: 8 } },
  }
  const newApi = {
    '8': { class_type: 'KSampler', inputs: { steps: 21, cfg: 8 } },
  }
  const old = { uid: 'u1', api: oldApi }
  const next = { uid: 'u1', api: newApi, name: 'Moss' }
  const job = (comfy: unknown, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ engine: 'comfyui', steps: 28, comfy, ...extra })

  it('same uid + same old api (any key order) → comfy replaced, rest kept', () => {
    const reordered = {
      '8': { inputs: { cfg: 8, steps: 20 }, class_type: 'KSampler' },
    }
    const out = refreshedPendingParams(
      job({ uid: 'u1', api: reordered }),
      old,
      next,
    )
    expect(out && JSON.parse(out)).toEqual({
      engine: 'comfyui',
      steps: 28,
      comfy: next,
    })
  })
  it('other uid → untouched', () => {
    expect(
      refreshedPendingParams(job({ uid: 'u2', api: oldApi }), old, next),
    ).toBeNull()
  })
  it('same uid but a different (other save) api → untouched', () => {
    expect(
      refreshedPendingParams(job({ uid: 'u1', api: newApi }), old, next),
    ).toBeNull()
  })
  it('NAI params, no snapshot or broken JSON → untouched', () => {
    expect(
      refreshedPendingParams(JSON.stringify({ model: 'x' }), old, next),
    ).toBeNull()
    expect(
      refreshedPendingParams(JSON.stringify({ engine: 'comfyui' }), old, next),
    ).toBeNull()
    expect(refreshedPendingParams('{oops', old, next)).toBeNull()
  })
})
