/**
 * Session list (spec §4.2): dot · title · relative time, ⋯ / right-click =
 * Rename (inline) · Archive · Delete (confirm), "Archived (n)" collapsible.
 */
import { useEffect, useRef, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  MoreHorizontalIcon,
} from '@hugeicons/core-free-icons'
import { SessionDot } from './session-dot'
import { useAgent } from './agent-provider'
import { useAgentSessions } from './use-agent-stream'
import { useSessionActions } from './use-session-actions'
import { useRequestUndoAll } from './undo-all'
import type { AgentSessionRow } from '@/lib/agent/types'
import { sessionDot } from '@/lib/agent/session-dot'
import { parseDbTime, relativeParts } from '@/lib/agent/format'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export function useRelativeTime() {
  const { t } = useTranslation()
  return (s: string | null) => {
    const ms = parseDbTime(s)
    if (Number.isNaN(ms)) return ''
    const r = relativeParts(ms, Date.now())
    return r.unit === 'now'
      ? t('agent.time.now')
      : t(`agent.time.${r.unit}`, { n: r.n })
  }
}

export function sessionTitle(
  s: Pick<AgentSessionRow, 'title'> | null | undefined,
  t: ReturnType<typeof useTranslation>['t'],
) {
  return s?.title.trim() || t('agent.untitled')
}

type MenuKind = 'dropdown' | 'context'

function SessionMenuItems({
  kind,
  archived,
  onRename,
  onUndoAll,
  onArchive,
  onDelete,
}: {
  kind: MenuKind
  archived: boolean
  onRename: () => void
  onUndoAll: () => void
  onArchive: () => void
  onDelete: () => void
}) {
  const { t } = useTranslation()
  const Item = kind === 'dropdown' ? DropdownMenuItem : ContextMenuItem
  const Sep = kind === 'dropdown' ? DropdownMenuSeparator : ContextMenuSeparator
  return (
    <>
      {!archived && (
        <Item onSelect={onRename} data-agent-session-action="rename">
          {t('agent.rename')}
        </Item>
      )}
      {!archived && (
        <Item onSelect={onUndoAll} data-agent-session-action="undo">
          {t('agent.undo.sessionMenu')}
        </Item>
      )}
      <Item onSelect={onArchive} data-agent-session-action="archive">
        {archived ? t('agent.restore') : t('agent.archive')}
      </Item>
      <Sep />
      <Item
        variant="destructive"
        onSelect={onDelete}
        data-agent-session-action="delete"
      >
        {t('common.delete')}
      </Item>
    </>
  )
}

function SessionRow({
  s,
  active,
  archived,
  onSelect,
}: {
  s: AgentSessionRow
  active: boolean
  archived: boolean
  onSelect: () => void
}) {
  const { t } = useTranslation()
  const rel = useRelativeTime()
  const actions = useSessionActions()
  const [editing, setEditing] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const title = sessionTitle(s, t)

  useEffect(() => {
    if (editing) {
      setTimeout(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      }, 0)
    }
  }, [editing])

  function commit(v: string) {
    setEditing(false)
    const next = v.trim()
    if (next && next !== s.title) void actions.rename(s.id, next)
  }

  const undoAll = useRequestUndoAll()
  const menu = {
    archived,
    onRename: () => setEditing(true),
    onUndoAll: () => undoAll(s.id),
    onArchive: () => void actions.archive(s.id, !archived),
    onDelete: () => setConfirmDelete(true),
  }

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            data-agent-session={s.id}
            data-active={active || undefined}
            className={cn(
              'group/row relative flex h-8 items-center gap-2 rounded-md px-2 text-sm',
              active
                ? 'bg-primary/10 text-foreground'
                : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
            )}
          >
            <SessionDot dot={sessionDot(s)} />
            {editing ? (
              <input
                ref={inputRef}
                defaultValue={s.title}
                aria-label={t('agent.rename')}
                data-agent-session-rename
                className="h-6 min-w-0 flex-1 rounded border bg-background px-1.5 text-sm text-foreground outline-none focus:border-ring"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commit(e.currentTarget.value)
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setEditing(false)
                  }
                }}
                onBlur={(e) => commit(e.currentTarget.value)}
              />
            ) : (
              <button
                type="button"
                onClick={onSelect}
                className="min-w-0 flex-1 truncate text-left after:absolute after:inset-0"
                title={title}
              >
                {title}
              </button>
            )}
            {!editing && (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums group-hover/row:invisible pointer-coarse:invisible">
                {rel(s.lastActivityAt)}
              </span>
            )}
            {!editing && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={t('agent.sessionMenu')}
                    data-agent-session-menu
                    className="absolute right-1 z-10 rounded p-1 text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"
                  >
                    <HugeiconsIcon
                      icon={MoreHorizontalIcon}
                      className="size-4"
                    />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-36">
                  <SessionMenuItems kind="dropdown" {...menu} />
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="min-w-36">
          <SessionMenuItems kind="context" {...menu} />
        </ContextMenuContent>
      </ContextMenu>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('agent.deleteTitle')}
        description={t('agent.deleteDesc')}
        contentAttrs={{ 'data-agent-dialog': '' }}
        onConfirm={() => actions.remove(s.id)}
      />
    </>
  )
}

/** Left session list of a wide agent window. */
export function SessionList({ className }: { className?: string }) {
  const { t } = useTranslation()
  const { activeSessionId } = useAgent()
  const actions = useSessionActions()
  const { data: sessions = [] } = useAgentSessions(false)
  const [showArchived, setShowArchived] = useState(false)
  const { data: archived = [] } = useAgentSessions(true)

  return (
    <div
      className={cn('flex min-h-0 flex-col', className)}
      data-agent-session-list
    >
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-0.5 p-2">
          {sessions.map((s) => (
            <SessionRow
              key={s.id}
              s={s}
              active={s.id === activeSessionId}
              archived={false}
              onSelect={() => actions.select(s.id)}
            />
          ))}
          {sessions.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">
              {t('agent.noSessions')}
            </p>
          )}
          {archived.length > 0 && (
            <div className="pt-2">
              <button
                type="button"
                data-agent-archived-toggle
                aria-expanded={showArchived}
                onClick={() => setShowArchived((v) => !v)}
                className="flex h-7 w-full items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <HugeiconsIcon
                  icon={showArchived ? ArrowDown01Icon : ArrowRight01Icon}
                  className="size-3.5"
                />
                {t('agent.archived', { count: archived.length })}
              </button>
              {showArchived &&
                archived.map((s) => (
                  <SessionRow
                    key={s.id}
                    s={s}
                    active={s.id === activeSessionId}
                    archived
                    onSelect={() => actions.select(s.id)}
                  />
                ))}
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  )
}
