/**
 * This tab's end of the agent client channel (spec §6.5, §6.6), mounted once
 * in the agent provider. Opens `/api/agent/client?tab=<id>` (reconnects with
 * backoff) and:
 * - `action`: claims it (`claimClientAction` — refused when the request
 *   already timed out or was not for this tab), applies the Quick Generate /
 *   reserve change to localStorage with the pure reducers, notifies this tab
 *   (`87studio:local-state`; other tabs get `storage`) and replies via
 *   `completeClientAction`.
 * - `duplicate`: another page uses this tab id (duplicated browser tab) →
 *   take a new id and reconnect.
 * - `changed`: records what the agent changed (`agent-change-log.ts`, so
 *   open editors can tell it from their own saves) and refetches it (router +
 *   query keys).
 */
import { useEffect } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import {
  getPageId,
  getTabId,
  renewTabId,
  reportScreenNow,
} from './screen-reporter'
import type { ClientAction } from '@/lib/agent/client-actions'
import type { ChangedTarget, JsonValue } from '@/lib/agent/types'
import {
  AGENT_CHANGED_EVENT,
  recordAgentChange,
} from '@/lib/agent/agent-change-log'
import {
  LOCAL_STATE_EVENT,
  actionStorageKey,
  applyQuickAction,
  applyReserveAction,
  invalidationFor,
  isQuickAction,
  parseQuickState,
} from '@/lib/agent/client-actions'
import {
  parseReservePrefs,
  serializeReservePrefs,
} from '@/components/workspace/reserve-prefs'
import {
  claimClientAction,
  completeClientAction,
} from '@/server/functions/agent'

const MAX_BACKOFF_MS = 30_000

/** Apply one action to localStorage; returns the touched-field snapshots. */
export function runClientAction(action: ClientAction): {
  before: JsonValue
  after: JsonValue
} {
  const key = actionStorageKey(action)
  const raw = localStorage.getItem(key)
  let before: JsonValue
  let after: JsonValue
  let next: string | null = null
  if (isQuickAction(action)) {
    const r = applyQuickAction(parseQuickState(raw), action)
    before = r.before
    after = r.after
    if (action.type !== 'quick.read') next = JSON.stringify(r.state)
  } else {
    const r = applyReserveAction(parseReservePrefs(raw), action)
    before = r.before
    after = r.after
    if (action.type !== 'reserve.read') next = serializeReservePrefs(r.value)
  }
  if (next !== null && next !== raw) {
    localStorage.setItem(key, next)
    window.dispatchEvent(
      new CustomEvent(LOCAL_STATE_EVENT, { detail: { key } }),
    )
  }
  return { before, after }
}

export function ClientChannel() {
  const router = useRouter()
  const qc = useQueryClient()

  useEffect(() => {
    let disposed = false
    let es: EventSource | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let backoff = 1000

    const onAction = async (e: MessageEvent<string>) => {
      const { actionId, action } = JSON.parse(e.data) as {
        actionId: string
        action: ClientAction
      }
      const tabId = getTabId()
      // Never apply what the server no longer waits for (timed out) or
      // what is not this tab's
      const claim = await claimClientAction({
        data: { actionId, tabId },
      }).catch(() => ({ ok: false }))
      if (!claim.ok) return
      let reply: Parameters<typeof completeClientAction>[0]['data']
      try {
        const r = runClientAction(action)
        reply = { actionId, tabId, ok: true, before: r.before, after: r.after }
      } catch (err) {
        reply = {
          actionId,
          tabId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }
      }
      void completeClientAction({ data: reply }).catch(() => {})
    }

    const onChanged = (e: MessageEvent<string>) => {
      const { targets } = JSON.parse(e.data) as {
        targets: Array<ChangedTarget>
      }
      // before the refetch: its new values must find the change recorded
      recordAgentChange(targets)
      window.dispatchEvent(
        new CustomEvent(AGENT_CHANGED_EVENT, { detail: { targets } }),
      )
      const inv = invalidationFor(targets)
      if (inv.router) void router.invalidate()
      for (const k of inv.queryKeys) void qc.invalidateQueries({ queryKey: k })
    }

    const connect = () => {
      timer = null
      if (disposed) return
      const source = new EventSource(
        `/api/agent/client?tab=${encodeURIComponent(getTabId())}&page=${encodeURIComponent(getPageId())}`,
      )
      es = source
      source.onopen = () => {
        backoff = 1000
      }
      source.addEventListener('action', (e) => void onAction(e))
      source.addEventListener('duplicate', () => {
        source.close()
        if (es === source) es = null
        if (disposed) return
        renewTabId()
        connect()
        void reportScreenNow()
      })
      source.addEventListener('changed', onChanged)
      source.onerror = () => {
        source.close()
        if (es === source) es = null
        if (disposed) return
        timer = setTimeout(connect, backoff)
        backoff = Math.min(backoff * 2, MAX_BACKOFF_MS)
      }
    }

    connect()
    return () => {
      disposed = true
      es?.close()
      if (timer) clearTimeout(timer)
    }
  }, [router, qc])

  return null
}
