import { useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Add01Icon,
  Alert02Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
} from '@hugeicons/core-free-icons'
import { StyleThumb } from './style-thumb'
import { useStyles } from './use-styles'
import type { StyleListItem } from './use-styles'
import type { StyleChoice, StyleChoiceMode, StylePick } from '@/lib/styles'
import type { StyleEngine } from '@/lib/style-bundles'
import { NO_STYLE, otherEngineIds, stylesForEngine } from '@/lib/styles'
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

/**
 * Why the picker changed its value. `explicit` = a style was picked / removed
 * or 없음 was clicked. `false` = 하나 / 여러 개 switched (or the last chip
 * removed) with nothing picked yet — stored as none, but a scene that follows
 * the project should keep following.
 */
export type StyleChoiceChange = { explicit: boolean }

/**
 * Style choice: 없음 / 하나 / 여러 개. Single = Select (thumbnail · name ·
 * summary) + ↗ open the style; multi = chips in add order + ＋ search, and
 * 랜덤 / 순서대로. A mode without a style yet is kept locally (stored as none)
 * until the value changes from outside. Only styles of `engine` are offered;
 * a chosen style of the other engine stays (muted, "다른 엔진용 — 적용 안
 * 됨") and is skipped when generating.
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

  // "하나"/"여러 개" with nothing picked yet: shown locally, stored as none
  const [emptyMode, setEmptyMode] = useState<StyleChoiceMode | null>(null)
  const valueKey = `${value.mode}:${value.ids.join(',')}`
  const lastEmitRef = useRef<string | null>(null)
  useEffect(() => {
    // changed from outside (not our own emit) → show the stored value
    if (valueKey !== lastEmitRef.current) setEmptyMode(null)
  }, [valueKey])

  const mode: StyleChoiceMode = emptyMode ?? value.mode
  const ids = emptyMode ? [] : value.ids
  const pick: StylePick = value.pick

  function send(next: StyleChoice, explicit: boolean) {
    lastEmitRef.current = `${next.mode}:${next.ids.join(',')}`
    onChange(next, { explicit })
  }

  function emit(nextMode: StyleChoiceMode, nextIds: Array<number>, p = pick) {
    if (nextMode === 'none') {
      setEmptyMode(null)
      send({ ...NO_STYLE, pick: p }, true)
      return
    }
    if (nextIds.length === 0) {
      setEmptyMode(nextMode)
      send({ ...NO_STYLE, pick: p }, false)
      return
    }
    setEmptyMode(null)
    send(
      {
        mode: nextMode,
        ids: nextMode === 'single' ? nextIds.slice(0, 1) : nextIds,
        pick: p,
      },
      true,
    )
  }

  function changeMode(next: StyleChoiceMode) {
    if (next === mode) return
    // keep the chosen styles when switching between single and multi
    emit(next, next === 'single' ? ids.slice(0, 1) : ids)
  }

  const singleId: number | undefined = ids[0]
  // a deleted style (generation treats it as none) once the list is loaded
  const singleDeleted =
    mode === 'single' && singleId != null && !isLoading && !byId.has(singleId)
  // chosen, but made for the other engine (kept, not applied)
  const singleOther =
    mode === 'single' && singleId != null && otherIds.has(singleId)

  const [addOpen, setAddOpen] = useState(false)
  // nothing to offer for this engine (a chosen other-engine style still shows)
  const noStyles =
    !isLoading && styles.length === 0 && ids.every((id) => !otherIds.has(id))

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
      )}

      {mode === 'single' && !noStyles && (
        <div className="flex items-center gap-1.5">
          <Select
            value={singleId != null ? String(singleId) : ''}
            onValueChange={(v) => emit('single', [Number(v)])}
          >
            <SelectTrigger
              className={cn(
                'h-10 min-w-0 flex-1 text-sm',
                (singleDeleted || singleOther) && 'text-muted-foreground',
              )}
              data-style-select
              data-style-deleted={singleDeleted ? singleId : undefined}
              data-style-other-engine={singleOther ? singleId : undefined}
            >
              <SelectValue placeholder={t('styleChoice.choose')} />
            </SelectTrigger>
            <SelectContent>
              {singleDeleted && (
                <SelectItem
                  value={String(singleId)}
                  disabled
                  className="hidden"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <StyleThumb url={null} className="size-7 opacity-60" />
                    <span className="truncate text-sm">
                      {t('styleChoice.deleted')}
                    </span>
                  </span>
                </SelectItem>
              )}
              {singleOther && (
                <SelectItem
                  value={String(singleId)}
                  disabled
                  className="hidden"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <StyleThumb
                      url={byId.get(singleId)?.thumbUrl}
                      className="size-7 opacity-60"
                    />
                    <span className="min-w-0 text-left">
                      <span className="block truncate text-sm">
                        {byId.get(singleId)?.name}
                      </span>
                      <span className="block truncate text-[11px] text-amber-400">
                        {t('styleChoice.otherEngine')}
                      </span>
                    </span>
                  </span>
                </SelectItem>
              )}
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
          {singleId != null && byId.has(singleId) && (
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
        </div>
      )}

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

      {mode === 'multi' && !noStyles && (
        <>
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
            <span className="shrink-0 text-xs text-muted-foreground">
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
              className="min-w-0 flex-1"
            />
          </div>
        </>
      )}
    </div>
  )
}
