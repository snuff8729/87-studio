import { HugeiconsIcon } from '@hugeicons/react'
import {
  Alert02Icon,
  Cancel01Icon,
  Tick02Icon,
  WifiDisconnected02Icon,
} from '@hugeicons/core-free-icons'
import { issueLines } from './use-comfy'
import type { WorkflowIssue, WorkflowStatus } from '@/lib/comfy-types'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/**
 * Workflow status (spec §2.3): ✓ 정상 · ⚠ <first issue> · ✕ 파일 없음 ·
 * grey "ComfyUI 연결 안 됨 — 파일 검사만 함" (offline, file checks ok).
 * The full issue list is the tooltip; rows that need it show `IssueList`.
 */
export function WorkflowStatusBadge({
  status,
  offline,
  issues,
  className,
  ...rest
}: {
  status: WorkflowStatus
  offline: boolean
  issues: ReadonlyArray<WorkflowIssue>
  className?: string
} & Omit<React.ComponentProps<'span'>, 'children'>) {
  const { t } = useTranslation()
  const lines = issueLines(issues, t)
  let icon = Tick02Icon
  let label = t('comfy.status.ok')
  let tone = 'text-emerald-400'
  if (status === 'missingFile') {
    icon = Cancel01Icon
    label = t('comfy.status.missingFile')
    tone = 'text-destructive'
  } else if (status !== 'ok') {
    icon = Alert02Icon
    label = lines[0] ?? status
    tone = 'text-amber-400'
  } else if (lines.length > 0) {
    // warnings only (missing combo values): not blocking
    icon = Alert02Icon
    label = t('comfy.status.warn', { reason: lines[0] })
    tone = 'text-amber-400'
  } else if (offline) {
    icon = WifiDisconnected02Icon
    label = t('comfy.status.offline')
    tone = 'text-muted-foreground'
  }
  return (
    <span
      data-status={status}
      data-warn={status === 'ok' && lines.length > 0 ? '' : undefined}
      data-offline={offline ? '' : undefined}
      title={lines.length > 1 ? lines.join('\n') : label}
      className={cn(
        'inline-flex min-w-0 items-center gap-1 text-xs',
        tone,
        className,
      )}
      {...rest}
    >
      <HugeiconsIcon icon={icon} className="size-3.5 shrink-0" />
      <span className="truncate">{label}</span>
    </span>
  )
}

/**
 * Issue lines (max 5 + "외 N개") under a row/result. `warn` = an ok
 * workflow's warnings (amber, "경고" + a not-blocking hint).
 */
export function IssueList({
  issues,
  warn = false,
  className,
}: {
  issues: ReadonlyArray<WorkflowIssue>
  warn?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const lines = issueLines(issues, t)
  if (!lines.length) return null
  const list = (
    <ul
      data-comfy-issues
      data-comfy-warn={warn ? '' : undefined}
      className={cn(
        'space-y-0.5 text-xs',
        warn ? 'text-amber-400/90' : 'text-muted-foreground',
        !warn && className,
      )}
    >
      {lines.map((l) => (
        <li key={l} className="break-words">
          · {l}
        </li>
      ))}
    </ul>
  )
  if (!warn) return list
  return (
    <div className={cn('space-y-0.5', className)}>
      {list}
      <p className="text-xs text-muted-foreground">{t('comfy.warnHint')}</p>
    </div>
  )
}
