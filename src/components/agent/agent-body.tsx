/**
 * Agent window content shared by the desktop window and the mobile sheet:
 * title controls (session dropdown when narrow, ＋ new, ⋯ display/list/archived)
 * and the body (side session list when ≥ 720px wide + the conversation).
 */
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Add01Icon,
  ArrowDown01Icon,
  MoreHorizontalIcon,
} from '@hugeicons/core-free-icons'
import { useAgent } from './agent-provider'
import { SessionDot } from './session-dot'
import { SessionList, sessionTitle, useRelativeTime } from './session-list'
import { useAgentSessions } from './use-agent-stream'
import { useSessionActions } from './use-session-actions'
import { useRequestUndoAll } from './undo-all'
import { Conversation } from './conversation'
import type { TimelineMode } from '@/lib/agent/timeline'
import { sessionDot } from '@/lib/agent/session-dot'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const MODES: Array<TimelineMode> = ['full', 'tools', 'turns']

function SessionDropdown() {
  const { t } = useTranslation()
  const { activeSessionId } = useAgent()
  const actions = useSessionActions()
  const rel = useRelativeTime()
  const { data: sessions = [] } = useAgentSessions(false)
  const active = sessions.find((s) => s.id === activeSessionId)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-agent-session-dropdown
          className="flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {active && <SessionDot dot={sessionDot(active)} />}
          <span className="truncate">{sessionTitle(active, t)}</span>
          <HugeiconsIcon icon={ArrowDown01Icon} className="size-3.5 shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-80 w-64 overflow-y-auto"
      >
        <DropdownMenuItem onSelect={actions.startNew} data-agent-new-session>
          <HugeiconsIcon icon={Add01Icon} />
          {t('agent.newSession')}
        </DropdownMenuItem>
        {sessions.length > 0 && <DropdownMenuSeparator />}
        {sessions.map((s) => (
          <DropdownMenuItem
            key={s.id}
            onSelect={() => actions.select(s.id)}
            data-agent-session={s.id}
            className={cn(s.id === activeSessionId && 'bg-primary/10')}
          >
            <SessionDot dot={sessionDot(s)} />
            <span className="min-w-0 flex-1 truncate">
              {sessionTitle(s, t)}
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {rel(s.lastActivityAt)}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function MoreMenu({ compact }: { compact: boolean }) {
  const { t } = useTranslation()
  const { display, setDisplay, listOpen, setListOpen, activeSessionId } =
    useAgent()
  const actions = useSessionActions()
  const undoAll = useRequestUndoAll()
  const { data: archived = [] } = useAgentSessions(true)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t('agent.more')}
          title={t('agent.more')}
          data-agent-more
          className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <HugeiconsIcon icon={MoreHorizontalIcon} className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>{t('agent.display.title')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={display}
          onValueChange={(v) => setDisplay(v as TimelineMode)}
        >
          {MODES.map((m) => (
            <DropdownMenuRadioItem key={m} value={m} data-agent-display={m}>
              {t(`agent.display.${m}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        {activeSessionId != null && (
          <>
            <DropdownMenuItem
              onSelect={() => undoAll(activeSessionId)}
              data-agent-undo-all-menu
            >
              {t('agent.undo.sessionMenu')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {!compact && (
          <DropdownMenuCheckboxItem
            checked={listOpen}
            onCheckedChange={(v) => setListOpen(!!v)}
            data-agent-toggle-list
          >
            {t('agent.showSessions')}
          </DropdownMenuCheckboxItem>
        )}
        {compact && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger
              disabled={archived.length === 0}
              data-agent-archived-menu
            >
              {t('agent.archived', { count: archived.length })}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-72 w-60 overflow-y-auto">
              {archived.map((s) => (
                <DropdownMenuItem
                  key={s.id}
                  onSelect={() => {
                    void actions
                      .archive(s.id, false)
                      .then(() => actions.select(s.id))
                  }}
                  data-agent-archived-session={s.id}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {sessionTitle(s, t)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {t('agent.restore')}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Title-bar controls after the "Agent" label. */
export function AgentTitleControls({ compact }: { compact: boolean }) {
  const { t } = useTranslation()
  const { session, listOpen } = useAgent()
  const actions = useSessionActions()
  const showDropdown = compact || !listOpen
  return (
    <>
      <div className="flex min-w-0 flex-1 items-center">
        {showDropdown ? (
          <SessionDropdown />
        ) : (
          <span
            className="truncate px-2 text-sm text-muted-foreground"
            data-agent-session-title
          >
            {session ? sessionTitle(session, t) : t('agent.untitled')}
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={actions.startNew}
        aria-label={t('agent.newSession')}
        title={t('agent.newSession')}
        data-agent-new
        className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <HugeiconsIcon icon={Add01Icon} className="size-4" />
      </button>
      <MoreMenu compact={compact} />
    </>
  )
}

export function AgentBody({ wide }: { wide: boolean }) {
  const { listOpen } = useAgent()
  return (
    <div className="flex min-h-0 flex-1">
      {wide && listOpen && (
        <SessionList className="w-56 shrink-0 border-r bg-muted/20" />
      )}
      <Conversation />
    </div>
  )
}
