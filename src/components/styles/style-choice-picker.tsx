import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Add01Icon,
  Alert02Icon,
  ArrowDown01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  PaintBrush02Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { StyleThumb } from './style-thumb'
import { useStyles } from './use-styles'
import type { StyleListItem } from './use-styles'
import type { StyleChoice, StylePick } from '@/lib/styles'
import type { StyleEngine } from '@/lib/style-bundles'
import { NO_STYLE, otherEngineIds, stylesForEngine } from '@/lib/styles'
import { Segmented } from '@/components/common/segmented'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Command,
  CommandEmpty,
  CommandGroup,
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

const ENGINE_LABEL: Record<StyleEngine, string> = {
  nai: 'NovelAI',
  comfyui: 'ComfyUI',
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

export type StyleChoiceChange = { explicit: boolean }

/**
 * Unified 0 / 1 / N style picker:
 * - 0 selected → compact trigger ("Select style…") opening a searchable
 *   thumbnail Command popover.
 * - 1 selected → thumbnail card (click to swap) + ↗ open + ✕ clear, plus a
 *   "+ Add style" button to enter multi-style rotation.
 * - 2+ selected → thumbnail chips + "+" add button + automatic
 *   [Random | Sequential] per-image toggle.
 *
 * Eliminates the redundant 3-way mode switch (`none | single | multi`) while
 * storing the exact same `StyleChoice` shape.
 */
export function StyleChoicePicker({
  value,
  onChange,
  engine,
  className,
}: {
  value: StyleChoice
  onChange: (next: StyleChoice, change: StyleChoiceChange) => void
  /** The engine the choice is used with (project / Quick Params) */
  engine: StyleEngine
  className?: string
}) {
  const { t } = useTranslation()
  const { data: list, isLoading } = useStyles()
  const allStyles = list ?? []
  const byId = new Map(allStyles.map((s) => [s.id, s]))
  const styles = stylesForEngine(allStyles, engine)
  const otherIds = new Set(
    otherEngineIds(value, (id) => byId.get(id)?.engine, engine),
  )
  const otherHint = (id: number) =>
    t('styleChoice.otherEngineHint', {
      engine: ENGINE_LABEL[byId.get(id)?.engine ?? 'nai'],
    })
  const rowSummary = useStyleRowSummary()

  const ids = value.mode === 'none' ? [] : value.ids
  const pick: StylePick = value.pick
  const mode = ids.length === 0 ? 'none' : ids.length === 1 ? 'single' : 'multi'

  const [swapOpen, setSwapOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)

  function emit(nextIds: Array<number>, p: StylePick = pick) {
    if (nextIds.length === 0) {
      onChange({ ...NO_STYLE, pick: p }, { explicit: true })
      return
    }
    if (nextIds.length === 1) {
      onChange(
        { mode: 'single', ids: nextIds, pick: p },
        { explicit: true },
      )
      return
    }
    onChange({ mode: 'multi', ids: nextIds, pick: p }, { explicit: true })
  }

  const noStyles =
    !isLoading && styles.length === 0 && ids.every((id) => !otherIds.has(id))

  const singleId = ids.length === 1 ? ids[0] : undefined
  const singleStyle = singleId != null ? byId.get(singleId) : undefined
  const singleDeleted =
    singleId != null && !isLoading && !byId.has(singleId)
  const singleOther = singleId != null && otherIds.has(singleId)

  const renderCommandList = (
    onPick: (id: number) => void,
    opts?: { selectedIds?: Array<number>; disableAdded?: boolean; allowClear?: boolean },
  ) => (
    <Command>
      <CommandInput placeholder={t('styleChoice.search')} />
      <CommandList className="max-h-72">
        <CommandEmpty>{t('styleChoice.noResults')}</CommandEmpty>
        {opts?.allowClear && (
          <CommandGroup>
            <CommandItem
              value="__none__"
              onSelect={() => {
                emit([])
                setSwapOpen(false)
              }}
              className="gap-2 text-muted-foreground"
            >
              <span className="flex size-7 items-center justify-center rounded-md border border-dashed border-border">
                <HugeiconsIcon icon={Cancel01Icon} className="size-3.5" />
              </span>
              <span className="flex-1 text-sm">{t('styleChoice.none')}</span>
              {ids.length === 0 && (
                <HugeiconsIcon icon={Tick02Icon} className="size-4" />
              )}
            </CommandItem>
          </CommandGroup>
        )}
        <CommandGroup>
          {styles.map((s) => {
            const added = opts?.selectedIds?.includes(s.id) ?? false
            return (
              <CommandItem
                key={s.id}
                value={`${s.name} #${s.id}`}
                disabled={opts?.disableAdded && added}
                data-style-option={s.id}
                onSelect={() => onPick(s.id)}
                className="gap-2"
              >
                <StyleThumb url={s.thumbUrl} className="size-7" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{s.name}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {opts?.disableAdded && added
                      ? t('styleChoice.alreadyAdded')
                      : rowSummary(s)}
                  </span>
                </span>
                {added && !opts?.disableAdded && (
                  <HugeiconsIcon icon={Tick02Icon} className="size-4 shrink-0" />
                )}
              </CommandItem>
            )
          })}
        </CommandGroup>
      </CommandList>
    </Command>
  )

  return (
    <div className={cn('space-y-2', className)} data-style-choice={mode}>
      {noStyles ? (
        <p
          className="rounded-md border border-dashed px-3 py-2.5 text-xs text-muted-foreground"
          data-style-empty
        >
          {allStyles.length > 0
            ? t('styleChoice.noneForEngine', { engine: ENGINE_LABEL[engine] })
            : t('styleChoice.empty')}{' '}
          <Link
            to="/styles"
            search={{ style: undefined, imageDetail: undefined }}
            className="text-primary underline-offset-4 hover:underline"
          >
            {t('styleChoice.openStyles')}
          </Link>
        </p>
      ) : mode === 'none' ? (
        <Popover open={swapOpen} onOpenChange={setSwapOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-style-select
              className="flex h-9 w-full items-center gap-2 rounded-lg border border-dashed border-border bg-input/20 px-2.5 text-left text-sm text-muted-foreground transition-colors hover:border-border/80 hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <HugeiconsIcon
                icon={PaintBrush02Icon}
                className="size-4 shrink-0 opacity-60"
              />
              <span className="min-w-0 flex-1 truncate">
                {t('ux.stylePickPlaceholder')}
              </span>
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                className="size-3.5 shrink-0 opacity-60"
              />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-72 p-0"
            data-block-shortcuts
            data-style-picker
          >
            {renderCommandList((id) => {
              emit([id])
              setSwapOpen(false)
            })}
          </PopoverContent>
        </Popover>
      ) : mode === 'single' && singleId != null ? (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1">
            <Popover open={swapOpen} onOpenChange={setSwapOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  data-style-select
                  data-style-deleted={singleDeleted ? singleId : undefined}
                  data-style-other-engine={singleOther ? singleId : undefined}
                  className={cn(
                    'flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    singleOther
                      ? 'border-dashed border-amber-400/50 text-muted-foreground'
                      : 'border-primary/30 bg-primary/10',
                  )}
                >
                  <StyleThumb
                    url={singleStyle?.thumbUrl}
                    className={cn(
                      'size-8 rounded-md',
                      (singleDeleted || singleOther) && 'opacity-50',
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {singleStyle?.name ?? t('styleChoice.deleted')}
                    </span>
                    <span
                      className={cn(
                        'block truncate text-[11px]',
                        singleOther
                          ? 'text-amber-400'
                          : 'text-muted-foreground',
                      )}
                    >
                      {singleOther
                        ? t('styleChoice.otherEngine')
                        : singleStyle
                          ? rowSummary(singleStyle)
                          : t('styleChoice.deleted')}
                    </span>
                  </span>
                  <HugeiconsIcon
                    icon={ArrowDown01Icon}
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-72 p-0"
                data-block-shortcuts
                data-style-picker
              >
                {renderCommandList(
                  (id) => {
                    emit([id])
                    setSwapOpen(false)
                  },
                  { selectedIds: [singleId], allowClear: true },
                )}
              </PopoverContent>
            </Popover>

            {singleStyle && (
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
                      search={{ style: singleId, imageDetail: undefined }}
                      data-style-open
                    >
                      <HugeiconsIcon icon={ArrowUpRight01Icon} />
                    </Link>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t('styleChoice.open')}</TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('ux.styleClear')}
                  onClick={() => emit([])}
                  data-style-clear-choice
                >
                  <HugeiconsIcon icon={Cancel01Icon} className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('ux.styleClear')}</TooltipContent>
            </Tooltip>
          </div>

          {singleOther && (
            <p
              className="flex items-start gap-1.5 text-xs text-amber-400"
              data-style-other-engine-note
            >
              <HugeiconsIcon
                icon={Alert02Icon}
                className="mt-0.5 size-3.5 shrink-0"
              />
              <span>
                {t('styleChoice.otherEngine')} · {otherHint(singleId)}
              </span>
            </p>
          )}

          {styles.length > 1 && (
            <Popover open={addOpen} onOpenChange={setAddOpen}>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground"
                  data-style-add
                >
                  <HugeiconsIcon icon={Add01Icon} className="size-3" />
                  {t('ux.styleAddAnother')}
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-72 p-0"
                data-block-shortcuts
                data-style-picker
              >
                {renderCommandList(
                  (id) => {
                    emit([...ids, id])
                    setAddOpen(false)
                  },
                  { selectedIds: ids, disableAdded: true },
                )}
              </PopoverContent>
            </Popover>
          )}
        </div>
      ) : (
        /* Multi-style (2+): chips + add + automatic Random/Sequential */
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {ids.map((id) => {
              const s = byId.get(id)
              const other = otherIds.has(id)
              return (
                <span
                  key={id}
                  data-style-chip={id}
                  data-style-other-engine={other ? id : undefined}
                  title={other ? otherHint(id) : s?.name}
                  className={cn(
                    'inline-flex h-7 max-w-full items-center gap-1 rounded-md border pr-0.5 pl-1 text-xs',
                    other
                      ? 'border-dashed border-amber-400/50 bg-transparent text-muted-foreground'
                      : 'border-primary/30 bg-primary/10',
                    !s && 'opacity-60',
                  )}
                >
                  <StyleThumb
                    url={s?.thumbUrl}
                    className={cn('size-5 rounded', other && 'opacity-50')}
                  />
                  <span className="max-w-36 truncate">
                    {s?.name ?? t('styleChoice.deleted')}
                  </span>
                  {other && (
                    <span className="shrink-0 text-[10px] text-amber-400">
                      {t('styleChoice.otherEngine')}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => emit(ids.filter((x) => x !== id))}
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
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-72 p-0"
                data-block-shortcuts
                data-style-picker
              >
                {renderCommandList(
                  (id) => {
                    emit([...ids, id])
                    setAddOpen(false)
                  },
                  { selectedIds: ids, disableAdded: true },
                )}
              </PopoverContent>
            </Popover>
          </div>
          <div className="flex items-center gap-2" data-style-pick={pick}>
            <span className="shrink-0 text-xs text-muted-foreground">
              {t('styleChoice.perImage')}
            </span>
            <Segmented
              value={pick}
              options={[
                { value: 'random', label: t('styleChoice.random') },
                { value: 'sequential', label: t('styleChoice.sequential') },
              ]}
              onChange={(p) => emit(ids, p)}
              label={t('styleChoice.perImage')}
              className="min-w-0 flex-1"
            />
          </div>
        </div>
      )}
    </div>
  )
}
