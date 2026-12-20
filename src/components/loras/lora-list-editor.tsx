import { useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Alert02Icon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  Delete02Icon,
  InformationCircleIcon,
  MoreHorizontalIcon,
} from '@hugeicons/core-free-icons'
import { LoraPicker } from './lora-picker'
import { LoraThumb } from './lora-thumb'
import {
  formatStrength,
  isLoraMissing,
  newLoraEntry,
  orderTriggers,
  useLoraLibrary,
} from './use-loras'
import type { ReactNode } from 'react'
import type { LoraEntry } from '@/lib/loras'
import {
  LORA_STRENGTH_MAX,
  LORA_STRENGTH_MIN,
  STRENGTH_DRAFT_RE,
  loraDisplayName,
  parseStrengthDraft,
  roundStrength,
} from '@/lib/loras'
import { Input } from '@/components/ui/input'
import { Slider } from '@/components/ui/slider'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export type LoraSectionKind =
  | 'project'
  | 'character'
  | 'scene'
  | 'style'
  | 'template'

const STRENGTH_STEP = 0.05

/** Strength: value button → Popover with a number input + slider. */
export function StrengthControl({
  value,
  onChange,
  readOnly,
}: {
  value: number
  onChange?: (v: number) => void
  readOnly?: boolean
}) {
  const { t } = useTranslation()
  const [text, setText] = useState(formatStrength(value))
  // While the input is focused the typed text stays as typed; `value` only
  // rewrites it when not focused (slider, outside changes) or on commit.
  const focused = useRef(false)
  useEffect(() => {
    if (!focused.current) setText(formatStrength(value))
  }, [value])
  /** Blur / Enter: typed value (or the current value if empty/invalid) → `0.00`. */
  const commit = () => {
    const n = parseStrengthDraft(text)
    if (n !== null && n !== value) onChange?.(n)
    setText(formatStrength(n ?? value))
  }
  /** ArrowUp / ArrowDown: ±0.05 */
  const nudge = (dir: 1 | -1) => {
    const v = roundStrength(
      (parseStrengthDraft(text) ?? value) + dir * STRENGTH_STEP,
    )
    onChange?.(v)
    setText(formatStrength(v))
  }

  const label = (
    <>
      <span className="hidden text-muted-foreground @xs/lora:inline">
        {t('loras.strength')}
      </span>
      <span className="font-mono tabular-nums">{formatStrength(value)}</span>
    </>
  )
  if (readOnly || !onChange)
    return (
      <span
        className="flex shrink-0 items-center gap-1 px-1.5 text-xs"
        data-lora-strength={value}
      >
        {label}
      </span>
    )
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-7 shrink-0 items-center gap-1 rounded-md border border-border bg-input/30 px-2 text-xs transition-colors hover:bg-input/50"
          aria-label={t('loras.strength')}
          data-lora-strength={value}
        >
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-60 gap-3 p-3"
        data-block-shortcuts
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {t('loras.strength')}
          </span>
          <Input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={text}
            onFocus={(e) => {
              focused.current = true
              e.currentTarget.select()
            }}
            onChange={(e) => {
              const next = e.target.value.trim()
              if (!STRENGTH_DRAFT_RE.test(next)) return
              setText(next)
              const n = parseStrengthDraft(next)
              if (n !== null && n !== value) onChange(n)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                commit()
              } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault()
                nudge(e.key === 'ArrowUp' ? 1 : -1)
              }
            }}
            onBlur={() => {
              focused.current = false
              commit()
            }}
            className="h-7 w-20 text-right font-mono text-xs"
            data-lora-strength-input
          />
        </div>
        <Slider
          min={LORA_STRENGTH_MIN}
          max={LORA_STRENGTH_MAX}
          step={0.05}
          value={[value]}
          onValueChange={([v]) => onChange(roundStrength(v))}
          aria-label={t('loras.strength')}
        />
        <div className="flex justify-between text-[10px] text-muted-foreground tabular-nums">
          <span>{LORA_STRENGTH_MIN}</span>
          <span>0</span>
          <span>{LORA_STRENGTH_MAX}</span>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** Keyword chips: the LoRA info's keywords in order, turned-on = primary soft. */
export function TriggerChips({
  entry,
  infoTriggers,
  onChange,
}: {
  entry: LoraEntry
  /** Keywords of the LoRA info (order) */
  infoTriggers: Array<string>
  /** undefined = read only */
  onChange?: (triggers: Array<string>) => void
}) {
  const { t } = useTranslation()
  const on = new Set(entry.triggers)
  const gone = entry.triggers.filter((x) => !infoTriggers.includes(x))
  if (infoTriggers.length === 0 && gone.length === 0)
    return (
      <span className="text-[11px] text-muted-foreground/70">
        {t('loras.noKeywords')}
      </span>
    )
  const toggle = (text: string) => {
    if (!onChange) return
    const next = on.has(text)
      ? entry.triggers.filter((x) => x !== text)
      : [...entry.triggers, text]
    onChange(orderTriggers(next, infoTriggers))
  }
  const chip = (text: string, isOn: boolean, isGone: boolean) => {
    const el = (
      <button
        key={text}
        type="button"
        disabled={!onChange}
        onClick={() => toggle(text)}
        aria-pressed={isOn}
        data-lora-trigger={text}
        data-on={isOn ? 'true' : 'false'}
        data-gone={isGone || undefined}
        className={cn(
          'inline-flex h-6 max-w-full items-center gap-1 rounded-md border px-1.5 text-xs transition-colors disabled:cursor-default',
          isOn
            ? 'border-primary/40 bg-primary/15 text-foreground'
            : 'border-border/70 text-muted-foreground enabled:hover:border-border enabled:hover:text-foreground',
          isGone && 'border-dashed opacity-60',
        )}
      >
        <span className="truncate">{text}</span>
        {isGone && (
          <span className="shrink-0 text-[10px] text-muted-foreground">
            · {t('loras.notInList')}
          </span>
        )}
      </button>
    )
    if (!isGone) return el
    return (
      <Tooltip key={text}>
        <TooltipTrigger asChild>{el}</TooltipTrigger>
        <TooltipContent className="max-w-56">
          {t('loras.notInListHint')}
        </TooltipContent>
      </Tooltip>
    )
  }
  return (
    <div className="flex min-w-0 flex-wrap gap-1">
      {infoTriggers.map((x) => chip(x, on.has(x), false))}
      {gone.map((x) => chip(x, true, true))}
    </div>
  )
}

export function MissingChip() {
  const { t } = useTranslation()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="inline-flex h-5 shrink-0 items-center gap-1 rounded-md border border-amber-400/40 bg-amber-400/10 px-1.5 text-[11px] text-amber-400"
          data-lora-missing
        >
          <HugeiconsIcon icon={Alert02Icon} className="size-3" />
          {t('loras.missing')}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-56">
        {t('loras.missingHint')}
      </TooltipContent>
    </Tooltip>
  )
}

/** One LoRA row: thumbnail · name · strength · ⋯, keyword chips below. */
export function LoraRow({
  entry,
  onChange,
  onMove,
  onRemove,
  isFirst,
  isLast,
  trailing,
  dimmed,
}: {
  entry: LoraEntry
  /** undefined = read only */
  onChange?: (next: LoraEntry) => void
  onMove?: (dir: -1 | 1) => void
  onRemove?: () => void
  isFirst?: boolean
  isLast?: boolean
  /** Extra control at the end of the first line (e.g. "off in this scene") */
  trailing?: ReactNode
  dimmed?: boolean
}) {
  const { t } = useTranslation()
  const lib = useLoraLibrary()
  const info = lib.byName.get(entry.name)
  const infoTriggers = info?.triggers.map((x) => x.text) ?? []
  const missing = isLoraMissing(lib, entry.name)
  const readOnly = !onChange

  return (
    <div
      className="@container/lora space-y-1.5 rounded-md border border-border/60 bg-background/40 p-2"
      data-dimmed={dimmed || undefined}
      data-lora-row={entry.name}
    >
      <div className="flex min-w-0 items-center gap-2">
        <LoraThumb
          url={info?.thumbUrl}
          className={cn(dimmed && 'opacity-40')}
        />
        <span className={cn('min-w-0 flex-1', dimmed && 'opacity-40')}>
          <span
            className="block truncate text-sm font-medium"
            title={entry.name}
          >
            {info?.display ?? loraDisplayName(entry.name)}
          </span>
          {info?.folder && (
            <span className="block truncate text-[11px] text-muted-foreground">
              {info.folder}
            </span>
          )}
        </span>
        {missing && <MissingChip />}
        <StrengthControl
          value={entry.strength}
          onChange={
            onChange
              ? (strength) => onChange({ ...entry, strength })
              : undefined
          }
          readOnly={readOnly}
        />
        {trailing}
        {!readOnly && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/80 hover:text-foreground"
                aria-label={t('loras.actions')}
                title={t('loras.actions')}
                data-lora-menu
              >
                <HugeiconsIcon icon={MoreHorizontalIcon} className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40">
              {onMove && (
                <>
                  <DropdownMenuItem
                    disabled={isFirst}
                    onSelect={() => onMove(-1)}
                  >
                    <HugeiconsIcon icon={ArrowUp01Icon} />
                    {t('loras.moveUp')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={isLast}
                    onSelect={() => onMove(1)}
                  >
                    <HugeiconsIcon icon={ArrowDown01Icon} />
                    {t('loras.moveDown')}
                  </DropdownMenuItem>
                </>
              )}
              <DropdownMenuItem asChild>
                <Link
                  to="/loras"
                  search={{ lora: entry.name, imageDetail: undefined }}
                >
                  <HugeiconsIcon icon={InformationCircleIcon} />
                  {t('loras.openInfo')}
                </Link>
              </DropdownMenuItem>
              {onRemove && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={onRemove}
                    data-lora-remove
                  >
                    <HugeiconsIcon icon={Delete02Icon} />
                    {t('loras.remove')}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <div className={cn('pl-10', dimmed && 'opacity-40')}>
        <TriggerChips
          entry={entry}
          infoTriggers={infoTriggers}
          onChange={
            onChange
              ? (triggers) => onChange({ ...entry, triggers })
              : undefined
          }
        />
      </div>
    </div>
  )
}

/**
 * LoRA rows editor (project / character / scene / style / template):
 * header with ＋ Add LoRA, rows, NAI note (dimmed; still editable).
 */
export function LoraListEditor({
  value,
  onChange,
  section,
  engine,
  label,
  hint,
  emptyText,
  headerEnd,
  hideNaiNote,
  collapsible,
  className,
}: {
  value: Array<LoraEntry>
  /** undefined = read only */
  onChange?: (next: Array<LoraEntry>) => void
  section: LoraSectionKind
  /** NovelAI: dimmed + "only applied with ComfyUI" (editing still allowed) */
  engine?: 'nai' | 'comfyui'
  label?: string
  /** Line under the header */
  hint?: ReactNode
  emptyText?: string
  /** Extra header control (e.g. an "edit in library" link) */
  headerEnd?: ReactNode
  /** The NAI note is shown elsewhere (rows still dimmed) */
  hideNaiNote?: boolean
  /** Label becomes a collapse toggle (body hidden while closed) */
  collapsible?: { open: boolean; onToggle: () => void }
  className?: string
}) {
  const { t } = useTranslation()
  const nai = engine === 'nai'

  function update(i: number, next: LoraEntry) {
    onChange?.(value.map((e, k) => (k === i ? next : e)))
  }
  function move(i: number, dir: -1 | 1) {
    const j = i + dir
    if (j < 0 || j >= value.length) return
    const next = [...value]
    ;[next[i], next[j]] = [next[j], next[i]]
    onChange?.(next)
  }

  return (
    <div className={cn('space-y-2', className)} data-lora-section={section}>
      <div className="flex items-center gap-2">
        {collapsible ? (
          <button
            type="button"
            onClick={collapsible.onToggle}
            aria-expanded={collapsible.open}
            className="flex min-w-0 flex-1 items-center gap-1 text-sm uppercase tracking-wider text-muted-foreground hover:text-foreground"
          >
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className={cn(
                'size-4 shrink-0 transition-transform',
                !collapsible.open && '-rotate-90',
              )}
            />
            <span className="truncate">{label ?? t('loras.title')}</span>
            {value.length > 0 && (
              <span className="tabular-nums text-muted-foreground/60">
                {value.length}
              </span>
            )}
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate text-sm uppercase tracking-wider text-muted-foreground">
            {label ?? t('loras.title')}
            {value.length > 0 && (
              <span className="ml-1.5 tabular-nums text-muted-foreground/60">
                {value.length}
              </span>
            )}
          </span>
        )}
        {headerEnd}
        {onChange && (!collapsible || collapsible.open) && (
          <LoraPicker
            existing={value.map((e) => e.name)}
            onPick={(item) => onChange([...value, newLoraEntry(item)])}
          />
        )}
      </div>
      {collapsible && !collapsible.open ? null : (
        <>
          {nai && !hideNaiNote && (
            <p className="text-xs text-muted-foreground" data-lora-nai-note>
              {t('loras.naiOnly')}
            </p>
          )}
          {hint}
          {value.length === 0 ? (
            <p className="text-xs text-muted-foreground/70" data-lora-empty>
              {emptyText ?? t('loras.empty')}
            </p>
          ) : (
            <div className={cn('space-y-1.5', nai && 'opacity-60')}>
              {value.map((entry, i) => (
                <LoraRow
                  key={entry.name}
                  entry={entry}
                  onChange={onChange ? (next) => update(i, next) : undefined}
                  onMove={onChange ? (dir) => move(i, dir) : undefined}
                  onRemove={
                    onChange
                      ? () => onChange(value.filter((_, k) => k !== i))
                      : undefined
                  }
                  isFirst={i === 0}
                  isLast={i === value.length - 1}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
