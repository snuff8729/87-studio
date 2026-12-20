/** Sidebar footer entry: toggles the agent window, shows one aggregated dot. */
import { HugeiconsIcon } from '@hugeicons/react'
import { AiChat02Icon } from '@hugeicons/core-free-icons'
import { useAgent } from './agent-provider'
import { useAgentSessions } from './use-agent-stream'
import { SessionDot } from './session-dot'
import { aggregateDot, sessionDot } from '@/lib/agent/session-dot'
import {
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { useTranslation } from '@/lib/i18n'

export function AgentSidebarButton() {
  const { t } = useTranslation()
  const { open, toggle } = useAgent()
  const { isMobile, setOpenMobile } = useSidebar()
  const { data: sessions = [] } = useAgentSessions(false)
  const dot = aggregateDot(sessions.map(sessionDot))
  const label = t('agent.title')
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={open}
        tooltip={`${label} (Ctrl+Shift+L)`}
        onClick={() => {
          if (isMobile) setOpenMobile(false)
          toggle()
        }}
        data-agent-sidebar-button
        data-agent-dot={dot ?? undefined}
      >
        <HugeiconsIcon icon={AiChat02Icon} />
        <span>{label}</span>
        {dot && (
          <SessionDot
            dot={dot}
            className="absolute top-1/2 right-2 -translate-y-1/2 group-data-[collapsible=icon]:top-1.5 group-data-[collapsible=icon]:right-1 group-data-[collapsible=icon]:translate-y-0"
          />
        )}
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}
