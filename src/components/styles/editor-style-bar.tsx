import { useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowDown01Icon,
  PaintBrush02Icon,
} from '@hugeicons/core-free-icons'
import { StyleChoicePicker } from './style-choice-picker'
import { StyleThumb } from './style-thumb'
import { useStyleMap, useStyleSummary } from './use-styles'
import type { StyleChoice } from '@/lib/styles'
import type { StyleEngine } from '@/lib/style-bundles'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/**
 * Compact 1-row style strip shown at the top of Prompt tabs (Workspace &
 * Quick Generate) so the active Art Direction is always visible and 1 click
 * away without switching to the Params tab.
 */
export function EditorStyleBar({
  value,
  onChange,
  engine,
}: {
  value: StyleChoice
  onChange: (next: StyleChoice) => void
  engine: StyleEngine
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const styleMap = useStyleMap()
  const summary = useStyleSummary()

  const active = value.mode !== 'none' && value.ids.length > 0
  const firstStyle = active ? styleMap.get(value.ids[0]) : undefined
  const label = active ? summary(value) || t('styleChoice.deleted') : t('styleChoice.none')

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-editor-style-bar
          className={cn(
            'flex h-9 w-full items-center gap-2 rounded-lg border px-2.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            active
              ? 'border-primary/30 bg-primary/10 hover:bg-primary/15'
              : 'border-border/70 bg-card/40 text-muted-foreground hover:bg-accent/50 hover:text-foreground',
          )}
        >
          {firstStyle ? (
            <StyleThumb url={firstStyle.thumbUrl} className="size-5 rounded" />
          ) : (
            <HugeiconsIcon
              icon={PaintBrush02Icon}
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          )}
          <span className="shrink-0 font-medium text-muted-foreground">
            {t('styleChoice.title')}
          </span>
          <span
            className={cn(
              'min-w-0 flex-1 truncate font-medium',
              active ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            {label}
          </span>
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[min(20rem,calc(100vw-2rem))] space-y-2 p-3"
        data-block-shortcuts
      >
        <div className="text-xs font-medium text-muted-foreground">
          {t('styleChoice.title')}
        </div>
        <StyleChoicePicker
          value={value}
          onChange={(next) => onChange(next)}
          engine={engine}
        />
      </PopoverContent>
    </Popover>
  )
}
