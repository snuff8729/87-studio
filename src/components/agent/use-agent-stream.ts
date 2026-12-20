/**
 * Live agent timeline for one session: SSE (`/api/agent/stream`) with a DB
 * backfill, merged by item id. Reconnects from the earliest still-running
 * item so finished updates are never missed; after 2 consecutive errors it
 * falls back to 400 ms polling of `listAgentItems`.
 */
import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AgentItem, AgentSessionRow } from '@/lib/agent/types'
import { mergeItems } from '@/lib/agent/timeline'
import { listAgentItems, listAgentSessions } from '@/server/functions/agent'

const POLL_MS = 400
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
    let timer: ReturnType<typeof setTimeout> | null = null

    const apply = (incoming: Array<AgentItem>) => {
      if (disposed || incoming.length === 0) return
      itemsRef.current = mergeItems(itemsRef.current, incoming)
      setItems(itemsRef.current)
    }

    const poll = async () => {
      if (disposed) return
      try {
        const r = await listAgentItems({
          data: { sessionId, after: resumeAfter(itemsRef.current) },
        })
        if (disposed) return
        apply(r.items)
        setSession(r.session)
        setConnected(true)
      } catch {
        if (!disposed) setConnected(false)
      }
      if (!disposed) timer = setTimeout(poll, POLL_MS)
    }

    const connect = () => {
      if (disposed) return
      const after = resumeAfter(itemsRef.current)
      es = new EventSource(
        `/api/agent/stream?session=${sessionId}&after=${after}`,
      )
      es.onopen = () => {
        errors = 0
        setConnected(true)
      }
      es.addEventListener('item', (e) => {
        errors = 0
        apply([JSON.parse((e as MessageEvent<string>).data) as AgentItem])
      })
      es.addEventListener('session', (e) => {
        errors = 0
        if (!disposed) {
          setSession(
            JSON.parse((e as MessageEvent<string>).data) as AgentSessionRow,
          )
        }
      })
      es.addEventListener('gone', () => {
        if (!disposed) setSession(null)
      })
      es.onerror = () => {
        es?.close()
        es = null
        if (disposed) return
        setConnected(false)
        errors++
        if (errors >= 2) {
          void poll()
        } else {
          timer = setTimeout(connect, RECONNECT_MS)
        }
      }
    }

    connect()
    return () => {
      disposed = true
      es?.close()
      if (timer) clearTimeout(timer)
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
