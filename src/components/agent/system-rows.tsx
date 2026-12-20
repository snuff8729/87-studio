/** System events: divider lines (compaction, interruption) and notice banners. */
import { useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Alert02Icon,
  AlertCircleIcon,
  InformationCircleIcon,
  ScissorIcon,
} from '@hugeicons/core-free-icons'
import type {
  AgentItem,
  DividerPayload,
  NoticePayload,
} from '@/lib/agent/types'
import type { TranslationKeys } from '@/lib/i18n'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const DIVIDER_KEY: Record<DividerPayload['kind'], TranslationKeys> = {
  'compact-auto': 'agent.divider.compactAuto',
  'compact-manual': 'agent.divider.compactManual',
  compacting: 'agent.divider.compacting',
  interrupted: 'agent.divider.interrupted',
  'model-switch': 'agent.divider.modelSwitch',
  'mode-switch': 'agent.divider.modeSwitch',
}

export function DividerRow({
  item,
}: {
  item: Extract<AgentItem, { kind: 'divider' }>
}) {
  const { t } = useTranslation()
  const kind = item.payload.kind
  const busy = kind === 'compacting' && item.status === 'running'
  const isCompact =
    kind !== 'interrupted' && kind !== 'model-switch' && kind !== 'mode-switch'
  return (
    <div
      data-agent-divider={kind}
      data-status={item.status}
      className="flex items-center gap-2 py-1.5 text-xs text-muted-foreground"
    >
      <span className="h-px flex-1 bg-border" />
      {busy ? (
        <span className="size-3 animate-spin rounded-full border border-muted-foreground/40 border-t-muted-foreground" />
      ) : (
        isCompact && <HugeiconsIcon icon={ScissorIcon} className="size-3" />
      )}
      <span className={cn(busy && 'agent-shimmer')}>
        {item.payload.kind === 'model-switch'
          ? t(DIVIDER_KEY[kind], {
              from: item.payload.from,
              to: item.payload.to,
            })
          : item.payload.kind === 'mode-switch'
            ? t(DIVIDER_KEY[kind], {
                from: t(`agent.mode.${item.payload.from}.label`),
                to: t(`agent.mode.${item.payload.to}.label`),
              })
            : t(DIVIDER_KEY[kind])}
      </span>
      <span className="h-px flex-1 bg-border" />
    </div>
  )
}

const NOTICE_KEY: Record<string, TranslationKeys> = {
  network: 'agent.notice.network',
  auth: 'agent.notice.auth',
  'not-found': 'agent.notice.notFound',
  context: 'agent.notice.context',
  'no-tools': 'agent.notice.noTools',
  other: 'agent.notice.other',
  'not-configured': 'agent.notice.notConfigured',
  interrupted: 'agent.notice.interrupted',
  'max-rounds': 'agent.notice.maxRounds',
  'compact-failed': 'agent.notice.compactFailed',
  'effort-unsupported': 'agent.notice.effortUnsupported',
  undo: 'agent.notice.undo',
  rejected: 'agent.notice.rejected',
  'no-tab': 'agent.notice.noTab',
}

/** Sentence for a notice code; the raw server text stays as a detail line. */
export function noticeText(
  p: NoticePayload,
  t: ReturnType<typeof useTranslation>['t'],
): { title: string; detail?: string } {
  const key = NOTICE_KEY[p.code]
  if (!key) return { title: p.text || p.code }
  if (p.code === 'network') return { title: t(key, { detail: p.text }) }
  if (p.code === 'max-rounds') return { title: t(key, { n: p.text || '40' }) }
  const detail =
    p.code === 'auth' ||
    p.code === 'not-found' ||
    p.code === 'context' ||
    p.code === 'no-tools' ||
    p.code === 'other'
      ? p.text || undefined
      : undefined
  return { title: t(key), detail }
}

export function NoticeRow({
  item,
  onRetry,
}: {
  item: Extract<AgentItem, { kind: 'notice' }>
  onRetry?: (userSeq: number) => Promise<void>
}) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const p = item.payload
  const { title, detail } = noticeText(p, t)
  const icon =
    p.level === 'error'
      ? AlertCircleIcon
      : p.level === 'warning'
        ? Alert02Icon
        : InformationCircleIcon
  return (
    <div
      data-agent-notice={p.code}
      data-level={p.level}
      className={cn(
        'my-1 flex items-start gap-2 rounded-md border px-2.5 py-2 text-[13px]',
        p.level === 'error'
          ? 'border-destructive/30 bg-destructive/5'
          : 'border-border bg-muted/30',
      )}
    >
      <HugeiconsIcon
        icon={icon}
        className={cn(
          'mt-0.5 size-3.5 shrink-0',
          p.level === 'error'
            ? 'text-destructive'
            : p.level === 'warning'
              ? 'text-amber-400'
              : 'text-muted-foreground',
        )}
      />
      <div className="min-w-0 flex-1 select-text">
        <p className="break-words text-foreground">{title}</p>
        {detail && (
          <p className="mt-0.5 line-clamp-3 font-mono text-xs break-all text-muted-foreground">
            {detail}
          </p>
        )}
      </div>
      {p.retryUserSeq != null && onRetry && (
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          data-agent-retry
          onClick={() => {
            setBusy(true)
            void onRetry(p.retryUserSeq as number).finally(() => setBusy(false))
          }}
        >
          {t('agent.notice.retry')}
        </Button>
      )}
    </div>
  )
}
