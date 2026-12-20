/** Right side of the agent window: not-configured notice, timeline, composer. */
import { Link } from '@tanstack/react-router'
import { isConfigured, useAgentSettings } from './use-agent-settings'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/i18n'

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

export function Conversation() {
  const { data: settings } = useAgentSettings()
  const configured = isConfigured(settings)
  return (
    <div className="flex min-w-0 flex-1 flex-col" data-agent-conversation>
      {settings && !configured && <NotConfiguredNotice />}
      <div className="min-h-0 flex-1" />
    </div>
  )
}
