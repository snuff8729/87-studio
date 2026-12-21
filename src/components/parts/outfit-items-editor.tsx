import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowDown01Icon,
  BookmarkAdd01Icon,
  Layers01Icon,
} from '@hugeicons/core-free-icons'
import { HairPicker, isHairItem } from './hair-picker'
import { PresetCommand, SmallThumb } from './preset-picker-popover'
import { VarInput } from './var-input'
import type { OutfitItemInfo } from './hair-picker'
import type { OutfitPresetOption } from './preset-picker-popover'
import type { OutfitEntry } from '@/lib/character-parts'
import { withEntryVar } from '@/lib/character-parts'
import { replaceOutfitKeepHair, splitHair } from '@/lib/hair'
import { findMatchingPreset, groupItemsByArea } from '@/lib/preset-match'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  DragHandle,
  RowRemoveButton,
  SortableList,
  SortableRow,
} from '@/components/common/sortable-list/sortable-list'
import { AddRowButton } from '@/components/common/sortable-list/add-row'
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
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { createPreset } from '@/server/functions/library'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/** Dimmed "Covered" badge with a tooltip naming the covering item(s). */
export function CoveredBadge({ by }: { by: string }) {
  const { t } = useTranslation()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="outline"
          className="ml-1 h-4 px-1 text-[10px]"
          data-covered-badge
          tabIndex={0}
        >
          {t('sceneParts.covered')}
        </Badge>
      </TooltipTrigger>
      <TooltipContent>{t('sceneParts.coveredBy', { name: by })}</TooltipContent>
    </Tooltip>
  )
}

/** Grey dashed "Empty" badge: the item yields no prompt text in this scene. */
export function EmptyBadge({ values }: { values: string }) {
  const { t } = useTranslation()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="outline"
          className="ml-1 h-4 border-dashed px-1 text-[10px] text-muted-foreground"
          data-empty-badge
          tabIndex={0}
        >
          {t('sceneParts.empty')}
        </Badge>
      </TooltipTrigger>
      <TooltipContent>{t('sceneParts.emptyTip', { values })}</TooltipContent>
    </Tooltip>
  )
}

/** Dimmed "Partly covered" badge; tooltip lists "<fragment> - covered by <item>". */
export function PartlyCoveredBadge({
  lines,
}: {
  lines: Array<{ text: string; by: string }>
}) {
  const { t } = useTranslation()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="outline"
          className="ml-1 h-4 px-1 text-[10px]"
          data-partly-covered-badge
          tabIndex={0}
        >
          {t('sceneParts.partlyCovered')}
        </Badge>
      </TooltipTrigger>
      <TooltipContent className="flex flex-col gap-0.5" data-partly-covered-tip>
        {lines.map((l, i) => (
          <span key={i}>
            {t('sceneParts.partlyCoveredLine', { text: l.text, name: l.by })}
          </span>
        ))}
      </TooltipContent>
    </Tooltip>
  )
}

export type { OutfitItemInfo } from './hair-picker'

export type OutfitItemWithThumb = OutfitItemInfo & {
  thumbnailPath?: string | null
}

interface OutfitItemsEditorProps {
  entries: Array<OutfitEntry>
  onChange: (entries: Array<OutfitEntry>) => void
  /** Items from getLibrary */
  items: Array<OutfitItemWithThumb>
  presets?: Array<OutfitPresetOption>
  /** Used to group project-only items; items of other projects are hidden */
  projectId?: number
  /** Show preset picker bar + "Save as preset" (default true) */
  showPresetMenu?: boolean
  /** itemId -> covering item name(s): shown dimmed with a "Covered" badge */
  covered?: Record<number, string>
  /** itemId -> hidden fragments (text + covering item name): "Partly covered" */
  partial?: Record<number, Array<{ text: string; by: string }>>
  /** Item ids that yield no text here: grey "Empty" badge (tooltip: values) */
  empty?: { ids: Array<number>; values: string }
  /** Body areas (names & parentIds for area grouping + labels) */
  areas?: Array<{ id: number; name: string; parentId?: number | null }>
  /** Grey text of the empty hair row (what applies instead) */
  hairHint?: string
  /** Optional resolved hair for preset matching (e.g. character default hair) */
  resolvedHair?: OutfitEntry | null
  /** Allow collapsing individual item rows when a preset is matched */
  collapsibleItems?: boolean
  className?: string
}

/**
 * Wardrobe editor:
 * 1. Hair row (single hair, stored first in `entries`)
 * 2. Preset-first selector bar (when `showPresetMenu` is true): displays the
 *    currently matched preset name & thumbnail, opens a searchable thumbnail
 *    preset picker, and lets you save the current combination as a preset.
 * 3. Ordered outfit items (inner → outer) with area-grouped "+ Add item"
 *    wardrobe combobox and inline variable inputs.
 */
export function OutfitItemsEditor({
  entries,
  onChange,
  items,
  presets = [],
  projectId,
  showPresetMenu = true,
  covered,
  partial,
  empty,
  areas,
  hairHint,
  resolvedHair,
  collapsibleItems = false,
  className,
}: OutfitItemsEditorProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [addOpen, setAddOpen] = useState(false)
  const [presetOpen, setPresetOpen] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [presetName, setPresetName] = useState('')
  const [itemsExpanded, setItemsExpanded] = useState(false)

  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const isHair = (id: number) => {
    const item = byId.get(id)
    return !!item && isHairItem(item)
  }
  const { hair, outfit } = splitHair(entries, isHair)
  const setOutfit = (next: Array<OutfitEntry>) =>
    onChange(hair ? [hair, ...next] : next)
  const setHair = (next: OutfitEntry | null) =>
    onChange(next ? [next, ...outfit] : outfit)
  const itemIds = outfit.map((e) => e.id)

  const matchedPreset = useMemo(
    () =>
      findMatchingPreset(
        presets,
        entries,
        hair ?? resolvedHair ?? null,
        isHair,
        (id) => byId.get(id)?.variables,
      ),
    [presets, entries, hair, resolvedHair, byId],
  )

  const selectable = items.filter(
    (i) =>
      !isHairItem(i) &&
      !itemIds.includes(i.id) &&
      (i.projectId === null || i.projectId === projectId),
  )
  const globalItems = selectable.filter((i) => i.projectId === null)
  const projectItems = selectable.filter((i) => i.projectId !== null)
  const globalGroups = useMemo(
    () =>
      areas && areas.length > 0
        ? groupItemsByArea(globalItems, areas)
        : [{ areaId: null, areaName: null, items: globalItems }],
    [globalItems, areas],
  )

  // Sortable ids: item ids, disambiguated only if an item is listed twice
  const hasDupes = new Set(itemIds).size !== itemIds.length
  const rowKeys = itemIds.map((id, i) => (hasDupes ? `${id}-${i}` : String(id)))
  const areaName = new Map((areas ?? []).map((a) => [a.id, a.name]))

  const savePreset = useMutation({
    mutationFn: (name: string) =>
      createPreset({
        data: { name, itemIds: entries.filter((e) => byId.has(e.id)) },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['library'] })
      toast.success(t('parts.presetSaved'))
      setSaveOpen(false)
      setPresetName('')
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const renderPick = (item: OutfitItemWithThumb) => (
    <CommandItem
      key={item.id}
      value={`${item.name} ${item.id}`}
      onSelect={() => {
        setOutfit([...outfit, { id: item.id }])
        setAddOpen(false)
      }}
      className="gap-2"
    >
      <SmallThumb path={item.thumbnailPath} className="size-6" />
      <span className="min-w-0 flex-1 truncate">{item.name}</span>
    </CommandItem>
  )

  const badgesFor = (id: number) =>
    covered?.[id] ? (
      <CoveredBadge by={covered[id]} />
    ) : partial?.[id] ? (
      <PartlyCoveredBadge lines={partial[id]} />
    ) : empty?.ids.includes(id) ? (
      <EmptyBadge values={empty.values} />
    ) : null

  const hasVarsOrAlerts = outfit.some(
    (e) =>
      (byId.get(e.id)?.variables?.length ?? 0) > 0 ||
      covered?.[e.id] != null ||
      partial?.[e.id] != null ||
      empty?.ids.includes(e.id),
  )
  // Auto-collapse raw item rows only when requested AND a preset cleanly matches without alerts
  const showItemRows =
    !collapsibleItems ||
    !matchedPreset ||
    itemsExpanded ||
    hasVarsOrAlerts

  return (
    <div className={cn('flex max-w-[32rem] flex-col gap-2', className)}>
      {/* Hair row */}
      <div className="flex items-start gap-2" data-hair-section>
        <span className="flex h-9 w-10 shrink-0 items-center text-xs text-muted-foreground">
          {t('parts.hair')}
        </span>
        <HairPicker
          className="flex-1"
          value={hair}
          onChange={setHair}
          items={items}
          projectId={projectId}
          placeholder={hairHint ?? t('parts.hairHintSlot')}
          badges={hair ? badgesFor(hair.id) : null}
          dimmed={!!hair && !!covered?.[hair.id]}
        />
      </div>

      {/* Outfit section */}
      <div className="flex items-start gap-2" data-outfit-section>
        <span className="flex h-9 w-10 shrink-0 items-center text-xs text-muted-foreground">
          {t('parts.outfitLabel')}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          {/* Preset-first bar */}
          {showPresetMenu && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Popover open={presetOpen} onOpenChange={setPresetOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    data-preset-picker-trigger
                    className={cn(
                      'flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border px-2 text-left text-sm transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                      matchedPreset
                        ? 'border-primary/30 bg-primary/10'
                        : 'border-border bg-input/20',
                    )}
                  >
                    {matchedPreset ? (
                      <SmallThumb
                        path={matchedPreset.thumbnailPath}
                        className="size-6"
                      />
                    ) : (
                      <HugeiconsIcon
                        icon={Layers01Icon}
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                    )}
                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate',
                        matchedPreset
                          ? 'font-medium text-foreground'
                          : 'text-muted-foreground',
                      )}
                    >
                      {matchedPreset
                        ? matchedPreset.name
                        : outfit.length > 0
                          ? t('ux.presetCustom', { count: outfit.length })
                          : t('ux.presetPick')}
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
                >
                  <PresetCommand
                    presets={presets}
                    activePresetId={matchedPreset?.id ?? null}
                    onPick={(p) => {
                      onChange(
                        replaceOutfitKeepHair(
                          entries,
                          p.entries
                            .filter((e) => byId.has(e.id))
                            .map((e) => ({
                              ...e,
                              ...(e.vars ? { vars: { ...e.vars } } : {}),
                            })),
                          isHair,
                        ),
                      )
                      setPresetOpen(false)
                      toast.success(t('parts.presetLoaded', { name: p.name }))
                    }}
                  />
                </PopoverContent>
              </Popover>

              <Popover open={saveOpen} onOpenChange={setSaveOpen}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        className="h-9 w-9 shrink-0"
                        disabled={entries.length === 0}
                        aria-label={t('parts.savePreset')}
                      >
                        <HugeiconsIcon
                          icon={BookmarkAdd01Icon}
                          className="size-4"
                        />
                      </Button>
                    </PopoverTrigger>
                  </TooltipTrigger>
                  <TooltipContent>{t('parts.savePreset')}</TooltipContent>
                </Tooltip>
                <PopoverContent
                  align="end"
                  className="w-64 gap-2 p-3"
                  data-block-shortcuts
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && presetName.trim()) {
                      e.preventDefault()
                      savePreset.mutate(presetName.trim())
                    }
                  }}
                >
                  <Input
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    placeholder={t('parts.presetName')}
                    aria-label={t('parts.presetName')}
                    className="h-8 text-sm"
                    autoFocus
                  />
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setSaveOpen(false)}
                    >
                      {t('common.cancel')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!presetName.trim() || savePreset.isPending}
                      onClick={() => savePreset.mutate(presetName.trim())}
                    >
                      {t('common.save')}
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
            </div>
          )}

          {/* Collapse toggle when a preset is matched cleanly */}
          {collapsibleItems && matchedPreset && !hasVarsOrAlerts && (
            <button
              type="button"
              onClick={() => setItemsExpanded((o) => !o)}
              className="flex items-center gap-1 self-start px-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                className={cn(
                  'size-3.5 transition-transform',
                  !itemsExpanded && '-rotate-90',
                )}
              />
              {itemsExpanded
                ? t('ux.itemsHideEdit')
                : t('ux.itemsToggleEdit', { count: outfit.length })}
            </button>
          )}

          {showItemRows && (
            <>
              {itemIds.length === 0 ? (
                !showPresetMenu && (
                  <span className="px-1 text-xs text-muted-foreground">
                    {t('parts.emptyOutfit')}
                  </span>
                )
              ) : (
                <span className="px-1 text-[11px] text-muted-foreground">
                  {t('parts.outfitOrder')}
                </span>
              )}

              <SortableList
                ids={rowKeys}
                onReorder={(keys) =>
                  setOutfit(keys.map((k) => outfit[rowKeys.indexOf(String(k))]))
                }
              >
                <div className="flex flex-col gap-1" data-outfit-list>
                  {outfit.map((entry, index) => {
                    const id = entry.id
                    const item = byId.get(id)
                    const vars = item?.variables ?? []
                    const name = item ? item.name : t('parts.missingItem')
                    const areaNames = (item?.areaIds ?? [])
                      .map((a) => areaName.get(a))
                      .filter(Boolean)
                      .join(', ')
                    return (
                      <SortableRow
                        key={rowKeys[index]}
                        id={rowKeys[index]}
                        data-outfit-row
                        className="flex flex-col rounded-lg border border-border bg-input/20 pr-1 pl-0.5"
                      >
                        <div className="flex h-9 items-center gap-1.5">
                          <DragHandle />
                          <SmallThumb
                            path={item?.thumbnailPath}
                            className="size-6"
                          />
                          <span
                            className={cn(
                              'min-w-0 truncate text-sm',
                              !item && 'text-muted-foreground line-through',
                              covered?.[id] && 'opacity-50',
                            )}
                            data-covered={covered?.[id] ? '' : undefined}
                          >
                            {name}
                          </span>
                          {areaNames && (
                            <span
                              className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground"
                              data-item-areas-label
                            >
                              {areaNames}
                            </span>
                          )}
                          {!areaNames && <span className="flex-1" />}
                          {badgesFor(id)}
                          {item?.projectId != null && (
                            <Badge
                              variant="outline"
                              className="h-4 px-1 text-[10px]"
                            >
                              {t('parts.projectOnly')}
                            </Badge>
                          )}
                          <RowRemoveButton
                            label={t('parts.removeItem', { name })}
                            onClick={() =>
                              setOutfit(outfit.filter((_, i) => i !== index))
                            }
                          />
                        </div>
                        {vars.length > 0 && (
                          <div
                            className="flex flex-wrap gap-x-3 gap-y-1 pb-1.5 pl-6"
                            data-outfit-vars
                          >
                            {vars.map((v) => (
                              <VarInput
                                key={v.name}
                                name={v.name}
                                placeholder={v.default || t('parts.varEmpty')}
                                value={entry.vars?.[v.name] ?? ''}
                                onCommit={(value) =>
                                  setOutfit(
                                    outfit.map((e, i) =>
                                      i === index
                                        ? withEntryVar(e, v.name, value)
                                        : e,
                                    ),
                                  )
                                }
                              />
                            ))}
                          </div>
                        )}
                      </SortableRow>
                    )
                  })}
                </div>
              </SortableList>

              <div className="flex flex-wrap items-center gap-1.5">
                <Popover open={addOpen} onOpenChange={setAddOpen}>
                  <PopoverTrigger asChild>
                    <AddRowButton label={t('parts.addItem')} className="w-auto" />
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-64 p-0">
                    <Command>
                      <CommandInput placeholder={t('parts.searchItems')} />
                      <CommandList className="max-h-72">
                        <CommandEmpty>{t('parts.noItemsFound')}</CommandEmpty>
                        {globalItems.length > 0 &&
                          globalGroups.map((g) => (
                            <CommandGroup
                              key={g.areaId ?? 'other'}
                              heading={
                                g.areaName ??
                                (globalGroups.length > 1
                                  ? t('ux.itemsUncategorized')
                                  : t('parts.groupGlobal'))
                              }
                            >
                              {g.items.map(renderPick)}
                            </CommandGroup>
                          ))}
                        {projectItems.length > 0 && (
                          <CommandGroup heading={t('parts.groupProject')}>
                            {projectItems.map(renderPick)}
                          </CommandGroup>
                        )}
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
