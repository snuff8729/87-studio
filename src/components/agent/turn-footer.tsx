/**
 * Fixed-height (24px) turn footer so rows above never jump (spec §4.3):
 * running = dots + elapsed m:ss; suspended on a card = "Waiting for you";
 * done = "Worked for …" (hover = time) + copy.
 */
import { useEffect, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { Copy01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { clock, durationParts } from '@/lib/agent/format'
import { useTranslation } from '@/lib/i18n'

export function TurnFooter({
  running,
  waiting,
  startMs,
  endMs,
  copyText,
}: {
  running: boolean
  /** The turn is suspended on an approval / plan card */
  waiting?: boolean
  startMs: number
  endMs: number
  copyText: string
}) {
  const { t } = useTranslation()
  const [now, setNow] = useState(() => Date.now())
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [running])

  const valid = Number.isFinite(startMs)
  let body: React.ReactNode = null
  if (running) {
    body = (
      <>
        <span className="flex items-center gap-0.5" aria-hidden>
          <span className="agent-dot size-1 rounded-full bg-muted-foreground" />
          <span className="agent-dot size-1 rounded-full bg-muted-foreground" />
          <span className="agent-dot size-1 rounded-full bg-muted-foreground" />
        </span>
        {valid && (
          <span className="tabular-nums">
            {clock(Math.max(0, now - startMs))}
          </span>
        )}
      </>
    )
  } else if (waiting) {
    body = <span data-agent-waiting>{t('agent.footer.waiting')}</span>
  } else if (valid && Number.isFinite(endMs)) {
    const d = durationParts(endMs - startMs)
    const dur =
      d.m > 0
        ? t('agent.duration.ms', { m: d.m, s: d.s })
        : t('agent.duration.s', { s: d.s })
    body = (
      <>
        <span title={new Date(endMs).toLocaleString()} data-agent-worked>
          {t('agent.footer.worked', { t: dur })}
        </span>
        {copyText && (
          <button
            type="button"
            aria-label={t('agent.footer.copy')}
            title={copied ? t('agent.footer.copied') : t('agent.footer.copy')}
            data-agent-copy
            onClick={() => {
              void navigator.clipboard?.writeText(copyText).then(() => {
                setCopied(true)
                setTimeout(() => setCopied(false), 1200)
              })
            }}
            className="rounded p-0.5 text-muted-foreground opacity-60 transition-opacity hover:text-foreground hover:opacity-100"
          >
            <HugeiconsIcon
              icon={copied ? Tick02Icon : Copy01Icon}
              className="size-3.5"
            />
          </button>
        )}
      </>
    )
  }
  return (
    <div
      data-agent-turn-footer={
        running ? 'running' : waiting ? 'waiting' : 'done'
      }
      className="flex h-6 items-center gap-2 px-1.5 text-xs text-muted-foreground"
    >
      {body}
    </div>
  )
}
