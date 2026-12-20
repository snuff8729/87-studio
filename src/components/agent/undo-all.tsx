/**
 * "Undo all changes…" of a session (session ⋯ menus and `/undo`): counts the
 * session's change records that can still be undone, confirms, then undoes
 * them newest first. The result shows as a toast plus the notice row the
 * server appends.
 */
import { useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { summarizeOutcomes } from '@/lib/agent/undo'
import { listAgentChanges, undoAgentSession } from '@/server/functions/agent'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { useTranslation } from '@/lib/i18n'

type Pending = { sessionId: number; count: number } | null

let pending: Pending = null
const listeners = new Set<() => void>()

function set(next: Pending) {
  pending = next
  for (const l of listeners) l()
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/**
 * Open the confirm dialog for a session. Returns false when there is nothing
 * to undo (the caller shows the "nothing" toast).
 */
export async function requestUndoAll(sessionId: number): Promise<boolean> {
  const changes = await listAgentChanges({ data: { sessionId } })
  const count = changes.filter((c) => c.undoneAt === null && c.undoable).length
  if (count === 0) return false
  set({ sessionId, count })
  return true
}

/** Hook form with the "nothing to undo" toast built in. */
export function useRequestUndoAll() {
  const { t } = useTranslation()
  return (sessionId: number | null) => {
    if (sessionId == null) {
      toast.info(t('agent.undo.nothing'))
      return
    }
    requestUndoAll(sessionId)
      .then((opened) => {
        if (!opened) toast.info(t('agent.undo.nothing'))
      })
      .catch(() => toast.error(t('agent.actionFailed')))
  }
}

/** Mounted once (agent provider). */
export function UndoAllDialog() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const p = useSyncExternalStore(
    subscribe,
    () => pending,
    () => null,
  )
  return (
    <ConfirmDialog
      open={p !== null}
      onOpenChange={(o) => {
        if (!o) set(null)
      }}
      title={t('agent.undo.confirmTitle', { count: p?.count ?? 0 })}
      description={t('agent.undo.confirmDesc')}
      actionLabel={t('agent.undo.confirm')}
      contentAttrs={{ 'data-agent-dialog': '', 'data-agent-undo-all': '' }}
      onConfirm={async () => {
        if (!p) return
        try {
          const outcomes = await undoAgentSession({
            data: { sessionId: p.sessionId },
          })
          const s = summarizeOutcomes(outcomes)
          if (s.skipped === 0)
            toast.success(t('agent.undo.done', { n: s.done }))
          else
            toast.info(
              t('agent.undo.summary', {
                done: String(s.done),
                skipped: String(s.skipped),
              }),
            )
        } catch {
          toast.error(t('agent.undo.failed'))
        } finally {
          void qc.invalidateQueries({
            queryKey: ['agent-changes', p.sessionId],
          })
        }
      }}
    />
  )
}
