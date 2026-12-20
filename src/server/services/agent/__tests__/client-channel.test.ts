import { afterEach, describe, expect, it } from 'vitest'
import {
  __resetClientChannelForTests,
  __setClientTimeoutForTests,
  broadcastChanged,
  completeClientAction,
  connectTab,
  noteTabActive,
  requestClientAction,
  targetTabId,
} from '../client-channel'
import { ToolError } from '../tools/types'
import type { ClientEvent } from '../client-channel'

afterEach(() => __resetClientChannelForTests())

const action = { type: 'quick.read', fields: { generalPrompt: true } } as const

describe('client channel', () => {
  it('no connected tab → ToolError no-tab', async () => {
    await expect(requestClientAction(action)).rejects.toMatchObject({
      code: 'no-tab',
    })
  })

  it('sends to the latest reporting tab and resolves with its reply', async () => {
    const a: Array<ClientEvent> = []
    const b: Array<ClientEvent> = []
    connectTab('tab-aaaaaaaa', (e) => a.push(e))
    connectTab('tab-bbbbbbbb', (e) => b.push(e))
    noteTabActive('tab-aaaaaaaa')
    expect(targetTabId()).toBe('tab-aaaaaaaa')
    const p = requestClientAction(action)
    expect(b).toHaveLength(0)
    const evt = a[0]
    expect(evt.type).toBe('action')
    if (evt.type !== 'action') return
    expect(
      completeClientAction({
        actionId: evt.actionId,
        ok: true,
        before: { generalPrompt: 'x' },
        after: { generalPrompt: 'x' },
      }),
    ).toBe(true)
    await expect(p).resolves.toEqual({
      before: { generalPrompt: 'x' },
      after: { generalPrompt: 'x' },
    })
    // answered twice → unknown
    expect(completeClientAction({ actionId: evt.actionId, ok: true })).toBe(
      false,
    )
  })

  it('falls back to a connected tab when the latest reporter left', () => {
    const off = connectTab('tab-aaaaaaaa', () => {})
    connectTab('tab-bbbbbbbb', () => {})
    noteTabActive('tab-aaaaaaaa')
    off()
    expect(targetTabId()).toBe('tab-bbbbbbbb')
  })

  it('rejected reply and timeout', async () => {
    const got: Array<ClientEvent> = []
    connectTab('tab-aaaaaaaa', (e) => got.push(e))
    const p = requestClientAction(action)
    const evt = got[0] as Extract<ClientEvent, { type: 'action' }>
    completeClientAction({ actionId: evt.actionId, ok: false, error: 'bad' })
    await expect(p).rejects.toMatchObject({ code: 'rejected', message: 'bad' })

    __setClientTimeoutForTests(10)
    const err = await requestClientAction(action).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ToolError)
    expect((err as ToolError).code).toBe('timeout')
  })

  it('broadcasts changed targets to every tab', () => {
    const a: Array<ClientEvent> = []
    const b: Array<ClientEvent> = []
    connectTab('tab-aaaaaaaa', (e) => a.push(e))
    connectTab('tab-bbbbbbbb', (e) => b.push(e))
    broadcastChanged([{ type: 'project', id: '3', projectId: 3 }])
    expect(a).toEqual([
      {
        type: 'changed',
        targets: [{ type: 'project', id: '3', projectId: 3 }],
      },
    ])
    expect(b).toHaveLength(1)
  })
})
