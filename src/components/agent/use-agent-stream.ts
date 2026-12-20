/**
 * Live agent timeline for one session: SSE (`/api/agent/stream`) with a DB
 * backfill, merged by item id. Reconnects from the earliest still-running
 * item so finished updates are never missed; after 2 consecutive errors it
 * polls `listAgentItems` (400 ms while running, 3 s idle) and retries the
 * stream every 10 s, stopping the polling once it reconnects.
 */
import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AgentItem, AgentSessionRow } from '@/lib/agent/types'
import { mergeItems } from '@/lib/agent/timeline'
import { listAgentItems, listAgentSessions } from '@/server/functions/agent'

const POLL_MS = 400
const POLL_IDLE_MS = 3000
/** While polling, try the stream again this often */
const SSE_RETRY_MS = 10_000
const RECONNECT_MS = 1000

/** Resume point: just before the earliest running item, else the last seq. */
export function resumeAfter(items: Array<AgentItem>): number {
  let last = 0
  let firstRunning = Infinity
  for (const i of items) {
    if (i.seq > last) last = i.seq
    if (i.status === 'running' && i.seq < firstRunning) firstRunning = i.seq
  }
  return firstRunning === Infinity ? last : firstRunning - 1
}

export function useAgentStream(sessionId: number | null): {
  items: Array<AgentItem>
  session: AgentSessionRow | null
  connected: boolean
} {
  const [items, setItems] = useState<Array<AgentItem>>([])
  const [session, setSession] = useState<AgentSessionRow | null>(null)
  const [connected, setConnected] = useState(false)
  const itemsRef = useRef<Array<AgentItem>>([])

  useEffect(() => {
    itemsRef.current = []
    setItems([])
    setSession(null)
    setConnected(false)
    if (sessionId == null) return

    let disposed = false
    let es: EventSource | null = null
    let errors = 0
    /** true after SSE failed twice: poll, and probe SSE every SSE_RETRY_MS */
    let polling = false
    let pollTimer: ReturnType<typeof setTimeout> | null = null
    let sseTimer: ReturnType<typeof setTimeout> | null = null
    let running = false

    const apply = (incoming: Array<AgentItem>) => {
      if (disposed || incoming.length === 0) return
      itemsRef.current = mergeItems(itemsRef.current, incoming)
      setItems(itemsRef.current)
    }
    const clear = (t: ReturnType<typeof setTimeout> | null) => {
      if (t) clearTimeout(t)
      return null
    }

    const poll = async () => {
      pollTimer = null
      if (disposed || !polling) return
      try {
        const r = await listAgentItems({
          data: { sessionId, after: resumeAfter(itemsRef.current) },
        })
        if (disposed || !polling) return
        apply(r.items)
        setSession(r.session)
        running = r.session?.status === 'running'
        setConnected(true)
      } catch {
        if (!disposed) setConnected(false)
      }
      if (!disposed && polling) {
        // Fast while a turn runs, slow when idle
        pollTimer = setTimeout(poll, running ? POLL_MS : POLL_IDLE_MS)
      }
    }

    const startPolling = () => {
      if (polling) return
      polling = true
      void poll()
    }
    const stopPolling = () => {
      polling = false
      pollTimer = clear(pollTimer)
    }

    const connect = () => {
      sseTimer = null
      if (disposed) return
      const after = resumeAfter(itemsRef.current)
      const source = new EventSource(
        `/api/agent/stream?session=${sessionId}&after=${after}`,
      )
      es = source
      source.onopen = () => {
        errors = 0
        stopPolling()
        setConnected(true)
      }
      source.addEventListener('item', (e) => {
        errors = 0
        apply([JSON.parse((e as MessageEvent<string>).data) as AgentItem])
      })
      source.addEventListener('session', (e) => {
        errors = 0
        if (!disposed) {
          const next = JSON.parse(
            (e as MessageEvent<string>).data,
          ) as AgentSessionRow
          running = next.status === 'running'
          setSession(next)
        }
      })
      source.addEventListener('gone', () => {
        if (!disposed) setSession(null)
      })
      source.onerror = () => {
        source.close()
        if (es === source) es = null
        if (disposed) return
        errors++
        if (polling || errors >= 2) {
          // Fall back to polling; probe SSE again later
          startPolling()
          sseTimer = setTimeout(connect, SSE_RETRY_MS)
        } else {
          setConnected(false)
          sseTimer = setTimeout(connect, RECONNECT_MS)
        }
      }
    }

    connect()
    return () => {
      disposed = true
      es?.close()
      stopPolling()
      sseTimer = clear(sseTimer)
    }
  }, [sessionId])

  return { items, session, connected }
}

export const agentSessionsKey = (archived: boolean) =>
  ['agent-sessions', archived] as const

/** Session list; polls every 2 s while any session is running, else 10 s. */
export function useAgentSessions(archived = false) {
  return useQuery({
    queryKey: agentSessionsKey(archived),
    queryFn: () => listAgentSessions({ data: { archived } }),
    refetchInterval: (q) =>
      q.state.data?.some((s) => s.status === 'running') ? 2000 : 10000,
  })
}
