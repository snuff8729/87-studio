import { describe, expect, it } from 'vitest'
import { duplicateUids, resolveWorkflowFile } from '../comfy-sync'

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
