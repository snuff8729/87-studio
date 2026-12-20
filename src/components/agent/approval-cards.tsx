/**
 * Approval and plan cards (spec §4.4, §4.5), pinned right above the composer:
 * one card per `awaiting` tool call of the session, oldest first. Title = the
 * row label + summary, body = the shared AgentDetails of the preview (max
 * 200px), then "How would you like to proceed?" with Reject / Apply (Delete
 * for delete-grade, Run for cost, Execute for plans). Irreversible changes
 * show a red line with the reason.
 */
import { useState } from 'react'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  BookOpen01Icon,
  Bookmark01Icon,
  Cancel01Icon,
  ChampionIcon,
  FlashIcon,
  Folder01Icon,
  Image01Icon,
  ImageCompositionIcon,
  Layers01Icon,
  Loading03Icon,
  PaintBrush01Icon,
  PuzzleIcon,
  TShirtIcon,
  Tick02Icon,
  UserIcon,
} from '@hugeicons/core-free-icons'
import { AgentDetails } from './agent-details'
import { ROW_ICONS } from './agent-row'
import { summaryText } from './timeline'
import { Markdown } from './markdown'
import type { AgentItem, PlanKind, PlanPayload } from '@/lib/agent/types'
import { buildRowDisplay } from '@/lib/agent/row-display'
import { approveAgentTool, rejectAgentTool } from '@/server/functions/agent'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

type ToolItem = Extract<AgentItem, { kind: 'tool' }>

const KIND_ICON: Record<PlanKind, typeof UserIcon> = {
  project: Folder01Icon,
  character: UserIcon,
  scene: Layers01Icon,
  bundle: BookOpen01Icon,
  style: PaintBrush01Icon,
  library: TShirtIcon,
  lora: PuzzleIcon,
  gallery: Image01Icon,
  quick: FlashIcon,
  reserve: Layers01Icon,
  reference: ImageCompositionIcon,
  bookmark: Bookmark01Icon,
  tournament: ChampionIcon,
}

/** Awaiting tool items of the session, oldest first. */
export function awaitingItems(items: Array<AgentItem>): Array<ToolItem> {
  return items
    .filter((i): i is ToolItem => i.kind === 'tool' && i.status === 'awaiting')
    .sort((a, b) => a.seq - b.seq)
}

function PlanBody({ plan }: { plan: PlanPayload }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-2 p-2.5 text-xs" data-agent-plan>
      {plan.summary && (
        <div className="text-[13px]">
          <Markdown text={plan.summary} />
        </div>
      )}
      <ol className="space-y-1">
        {plan.steps.map((s, i) => (
          <li
            key={i}
            className="flex min-w-0 items-start gap-2"
            data-agent-plan-step={s.kind}
          >
            <HugeiconsIcon
              icon={KIND_ICON[s.kind]}
              className="mt-0.5 size-3 shrink-0 text-muted-foreground"
              aria-label={t(`agent.plan.kind.${s.kind}`)}
            />
            <span className="shrink-0 font-medium">{s.target}</span>
            <span className="min-w-0 text-muted-foreground">
              {s.description}
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

function Card({ item }: { item: ToolItem }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null)
  const p = item.payload
  const plan = p.plan
  const d = buildRowDisplay(p, item.status)
  const preview = p.approval?.preview
  const irreversible = preview?.irreversible
    ? (preview.irreversibleReason ?? '')
    : null
  const label = plan
    ? t('agent.approval.planTitle')
    : d.labelKey === 'tool'
      ? (d.toolName ?? '')
      : t(`agent.row.label.${d.labelKey}`)
  const summary = plan
    ? t('agent.approval.planSteps', { n: plan.steps.length })
    : summaryText(d.parts, t)
  const confirmLabel = plan
    ? t('agent.approval.execute')
    : p.grade === 'delete'
      ? t('agent.approval.delete')
      : p.grade === 'cost'
        ? t('agent.approval.run')
        : t('agent.approval.apply')

  async function decide(kind: 'approve' | 'reject') {
    setBusy(kind)
    try {
      const data = { sessionId: item.sessionId, itemId: item.id }
      if (kind === 'approve') await approveAgentTool({ data })
      else await rejectAgentTool({ data })
    } catch {
      toast.error(t('agent.approval.failed'))
      setBusy(null)
    }
    // On success the card disappears when the item leaves `awaiting`
  }

  return (
    <div
      className="overflow-hidden rounded-lg border bg-card shadow-sm"
      data-agent-approval={item.id}
      data-agent-plan-card={plan ? '' : undefined}
    >
      <div className="flex h-8 min-w-0 items-center gap-2 border-b px-2.5 text-[13px]">
        <HugeiconsIcon
          icon={ROW_ICONS[d.icon]}
          className="size-3 shrink-0 text-muted-foreground"
        />
        <span className="shrink-0 font-medium">{label}</span>
        {summary && (
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {summary}
          </span>
        )}
      </div>
      <div className="max-h-[200px] overflow-auto bg-muted/20">
        {plan ? (
          <PlanBody plan={plan} />
        ) : (
          <AgentDetails
            payload={p}
            status={item.status}
            itemId={item.id}
            hideIrreversible
          />
        )}
      </div>
      {!!p.approval?.refreshed && (
        <div
          className="border-t bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-300"
          data-agent-refreshed
        >
          {t('agent.approval.refreshed')}
        </div>
      )}
      {irreversible !== null && (
        <div
          className="border-t bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive"
          data-agent-irreversible
        >
          {irreversible || t('agent.undo.cantUndo')}
        </div>
      )}
      <div className="flex items-center gap-2 border-t px-2.5 py-1.5">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {t('agent.approval.question')}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={busy !== null}
          onClick={() => void decide('reject')}
          data-agent-reject
        >
          <HugeiconsIcon
            icon={busy === 'reject' ? Loading03Icon : Cancel01Icon}
            className={cn('size-3.5', busy === 'reject' && 'animate-spin')}
          />
          {t('agent.approval.reject')}
        </Button>
        <Button
          size="sm"
          variant={p.grade === 'delete' ? 'destructive' : 'default'}
          disabled={busy !== null}
          onClick={() => void decide('approve')}
          data-agent-approve
        >
          <HugeiconsIcon
            icon={busy === 'approve' ? Loading03Icon : Tick02Icon}
            className={cn('size-3.5', busy === 'approve' && 'animate-spin')}
          />
          {confirmLabel}
        </Button>
      </div>
    </div>
  )
}

export function ApprovalCards({ items }: { items: Array<AgentItem> }) {
  const { t } = useTranslation()
  const pending = awaitingItems(items)
  if (pending.length === 0) return null
  return (
    <div
      role="region"
      aria-label={t('agent.approval.region')}
      className="flex max-h-[60%] shrink-0 flex-col gap-2 overflow-y-auto px-3 pt-2"
      data-agent-approvals
    >
      {pending.map((i) => (
        <Card key={`${i.id}:${i.payload.approval?.refreshed ?? 0}`} item={i} />
      ))}
    </div>
  )
}
