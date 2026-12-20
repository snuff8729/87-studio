/** Right side of the agent window: not-configured notice, timeline, composer. */
import { Link } from '@tanstack/react-router'
import { useAgent } from './agent-provider'
import { isConfigured, useAgentSettings } from './use-agent-settings'
import { Timeline } from './timeline'
import { Composer } from './composer'
import { ApprovalCards } from './approval-cards'
import { Button } from '@/components/ui/button'
import { useIsMobile } from '@/hooks/use-mobile'
import { useTranslation } from '@/lib/i18n'
import { retryAgentTurn } from '@/server/functions/agent'

export function NotConfiguredNotice() {
  const { t } = useTranslation()
  return (
    <div
      data-agent-not-configured
      className="flex items-center gap-2 border-b bg-muted/30 px-3 py-2 text-sm"
    >
      <span className="min-w-0 flex-1 text-muted-foreground">
        {t('agent.notConfigured')}
      </span>
      <Button asChild size="xs" variant="outline">
        <Link
          to="/settings"
          hash="settings-agent"
          search={{ imageDetail: undefined }}
        >
          {t('agent.openSettings')}
        </Link>
      </Button>
    </div>
  )
}

function EmptyState() {
  const { t } = useTranslation()
  return (
    <div
      className="flex flex-col items-center px-6 pt-16 text-center"
      data-agent-empty
    >
      <p className="text-sm font-medium">{t('agent.empty.title')}</p>
      <p className="mt-1 max-w-xs text-xs text-muted-foreground">
        {t('agent.empty.hint')}
      </p>
    </div>
  )
}

export function Conversation() {
  const { locale } = useTranslation()
  const isMobile = useIsMobile()
  const { data: settings } = useAgentSettings()
  const configured = isConfigured(settings)
  const { items, session, display, activeSessionId, scrollMemo } = useAgent()
  const sessionItems =
    activeSessionId != null &&
    items.every((i) => i.sessionId === activeSessionId)
      ? items
      : []

  return (
    <div className="flex min-w-0 flex-1 flex-col" data-agent-conversation>
      {settings && !configured && <NotConfiguredNotice />}
      <Timeline
        items={sessionItems}
        session={activeSessionId != null ? session : null}
        display={display}
        expandReasoning={!!settings?.expandReasoning}
        isMobile={isMobile}
        sessionKey={activeSessionId}
        scrollMemo={scrollMemo}
        onRetry={async (userSeq) => {
          if (activeSessionId == null) return
          await retryAgentTurn({
            data: { sessionId: activeSessionId, userSeq, locale },
          })
        }}
        empty={<EmptyState />}
      />
      <ApprovalCards items={sessionItems} />
      <Composer />
    </div>
  )
}
