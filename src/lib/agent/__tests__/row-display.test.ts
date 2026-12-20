import { describe, expect, it } from 'vitest'
import {
  buildRowDisplay,
  groupSentenceCounts,
  humanizeToolName,
  sqlOneLine,
} from '../row-display'
import { imageSentState, liveImageIds } from '../sent-images'
import type { AgentItem, JsonValue, ToolPayload } from '../types'

const tp = (
  name: string,
  args: JsonValue,
  extra: Partial<ToolPayload> = {},
): ToolPayload => ({
  callId: 'c1',
  name,
  args,
  argsRaw: JSON.stringify(args),
  ...extra,
})

let nextId = 1
function toolItem(p: ToolPayload, seq?: number): AgentItem {
  const id = nextId++
  return {
    id,
    sessionId: 1,
    seq: seq ?? id,
    kind: 'tool',
    payload: p,
    status: 'done',
    createdAt: null,
  }
}

describe('buildRowDisplay', () => {
  it('maps read tools to eye/read with routes', () => {
    const proj = buildRowDisplay(
      tp('get_project', { projectId: 3 }, { result: '{"name":"Rina"}' }),
      'done',
    )
    expect(proj).toMatchObject({
      icon: 'eye',
      verb: 'read',
      labelKey: 'read',
      href: '/workspace/3',
      parts: ['Rina'],
    })

    const scene = buildRowDisplay(
      tp(
        'get_scene',
        { sceneId: 12 },
        { result: '{"name":"Smile","projectId":3}' },
      ),
      'done',
    )
    expect(scene.href).toBe('/workspace/3?scene=12')
    expect(scene.parts).toEqual(['Smile'])

    expect(
      buildRowDisplay(tp('get_library_character', { id: 5 }), 'done').href,
    ).toBe('/characters?tab=characters&id=5')
    expect(buildRowDisplay(tp('get_outfit_item', { id: 7 }), 'done').href).toBe(
      '/characters?tab=outfits&id=7',
    )
    expect(
      buildRowDisplay(tp('get_bundle', { name: 'a b' }), 'done').href,
    ).toBe('/bundles?bundle=a%20b')
    expect(buildRowDisplay(tp('get_style', { id: 4 }), 'done').href).toBe(
      '/styles?style=4',
    )
  })

  it('falls back to translated id parts while the result is missing', () => {
    const d = buildRowDisplay(tp('get_project', { projectId: 9 }), 'running')
    expect(d.parts).toEqual([{ k: 'project', v: 9 }])
  })

  it('maps query to search/query with SQL and row count', () => {
    const d = buildRowDisplay(
      tp(
        'query',
        { sql: 'select  id\nfrom projects' },
        {
          ui: {
            type: 'table',
            columns: ['id'],
            rows: [[1], [2]],
            truncated: true,
          },
        },
      ),
      'done',
    )
    expect(d).toMatchObject({
      icon: 'search',
      verb: 'query',
      labelKey: 'query',
    })
    expect(d.parts).toEqual([
      'select id from projects',
      { k: 'rowsMore', v: 2 },
    ])
  })

  it('maps view_images to image; a single image links to the overlay', () => {
    const d = buildRowDisplay(
      tp(
        'view_images',
        { ids: [88] },
        {
          ui: {
            type: 'images',
            images: [{ id: 88, thumb: '/t', w: 1, h: 1, sentAsImage: true }],
          },
        },
      ),
      'done',
    )
    expect(d).toMatchObject({
      icon: 'image',
      verb: 'image',
      href: '?imageDetail=88',
    })
    expect(d.parts).toEqual([{ k: 'images', v: 1 }])
  })

  it('maps the screen and tag search tools', () => {
    expect(buildRowDisplay(tp('get_current_screen', {}), 'done')).toMatchObject(
      { icon: 'paperclip', verb: 'screen' },
    )
    expect(
      buildRowDisplay(tp('search_tags', { query: 'smile' }), 'done'),
    ).toMatchObject({ icon: 'search', verb: 'search', parts: ['"smile"'] })
  })

  it('maps unknown tools to a wrench with a humanized name', () => {
    const d = buildRowDisplay(tp('do_magic_thing', {}), 'done')
    expect(d.icon).toBe('wrench')
    expect(d.labelKey).toBe('tool')
    expect(d.toolName).toBe('Do magic thing')
    expect(humanizeToolName('x')).toBe('X')
  })

  it('carries the error of failed calls', () => {
    const d = buildRowDisplay(
      tp('query', null, { error: 'forbidden' }),
      'error',
    )
    expect(d.error).toBe('forbidden')
  })

  it('cuts long SQL', () => {
    expect(sqlOneLine('a'.repeat(100), 10)).toHaveLength(10)
  })
})

describe('groupSentenceCounts', () => {
  it('counts unique targets per verb and images by id', () => {
    const items = [
      toolItem(tp('get_project', { projectId: 1 })),
      toolItem(tp('get_project', { projectId: 1 })),
      toolItem(tp('get_scene', { sceneId: 2 })),
      toolItem(tp('query', { sql: 'select 1' })),
      toolItem(
        tp(
          'view_images',
          { latest: 2 },
          {
            ui: {
              type: 'images',
              images: [
                { id: 1, thumb: '', w: 1, h: 1, sentAsImage: true },
                { id: 2, thumb: '', w: 1, h: 1, sentAsImage: true },
              ],
            },
          },
        ),
      ),
    ]
    expect(groupSentenceCounts(items)).toEqual([
      { verb: 'read', count: 2 },
      { verb: 'query', count: 1 },
      { verb: 'image', count: 2 },
    ])
  })
})

describe('liveImageIds', () => {
  it('keeps the newest 8 images after the compaction point', () => {
    const items: Array<AgentItem> = []
    for (let i = 1; i <= 10; i++) {
      items.push(
        toolItem(tp('view_images', { ids: [i] }, { images: [i] }), i + 100),
      )
    }
    const live = liveImageIds(items, 0)
    expect(live.size).toBe(8)
    expect(live.has(1)).toBe(false)
    expect(live.has(2)).toBe(false)
    expect(live.has(10)).toBe(true)
    // compacted past the first 9 → only #10 remains
    expect([...liveImageIds(items, 109).keys()]).toEqual([10])
    const tenItem = items[9].id
    expect(imageSentState(true, 10, live, tenItem)).toBe('sent')
    expect(imageSentState(false, 10, live, tenItem)).toBe('not-sent')
    expect(imageSentState(true, 1, live, items[0].id)).toBe('not-sent')
  })

  it('marks only the most recent occurrence of an image as sent', () => {
    const a = toolItem(tp('view_images', { ids: [5] }, { images: [5] }), 201)
    const b = toolItem(tp('view_images', { ids: [5] }, { images: [5] }), 202)
    const live = liveImageIds([a, b], 0)
    expect(imageSentState(true, 5, live, b.id)).toBe('sent')
    expect(imageSentState(true, 5, live, a.id)).toBe('not-sent')
  })
})

describe('write and plan rows', () => {
  const display = {
    verb: 'update' as const,
    target: 'Scene "Smile"',
    summary: 'expression',
    href: '/workspace/1?scene=2',
  }

  it('uses the write display (done and awaiting)', () => {
    const done = buildRowDisplay(
      tp('update_scene', {}, { display, changes: [1] }),
      'done',
    )
    expect(done).toMatchObject({
      icon: 'pencil',
      verb: 'update',
      labelKey: 'update',
      parts: ['Scene "Smile"', 'expression'],
      href: '/workspace/1?scene=2',
      badge: undefined,
    })
    const waiting = buildRowDisplay(
      tp(
        'delete_scene',
        {},
        {
          approval: {
            preview: {
              display: { verb: 'delete', target: 'Scene "Angry"', summary: '' },
              ui: { type: 'kv', entries: [] },
              irreversible: false,
            },
          },
        },
      ),
      'awaiting',
    )
    expect(waiting).toMatchObject({
      icon: 'trash',
      labelKey: 'delete',
      parts: ['Scene "Angry"'],
      badge: { k: 'status', v: 'awaiting' },
    })
    expect(
      buildRowDisplay(
        tp('update_scene', {}, { display, rejected: { reason: 'no' } }),
        'canceled',
      ).badge,
    ).toEqual({ k: 'status', v: 'rejected' })
  })

  it('plan rows show the summary, step count and plan status', () => {
    const d = buildRowDisplay(
      tp(
        'propose_plan',
        {},
        {
          plan: {
            summary: 'Rename two scenes',
            status: 'executed',
            steps: [
              { kind: 'scene', target: 'A', description: 'rename' },
              { kind: 'scene', target: 'B', description: 'rename' },
            ],
          },
        },
      ),
      'done',
    )
    expect(d).toMatchObject({
      icon: 'list',
      verb: 'plan',
      parts: ['Rename two scenes', { k: 'steps', v: 2 }],
      badge: { k: 'plan', v: 'executed' },
    })
  })

  it('group sentences count write verbs by target', () => {
    const items = [
      toolItem(tp('update_scene', {}, { display })),
      toolItem(tp('update_scene', {}, { display })),
      toolItem(
        tp(
          'add_scene',
          {},
          { display: { ...display, verb: 'create', target: 'X' } },
        ),
      ),
    ]
    expect(groupSentenceCounts(items)).toEqual([
      { verb: 'update', count: 1 },
      { verb: 'create', count: 1 },
    ])
  })
})
