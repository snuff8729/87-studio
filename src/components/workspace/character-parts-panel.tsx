import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Add01Icon,
  ArrowDown01Icon,
  LinkSquare02Icon,
  MoreHorizontalIcon,
  UserIcon,
} from '@hugeicons/core-free-icons'
import { usePendingSave } from './pending-saves'
import type { ReactNode } from 'react'
import type { AxisValues, OutfitEntry } from '@/lib/character-parts'
import { AxisSegmented } from '@/components/parts/axis-segmented'
import { OutfitItemsEditor } from '@/components/parts/outfit-items-editor'
import { SmallThumb } from '@/components/parts/preset-picker-popover'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Label } from '@/components/ui/label'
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
import { parseAxisValues, parseOutfitEntries } from '@/lib/character-parts'
import { splitHair } from '@/lib/hair'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { updateCharacter } from '@/server/functions/characters'
import {
  createLibraryCharacter,
  detachCharacterSlot,
  getLibrary,
} from '@/server/functions/library'

export interface SlotPartsFields {
  libraryCharacterId: number | null
  /** JSON string */
  outfitItemIds: string | null
  /** JSON string */
  axisValues: string | null
}

export interface PartsState {
  libraryCharacterId: number | null
  outfitItemIds: Array<OutfitEntry>
  axisValues: AxisValues
}

function parseState(slot: SlotPartsFields): PartsState {
  return {
    libraryCharacterId: slot.libraryCharacterId,
    outfitItemIds: parseOutfitEntries(slot.outfitItemIds),
    axisValues: parseAxisValues(slot.axisValues),
  }
}

/** Whether the slot's prompt gets library text added (drives the hint). */
export function slotHasParts(slot: SlotPartsFields): boolean {
  return (
    slot.libraryCharacterId !== null ||
    parseOutfitEntries(slot.outfitItemIds).length > 0
  )
}

/**
 * Persistence-free parts UI shared by the workspace Chars tab (saves to the
 * DB) and Quick Generate (keeps the fields in local state):
 * - Visual library character identity row (thumbnail + picker + ↗ + ⋯ detach)
 * - Wardrobe-first hair + preset/outfit editor
 * - Local axis defaults (shown only when applicable)
 */
export function CharacterPartsView({
  projectId,
  slotName,
  state,
  onLink,
  onOutfit,
  onAxis,
  onDetach,
  outfitDecor,
  children,
}: {
  /** Library scope (project-only rows); absent = global library only */
  projectId?: number
  slotName: string
  state: PartsState
  onLink: (id: number | null) => void
  onOutfit: (entries: Array<OutfitEntry>) => void
  onAxis: (axisId: number, value: number | null) => void
  /** Workspace only: make project-only copies (hidden when absent) */
  onDetach?: () => void
  /** Covered / partly covered / empty badges for the outfit chips */
  outfitDecor?: Partial<
    Pick<
      React.ComponentProps<typeof OutfitItemsEditor>,
      'covered' | 'partial' | 'empty'
    >
  >
  /** Rendered at the bottom of the card (Quick Generate: prompt preview) */
  children?: ReactNode
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [pickOpen, setPickOpen] = useState(false)
  const [detachOpen, setDetachOpen] = useState(false)

  const { data: library } = useQuery({
    queryKey: ['library', projectId ?? null],
    queryFn: () => getLibrary({ data: { projectId: projectId ?? null } }),
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  })

  const linked = library?.characters.find(
    (c) => c.id === state.libraryCharacterId,
  )
  const broken = !!library && state.libraryCharacterId !== null && !linked
  const globalChars = library?.characters.filter((c) => c.projectId === null)
  const projectChars = library?.characters.filter((c) => c.projectId !== null)

  // Library character's default hair (hint of the empty hair row)
  const defaultHairItem = linked?.defaultHair
    ? library?.items.find(
        (i) => i.id === linked.defaultHair?.id && i.kind === 'hair',
      )
    : undefined

  const localAxes = useMemo(() => {
    if (!library) return []
    const isHair = (id: number) =>
      library.items.some((i) => i.id === id && i.kind === 'hair')
    const { hair, outfit } = splitHair(state.outfitItemIds, isHair)
    const itemIds = new Set(outfit.map((e) => e.id))
    const hairId = hair?.id ?? defaultHairItem?.id
    if (hairId !== undefined) itemIds.add(hairId)
    return library.axes.filter(
      (a) =>
        (a.ownerCharacterId !== null &&
          a.ownerCharacterId === state.libraryCharacterId) ||
        (a.ownerItemId !== null && itemIds.has(a.ownerItemId)),
    )
  }, [library, state.libraryCharacterId, state.outfitItemIds, defaultHairItem])

  async function createInLibrary() {
    try {
      const row = await createLibraryCharacter({
        data: { name: slotName || t('characters.unnamed') },
      })
      await queryClient.invalidateQueries({ queryKey: ['library'] })
      onLink(row.id)
      toast.success(t('charParts.created'))
    } catch {
      toast.error(t('charParts.createFailed'))
    }
  }

  const libraryHref = linked
    ? `/characters?tab=characters&id=${linked.id}${
        linked.projectId !== null ? `&projectId=${linked.projectId}` : ''
      }`
    : null

  return (
    <div
      className="space-y-3 rounded-lg border border-border/60 bg-card/40 p-2.5"
      data-parts-view
    >
      {/* Identity: library character */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {t('charParts.libraryCharacter')}
          </Label>
          {!linked && (
            <Button
              variant="ghost"
              size="xs"
              className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => void createInLibrary()}
              disabled={!library}
            >
              <HugeiconsIcon icon={Add01Icon} className="size-3" />
              {t('charParts.newInLibrary')}
            </Button>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Popover open={pickOpen} onOpenChange={setPickOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-library-character-select
                className={cn(
                  'flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border px-2 text-left text-sm transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  linked
                    ? 'border-primary/30 bg-primary/10'
                    : 'border-border bg-input/20 text-muted-foreground',
                )}
              >
                {linked ? (
                  <SmallThumb path={linked.thumbnailPath} className="size-6" />
                ) : (
                  <HugeiconsIcon
                    icon={UserIcon}
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                )}
                <span className="min-w-0 flex-1 truncate font-medium">
                  {linked ? linked.name : t('charParts.none')}
                </span>
                {linked && linked.projectId !== null && (
                  <Badge
                    variant="outline"
                    className="h-4 shrink-0 px-1 text-[10px]"
                  >
                    {t('parts.projectOnly')}
                  </Badge>
                )}
                {broken && (
                  <Badge
                    variant="outline"
                    className="h-4 shrink-0 border-destructive/50 px-1 text-[10px] text-destructive"
                    data-link-broken
                  >
                    {t('charParts.linkBroken')}
                  </Badge>
                )}
                <HugeiconsIcon
                  icon={ArrowDown01Icon}
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="w-[min(17rem,calc(100vw-2rem))] p-0"
              data-block-shortcuts
            >
              <Command>
                <CommandInput placeholder={t('charParts.search')} />
                <CommandList className="max-h-72">
                  <CommandEmpty>{t('charParts.noneFound')}</CommandEmpty>
                  <CommandGroup>
                    <CommandItem
                      value="__none__"
                      onSelect={() => {
                        onLink(null)
                        setPickOpen(false)
                      }}
                    >
                      {t('charParts.none')}
                    </CommandItem>
                  </CommandGroup>
                  {globalChars && globalChars.length > 0 && (
                    <CommandGroup heading={t('parts.groupGlobal')}>
                      {globalChars.map((c) => (
                        <CommandItem
                          key={c.id}
                          value={`${c.name} ${c.id}`}
                          onSelect={() => {
                            onLink(c.id)
                            setPickOpen(false)
                          }}
                          className="gap-2"
                        >
                          <SmallThumb
                            path={c.thumbnailPath}
                            className="size-6"
                          />
                          <span className="min-w-0 flex-1 truncate">
                            {c.name}
                          </span>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  )}
                  {projectChars && projectChars.length > 0 && (
                    <CommandGroup heading={t('parts.groupProject')}>
                      {projectChars.map((c) => (
                        <CommandItem
                          key={c.id}
                          value={`${c.name} ${c.id}`}
                          onSelect={() => {
                            onLink(c.id)
                            setPickOpen(false)
                          }}
                          className="gap-2"
                        >
                          <SmallThumb
                            path={c.thumbnailPath}
                            className="size-6"
                          />
                          <span className="min-w-0 flex-1 truncate">
                            {c.name}
                          </span>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  )}
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>

          {linked && libraryHref && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('charParts.editInLibrary')}
                  asChild
                >
                  <a href={libraryHref} target="_blank" rel="noreferrer">
                    <HugeiconsIcon
                      icon={LinkSquare02Icon}
                      className="size-3.5"
                    />
                  </a>
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('charParts.editInLibrary')}</TooltipContent>
            </Tooltip>
          )}
          {linked && linked.projectId === null && onDetach && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('characters.more')}
                >
                  <HugeiconsIcon
                    icon={MoreHorizontalIcon}
                    className="size-4"
                  />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setDetachOpen(true)}>
                  {t('charParts.detach')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {broken && (
          <p className="text-xs text-muted-foreground" data-link-broken-hint>
            {t('charParts.linkBrokenHint')}
          </p>
        )}
      </div>

      {/* Wardrobe: Hair + Preset/Outfit */}
      <OutfitItemsEditor
        entries={state.outfitItemIds}
        onChange={onOutfit}
        items={library?.items ?? []}
        areas={library?.areas}
        presets={library?.presets}
        projectId={projectId}
        showPresetMenu
        collapsibleItems
        resolvedHair={linked?.defaultHair ?? null}
        hairHint={
          defaultHairItem
            ? t('parts.hairHintCharacter', { name: defaultHairItem.name })
            : t('parts.hairHintNone')
        }
        {...outfitDecor}
      />

      {localAxes.length > 0 && (
        <div className="space-y-1.5">
          <Label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {t('charParts.axisDefaults')}
          </Label>
          <div className="space-y-2">
            {localAxes.map((axis) => (
              <AxisSegmented
                key={axis.id}
                axis={axis}
                value={state.axisValues[String(axis.id)] ?? null}
                onChange={(v) => onAxis(axis.id, v)}
                inheritLabel={t('parts.inheritDefault')}
              />
            ))}
          </div>
        </div>
      )}

      {children}

      {onDetach && (
        <ConfirmDialog
          open={detachOpen}
          onOpenChange={setDetachOpen}
          title={t('charParts.detachTitle')}
          description={t('charParts.detachDesc')}
          actionLabel={t('charParts.detach')}
          variant="default"
          onConfirm={onDetach}
        />
      )}
    </div>
  )
}

/**
 * Workspace Chars tab: every change is saved immediately and sends only the
 * changed field, so it never clobbers the debounced prompt save.
 */
export function CharacterPartsPanel({
  projectId,
  slotId,
  slotName,
  slot,
}: {
  projectId: number
  slotId: number
  slotName: string
  slot: SlotPartsFields
}) {
  const { t } = useTranslation()
  const router = useRouter()
  const queryClient = useQueryClient()
  const [state, setState] = useState<PartsState>(() => parseState(slot))
  const chainRef = useRef<Promise<void>>(Promise.resolve())
  const busyRef = useRef(0)
  const failedRef = useRef(false)
  const slotRef = useRef(slot)
  slotRef.current = slot

  const serverKey = `${slot.libraryCharacterId}|${slot.outfitItemIds ?? ''}|${slot.axisValues ?? ''}`
  useEffect(() => {
    if (busyRef.current === 0) setState(parseState(slot))
  }, [serverKey])

  function persist(
    next: Partial<PartsState>,
    patch: {
      libraryCharacterId?: number | null
      outfitItemIds?: Array<OutfitEntry>
      axisValues?: Record<string, number>
    },
  ) {
    setState((s) => ({ ...s, ...next }))
    busyRef.current++
    chainRef.current = chainRef.current
      .then(async () => {
        await updateCharacter({ data: { id: slotId, ...patch } })
        await router.invalidate()
      })
      .catch(() => {
        toast.error(t('workspace.characterSaveFailed'))
        failedRef.current = true
      })
      .finally(() => {
        busyRef.current--
        if (busyRef.current === 0 && failedRef.current) {
          failedRef.current = false
          setState(parseState(slotRef.current))
        }
      })
  }

  usePendingSave({
    flush: async () => {
      await chainRef.current
    },
  })

  function setAxis(axisId: number, value: number | null) {
    const axisValues = { ...state.axisValues }
    if (value === null) delete axisValues[String(axisId)]
    else axisValues[String(axisId)] = value
    persist({ axisValues }, { axisValues })
  }

  async function detach() {
    try {
      await chainRef.current
      await detachCharacterSlot({ data: { characterSlotId: slotId } })
      await router.invalidate()
      await queryClient.invalidateQueries({ queryKey: ['library'] })
      toast.success(t('charParts.detached'))
    } catch {
      toast.error(t('charParts.detachFailed'))
    }
  }

  return (
    <CharacterPartsView
      projectId={projectId}
      slotName={slotName}
      state={state}
      onLink={(id) =>
        persist({ libraryCharacterId: id }, { libraryCharacterId: id })
      }
      onOutfit={(next) =>
        persist({ outfitItemIds: next }, { outfitItemIds: next })
      }
      onAxis={setAxis}
      onDetach={() => void detach()}
    />
  )
}

export function PartsPromptHint() {
  const { t } = useTranslation()
  return (
    <p className="text-xs text-muted-foreground" data-parts-hint>
      {t('ux.slotExtraPromptHint')}
    </p>
  )
}
