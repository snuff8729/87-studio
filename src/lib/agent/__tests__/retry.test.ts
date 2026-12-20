import { describe, expect, it } from 'vitest'
import { hasLaterUser, retryableNoticeId } from '../retry'
import type { AgentItem } from '../types'

let seq = 0
const mk = (kind: AgentItem['kind'], payload: Record<string, unknown>) => {
  seq++
  return {
    id: seq * 10,
    sessionId: 1,
    seq,
    kind,
    payload,
    status: 'done',
    createdAt: null,
  } as unknown as AgentItem
}
const user = (t: string) => mk('user', { text: t, attachments: [] })
const errNotice = (userSeq: number) =>
  mk('notice', {
    level: 'error',
    code: 'auth',
    text: '',
    retryUserSeq: userSeq,
  })

describe('retry eligibility', () => {
  it('only the latest error notice is retryable', () => {
    seq = 0
    const items = [user('a'), errNotice(1), user('b'), errNotice(3)]
    expect(retryableNoticeId(items, 'error')).toBe(items[3].id)
    expect(hasLaterUser(items, 1)).toBe(true)
    expect(hasLaterUser(items, 3)).toBe(false)
  })

  it('nothing is retryable unless the session ended in error / interrupted', () => {
    seq = 0
    const items = [user('a'), errNotice(1)]
    expect(retryableNoticeId(items, 'idle')).toBeNull()
    expect(retryableNoticeId(items, 'running')).toBeNull()
    expect(retryableNoticeId(items, 'interrupted')).toBe(items[1].id)
  })

  it('a reply after the notice (successful retry) ends it', () => {
    seq = 0
    const items = [user('a'), errNotice(1), mk('assistant', { text: 'ok' })]
    expect(retryableNoticeId(items, 'error')).toBeNull()
  })

  it('later notices without Retry (compaction failed) do not hide it', () => {
    seq = 0
    const items = [
      user('a'),
      errNotice(1),
      mk('divider', { kind: 'compacting' }),
      mk('notice', { level: 'warning', code: 'compact-failed', text: '' }),
    ]
    expect(retryableNoticeId(items, 'error')).toBe(items[1].id)
  })

  it('an old notice is stale once a newer user message exists', () => {
    seq = 0
    const items = [user('a'), errNotice(1), user('b')]
    expect(retryableNoticeId(items, 'error')).toBeNull()
  })
})
