/**
 * THE timeline row (Paseo pattern, spec §4.3) — tool calls, thinking and
 * groups all render through this: [12px icon] label  muted one-line summary.
 * Hover/expanded swaps the icon for a chevron; running = shimmer label;
 * failed = red ⚠; ↗ on hover when the target opens in the app. Details sit
 * under the row (max ~400px, own scroll); on mobile they open in a sheet.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  AiBrain01Icon,
  Alert02Icon,
  ArrowRight01Icon,
  ArrowUpRight01Icon,
  Attachment01Icon,
  Delete02Icon,
  Image01Icon,
  LeftToRightListBulletIcon,
  PencilEdit01Icon,
  PlusSignIcon,
  Search01Icon,
  ViewIcon,
  Wrench01Icon,
} from '@hugeicons/core-free-icons'
import { useTimeline } from './timeline-context'
import { useOpenHref } from './use-open-href'
import type { ReactNode } from 'react'
import type { RowIcon } from '@/lib/agent/row-display'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export const ROW_ICONS: Record<RowIcon, typeof ViewIcon> = {
  eye: ViewIcon,
  search: Search01Icon,
  image: Image01Icon,
  paperclip: Attachment01Icon,
  brain: AiBrain01Icon,
  wrench: Wrench01Icon,
  pencil: PencilEdit01Icon,
  plus: PlusSignIcon,
  trash: Delete02Icon,
  list: LeftToRightListBulletIcon,
}

export function AgentRow({
  icon,
  label,
  summary,
  badge,
  running = false,
  failed = false,
  href,
  details,
  defaultExpanded = false,
  kind,
  ...data
}: {
  icon: RowIcon
  label: ReactNode
  summary?: ReactNode
  /** Muted status pill after the summary (approval / plan state) */
  badge?: ReactNode
  running?: boolean
  failed?: boolean
  href?: string
  /** Rendered only while expanded; null = the row does not expand */
  details: (() => ReactNode) | null
  defaultExpanded?: boolean
  kind: 'tool' | 'reasoning' | 'group'
} & Record<`data-${string}`, string | number | boolean | undefined>) {
  const { t } = useTranslation()
  const { scrollRef, openSheet, unstick } = useTimeline()
  const openHref = useOpenHref()
  const [expanded, setExpanded] = useState(defaultExpanded)
  const headerRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<number | null>(null)
  const canExpand = details !== null
  // Groups expand inline (their child rows open sheets themselves)
  const sheet = kind === 'group' ? null : openSheet

  // Keep the clicked header at the same screen position after toggling
  useLayoutEffect(() => {
    const before = anchor.current
    anchor.current = null
    const el = headerRef.current
    const scroller = scrollRef.current
    if (before === null || !el || !scroller) return
    const delta = el.getBoundingClientRect().top - before
    if (delta) scroller.scrollTop += delta
  }, [expanded, scrollRef])

  function toggle() {
    if (!canExpand) return
    if (sheet) {
      sheet({
        header: (
          <span className="flex items-center gap-2">
            <HugeiconsIcon icon={ROW_ICONS[icon]} className="size-3.5" />
            {label}
          </span>
        ),
        body: details(),
      })
      return
    }
    anchor.current = headerRef.current?.getBoundingClientRect().top ?? null
    unstick()
    setExpanded((v) => !v)
  }

  const Icon = failed ? Alert02Icon : ROW_ICONS[icon]

  return (
    <div
      data-agent-row={kind}
      data-status={running ? 'running' : failed ? 'error' : 'done'}
      data-expanded={expanded || undefined}
      {...data}
    >
      <div
        ref={headerRef}
        role={canExpand ? 'button' : undefined}
        tabIndex={canExpand ? 0 : undefined}
        aria-expanded={canExpand ? expanded : undefined}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            toggle()
          }
        }}
        className={cn(
          'group/row flex h-7 min-w-0 items-center gap-2 rounded-md px-1.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
          canExpand && 'cursor-pointer hover:bg-muted/50',
        )}
      >
        <span className="relative grid size-3 shrink-0 place-items-center">
          <HugeiconsIcon
            icon={Icon}
            className={cn(
              'size-3 transition-opacity',
              failed ? 'text-destructive' : 'text-muted-foreground',
              canExpand && !failed && 'group-hover/row:opacity-0',
              canExpand && !failed && expanded && 'opacity-0',
            )}
          />
          {canExpand && !failed && (
            <HugeiconsIcon
              icon={ArrowRight01Icon}
              className={cn(
                'absolute size-3 text-muted-foreground opacity-0 transition-[opacity,transform] group-hover/row:opacity-100',
                expanded && 'rotate-90 opacity-100',
              )}
            />
          )}
        </span>
        <span
          className={cn(
            'shrink-0 font-medium text-foreground',
            running && 'agent-shimmer',
          )}
          data-agent-row-label
        >
          {label}
        </span>
        {summary != null && summary !== '' && (
          <span
            className="min-w-0 flex-1 truncate text-muted-foreground"
            data-agent-row-summary
          >
            {summary}
          </span>
        )}
        {(summary == null || summary === '') && <span className="flex-1" />}
        {badge != null && (
          <span
            className="shrink-0 rounded-full border px-1.5 text-[11px] leading-4 text-muted-foreground"
            data-agent-row-badge
          >
            {badge}
          </span>
        )}
        {href && (
          <button
            type="button"
            aria-label={t('agent.row.open')}
            title={t('agent.row.open')}
            data-agent-row-open
            onClick={(e) => {
              e.stopPropagation()
              openHref(href)
            }}
            className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-foreground focus-visible:opacity-100 pointer-coarse:opacity-100"
          >
            <HugeiconsIcon icon={ArrowUpRight01Icon} className="size-3.5" />
          </button>
        )}
      </div>
      {expanded && canExpand && !sheet && (
        <div
          data-agent-row-details
          className={cn(
            kind === 'group'
              ? 'mt-0.5 mb-1 ml-[11px] border-l pl-2'
              : 'mt-0.5 mb-1.5 ml-[13px] max-h-[400px] overflow-auto rounded-md border bg-muted/20',
          )}
        >
          {details()}
        </div>
      )}
    </div>
  )
}
