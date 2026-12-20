/**
 * In-memory pub/sub for agent timelines (per session) and the session list.
 * Kept on globalThis so Vite dev re-imports don't drop live subscribers.
 */
import type { AgentStreamEvent } from '@/lib/agent/types'

type Listener = (evt: AgentStreamEvent) => void
type GlobalListener = (evt: { type: 'session'; sessionId: number }) => void

interface Bus {
  bySession: Map<number, Set<Listener>>
  global: Set<GlobalListener>
}

const g = globalThis as { __studioAgentBus?: Bus }
const bus: Bus = (g.__studioAgentBus ??= {
  bySession: new Map(),
  global: new Set(),
})

export function publish(sessionId: number, evt: AgentStreamEvent): void {
  const set = bus.bySession.get(sessionId)
  if (!set) return
  for (const fn of [...set]) {
    try {
      fn(evt)
    } catch {
      // a broken subscriber must not stop the runner
    }
  }
}

export function subscribe(sessionId: number, fn: Listener): () => void {
  let set = bus.bySession.get(sessionId)
  if (!set) {
    set = new Set()
    bus.bySession.set(sessionId, set)
  }
  set.add(fn)
  return () => {
    const s = bus.bySession.get(sessionId)
    if (!s) return
    s.delete(fn)
    if (s.size === 0) bus.bySession.delete(sessionId)
  }
}

/** Session list changed (created, renamed, status, archived, deleted). */
export function publishGlobal(evt: {
  type: 'session'
  sessionId: number
}): void {
  for (const fn of [...bus.global]) {
    try {
      fn(evt)
    } catch {
      // ignore
    }
  }
}

export function subscribeGlobal(fn: GlobalListener): () => void {
  bus.global.add(fn)
  return () => {
    bus.global.delete(fn)
  }
}
