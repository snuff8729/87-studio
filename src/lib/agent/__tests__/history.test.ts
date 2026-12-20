import { describe, expect, it } from 'vitest'
import {
  buildLlmMessages,
  collectImageRefs,
  imageKey,
  imagePlaceholder,
} from '../history'
import type { AgentItem } from '../types'

let seq = 0
function mk(
  kind: AgentItem['kind'],
  payload: Record<string, unknown>,
  status: AgentItem['status'] = 'done',
): AgentItem {
  seq++
  return {
    id: seq,
    sessionId: 1,
    seq,
    kind,
    payload,
    status,
    createdAt: null,
  } as unknown as AgentItem
}

const user = (text: string, attachments: Array<unknown> = []) =>
  mk('user', { text, attachments })
const asst = (text: string) => mk('assistant', { text })
const tool = (
  callId: string,
  name: string,
  result: string,
  step: number,
  images?: Array<number>,
) =>
  mk('tool', {
    callId,
    name,
    args: {},
    argsRaw: '{}',
    result,
    step,
    ...(images && { images }),
  })

const base = { system: 'SYS', summary: null, images: new Map(), vision: true }

describe('buildLlmMessages', () => {
  it('skips compacted items and puts the summary second', () => {
    seq = 0
    const items = [
      user('old'),
      asst('old reply'),
      user('new'),
      asst('new reply'),
    ]
    const msgs = buildLlmMessages({
      ...base,
      summary: 'They talked about X',
      items,
      compactedThroughSeq: 2,
    })
    expect(msgs).toEqual([
      { role: 'system', content: 'SYS' },
      { role: 'user', content: '[Conversation summary]\nThey talked about X' },
      { role: 'user', content: 'new' },
      { role: 'assistant', content: 'new reply' },
    ])
  })

  it('folds a step with two tool calls into one assistant message', () => {
    seq = 0
    const items = [
      user('hi'),
      asst('let me check'),
      tool('a', 'get_project', '{"p":1}', 7),
      mk('reasoning', { text: 'thinking' }),
      tool('b', 'query', '{"rows":[]}', 7),
      asst('done'),
    ]
    const msgs = buildLlmMessages({ ...base, items, compactedThroughSeq: 0 })
    expect(msgs.slice(1)).toEqual([
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        content: 'let me check',
        tool_calls: [
          {
            id: 'a',
            type: 'function',
            function: { name: 'get_project', arguments: '{}' },
          },
          {
            id: 'b',
            type: 'function',
            function: { name: 'query', arguments: '{}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'a', content: '{"p":1}' },
      { role: 'tool', tool_call_id: 'b', content: '{"rows":[]}' },
      { role: 'assistant', content: 'done' },
    ])
  })

  it('appends tool images as a following user message', () => {
    seq = 0
    const items = [user('look'), tool('a', 'view_images', '{}', 2, [5, 6])]
    const images = new Map([
      [imageKey({ imageId: 5 }), 'data:5'],
      [imageKey({ imageId: 6 }), 'data:6'],
    ])
    const msgs = buildLlmMessages({
      ...base,
      images,
      items,
      compactedThroughSeq: 0,
    })
    expect(msgs[msgs.length - 1]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: '[view_images result images]' },
        { type: 'image_url', image_url: { url: 'data:5' } },
        { type: 'image_url', image_url: { url: 'data:6' } },
      ],
    })
  })

  it('sends only the newest 8 images, older ones become placeholders', () => {
    seq = 0
    const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    const items = [user('look'), tool('a', 'view_images', '{}', 2, ids)]
    const refs = collectImageRefs(items, 0)
    expect(refs.map((r) => ('imageId' in r ? r.imageId : 0))).toEqual([
      10, 9, 8, 7, 6, 5, 4, 3, 2, 1,
    ])
    const images = new Map(
      refs.slice(0, 8).map((r) => [imageKey(r), `data:${imageKey(r)}`]),
    )
    const msgs = buildLlmMessages({
      ...base,
      images,
      items,
      compactedThroughSeq: 0,
    })
    const last = msgs[msgs.length - 1]
    const parts = last.content as Array<{ type: string; text?: string }>
    expect(parts[1]).toEqual({
      type: 'text',
      text: imagePlaceholder({ imageId: 1 }),
    })
    expect(parts[2]).toEqual({
      type: 'text',
      text: imagePlaceholder({ imageId: 2 }),
    })
    expect(parts.filter((p) => p.type === 'image_url')).toHaveLength(8)
  })

  it('never sends image_url without vision', () => {
    seq = 0
    const items = [
      user('see', [{ type: 'image', imageId: 3 }]),
      tool('a', 'view_images', '{}', 2, [4]),
    ]
    const images = new Map([
      [imageKey({ imageId: 3 }), 'data:3'],
      [imageKey({ imageId: 4 }), 'data:4'],
    ])
    const msgs = buildLlmMessages({
      ...base,
      vision: false,
      images,
      items,
      compactedThroughSeq: 0,
    })
    expect(JSON.stringify(msgs)).not.toContain('image_url')
  })

  it('excludes reasoning, notices and dividers; keeps screen JSON', () => {
    seq = 0
    const items = [
      user('hi', [
        { type: 'screen', screen: { route: '/gallery', title: 'Gallery' } },
      ]),
      mk('reasoning', { text: 'secret thoughts' }),
      mk('notice', { level: 'error', code: 'auth', text: 'x' }),
      mk('divider', { kind: 'compact-auto' }),
      mk('assistant', { text: 'partial' }, 'canceled'),
    ]
    const msgs = buildLlmMessages({ ...base, items, compactedThroughSeq: 0 })
    const s = JSON.stringify(msgs)
    expect(s).not.toContain('secret thoughts')
    expect(s).toContain('[Current screen]')
    expect(s).toContain('/gallery')
    expect(msgs[msgs.length - 1]).toEqual({
      role: 'assistant',
      content: 'partial',
    })
  })

  it('gives canceled tool calls a result so the pairing stays valid', () => {
    seq = 0
    const items = [
      user('x'),
      mk(
        'tool',
        { callId: 'z', name: 'query', args: {}, argsRaw: '{}', step: 2 },
        'canceled',
      ),
    ]
    const msgs = buildLlmMessages({ ...base, items, compactedThroughSeq: 0 })
    expect(msgs[msgs.length - 1]).toMatchObject({
      role: 'tool',
      tool_call_id: 'z',
    })
  })
})
