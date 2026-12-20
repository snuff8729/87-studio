/**
 * Test harness for write tools (import AFTER mocking `../../../db` with a
 * migrated in-memory DB): run a tool's preview/apply like the runner does
 * (records changes under a fresh session) and undo them; a fake browser tab
 * that applies Quick / reserve actions with the real pure reducers.
 */
import { recordChanges } from '../changes'
import {
  __resetClientChannelForTests,
  claimClientAction,
  completeClientAction,
  connectTab,
  noteTabActive,
} from '../client-channel'
import { appendItem, createSession } from '../store'
import { findTool } from '../tools/registry'
import { isWriteTool } from '../tools/write-types'
import { undoChange } from '../undo/engine'
import type {
  ClientAction,
  QuickState,
  ReservePrefsValue,
} from '@/lib/agent/client-actions'
import type { ToolCtx } from '../tools/types'
import type { WriteTool } from '../tools/write-types'
import {
  EMPTY_QUICK,
  applyQuickAction,
  applyReserveAction,
  isQuickAction,
} from '@/lib/agent/client-actions'

export function tool(name: string): WriteTool {
  const t = findTool(name)
  if (!t || !isWriteTool(t)) throw new Error(`no write tool ${name}`)
  return t
}

export function ctxFor(): ToolCtx {
  const s = createSession()
  const item = appendItem(s.id, 'tool', {
    callId: 'c',
    name: 'x',
    args: {},
    argsRaw: '{}',
  })
  return {
    sessionId: s.id,
    screen: null,
    vision: false,
    itemId: item.id,
    locale: 'en',
  }
}

export async function preview(name: string, args: unknown) {
  return tool(name).preview(args, ctxFor())
}

/** Apply like the runner: returns the result and the recorded change rows. */
export async function apply(name: string, args: unknown) {
  const ctx = ctxFor()
  const out = await tool(name).apply(args, ctx)
  const rows = recordChanges(ctx.sessionId, ctx.itemId as number, out.changes)
  return { out, rows, llm: JSON.parse(out.llmText) as Record<string, unknown> }
}

export async function undoAll(rows: Array<{ id: number }>) {
  const outcomes = []
  for (const r of [...rows].reverse()) outcomes.push(await undoChange(r.id))
  return outcomes
}

/** A fake app tab answering client actions with the pure reducers. */
export function fakeTab(init?: Partial<QuickState>) {
  __resetClientChannelForTests()
  const tab = {
    quick: {
      ...EMPTY_QUICK,
      characters: [],
      parameters: {},
      ...init,
    },
    reserve: new Map<number, ReservePrefsValue>(),
    actions: [] as Array<ClientAction>,
    nextId: 1,
  }
  connectTab('tab-test-0001', (evt) => {
    if (evt.type !== 'action') return
    const action = evt.action
    tab.actions.push(action)
    queueMicrotask(() => {
      if (!claimClientAction(evt.actionId, 'tab-test-0001')) return
      try {
        if (isQuickAction(action)) {
          const r = applyQuickAction(
            tab.quick,
            action,
            () => `c${tab.nextId++}`,
          )
          tab.quick = r.state
          completeClientAction({
            actionId: evt.actionId,
            tabId: 'tab-test-0001',
            ok: true,
            before: r.before,
            after: r.after,
          })
        } else {
          const pid = (action as { projectId: number }).projectId
          const cur = tab.reserve.get(pid) ?? { counts: {}, defaultCount: 1 }
          const r = applyReserveAction(cur, action)
          tab.reserve.set(pid, r.value)
          completeClientAction({
            actionId: evt.actionId,
            tabId: 'tab-test-0001',
            ok: true,
            before: r.before,
            after: r.after,
          })
        }
      } catch (e) {
        completeClientAction({
          actionId: evt.actionId,
          tabId: 'tab-test-0001',
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        })
      }
    })
  })
  noteTabActive('tab-test-0001')
  return tab
}
