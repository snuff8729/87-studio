import type { SessionDot as Dot } from '@/lib/agent/session-dot'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const COLORS: Record<Dot, string> = {
  'needs-input': 'bg-amber-400',
  failed: 'bg-destructive',
  running: 'bg-sky-400',
  unseen: 'bg-emerald-400',
}

/** Session status dot (spec §4.2): 🟠 needs input · 🔴 failed · 🔵 working (ring) · 🟢 not seen. */
export function SessionDot({
  dot,
  className,
}: {
  dot: Dot | null
  className?: string
}) {
  const { t } = useTranslation()
  if (!dot) return <span className={cn('size-2 shrink-0', className)} />
  const label = t(`agent.dot.${dot === 'needs-input' ? 'needsInput' : dot}`)
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-session-dot={dot}
      className={cn('relative flex size-2 shrink-0', className)}
    >
      {dot === 'running' && (
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-sky-400/70" />
      )}
      <span
        className={cn('relative inline-flex size-2 rounded-full', COLORS[dot])}
      />
    </span>
  )
}
