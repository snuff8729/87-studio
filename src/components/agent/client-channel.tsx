/**
 * This tab's end of the agent client channel (spec §6.5, §6.6), mounted once
 * in the agent provider. Opens `/api/agent/client?tab=<id>` (reconnects with
 * backoff) and:
 * - `action`: applies a Quick Generate / reserve change to localStorage with
 *   the pure reducers, notifies this tab (`87studio:local-state`; other tabs
 *   get `storage`) and replies via `completeClientAction`.
 * - `changed`: refetches what the agent changed (router + query keys).
 */
import { useEffect } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { getTabId } from './screen-reporter'
import type { ClientAction } from '@/lib/agent/client-actions'
import type { ChangedTarget, JsonValue } from '@/lib/agent/types'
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
import { completeClientAction } from '@/server/functions/agent'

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

    const onAction = (e: MessageEvent<string>) => {
      const { actionId, action } = JSON.parse(e.data) as {
        actionId: string
        action: ClientAction
      }
      let reply: Parameters<typeof completeClientAction>[0]['data']
      try {
        const r = runClientAction(action)
        reply = { actionId, ok: true, before: r.before, after: r.after }
      } catch (err) {
        reply = {
          actionId,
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
      const inv = invalidationFor(targets)
      if (inv.router) void router.invalidate()
      for (const k of inv.queryKeys) void qc.invalidateQueries({ queryKey: k })
    }

    const connect = () => {
      timer = null
      if (disposed) return
      const source = new EventSource(
        `/api/agent/client?tab=${encodeURIComponent(getTabId())}`,
      )
      es = source
      source.onopen = () => {
        backoff = 1000
      }
      source.addEventListener('action', onAction)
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
