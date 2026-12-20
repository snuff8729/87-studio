/**
 * Context usage ring (spec §4.6): muted < 70%, warning 70–90%, destructive
 * > 90%. Popover: "n% used · used / max tokens" + [Compact].
 */
import { ringLevel } from '@/lib/agent/context'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const R = 7
const C = 2 * Math.PI * R

export function ContextRing({
  used,
  max,
  onCompact,
  compactDisabled,
}: {
  used: number
  max: number
  onCompact: () => void
  compactDisabled: boolean
}) {
  const { t, locale } = useTranslation()
  const ratio = max > 0 ? Math.min(used / max, 1) : 0
  const level = ringLevel(used, max)
  const pct = Math.round(ratio * 100)
  const fmt = (n: number) => n.toLocaleString(locale)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${t('agent.ring.label')} ${t('agent.ring.used', { pct })}`}
          title={t('agent.ring.used', { pct })}
          data-agent-ring={level}
          data-pct={pct}
          className="grid size-7 place-items-center rounded-md hover:bg-muted"
        >
          <svg viewBox="0 0 18 18" className="size-[18px] -rotate-90">
            <circle
              cx="9"
              cy="9"
              r={R}
              fill="none"
              strokeWidth="2"
              className="stroke-border"
            />
            <circle
              cx="9"
              cy="9"
              r={R}
              fill="none"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={`${C * ratio} ${C}`}
              className={cn(
                level === 'danger'
                  ? 'stroke-destructive'
                  : level === 'warn'
                    ? 'stroke-amber-400'
                    : 'stroke-muted-foreground',
              )}
            />
          </svg>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        className="w-60 p-3"
        data-agent-ring-popover
      >
        <p className="text-sm font-medium">{t('agent.ring.used', { pct })}</p>
        <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
          {t('agent.ring.tokens', { used: fmt(used), max: fmt(max) })}
        </p>
        <p className="mt-2 text-xs text-muted-foreground">
          {t('agent.ring.autoHint')}
        </p>
        <Button
          size="sm"
          variant="outline"
          className="mt-3 w-full"
          disabled={compactDisabled}
          onClick={onCompact}
          data-agent-ring-compact
        >
          {t('agent.ring.compact')}
        </Button>
      </PopoverContent>
    </Popover>
  )
}
