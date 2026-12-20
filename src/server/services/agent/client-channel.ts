/**
 * Server side of the per-tab client channel (spec §6.5, §6.6).
 *
 * Every open app tab keeps an SSE connection (`/api/agent/client?tab=<id>`).
 * - `requestClientAction` sends an action (Quick Generate / reserve values,
 *   which live in the tab's localStorage) to the tab that most recently
 *   reported its screen, and waits ≤ 10 s for `completeClientAction`.
 * - `broadcastChanged` tells every tab which data the agent changed so open
 *   screens refetch.
 * State is on globalThis so Vite dev re-imports keep it.
 */
import { createLogger } from '../logger'
import { ToolError } from './tools/types'
import type { ChangedTarget, JsonValue } from '@/lib/agent/types'
import type { ClientAction } from '@/lib/agent/client-actions'

export type { ChangedTarget }

const log = createLogger('agent.client')

export const CLIENT_ACTION_TIMEOUT_MS = 10_000

export const NO_TAB_TEXT =
  "No open app tab — Quick Generate/reserve values can't be changed right now"

export type ClientEvent =
  | { type: 'action'; actionId: string; action: ClientAction }
  | { type: 'changed'; targets: Array<ChangedTarget> }

type Send = (evt: ClientEvent) => void

interface Tab {
  id: string
  /** Several connections of the same tab id (reconnect overlap) */
  sends: Set<Send>
  connectedAt: number
}

interface Pending {
  resolve: (v: { before: JsonValue; after: JsonValue }) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
  tabId: string
}

interface State {
  tabs: Map<string, Tab>
  pending: Map<string, Pending>
  latestTab: string | null
  seq: number
  timeoutMs: number
}

const g = globalThis as { __studioAgentClient?: State }
function state(): State {
  g.__studioAgentClient ??= {
    tabs: new Map(),
    pending: new Map(),
    latestTab: null,
    seq: 0,
    timeoutMs: CLIENT_ACTION_TIMEOUT_MS,
  }
  return g.__studioAgentClient
}

/** Register a tab connection; returns the unregister function. */
export function connectTab(tabId: string, send: Send): () => void {
  const s = state()
  let tab = s.tabs.get(tabId)
  if (!tab) {
    tab = { id: tabId, sends: new Set(), connectedAt: Date.now() }
    s.tabs.set(tabId, tab)
  }
  tab.sends.add(send)
  tab.connectedAt = Date.now()
  return () => {
    const t = s.tabs.get(tabId)
    if (!t) return
    t.sends.delete(send)
    if (t.sends.size === 0) s.tabs.delete(tabId)
  }
}

/** The tab that reported its screen last (called from `reportScreen`). */
export function noteTabActive(tabId: string): void {
  state().latestTab = tabId
}

/** Target tab: the latest reporter if connected, else the newest connection. */
export function targetTabId(): string | null {
  const s = state()
  if (s.latestTab) {
    const t = s.tabs.get(s.latestTab)
    if (t && t.sends.size > 0) return t.id
  }
  let best: Tab | null = null
  for (const t of s.tabs.values()) {
    if (t.sends.size === 0) continue
    if (!best || t.connectedAt > best.connectedAt) best = t
  }
  return best?.id ?? null
}

function sendTo(tab: Tab, evt: ClientEvent) {
  for (const send of tab.sends) {
    try {
      send(evt)
    } catch {
      // a dead connection unregisters itself on abort
    }
  }
}

/**
 * Ask the latest tab to apply an action. Resolves with the touched fields'
 * before/after snapshots; throws ToolError `no-tab` | `timeout` | `rejected`.
 */
export function requestClientAction(
  action: ClientAction,
): Promise<{ before: JsonValue; after: JsonValue }> {
  const s = state()
  const id = targetTabId()
  const tab = id ? s.tabs.get(id) : undefined
  if (!tab) return Promise.reject(new ToolError(NO_TAB_TEXT, 'no-tab'))
  const actionId = `a${Date.now().toString(36)}-${++s.seq}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      s.pending.delete(actionId)
      reject(
        new ToolError(
          'The app tab did not answer in time — try again with the app open',
          'timeout',
        ),
      )
    }, s.timeoutMs)
    s.pending.set(actionId, { resolve, reject, timer, tabId: tab.id })
    sendTo(tab, { type: 'action', actionId, action })
  })
}

/** The tab's answer (server fn `completeClientAction`). False = unknown id. */
export function completeClientAction(reply: {
  actionId: string
  ok: boolean
  before?: JsonValue
  after?: JsonValue
  error?: string
}): boolean {
  const s = state()
  const p = s.pending.get(reply.actionId)
  if (!p) return false
  s.pending.delete(reply.actionId)
  clearTimeout(p.timer)
  if (reply.ok)
    p.resolve({ before: reply.before ?? null, after: reply.after ?? null })
  else
    p.reject(
      new ToolError(
        reply.error || 'The app tab rejected the change',
        'rejected',
      ),
    )
  return true
}

/** Tell every open tab which data changed (open screens refetch). */
export function broadcastChanged(targets: Array<ChangedTarget>): void {
  if (targets.length === 0) return
  const s = state()
  for (const tab of s.tabs.values()) sendTo(tab, { type: 'changed', targets })
  log.debug('broadcast', 'Agent change broadcast', {
    targets: targets.length,
    tabs: s.tabs.size,
  })
}

/** Tests: shorter timeout / clean state. */
export function __setClientTimeoutForTests(ms: number): void {
  state().timeoutMs = ms
}
export function __resetClientChannelForTests(): void {
  const s = state()
  for (const p of s.pending.values()) clearTimeout(p.timer)
  g.__studioAgentClient = undefined
}
