/**
 * Agent conversation timeline (spec §4.3): user bubbles, assistant markdown,
 * tool/thinking rows (one AgentRow component), groups, dividers, notices and a
 * fixed-height footer per turn. Sticks to the bottom while at the bottom;
 * otherwise a "Scroll to bottom" pill.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowDown02Icon,
  ComputerIcon,
  Image01Icon,
} from '@hugeicons/core-free-icons'
import { AgentRow } from './agent-row'
import { AgentDetails } from './agent-details'
import { Markdown } from './markdown'
import { DividerRow, NoticeRow } from './system-rows'
import { TurnFooter } from './turn-footer'
import { TimelineContext } from './timeline-context'
import type { ReactNode } from 'react'
import type { TimelineContextValue } from './timeline-context'
import type { AgentItem, AgentSessionRow, Attachment } from '@/lib/agent/types'
import type { TimelineMode, TimelineNode } from '@/lib/agent/timeline'
import type { RowBadge, SummaryPart } from '@/lib/agent/row-display'
import { groupTimeline } from '@/lib/agent/timeline'
import { retryableNoticeId } from '@/lib/agent/retry'
import { buildRowDisplay, groupSentenceCounts } from '@/lib/agent/row-display'
import { liveImageIds } from '@/lib/agent/sent-images'
import { parseDbTime } from '@/lib/agent/format'
import { screenLabel } from '@/lib/agent/screen'
import { attachmentUrl } from '@/lib/agent/urls'
import { getAgentImageThumbs, listAgentChanges } from '@/server/functions/agent'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

type T = ReturnType<typeof useTranslation>['t']

// ─── Summary / labels ──────────────────────────────────────────────────────

function partText(p: SummaryPart, t: T): string {
  if (typeof p === 'string') return p
  return t(`agent.row.part.${p.k}`, { v: p.v ?? '' })
}

export function summaryText(parts: Array<SummaryPart>, t: T): string {
  return parts
    .map((p) => partText(p, t))
    .filter(Boolean)
    .join(' · ')
}

function badgeText(b: RowBadge | undefined, t: T): string | undefined {
  if (!b) return undefined
  return b.k === 'status'
    ? t(`agent.row.status.${b.v}`)
    : t(`agent.plan.status.${b.v}`)
}

/**
 * Bumps whenever change records may have changed: a write row finished or an
 * undo notice arrived (the change list query is keyed by it).
 */
function changesVersion(items: Array<AgentItem>): number {
  let v = 0
  for (const i of items) {
    if (i.kind === 'tool' && i.payload.changes?.length)
      v += i.payload.changes.length
    else if (i.kind === 'notice' && i.payload.code === 'undo') v += 1000
  }
  return v
}

function groupLabel(items: Array<AgentItem>, t: T): string {
  const counts = groupSentenceCounts(items)
  if (counts.length === 0) return t('agent.row.thinking')
  const s = counts
    .map((c) => t(`agent.row.group.${c.verb}`, { n: c.count }))
    .join(', ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

// ─── Rows ──────────────────────────────────────────────────────────────────

function ToolRow({ item }: { item: Extract<AgentItem, { kind: 'tool' }> }) {
  const { t } = useTranslation()
  const d = buildRowDisplay(item.payload, item.status)
  const label =
    d.labelKey === 'tool'
      ? (d.toolName ?? '')
      : t(`agent.row.label.${d.labelKey}`)
  return (
    <AgentRow
      kind="tool"
      icon={d.icon}
      label={label}
      summary={summaryText(d.parts, t)}
      badge={badgeText(d.badge, t)}
      running={item.status === 'running'}
      failed={d.error !== undefined}
      href={d.href}
      details={() => (
        <AgentDetails
          payload={item.payload}
          status={item.status}
          itemId={item.id}
        />
      )}
      data-agent-tool={item.payload.name}
      data-agent-item-status={item.status}
    />
  )
}

function ReasoningRow({
  item,
  defaultExpanded,
}: {
  item: Extract<AgentItem, { kind: 'reasoning' }>
  defaultExpanded: boolean
}) {
  const { t } = useTranslation()
  const text = item.payload.text.trim()
  return (
    <AgentRow
      kind="reasoning"
      icon="brain"
      label={t('agent.row.thinking')}
      running={item.status === 'running'}
      defaultExpanded={defaultExpanded}
      details={
        text
          ? () => (
              <div className="p-2.5 text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground select-text">
                {text}
              </div>
            )
          : null
      }
    />
  )
}

function WorkRow({
  item,
  expandReasoning,
}: {
  item: AgentItem
  expandReasoning: boolean
}) {
  if (item.kind === 'tool') return <ToolRow item={item} />
  if (item.kind === 'reasoning')
    return <ReasoningRow item={item} defaultExpanded={expandReasoning} />
  return null
}

function GroupRow({
  items,
  expandReasoning,
  renderItem,
}: {
  items: Array<AgentItem>
  expandReasoning: boolean
  renderItem?: (i: AgentItem) => ReactNode
}) {
  const { t } = useTranslation()
  const running = items.some((i) => i.status === 'running')
  return (
    <AgentRow
      kind="group"
      icon="wrench"
      label={groupLabel(items, t)}
      running={running}
      data-agent-group-size={items.length}
      details={() => (
        <div className="space-y-0.5">
          {items.map((i) => (
            <div key={i.id}>
              {renderItem ? (
                renderItem(i)
              ) : (
                <WorkRow item={i} expandReasoning={expandReasoning} />
              )}
            </div>
          ))}
        </div>
      )}
    />
  )
}

// ─── User bubble ───────────────────────────────────────────────────────────

const CLAMP_LINES = 12

function AttachmentChips({ attachments }: { attachments: Array<Attachment> }) {
  const { t } = useTranslation()
  const imageIds = attachments
    .filter((a) => a.type === 'image')
    .map((a) => (a as { imageId: number }).imageId)
  const { data: thumbs = [] } = useQuery({
    queryKey: ['agent-thumbs', imageIds],
    queryFn: () => getAgentImageThumbs({ data: { ids: imageIds } }),
    enabled: imageIds.length > 0,
    staleTime: Infinity,
  })
  if (attachments.length === 0) return null
  return (
    <div className="mb-1 flex flex-wrap justify-end gap-1.5">
      {attachments.map((a, i) => {
        if (a.type === 'screen') {
          return (
            <span
              key={i}
              data-agent-chip="screen"
              className="inline-flex max-w-full items-center gap-1 rounded-full border bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground"
              title={a.screen.route}
            >
              <HugeiconsIcon icon={ComputerIcon} className="size-3 shrink-0" />
              <span className="truncate">
                {t('agent.composer.screenChip', {
                  label: screenLabel(a.screen),
                })}
              </span>
            </span>
          )
        }
        const src =
          a.type === 'upload'
            ? attachmentUrl(a.path)
            : thumbs.find((x) => x.id === a.imageId)?.thumb
        return (
          <span
            key={i}
            data-agent-chip={a.type}
            className="grid size-14 place-items-center overflow-hidden rounded-md border bg-muted/40"
            title={
              a.type === 'image'
                ? t('agent.composer.imageChip', { id: a.imageId })
                : t('agent.composer.uploadChip')
            }
          >
            {src ? (
              <img src={src} alt="" className="size-full object-cover" />
            ) : (
              <HugeiconsIcon
                icon={Image01Icon}
                className="size-4 text-muted-foreground"
              />
            )}
          </span>
        )
      })}
    </div>
  )
}

function UserBubble({ item }: { item: Extract<AgentItem, { kind: 'user' }> }) {
  const { t } = useTranslation()
  const text = item.payload.text
  const long = text.split('\n').length > CLAMP_LINES || text.length > 1200
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col items-end py-1.5" data-agent-user={item.seq}>
      <AttachmentChips attachments={item.payload.attachments ?? []} />
      {text && (
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-muted px-3 py-2 text-sm">
          <p
            className={cn(
              'break-words whitespace-pre-wrap select-text',
              long && !open && 'line-clamp-12',
            )}
          >
            {text}
          </p>
          {long && (
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              className="mt-1 text-xs text-muted-foreground hover:text-foreground"
            >
              {open ? t('agent.showLess') : t('agent.showMore')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Turns ─────────────────────────────────────────────────────────────────

/** Hide placeholders: empty running assistant/reasoning, empty reasoning. */
function isVisible(i: AgentItem): boolean {
  if (i.kind === 'assistant') return i.payload.text.trim() !== ''
  if (i.kind === 'reasoning')
    return i.payload.text.trim() !== '' || i.status === 'running'
  return true
}

interface Segment {
  user: Extract<AgentItem, { kind: 'user' }> | null
  rest: Array<AgentItem>
}

function splitSegments(items: Array<AgentItem>): Array<Segment> {
  const out: Array<Segment> = [{ user: null, rest: [] }]
  for (const i of items) {
    if (i.kind === 'user') out.push({ user: i, rest: [] })
    else out[out.length - 1].rest.push(i)
  }
  if (out[0].rest.length === 0) out.shift()
  return out
}

export function Timeline({
  items,
  session,
  display,
  expandReasoning,
  isMobile,
  sessionKey,
  scrollMemo,
  onRetry,
  empty,
}: {
  items: Array<AgentItem>
  session: AgentSessionRow | null
  display: TimelineMode
  expandReasoning: boolean
  isMobile: boolean
  sessionKey: number | null
  scrollMemo: React.MutableRefObject<Map<number, number>>
  onRetry: (userSeq: number) => Promise<void>
  empty: ReactNode
}) {
  const { t } = useTranslation()
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  // Only scrolling UP releases the bottom: growth that lands between our pin
  // and the scroll event must not (streaming would stop following)
  const lastTop = useRef(0)
  const [atBottom, setAtBottom] = useState(true)
  const [sheet, setSheet] = useState<{
    header: ReactNode
    body: ReactNode
  } | null>(null)
  // Client-observed turn ends (more precise than the last item's start time)
  const endSeen = useRef(new Map<number, number>())
  const sawRunning = useRef(new Set<number>())

  const visible = useMemo(() => items.filter(isVisible), [items])
  const segments = useMemo(() => splitSegments(visible), [visible])
  const live = useMemo(
    () => liveImageIds(items, session?.compactedThroughSeq ?? 0),
    [items, session?.compactedThroughSeq],
  )
  const running = session?.status === 'running'
  // Only the latest error notice keeps a working Retry
  const retryId = useMemo(
    () => retryableNoticeId(items, session?.status),
    [items, session?.status],
  )

  const qc = useQueryClient()
  const sessionId = session?.id ?? null
  const version = useMemo(() => changesVersion(items), [items])
  const { data: changeList } = useQuery({
    queryKey: ['agent-changes', sessionId, version],
    queryFn: () => listAgentChanges({ data: { sessionId: sessionId ?? 0 } }),
    enabled: sessionId != null && version > 0,
    placeholderData: keepPreviousData,
  })
  const changes = useMemo(
    () => new Map((changeList ?? []).map((c) => [c.id, c])),
    [changeList],
  )

  const ctx = useMemo<TimelineContextValue>(
    () => ({
      scrollRef,
      liveImages: live,
      expandReasoning,
      openSheet: isMobile ? setSheet : null,
      unstick: () => {
        stick.current = false
      },
      changes,
      refreshChanges: () => {
        void qc.invalidateQueries({ queryKey: ['agent-changes', sessionId] })
      },
    }),
    [live, expandReasoning, isMobile, changes, qc, sessionId],
  )

  // Restore the remembered offset (or the bottom) when the session changes
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const saved =
      sessionKey != null ? scrollMemo.current.get(sessionKey) : undefined
    if (saved !== undefined) {
      el.scrollTop = saved
      stick.current = el.scrollHeight - saved - el.clientHeight < 24
    } else {
      el.scrollTop = el.scrollHeight
      stick.current = true
    }
    setAtBottom(stick.current)
  }, [sessionKey, scrollMemo])

  // Follow new content while the user is at the bottom
  useEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content) return
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(content)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24
    if (bottom) stick.current = true
    else if (el.scrollTop < lastTop.current - 2) stick.current = false
    else if (stick.current) el.scrollTop = el.scrollHeight
    lastTop.current = el.scrollTop
    setAtBottom(bottom || stick.current)
    if (sessionKey != null) scrollMemo.current.set(sessionKey, el.scrollTop)
  }, [sessionKey, scrollMemo])

  function toBottom() {
    const el = scrollRef.current
    if (!el) return
    stick.current = true
    el.scrollTop = el.scrollHeight
  }

  function renderItem(i: AgentItem): ReactNode {
    switch (i.kind) {
      case 'user':
        return <UserBubble item={i} />
      case 'assistant':
        return (
          <div className="px-1.5 py-1.5" data-agent-assistant={i.status}>
            <Markdown text={i.payload.text} />
          </div>
        )
      case 'tool':
      case 'reasoning':
        return <WorkRow item={i} expandReasoning={expandReasoning} />
      case 'notice':
        return (
          <NoticeRow
            item={i}
            onRetry={i.id === retryId ? onRetry : undefined}
          />
        )
      case 'divider':
        return <DividerRow item={i} />
    }
  }

  function renderNode(n: TimelineNode, key: string): ReactNode {
    if (n.type === 'item') return <div key={key}>{renderItem(n.item)}</div>
    if (n.type === 'group')
      return (
        <GroupRow key={key} items={n.items} expandReasoning={expandReasoning} />
      )
    return (
      <div key={key}>
        <UserBubble item={n.user as Extract<AgentItem, { kind: 'user' }>} />
        {n.items.length === 1 ? (
          renderItem(n.items[0])
        ) : n.items.length > 1 ? (
          <GroupRow
            items={n.items}
            expandReasoning={expandReasoning}
            renderItem={renderItem}
          />
        ) : null}
      </div>
    )
  }

  return (
    <TimelineContext.Provider value={ctx}>
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="absolute inset-0 overflow-y-auto overscroll-contain [overflow-anchor:none]"
          data-agent-timeline
        >
          <div ref={contentRef} className="px-3 py-3">
            {items.length === 0 && empty}
            {segments.map((seg, si) => {
              const last = si === segments.length - 1
              const segRunning = last && running
              // Suspended on a card: the turn has not ended yet
              const segWaiting =
                !segRunning &&
                seg.rest.some(
                  (r) =>
                    r.kind === 'tool' &&
                    (r.status === 'awaiting' || r.status === 'waiting'),
                )
              // Dividers / notices after the turn's last work go below its footer
              let cut = seg.rest.length
              while (
                cut > 0 &&
                (seg.rest[cut - 1].kind === 'divider' ||
                  seg.rest[cut - 1].kind === 'notice')
              )
                cut--
              const body = seg.rest.slice(0, cut)
              const trailing = seg.rest.slice(cut)
              let nodes: Array<TimelineNode>
              if (seg.user && display === 'turns') {
                nodes = groupTimeline([seg.user, ...body], 'turns')
              } else {
                nodes = groupTimeline(body, display)
              }
              const startMs = parseDbTime(seg.user?.createdAt)
              let endMs = NaN
              for (const r of body) {
                const ms = parseDbTime(r.createdAt)
                if (!(ms <= endMs)) endMs = ms
              }
              if (seg.user) {
                // A turn seen running in this window ends when it stops running
                const seq = seg.user.seq
                if (segRunning) {
                  sawRunning.current.add(seq)
                  endSeen.current.delete(seq)
                } else if (
                  sawRunning.current.has(seq) &&
                  !endSeen.current.has(seq)
                ) {
                  endSeen.current.set(seq, Date.now())
                }
                const seen = endSeen.current.get(seq)
                if (seen !== undefined && !(seen <= endMs)) endMs = seen
              }
              const copyText = seg.rest
                .filter((r) => r.kind === 'assistant')
                .map((r) => (r.kind === 'assistant' ? r.payload.text : ''))
                .join('\n\n')
              const showFooter = !!seg.user && (segRunning || body.length > 0)
              return (
                <div key={seg.user?.id ?? `lead-${si}`} data-agent-turn>
                  {seg.user && display !== 'turns' && (
                    <UserBubble item={seg.user} />
                  )}
                  {nodes.map((n, ni) => renderNode(n, `${si}-${ni}`))}
                  {showFooter && (
                    <TurnFooter
                      running={segRunning}
                      waiting={segWaiting}
                      startMs={startMs}
                      endMs={endMs}
                      copyText={copyText}
                    />
                  )}
                  {trailing.map((it) => (
                    <div key={it.id}>{renderItem(it)}</div>
                  ))}
                </div>
              )
            })}
          </div>
        </div>
        {!atBottom && (
          <button
            type="button"
            onClick={toBottom}
            data-agent-scroll-bottom
            className="absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border bg-popover px-3 py-1 text-xs text-muted-foreground shadow-md hover:text-foreground"
          >
            <HugeiconsIcon icon={ArrowDown02Icon} className="size-3.5" />
            {t('agent.scrollBottom')}
          </button>
        )}
      </div>
      {isMobile && (
        <Sheet open={!!sheet} onOpenChange={(v) => !v && setSheet(null)}>
          <SheetContent
            side="bottom"
            className="max-h-[80vh] gap-0 p-0"
            data-agent-dialog
            data-agent-details-sheet
          >
            <div className="border-b px-4 py-3 pr-12">
              <SheetTitle className="text-sm">{sheet?.header}</SheetTitle>
              <SheetDescription className="sr-only">
                {t('agent.title')}
              </SheetDescription>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">{sheet?.body}</div>
          </SheetContent>
        </Sheet>
      )}
    </TimelineContext.Provider>
  )
}
