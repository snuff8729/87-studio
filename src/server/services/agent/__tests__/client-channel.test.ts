import { afterEach, describe, expect, it } from 'vitest'
import {
  __resetClientChannelForTests,
  __setClientTimeoutForTests,
  broadcastChanged,
  claimClientAction,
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
    expect(claimClientAction(evt.actionId, 'tab-aaaaaaaa')).toBe(true)
    expect(
      completeClientAction({
        actionId: evt.actionId,
        tabId: 'tab-aaaaaaaa',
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
    expect(
      completeClientAction({
        actionId: evt.actionId,
        tabId: 'tab-aaaaaaaa',
        ok: true,
      }),
    ).toBe(false)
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
    completeClientAction({
      actionId: evt.actionId,
      tabId: 'tab-aaaaaaaa',
      ok: false,
      error: 'bad',
    })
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

  it('an action goes to the newest connection of the tab only', () => {
    const old: Array<ClientEvent> = []
    const fresh: Array<ClientEvent> = []
    connectTab('tab-aaaaaaaa', (e) => old.push(e), 'page-11111111')
    connectTab('tab-aaaaaaaa', (e) => fresh.push(e), 'page-11111111')
    void requestClientAction(action).catch(() => {})
    expect(old).toHaveLength(0)
    expect(fresh.map((e) => e.type)).toEqual(['action'])
  })

  it('a duplicated tab (same id, another page) is told to pick a new id', () => {
    const a: Array<ClientEvent> = []
    const dup: Array<ClientEvent> = []
    connectTab('tab-aaaaaaaa', (e) => a.push(e), 'page-11111111')
    connectTab('tab-aaaaaaaa', (e) => dup.push(e), 'page-22222222')
    expect(dup).toEqual([{ type: 'duplicate' }])
    void requestClientAction(action).catch(() => {})
    expect(a.map((e) => e.type)).toEqual(['action'])
    expect(dup).toHaveLength(1)
  })

  it('only the target tab may claim / answer; nothing is claimable after a timeout', async () => {
    const got: Array<ClientEvent> = []
    connectTab('tab-aaaaaaaa', (e) => got.push(e))
    __setClientTimeoutForTests(20)
    const p = requestClientAction(action).catch((e: unknown) => e)
    const evt = got[0] as Extract<ClientEvent, { type: 'action' }>
    expect(claimClientAction(evt.actionId, 'tab-bbbbbbbb')).toBe(false)
    expect(
      completeClientAction({
        actionId: evt.actionId,
        tabId: 'tab-bbbbbbbb',
        ok: false,
      }),
    ).toBe(false)
    // an answer without a claim is not taken
    expect(
      completeClientAction({
        actionId: evt.actionId,
        tabId: 'tab-aaaaaaaa',
        ok: true,
      }),
    ).toBe(false)
    expect(((await p) as ToolError).code).toBe('timeout')
    // the tab woke up late: refused, so it does not apply
    expect(claimClientAction(evt.actionId, 'tab-aaaaaaaa')).toBe(false)
  })

  it('a claimed action is not timed out by the short timer', async () => {
    const got: Array<ClientEvent> = []
    connectTab('tab-aaaaaaaa', (e) => got.push(e))
    __setClientTimeoutForTests(20)
    const p = requestClientAction(action)
    const evt = got[0] as Extract<ClientEvent, { type: 'action' }>
    expect(claimClientAction(evt.actionId, 'tab-aaaaaaaa')).toBe(true)
    await new Promise((r) => setTimeout(r, 40))
    expect(
      completeClientAction({
        actionId: evt.actionId,
        tabId: 'tab-aaaaaaaa',
        ok: true,
      }),
    ).toBe(true)
    await expect(p).resolves.toEqual({ before: null, after: null })
  })
})
