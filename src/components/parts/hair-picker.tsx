import { useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { Add01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { VarInput } from './var-input'
import type { ReactNode } from 'react'
import type { ItemVariable, OutfitEntry } from '@/lib/character-parts'
import { withEntryVar } from '@/lib/character-parts'
import { Badge } from '@/components/ui/badge'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { RowRemoveButton } from '@/components/common/sortable-list/sortable-list'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** Library outfit / hair item as the parts pickers need it. */
export interface OutfitItemInfo {
  id: number
  name: string
  /** 'hair' items appear only in the hair picker (default 'outfit') */
  kind?: 'outfit' | 'hair'
  /** Variables of the item (an input per variable is shown in its row) */
  variables?: Array<ItemVariable>
  /** null = global library item */
  projectId: number | null
  /** Body areas the item occupies (shown small in the row) */
  areaIds?: Array<number>
}

export const isHairItem = (i: { kind?: string }) => i.kind === 'hair'

/** Hair item Command list (global / project groups); `current` is ticked. */
export function HairCommand({
  items,
  projectId,
  current,
  onPick,
  extra,
}: {
  items: Array<OutfitItemInfo>
  projectId?: number
  current?: number | null
  onPick: (item: OutfitItemInfo) => void
  /** Extra groups rendered before the hair list (e.g. follow / no hair) */
  extra?: ReactNode
}) {
  const { t } = useTranslation()
  const hair = items.filter(
    (i) => isHairItem(i) && (i.projectId === null || i.projectId === projectId),
  )
  const render = (item: OutfitItemInfo) => (
    <CommandItem
      key={item.id}
      value={`${item.name} ${item.id}`}
      data-hair-option={item.id}
      onSelect={() => onPick(item)}
    >
      <span className="min-w-0 flex-1 truncate">{item.name}</span>
      {current === item.id && (
        <HugeiconsIcon icon={Tick02Icon} strokeWidth={2} className="size-4" />
      )}
    </CommandItem>
  )
  const globals = hair.filter((i) => i.projectId === null)
  const locals = hair.filter((i) => i.projectId !== null)
  return (
    <Command>
      <CommandInput placeholder={t('parts.searchHair')} />
      <CommandList>
        <CommandEmpty>{t('parts.noHairFound')}</CommandEmpty>
        {extra}
        {globals.length > 0 && (
          <CommandGroup heading={t('parts.groupGlobal')}>
            {globals.map(render)}
          </CommandGroup>
        )}
        {locals.length > 0 && (
          <CommandGroup heading={t('parts.groupProject')}>
            {locals.map(render)}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  )
}

/**
 * One hair: a row with the hair name (click = change), badges, ✕ and the
 * item's variable inputs; empty = grey `placeholder` + "Choose hair".
 * The picker lists hair items only; picking another one replaces it.
 */
export function HairPicker({
  value,
  onChange,
  items,
  projectId,
  placeholder,
  badges,
  dimmed = false,
  className,
}: {
  value: OutfitEntry | null
  onChange: (entry: OutfitEntry | null) => void
  items: Array<OutfitItemInfo>
  projectId?: number
  /** Grey text of the empty row (what applies instead) */
  placeholder: string
  /** Covered / partly covered / empty badges of the chosen hair */
  badges?: ReactNode
  /** Fully covered here: name shown dimmed */
  dimmed?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const item = value ? items.find((i) => i.id === value.id) : undefined
  const name = item ? item.name : t('parts.missingItem')
  const vars = item?.variables ?? []

  return (
    <div className={cn('flex min-w-0 flex-col', className)} data-hair-picker>
      <Popover open={open} onOpenChange={setOpen}>
        {value ? (
          <div
            className="group/row flex flex-col rounded-lg border border-border bg-input/20 pr-1 pl-2"
            data-hair-row
            data-hair-id={value.id}
          >
            <div className="flex h-9 min-w-0 items-center gap-1.5">
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    'min-w-0 truncate rounded-sm text-left text-sm outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    !item && 'text-muted-foreground line-through',
                    dimmed && 'opacity-50',
                  )}
                  aria-label={t('parts.changeHair')}
                  title={t('parts.changeHair')}
                  data-hair-change
                >
                  {name}
                </button>
              </PopoverTrigger>
              <span className="flex-1" />
              {badges}
              {item?.projectId != null && (
                <Badge variant="outline" className="h-4 px-1 text-[10px]">
                  {t('parts.projectOnly')}
                </Badge>
              )}
              <RowRemoveButton
                label={t('parts.removeHair')}
                data-hair-remove
                onClick={() => onChange(null)}
              />
            </div>
            {vars.length > 0 && (
              <div
                className="flex flex-wrap gap-x-3 gap-y-1 pb-1.5"
                data-outfit-vars
              >
                {vars.map((v) => (
                  <VarInput
                    key={v.name}
                    name={v.name}
                    placeholder={v.default || t('parts.varEmpty')}
                    value={value.vars?.[v.name] ?? ''}
                    onCommit={(next) =>
                      onChange(withEntryVar(value, v.name, next))
                    }
                  />
                ))}
              </div>
            )}
          </div>
        ) : (
          <PopoverTrigger asChild>
            <button
              type="button"
              className="flex h-9 w-full min-w-0 items-center gap-1.5 rounded-lg border border-dashed border-border px-2 text-left text-sm text-muted-foreground transition-colors outline-none hover:bg-secondary/60 focus-visible:ring-[3px] focus-visible:ring-ring/50"
              data-hair-empty
            >
              <span className="min-w-0 flex-1 truncate" data-hair-hint>
                {placeholder}
              </span>
              <span className="flex shrink-0 items-center gap-1 text-xs">
                <HugeiconsIcon
                  icon={Add01Icon}
                  strokeWidth={2}
                  className="size-3.5"
                />
                {t('parts.chooseHair')}
              </span>
            </button>
          </PopoverTrigger>
        )}
        <PopoverContent align="start" className="w-64 p-0" data-hair-popover>
          <HairCommand
            items={items}
            projectId={projectId}
            current={value?.id ?? null}
            onPick={(picked) => {
              if (picked.id !== value?.id) onChange({ id: picked.id })
              setOpen(false)
            }}
          />
        </PopoverContent>
      </Popover>
    </div>
  )
}
