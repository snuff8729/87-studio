import { HugeiconsIcon } from '@hugeicons/react'
import { MagicWand01Icon } from '@hugeicons/core-free-icons'
import type { AssetPostprocessConfig } from '@/lib/postprocess'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { hasActivePostprocess } from '@/lib/postprocess'

/**
 * Header action button for Workspace & Quick Generate (design-rules §1 & §3):
 * quiet when OFF, soft `--primary` tint when auto background removal or outline is ON.
 */
export function PostprocessHeaderButton({
  config,
  onClick,
}: {
  config: AssetPostprocessConfig
  onClick: () => void
}) {
  const { t } = useTranslation()
  const active = hasActivePostprocess(config)
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={onClick}
      title={t('postprocess.title')}
      aria-label={t('postprocess.title')}
      className={cn(
        active &&
          'bg-primary/15 text-foreground border border-primary/30 hover:bg-primary/20',
      )}
      data-postprocess-button
      data-active={active ? 'true' : 'false'}
    >
      <HugeiconsIcon
        icon={MagicWand01Icon}
        className={cn('size-4', active && 'text-primary')}
      />
      <span className="hidden sm:inline">{t('postprocess.button')}</span>
    </Button>
  )
}

/**
 * Compact summary row shown at the bottom of ParameterForm (A-plan):
 * shows active state at a glance and opens the full dialog with live preview.
 */
export function PostprocessSummary({
  config,
  onOpen,
}: {
  config: AssetPostprocessConfig
  onOpen: () => void
}) {
  const { t } = useTranslation()
  const active = hasActivePostprocess(config)
  const parts: Array<string> = []
  if (config.autoRemoveBackground) parts.push(t('postprocess.summaryAutoBg'))
  if (config.outline.enabled) {
    parts.push(
      t('postprocess.summaryOutline', {
        color: config.outline.color,
        width: config.outline.width,
      }),
    )
  }

  return (
    <div
      className={cn(
        'flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5',
        active
          ? 'border-primary/30 bg-primary/10'
          : 'border-border bg-secondary/30',
      )}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <HugeiconsIcon
            icon={MagicWand01Icon}
            className={cn('size-4 shrink-0', active && 'text-primary')}
          />
          <span>{t('postprocess.summaryTitle')}</span>
        </div>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {active ? parts.join(' · ') : t('postprocess.summaryOff')}
        </p>
      </div>
      <Button
        type="button"
        size="sm"
        variant={active ? 'secondary' : 'outline'}
        className="h-7 shrink-0 text-xs"
        onClick={onOpen}
      >
        {t('postprocess.configure')}
      </Button>
    </div>
  )
}
