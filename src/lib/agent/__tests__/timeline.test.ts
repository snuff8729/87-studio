import { describe, expect, it } from 'vitest'
import { groupCounts, groupTimeline, mergeItems } from '../timeline'
import type { AgentItem } from '../types'

let nextId = 1
function item(
  kind: AgentItem['kind'],
  payload: Record<string, unknown> = {},
  seq?: number,
): AgentItem {
  const id = nextId++
  return {
    id,
    sessionId: 1,
    seq: seq ?? id,
    kind,
    payload,
    status: 'done',
    createdAt: null,
  } as unknown as AgentItem
}

const tool = (name: string, args: Record<string, unknown> = {}) =>
  item('tool', { callId: 'c', name, args, argsRaw: '{}' })

describe('mergeItems', () => {
  it('upserts by id and sorts by seq', () => {
    const a = item('user', { text: 'a', attachments: [] }, 1)
    const b = item('assistant', { text: 'x' }, 2)
    const merged = mergeItems([b], [a])
    expect(merged.map((i) => i.seq)).toEqual([1, 2])
    const b2 = { ...b, payload: { text: 'xyz' } } as unknown as AgentItem
    const again = mergeItems(merged, [b2, b2])
    expect(again).toHaveLength(2)
    expect((again[1].payload as { text: string }).text).toBe('xyz')
  })

  it('returns the same items when nothing new arrives', () => {
    const a = item('user', { text: 'a', attachments: [] })
    expect(mergeItems([a], [])).toEqual([a])
  })
})

describe('groupTimeline', () => {
  it('full mode keeps every item', () => {
    const items = [item('user'), tool('a'), tool('b'), item('assistant')]
    expect(groupTimeline(items, 'full').every((n) => n.type === 'item')).toBe(
      true,
    )
  })

  it('tools mode groups consecutive tool/reasoning runs of 2+', () => {
    const u = item('user')
    const t1 = tool('get_project')
    const r = item('reasoning', { text: 'hmm' })
    const t2 = tool('query')
    const a = item('assistant', { text: 'done' })
    const nodes = groupTimeline([u, t1, r, t2, a], 'tools')
    expect(nodes).toEqual([
      { type: 'item', item: u },
      { type: 'group', items: [t1, r, t2] },
      { type: 'item', item: a },
    ])
  })

  it('tools mode leaves a single tool as an item', () => {
    const u = item('user')
    const t1 = tool('get_project')
    const a = item('assistant', { text: 'done' })
    expect(groupTimeline([u, t1, a], 'tools')).toEqual([
      { type: 'item', item: u },
      { type: 'item', item: t1 },
      { type: 'item', item: a },
    ])
  })

  it('turns mode folds work but keeps the final assistant text visible', () => {
    const u = item('user')
    const a1 = item('assistant', { text: 'let me look' })
    const t1 = tool('get_project')
    const a2 = item('assistant', { text: 'here it is' })
    const u2 = item('user')
    const a3 = item('assistant', { text: 'ok' })
    const nodes = groupTimeline([u, a1, t1, a2, u2, a3], 'turns')
    expect(nodes).toEqual([
      { type: 'turn', user: u, items: [a1, t1] },
      { type: 'item', item: a2 },
      { type: 'turn', user: u2, items: [] },
      { type: 'item', item: a3 },
    ])
  })
})

describe('groupCounts', () => {
  it('counts unique targets per verb in first-appearance order', () => {
    const items = [
      tool('get_project', { projectId: 1 }),
      item('reasoning', { text: 'x' }),
      tool('get_project', { projectId: 1 }),
      tool('query', { sql: 'select 1' }),
    ]
    const counts = groupCounts(items, (i) => {
      if (i.kind !== 'tool') return null
      const p = i.payload
      return p.name === 'query'
        ? { verb: 'query', target: JSON.stringify(p.args) }
        : { verb: 'read', target: JSON.stringify(p.args) }
    })
    expect(counts).toEqual([
      { verb: 'read', count: 1 },
      { verb: 'query', count: 1 },
    ])
  })
})
