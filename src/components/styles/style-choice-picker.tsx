import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Add01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  PaintBrush02Icon,
} from '@hugeicons/core-free-icons'
import { useStyles } from './use-styles'
import type { StyleListItem } from './use-styles'
import type { StyleChoice, StyleChoiceMode, StylePick } from '@/lib/styles'
import { NO_STYLE } from '@/lib/styles'
import { Segmented } from '@/components/common/segmented'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** Style thumbnail (chosen image → uploaded preview) or an icon tile. */
export function StyleThumb({
  url,
  className,
}: {
  url: string | null | undefined
  className?: string
}) {
  return (
    <span
      className={cn(
        'flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-secondary/60',
        className,
      )}
    >
      {url ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          className="size-full object-cover"
        />
      ) : (
        <HugeiconsIcon
          icon={PaintBrush02Icon}
          className="size-1/2 text-muted-foreground/60"
        />
      )}
    </span>
  )
}

/** Row subtitle: settings summary · LoRA count. */
export function useStyleRowSummary() {
  const { t } = useTranslation()
  return (s: StyleListItem) =>
    [
      s.summary,
      s.loras.length > 0
        ? t('styleChoice.loraCount', { count: s.loras.length })
        : '',
    ]
      .filter(Boolean)
      .join(' · ') || t('styleChoice.promptOnly')
}

/**
 * Style choice: 없음 / 하나 / 여러 개. Single = Select (thumbnail · name ·
 * summary) + ↗ open the style; multi = chips in add order + ＋ search, and
 * 랜덤 / 순서대로. A mode without a style yet is kept locally (stored as none).
 */
export function StyleChoicePicker({
  value,
  onChange,
  className,
}: {
  value: StyleChoice
  onChange: (next: StyleChoice) => void
  className?: string
}) {
  const { t } = useTranslation()
  const { data: list, isLoading } = useStyles()
  const styles = list ?? []
  const byId = new Map(styles.map((s) => [s.id, s]))
  const rowSummary = useStyleRowSummary()

  // "하나"/"여러 개" picked before any style: shown, stored as none
  const [mode, setMode] = useState<StyleChoiceMode>(value.mode)
  useEffect(() => {
    if (value.mode !== 'none') setMode(value.mode)
  }, [value.mode])

  const ids = value.mode === mode ? value.ids : []
  const pick: StylePick = value.pick

  function emit(nextMode: StyleChoiceMode, nextIds: Array<number>, p = pick) {
    if (nextMode === 'none' || nextIds.length === 0) {
      onChange({ ...NO_STYLE, pick: p })
      return
    }
    onChange({
      mode: nextMode,
      ids: nextMode === 'single' ? nextIds.slice(0, 1) : nextIds,
      pick: p,
    })
  }

  function changeMode(next: StyleChoiceMode) {
    setMode(next)
    // keep the chosen styles when switching between single and multi
    const keep = value.mode === 'none' ? [] : value.ids
    emit(next, next === 'single' ? keep.slice(0, 1) : keep)
  }

  const [addOpen, setAddOpen] = useState(false)
  const noStyles = !isLoading && styles.length === 0

  return (
    <div className={cn('space-y-2', className)} data-style-choice={mode}>
      <Segmented
        value={mode}
        options={[
          { value: 'none', label: t('styleChoice.none') },
          { value: 'single', label: t('styleChoice.single') },
          { value: 'multi', label: t('styleChoice.multi') },
        ]}
        onChange={changeMode}
        label={t('styleChoice.title')}
        className="w-full"
      />

      {mode !== 'none' && noStyles && (
        <p
          className="rounded-md border border-dashed px-3 py-2.5 text-xs text-muted-foreground"
          data-style-empty
        >
          {t('styleChoice.empty')}{' '}
          <Link
            to="/styles"
            search={{ style: undefined, imageDetail: undefined }}
            className="text-primary underline-offset-4 hover:underline"
          >
            {t('styleChoice.openStyles')}
          </Link>
        </p>
      )}

      {mode === 'single' && !noStyles && (
        <div className="flex items-center gap-1.5">
          <Select
            value={ids[0] != null ? String(ids[0]) : ''}
            onValueChange={(v) => emit('single', [Number(v)])}
          >
            <SelectTrigger
              className="h-10 min-w-0 flex-1 text-sm"
              data-style-select
            >
              <SelectValue placeholder={t('styleChoice.choose')} />
            </SelectTrigger>
            <SelectContent>
              {styles.map((s) => (
                <SelectItem
                  key={s.id}
                  value={String(s.id)}
                  data-style-option={s.id}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <StyleThumb url={s.thumbUrl} className="size-7" />
                    <span className="min-w-0 text-left">
                      <span className="block truncate text-sm">{s.name}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {rowSummary(s)}
                      </span>
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {ids[0] != null && byId.has(ids[0]) && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  asChild
                  aria-label={t('styleChoice.open')}
                >
                  <Link
                    to="/styles"
                    search={{ style: ids[0], imageDetail: undefined }}
                    data-style-open
                  >
                    <HugeiconsIcon icon={ArrowUpRight01Icon} />
                  </Link>
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('styleChoice.open')}</TooltipContent>
            </Tooltip>
          )}
        </div>
      )}

      {mode === 'multi' && !noStyles && (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            {ids.map((id) => {
              const s = byId.get(id)
              return (
                <span
                  key={id}
                  data-style-chip={id}
                  className={cn(
                    'inline-flex h-7 max-w-full items-center gap-1 rounded-md border border-primary/30 bg-primary/10 pr-0.5 pl-1 text-xs',
                    !s && 'opacity-60',
                  )}
                >
                  <StyleThumb url={s?.thumbUrl} className="size-5 rounded" />
                  <span className="max-w-36 truncate" title={s?.name}>
                    {s?.name ?? t('styleChoice.deleted')}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      emit(
                        'multi',
                        ids.filter((x) => x !== id),
                      )
                    }
                    className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-primary/15 hover:text-foreground"
                    aria-label={t('styleChoice.remove', {
                      name: s?.name ?? String(id),
                    })}
                    data-style-chip-remove={id}
                  >
                    <HugeiconsIcon icon={Cancel01Icon} className="size-3" />
                  </button>
                </span>
              )
            })}
            <Popover open={addOpen} onOpenChange={setAddOpen}>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  size="xs"
                  data-style-add
                  aria-label={t('styleChoice.add')}
                >
                  <HugeiconsIcon icon={Add01Icon} />
                  {ids.length === 0 && t('styleChoice.add')}
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-72 p-0"
                data-block-shortcuts
                data-style-picker
              >
                <Command>
                  <CommandInput placeholder={t('styleChoice.search')} />
                  <CommandList className="max-h-72">
                    <CommandEmpty>{t('styleChoice.noResults')}</CommandEmpty>
                    {styles.map((s) => {
                      const added = ids.includes(s.id)
                      return (
                        <CommandItem
                          key={s.id}
                          value={`${s.name} #${s.id}`}
                          disabled={added}
                          data-style-option={s.id}
                          onSelect={() => {
                            emit('multi', [...ids, s.id])
                            setAddOpen(false)
                          }}
                          className="gap-2"
                        >
                          <StyleThumb url={s.thumbUrl} className="size-7" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm">
                              {s.name}
                            </span>
                            <span className="block truncate text-[11px] text-muted-foreground">
                              {added
                                ? t('styleChoice.alreadyAdded')
                                : rowSummary(s)}
                            </span>
                          </span>
                        </CommandItem>
                      )
                    })}
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
          </div>
          <div className="flex items-center gap-2" data-style-pick={pick}>
            <span className="text-xs text-muted-foreground">
              {t('styleChoice.perImage')}
            </span>
            <Segmented
              value={pick}
              options={[
                { value: 'random', label: t('styleChoice.random') },
                { value: 'sequential', label: t('styleChoice.sequential') },
              ]}
              onChange={(p) => emit('multi', ids, p)}
              label={t('styleChoice.perImage')}
              className="flex-1"
            />
          </div>
        </>
      )}
    </div>
  )
}
