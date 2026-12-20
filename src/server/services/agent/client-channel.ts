/**
 * Server side of the per-tab client channel (spec §6.5, §6.6).
 *
 * Every open app tab keeps an SSE connection (`/api/agent/client?tab=<id>&page=<id>`).
 * - `requestClientAction` sends an action (Quick Generate / reserve values,
 *   which live in the tab's localStorage) to the NEWEST connection of the tab
 *   that most recently reported its screen, and waits ≤ 10 s. The tab first
 *   claims it (`claimClientAction` — refused once the request timed out, so
 *   a late tab never applies it), then applies and answers
 *   (`completeClientAction`, only from that tab).
 * - A duplicated browser tab copies the sessionStorage tab id: a second page
 *   connecting with a live id is told `duplicate` and picks a new id.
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
  /** Another page already uses this tab id (duplicated tab): pick a new one */
  | { type: 'duplicate' }

type Send = (evt: ClientEvent) => void

interface Conn {
  send: Send
  pageId: string | null
}

interface Tab {
  id: string
  /** Connections of the tab id, oldest first (reconnect overlap of one page) */
  conns: Array<Conn>
  connectedAt: number
}

interface Pending {
  resolve: (v: { before: JsonValue; after: JsonValue }) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
  tabId: string
  /** The tab took it (applies now); a timeout can no longer drop it silently */
  claimed: boolean
}

/** After a claim: how long the tab has to answer (it applies synchronously). */
const CLAIMED_TIMEOUT_MS = 30_000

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

/**
 * Register a tab connection; returns the unregister function. `pageId` =
 * this page load: a live connection of the same tab id from ANOTHER page is
 * a duplicated tab — the newcomer gets `duplicate` and is not registered.
 */
export function connectTab(
  tabId: string,
  send: Send,
  pageId: string | null = null,
): () => void {
  const s = state()
  let tab = s.tabs.get(tabId)
  if (
    tab &&
    pageId &&
    tab.conns.some((c) => c.pageId !== null && c.pageId !== pageId)
  ) {
    try {
      send({ type: 'duplicate' })
    } catch {
      /* gone already */
    }
    return () => {}
  }
  if (!tab) {
    tab = { id: tabId, conns: [], connectedAt: Date.now() }
    s.tabs.set(tabId, tab)
  }
  const conn: Conn = { send, pageId }
  tab.conns.push(conn)
  tab.connectedAt = Date.now()
  return () => {
    const t = s.tabs.get(tabId)
    if (!t) return
    t.conns = t.conns.filter((c) => c !== conn)
    if (t.conns.length === 0) s.tabs.delete(tabId)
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
    if (t && t.conns.length > 0) return t.id
  }
  let best: Tab | null = null
  for (const t of s.tabs.values()) {
    if (t.conns.length === 0) continue
    if (!best || t.connectedAt > best.connectedAt) best = t
  }
  return best?.id ?? null
}

function sendTo(tab: Tab, evt: ClientEvent) {
  for (const c of tab.conns) {
    try {
      c.send(evt)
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
  // Only the newest connection: an overlapping older one must not apply it too
  const conn = tab.conns[tab.conns.length - 1]
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => timeout(actionId), s.timeoutMs)
    s.pending.set(actionId, {
      resolve,
      reject,
      timer,
      tabId: tab.id,
      claimed: false,
    })
    try {
      conn.send({ type: 'action', actionId, action })
    } catch {
      // a dead connection: the timeout answers
    }
  })
}

function timeout(actionId: string) {
  const s = state()
  const p = s.pending.get(actionId)
  if (!p) return
  s.pending.delete(actionId)
  p.reject(
    new ToolError(
      'The app tab did not answer in time — try again with the app open',
      'timeout',
    ),
  )
}

/**
 * The tab is about to apply an action: true only for the tab it was sent to,
 * once, and while the request is still waiting (not timed out).
 */
export function claimClientAction(actionId: string, tabId: string): boolean {
  const s = state()
  const p = s.pending.get(actionId)
  if (!p || p.tabId !== tabId || p.claimed) return false
  p.claimed = true
  clearTimeout(p.timer)
  p.timer = setTimeout(() => timeout(actionId), CLAIMED_TIMEOUT_MS)
  return true
}

/** The tab's answer (server fn `completeClientAction`). False = unknown id. */
export function completeClientAction(reply: {
  actionId: string
  tabId: string
  ok: boolean
  before?: JsonValue
  after?: JsonValue
  error?: string
}): boolean {
  const s = state()
  const p = s.pending.get(reply.actionId)
  // only the tab it was sent to; a success only after its claim
  if (!p || p.tabId !== reply.tabId || (reply.ok && !p.claimed)) return false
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
