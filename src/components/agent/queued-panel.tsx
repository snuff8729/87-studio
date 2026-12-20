/**
 * Messages sent while a turn runs (spec §4.6), above the input: preview ·
 * attachment count · Edit (inline) / Send now / Cancel. Auto-sent in order
 * after the turn ends.
 */
import { useState } from 'react'
import type { QueuedMessage } from '@/lib/agent/types'
import {
  cancelAgentQueued,
  editAgentQueued,
  sendAgentQueuedNow,
} from '@/server/functions/agent'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslation } from '@/lib/i18n'

function QueuedRow({ sessionId, q }: { sessionId: number; q: QueuedMessage }) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(q.text)
  const [busy, setBusy] = useState(false)

  async function run(fn: () => Promise<unknown>) {
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-agent-queued={q.id} className="px-2.5 py-1.5">
      {editing ? (
        <div className="space-y-1.5">
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="min-h-14 text-sm"
            autoFocus
            data-agent-queued-input
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                setEditing(false)
                setText(q.text)
              }
            }}
          />
          <div className="flex justify-end gap-1.5">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setEditing(false)
                setText(q.text)
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button
              size="xs"
              disabled={busy || !text.trim()}
              data-agent-queued-save
              onClick={() =>
                void run(async () => {
                  await editAgentQueued({
                    data: { sessionId, id: q.id, text: text.trim() },
                  })
                  setEditing(false)
                })
              }
            >
              {t('agent.queue.save')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-sm">
          <span className="min-w-0 flex-1 truncate" title={q.text}>
            {q.text}
          </span>
          {q.attachments.length > 0 && (
            <span className="shrink-0 text-xs text-muted-foreground">
              {t('agent.queue.attachments', { n: q.attachments.length })}
            </span>
          )}
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => setEditing(true)}
            data-agent-queued-edit
          >
            {t('agent.queue.edit')}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            data-agent-queued-send
            onClick={() =>
              void run(() =>
                sendAgentQueuedNow({ data: { sessionId, id: q.id } }),
              )
            }
          >
            {t('agent.queue.sendNow')}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            data-agent-queued-cancel
            onClick={() =>
              void run(() =>
                cancelAgentQueued({ data: { sessionId, id: q.id } }),
              )
            }
          >
            {t('agent.queue.cancel')}
          </Button>
        </div>
      )}
    </div>
  )
}

export function QueuedPanel({
  sessionId,
  queued,
}: {
  sessionId: number
  queued: Array<QueuedMessage>
}) {
  const { t } = useTranslation()
  if (queued.length === 0) return null
  return (
    <div
      data-agent-queue-panel
      className="mb-2 overflow-hidden rounded-lg border bg-muted/20"
    >
      <div className="border-b px-2.5 py-1 text-xs text-muted-foreground">
        {t('agent.queue.title', { count: queued.length })}
      </div>
      <div className="max-h-40 divide-y overflow-y-auto">
        {queued.map((q) => (
          <QueuedRow key={q.id} sessionId={sessionId} q={q} />
        ))}
      </div>
    </div>
  )
}
