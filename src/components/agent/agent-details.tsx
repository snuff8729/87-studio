/**
 * THE details renderer for a tool call (spec §4.3) — one component for every
 * ToolUi variant (kv · table · images · screen · text) plus the error section.
 * Phase 2 approval/plan cards reuse it.
 */
import { useState } from 'react'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { Loading03Icon, Undo02Icon } from '@hugeicons/core-free-icons'
import { useOpenHref } from './use-open-href'
import { useTimeline } from './timeline-context'
import type {
  AgentChange,
  AgentItemStatus,
  JsonValue,
  ScreenContext,
  ToolPayload,
  ToolUi,
} from '@/lib/agent/types'
import { imageSentState } from '@/lib/agent/sent-images'
import { outcomeMessage } from '@/lib/agent/undo'
import { wordDiff } from '@/lib/agent/word-diff'
import { undoAgentChange } from '@/server/functions/agent'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const CELL_MAX = 300

/** Client-channel error codes → localized text (`agent.toolError.*`) */
const TOOL_ERROR_KEY: Record<string, 'noTab' | 'timeout' | 'tabRejected'> = {
  'no-tab': 'noTab',
  timeout: 'timeout',
}

function cellText(v: JsonValue): string {
  if (v === null) return '∅'
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return JSON.stringify(v)
}

function Section({
  title,
  children,
  tone,
}: {
  title?: string
  children: React.ReactNode
  tone?: 'error'
}) {
  return (
    <div
      className={cn(
        'border-b p-2.5 last:border-b-0',
        tone === 'error' && 'bg-destructive/5',
      )}
    >
      {title && (
        <div
          className={cn(
            'mb-1 text-[11px] font-medium tracking-wide uppercase',
            tone === 'error' ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {title}
        </div>
      )}
      {children}
    </div>
  )
}

function Code({ children }: { children: string }) {
  return (
    <pre className="overflow-x-auto font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground/90 select-text">
      {children}
    </pre>
  )
}

function KvList({
  entries,
}: {
  entries: Array<{ key: string; value: string }>
}) {
  const { t } = useTranslation()
  if (entries.length === 0)
    return (
      <p className="text-xs text-muted-foreground">
        {t('agent.details.empty')}
      </p>
    )
  return (
    <dl className="grid grid-cols-[minmax(5rem,max-content)_1fr] gap-x-3 gap-y-1.5 text-xs select-text">
      {entries.map((e, i) => (
        <div key={i} className="contents">
          <dt className="truncate text-muted-foreground" title={e.key}>
            {e.key}
          </dt>
          <dd className="min-w-0 font-mono whitespace-pre-wrap break-words text-foreground/90">
            {e.value === '' ? '—' : e.value}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function TableView({ ui }: { ui: Extract<ToolUi, { type: 'table' }> }) {
  const { t } = useTranslation()
  return (
    <>
      {ui.sql && (
        <Section title={t('agent.details.sql')}>
          <Code>{ui.sql}</Code>
        </Section>
      )}
      <div className="p-2.5">
        {ui.rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t('agent.details.noRows')}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table
              className="w-full border-collapse text-xs select-text"
              data-agent-table
            >
              <thead>
                <tr>
                  {ui.columns.map((c) => (
                    <th
                      key={c}
                      className="border-b px-2 py-1 text-left font-medium whitespace-nowrap text-muted-foreground"
                    >
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ui.rows.map((r, i) => (
                  <tr key={i} className="align-top">
                    {r.map((v, k) => {
                      const s = cellText(v)
                      return (
                        <td
                          key={k}
                          className="max-w-[18rem] border-b border-border/40 px-2 py-1 font-mono break-words"
                          title={s.length > CELL_MAX ? s : undefined}
                        >
                          {s.length > CELL_MAX ? s.slice(0, CELL_MAX) + '…' : s}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {ui.truncated && (
          <p className="mt-1.5 text-xs text-muted-foreground">
            {t('agent.details.truncated', { n: ui.rows.length })}
          </p>
        )}
      </div>
    </>
  )
}

function ImagesView({
  ui,
  itemId,
}: {
  ui: Extract<ToolUi, { type: 'images' }>
  itemId: number
}) {
  const { t } = useTranslation()
  const { liveImages } = useTimeline()
  const openHref = useOpenHref()
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2 p-2.5">
      {ui.images.map((im) => {
        const state = imageSentState(im.sentAsImage, im.id, liveImages, itemId)
        return (
          <button
            key={im.id}
            type="button"
            onClick={() => openHref(`?imageDetail=${im.id}`)}
            data-agent-image={im.id}
            data-sent={state}
            className="group/img overflow-hidden rounded-md border bg-muted/30 text-left"
          >
            <div className="aspect-square overflow-hidden">
              <img
                src={im.thumb}
                alt={`#${im.id}`}
                loading="lazy"
                className="size-full object-cover transition-transform group-hover/img:scale-105"
              />
            </div>
            <div className="flex items-center justify-between gap-1 px-1.5 py-1 text-[11px]">
              <span className="text-muted-foreground tabular-nums">
                #{im.id}
              </span>
              <span
                className={cn(
                  'truncate',
                  state === 'sent'
                    ? 'text-foreground/80'
                    : 'text-muted-foreground/70',
                )}
                title={
                  state === 'sent' ? undefined : t('agent.details.notSentHint')
                }
              >
                {state === 'sent'
                  ? t('agent.details.sentToModel')
                  : t('agent.details.notSent')}
              </span>
            </div>
          </button>
        )
      })}
    </div>
  )
}

/** Screen context → key/value lines (no JSON noise). */
export function screenEntries(
  s: ScreenContext,
): Array<{ key: string; value: string }> {
  const out: Array<{ key: string; value: string }> = []
  const add = (key: string, v: unknown) => {
    if (v === undefined || v === null || v === '') return
    out.push({
      key,
      value:
        typeof v === 'string'
          ? v
          : typeof v === 'number'
            ? String(v)
            : JSON.stringify(v),
    })
  }
  add('title', s.title)
  add('route', s.route)
  add('projectId', s.projectId)
  add('sceneId', s.sceneId)
  add('workspaceTab', s.workspaceTab)
  add('libraryTab', s.libraryTab)
  add('libraryId', s.libraryId)
  add('bundle', s.bundle)
  add('styleId', s.styleId)
  add('imageId', s.imageId)
  if (s.galleryFilters) add('galleryFilters', s.galleryFilters)
  if (s.selectedImageIds?.length)
    add('selectedImageIds', s.selectedImageIds.join(', '))
  if (s.quick) {
    add('quick.prompt', s.quick.prompt)
    add('quick.negative', s.quick.negative)
    s.quick.characters.forEach((c, i) =>
      add(`quick.character ${i + 1}`, `${c.name}: ${c.prompt}`),
    )
  }
  return out
}

function DiffText({
  before,
  after,
}: {
  before: string | null
  after: string | null
}) {
  const parts = wordDiff(before ?? '', after ?? '')
  if (parts.length === 0)
    return <span className="text-muted-foreground">—</span>
  return (
    <span className="font-mono whitespace-pre-wrap break-words select-text">
      {parts.map((p, i) => (
        <span
          key={i}
          className={cn(
            p.kind === 'add' && 'rounded-sm bg-emerald-500/15 text-emerald-300',
            p.kind === 'del' &&
              'rounded-sm bg-red-500/15 text-red-300 line-through decoration-red-300/60',
            p.kind === 'same' && 'text-foreground/80',
          )}
          data-diff={p.kind}
        >
          {p.text}
        </span>
      ))}
    </span>
  )
}

/** `plain`: a delete — show what goes, without a struck-through diff. */
function DiffView({
  ui,
  plain,
}: {
  ui: Extract<ToolUi, { type: 'diff' }>
  plain?: boolean
}) {
  const { t } = useTranslation()
  return (
    <Section>
      {ui.entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('agent.details.empty')}
        </p>
      ) : (
        <dl
          className="grid grid-cols-[minmax(5rem,max-content)_1fr] gap-x-3 gap-y-1.5 text-xs"
          data-agent-diff
        >
          {ui.entries.map((e, i) => (
            <div key={i} className="contents">
              <dt className="truncate text-muted-foreground" title={e.label}>
                {e.label}
              </dt>
              <dd className="min-w-0">
                {plain ? (
                  <span className="font-mono whitespace-pre-wrap break-words text-foreground/80 select-text">
                    {e.before ?? e.after ?? '—'}
                  </span>
                ) : (
                  <DiffText before={e.before} after={e.after} />
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {ui.note && (
        <p className="mt-1.5 text-xs text-muted-foreground">{ui.note}</p>
      )}
    </Section>
  )
}

function ChangeLine({ change }: { change: AgentChange }) {
  const { t } = useTranslation()
  const { refreshChanges } = useTimeline()
  const [busy, setBusy] = useState(false)
  const undone = change.undoneAt !== null

  async function undo() {
    setBusy(true)
    try {
      const o = await undoAgentChange({ data: { changeId: change.id } })
      const m = outcomeMessage(o)
      const text = t(`agent.undo.${m.key}`, m.params)
      if (o.result === 'undone') toast.success(text)
      else if (o.result === 'error')
        toast.error(o.reason ? `${text}: ${o.reason}` : text)
      else toast.info(text)
    } catch (e) {
      toast.error(
        `${t('agent.undo.failed')}: ${e instanceof Error ? e.message : String(e)}`,
      )
    } finally {
      setBusy(false)
      refreshChanges()
    }
  }

  return (
    <li
      className="flex min-h-7 items-center gap-2"
      data-agent-change={change.id}
      data-undone={undone || undefined}
    >
      <span
        className={cn(
          'min-w-0 flex-1 truncate',
          undone && 'text-muted-foreground line-through',
        )}
        title={change.targetLabel}
      >
        {change.targetLabel || `${change.targetType} ${change.targetId}`}
      </span>
      {undone ? (
        <span className="shrink-0 text-muted-foreground">
          {t('agent.undo.undone')}
        </span>
      ) : !change.undoable ? (
        <span className="shrink-0 text-muted-foreground">
          {t('agent.undo.cantUndo')}
        </span>
      ) : (
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={undo}
          data-agent-undo={change.id}
        >
          <HugeiconsIcon
            icon={busy ? Loading03Icon : Undo02Icon}
            className={cn('size-3', busy && 'animate-spin')}
          />
          {t('agent.undo.button')}
        </Button>
      )}
    </li>
  )
}

function ChangesSection({ ids }: { ids: Array<number> }) {
  const { t } = useTranslation()
  const { changes } = useTimeline()
  const rows = ids
    .map((id) => changes.get(id))
    .filter((c): c is AgentChange => c !== undefined)
  if (rows.length === 0) return null
  return (
    <Section title={t('agent.details.changes')}>
      <ul className="space-y-0.5 text-xs" data-agent-changes>
        {rows.map((c) => (
          <ChangeLine key={c.id} change={c} />
        ))}
      </ul>
    </Section>
  )
}

export function UiView({
  ui,
  itemId,
  plainDiff,
}: {
  ui: ToolUi
  itemId: number
  plainDiff?: boolean
}) {
  const { t } = useTranslation()
  switch (ui.type) {
    case 'kv':
      return (
        <Section>
          <KvList entries={ui.entries} />
        </Section>
      )
    case 'table':
      return <TableView ui={ui} />
    case 'images':
      return <ImagesView ui={ui} itemId={itemId} />
    case 'screen':
      return (
        <Section>
          {ui.screen ? (
            <KvList entries={screenEntries(ui.screen)} />
          ) : (
            <p className="text-xs text-muted-foreground">
              {t('agent.details.noScreen')}
            </p>
          )}
        </Section>
      )
    case 'text':
      return (
        <Section>
          <Code>{ui.text}</Code>
        </Section>
      )
    case 'diff':
      return <DiffView ui={ui} plain={plainDiff} />
  }
}

export function AgentDetails({
  payload,
  status,
  itemId,
  hideIrreversible,
}: {
  itemId: number
  payload: ToolPayload
  status: AgentItemStatus
  /** The approval card shows the irreversible line itself */
  hideIrreversible?: boolean
}) {
  const { t } = useTranslation()
  const error = payload.error ?? (status === 'error' ? '' : undefined)
  // Write calls still waiting (or rejected) show their preview instead
  const ui = payload.ui ?? payload.approval?.preview.ui
  const irreversible =
    !hideIrreversible && payload.approval?.preview.irreversible
      ? payload.approval.preview.irreversibleReason
      : undefined
  const showInput = !ui || error !== undefined
  const input =
    payload.args === null
      ? payload.argsRaw
      : JSON.stringify(payload.args, null, 2)
  return (
    <div data-agent-details className="text-xs">
      {error !== undefined && (
        <Section title={t('agent.details.error')} tone="error">
          <Code>
            {(payload.errorCode && TOOL_ERROR_KEY[payload.errorCode]
              ? t(`agent.toolError.${TOOL_ERROR_KEY[payload.errorCode]}`)
              : error) || t('agent.row.failed')}
          </Code>
        </Section>
      )}
      {showInput && input && input !== '{}' && (
        <Section title={t('agent.details.input')}>
          <Code>{input}</Code>
        </Section>
      )}
      {payload.rejected && (
        <Section>
          <p className="text-xs text-muted-foreground">
            {t('agent.row.status.rejected')}
            {payload.rejected.reason
              ? ` · ${t('agent.details.rejectedReason', { reason: payload.rejected.reason })}`
              : ''}
          </p>
        </Section>
      )}
      {irreversible && !payload.changes?.length && (
        <Section tone="error">
          <p className="text-xs text-destructive">{irreversible}</p>
        </Section>
      )}
      {ui && (
        <UiView
          ui={ui}
          itemId={itemId}
          plainDiff={payload.display?.verb === 'delete'}
        />
      )}
      {payload.changes && payload.changes.length > 0 && (
        <ChangesSection ids={payload.changes} />
      )}
    </div>
  )
}
