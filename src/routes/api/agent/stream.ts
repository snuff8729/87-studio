/**
 * Agent timeline stream (SSE): `GET /api/agent/stream?session=<id>&after=<seq>`.
 * Sends `event: item` for every stored item with seq > after, then
 * `event: session`, then relays live events. Heartbeat comment every 15 s.
 * Clients reconnect with `after` = (earliest still-running seq − 1) or the
 * last seq, so updates to running items are never missed (dedupe by id).
 */
import { createFileRoute } from '@tanstack/react-router'
import { subscribe } from '@/server/services/agent/events'
import { recoverAgentSessions } from '@/server/services/agent/runner'
import { getSession, listItems } from '@/server/services/agent/store'
import type { AgentStreamEvent } from '@/lib/agent/types'

const HEARTBEAT_MS = 15_000

function frame(evt: AgentStreamEvent): string {
  const data = evt.type === 'item' ? evt.item : evt.session
  return `event: ${evt.type}\ndata: ${JSON.stringify(data)}\n\n`
}

export const Route = createFileRoute('/api/agent/stream')({
  server: {
    handlers: {
      GET: ({ request }) => {
        const url = new URL(request.url)
        const sessionId = Number(url.searchParams.get('session'))
        const after = Math.max(0, Number(url.searchParams.get('after')) || 0)
        if (!Number.isInteger(sessionId) || sessionId <= 0) {
          return new Response('bad session', { status: 400 })
        }
        recoverAgentSessions()
        const encoder = new TextEncoder()
        let cleanup = () => {}
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            let closed = false
            const send = (text: string) => {
              if (closed) return
              try {
                controller.enqueue(encoder.encode(text))
              } catch {
                cleanup()
              }
            }
            // Synchronous: no event can slip between the backfill and subscribe
            for (const item of listItems(sessionId, after)) {
              send(frame({ type: 'item', item }))
            }
            const session = getSession(sessionId)
            if (session) send(frame({ type: 'session', session }))
            else send('event: gone\ndata: {}\n\n')
            const unsubscribe = subscribe(sessionId, (evt) => send(frame(evt)))
            const heartbeat = setInterval(
              () => send(': ping\n\n'),
              HEARTBEAT_MS,
            )
            cleanup = () => {
              if (closed) return
              closed = true
              clearInterval(heartbeat)
              unsubscribe()
              try {
                controller.close()
              } catch {
                // already closed
              }
            }
            request.signal.addEventListener('abort', () => cleanup())
          },
          cancel() {
            cleanup()
          },
        })
        return new Response(stream, {
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          },
        })
      },
    },
  },
})
