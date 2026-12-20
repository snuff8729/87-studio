/**
 * Per-tab agent client channel (SSE): `GET /api/agent/client?tab=<tabId>`.
 * `event: action` = `{actionId, action}` for the tab to apply (reply with the
 * `completeClientAction` server fn); `event: changed` = `{targets}` of agent
 * writes (open screens refetch). Heartbeat comment every 15 s.
 */
import { createFileRoute } from '@tanstack/react-router'
import { connectTab } from '@/server/services/agent/client-channel'

const HEARTBEAT_MS = 15_000
const TAB_ID = /^[\w-]{8,80}$/

export const Route = createFileRoute('/api/agent/client')({
  server: {
    handlers: {
      GET: ({ request }) => {
        const url = new URL(request.url)
        const tabId = url.searchParams.get('tab') ?? ''
        if (!TAB_ID.test(tabId)) return new Response('bad tab', { status: 400 })
        const pageRaw = url.searchParams.get('page')
        const pageId = pageRaw && TAB_ID.test(pageRaw) ? pageRaw : null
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
            send(': connected\n\n')
            const disconnect = connectTab(
              tabId,
              (evt) => {
                const { type, ...data } = evt
                send(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`)
              },
              pageId,
            )
            const heartbeat = setInterval(
              () => send(': ping\n\n'),
              HEARTBEAT_MS,
            )
            cleanup = () => {
              if (closed) return
              closed = true
              clearInterval(heartbeat)
              disconnect()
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
