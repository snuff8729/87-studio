import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useAgent } from './agent-provider'
import {
  archiveAgentSession,
  deleteAgentSession,
  markAgentSessionSeen,
  renameAgentSession,
} from '@/server/functions/agent'
import { useTranslation } from '@/lib/i18n'

/** Session list actions shared by the side list, the dropdown and slash commands. */
export function useSessionActions() {
  const qc = useQueryClient()
  const { t } = useTranslation()
  const { activeSessionId, setActiveSessionId, resetDraft } = useAgent()

  const refresh = useCallback(
    () => qc.invalidateQueries({ queryKey: ['agent-sessions'] }),
    [qc],
  )

  const fail = useCallback(() => toast.error(t('agent.actionFailed')), [t])

  const select = useCallback(
    (id: number) => {
      if (id !== activeSessionId) resetDraft()
      setActiveSessionId(id)
      markAgentSessionSeen({ data: { id } })
        .then(refresh)
        .catch(() => {})
    },
    [activeSessionId, setActiveSessionId, resetDraft, refresh],
  )

  /** Fresh conversation; the session row is created by the first message. */
  const startNew = useCallback(() => {
    resetDraft()
    setActiveSessionId(null)
  }, [resetDraft, setActiveSessionId])

  const rename = useCallback(
    async (id: number, title: string) => {
      try {
        await renameAgentSession({ data: { id, title } })
        await refresh()
      } catch {
        fail()
      }
    },
    [refresh, fail],
  )

  const archive = useCallback(
    async (id: number, archived: boolean) => {
      try {
        await archiveAgentSession({ data: { id, archived } })
        if (archived && id === activeSessionId) startNew()
        await refresh()
      } catch {
        fail()
      }
    },
    [activeSessionId, startNew, refresh, fail],
  )

  const remove = useCallback(
    async (id: number) => {
      try {
        await deleteAgentSession({ data: { id } })
        if (id === activeSessionId) startNew()
        await refresh()
      } catch {
        fail()
      }
    },
    [activeSessionId, startNew, refresh, fail],
  )

  return { select, startNew, rename, archive, remove, refresh }
}
