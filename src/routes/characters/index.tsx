import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Copy01Icon,
  Delete02Icon,
  Edit02Icon,
  FilterHorizontalIcon,
  Settings02Icon,
} from '@hugeicons/core-free-icons'
import type { ListEntry } from '@/components/library/library-list'
import type { RulesTab } from '@/components/library/rules-dialog'
import type { MenuEntry } from '@/components/workspace/scene-templates/row-menu'
import { LibraryList } from '@/components/library/library-list'
import { OwnerDetail } from '@/components/library/owner-detail'
import { PresetDetail } from '@/components/library/preset-detail'
import { LibraryRulesDialog } from '@/components/library/rules-dialog'
import { NameForm } from '@/components/library/name-form'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { MasterDetail } from '@/components/common/master-detail'
import {
  HeaderActions,
  usePageHeader,
} from '@/components/layout/breadcrumb-context'
import { HeaderButton } from '@/components/layout/header-button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useIsMobile } from '@/hooks/use-mobile'
import { useTranslation } from '@/lib/i18n'
import { itemMatchesTopArea } from '@/lib/preset-match'
import { nextCopyName } from '@/lib/scene-templates'
import { cn } from '@/lib/utils'
import {
  createLibraryCharacter,
  createOutfitItem,
  createPreset,
  deleteLibraryCharacter,
  deleteOutfitItem,
  deletePreset,
  duplicateLibraryCharacter,
  duplicateOutfitItem,
  getLibrary,
  getLibraryUsage,
  updateLibraryCharacter,
  updateOutfitItem,
  updatePreset,
} from '@/server/functions/library'

type AssetTab = 'characters' | 'presets' | 'outfits' | 'hair'
type SearchTab = AssetTab | 'axes'
const ASSET_TABS: ReadonlyArray<AssetTab> = [
  'characters',
  'presets',
  'outfits',
  'hair',
]
const SEARCH_TABS: ReadonlyArray<SearchTab> = [...ASSET_TABS, 'axes']
const isItemTab = (tab: AssetTab): tab is 'outfits' | 'hair' =>
  tab === 'outfits' || tab === 'hair'

function toId(v: unknown): number | undefined {
  const n = Number(v)
  return Number.isInteger(n) && n > 0 ? n : undefined
}

export const Route = createFileRoute('/characters/')({
  component: CharactersPage,
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: SearchTab; id?: number; projectId?: number; areas?: true } => ({
    tab: SEARCH_TABS.includes(search.tab as SearchTab)
      ? (search.tab as SearchTab)
      : undefined,
    id: toId(search.id),
    projectId: toId(search.projectId),
    areas: search.areas ? true : undefined,
  }),
})

type DeleteTarget = {
  tab: AssetTab
  id: number
  name: string
  usage?: string
}

function CharactersPage() {
  const {
    tab: tabParam,
    id: selectedId,
    projectId,
    areas: areasParam,
  } = Route.useSearch()
  const isLegacyRulesUrl = tabParam === 'axes'
  const tab: AssetTab =
    tabParam && tabParam !== 'axes' ? tabParam : 'characters'
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const { t } = useTranslation()
  const qc = useQueryClient()

  const { data: lib } = useQuery({
    queryKey: ['library', projectId ?? null],
    queryFn: () => getLibrary({ data: { projectId } }),
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  })
  const refresh = () => qc.invalidateQueries({ queryKey: ['library'] })
  const onError = (e: Error) => toast.error(e.message || t('library.failed'))

  const [renaming, setRenaming] = useState<{
    tab: AssetTab
    id: number
    name: string
  } | null>(null)
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null)
  const [areaFilter, setAreaFilter] = useState<number | null>(null)
  const [rulesOpen, setRulesOpen] = useState(isLegacyRulesUrl)
  const [rulesInitialTab, setRulesInitialTab] = useState<RulesTab>(
    areasParam ? 'areas' : 'axes',
  )

  // Deep links to `?tab=axes` / `?tab=axes&areas=true` open the Rules dialog
  useEffect(() => {
    if (isLegacyRulesUrl) {
      setRulesInitialTab(areasParam ? 'areas' : 'axes')
      setRulesOpen(true)
    }
  }, [isLegacyRulesUrl, areasParam])

  const characters = lib?.characters ?? []
  const items = lib?.items ?? []
  const outfitItems = items.filter((i) => i.kind !== 'hair')
  const hairItems = items.filter((i) => i.kind === 'hair')
  const presets = lib?.presets ?? []
  const areas = lib?.areas ?? []
  const topAreas = useMemo(
    () => areas.filter((a) => a.parentId === null),
    [areas],
  )
  const globalAxes = (lib?.axes ?? []).filter(
    (a) => a.ownerCharacterId === null && a.ownerItemId === null,
  )

  const counts: Record<AssetTab, number> = {
    characters: characters.length,
    presets: presets.length,
    outfits: outfitItems.length,
    hair: hairItems.length,
  }
  usePageHeader({ count: lib ? counts[tab] : null })

  function select(id: number | null, nextTab: AssetTab = tab) {
    if (nextTab !== tab) setAreaFilter(null)
    void navigate({
      to: '/characters',
      search: {
        tab: nextTab === 'characters' ? undefined : nextTab,
        id: id ?? undefined,
        projectId,
        areas: undefined,
        imageDetail: undefined,
      },
      replace: !(isMobile && id !== null && selectedId === undefined),
    })
  }

  // ─── Mutations ────────────────────────────────────────────────────────────

  const create = useMutation({
    mutationFn: async (v: { name: string }) => {
      if (tab === 'characters')
        return createLibraryCharacter({ data: { name: v.name } })
      if (isItemTab(tab))
        return createOutfitItem({
          data: { name: v.name, kind: tab === 'hair' ? 'hair' : 'outfit' },
        })
      return createPreset({ data: { name: v.name } })
    },
    onSuccess: async (row) => {
      await refresh()
      select(row.id)
    },
    onError,
  })

  const rename = useMutation({
    mutationFn: async (v: { tab: AssetTab; id: number; name: string }) => {
      if (v.tab === 'characters')
        return updateLibraryCharacter({ data: { id: v.id, name: v.name } })
      if (isItemTab(v.tab))
        return updateOutfitItem({ data: { id: v.id, name: v.name } })
      return updatePreset({ data: { id: v.id, name: v.name } })
    },
    onSuccess: () => refresh(),
    onError,
  })

  const duplicate = useMutation({
    mutationFn: async (v: { tab: AssetTab; id: number }) => {
      if (v.tab === 'characters')
        return duplicateLibraryCharacter({ data: v.id })
      if (isItemTab(v.tab)) return duplicateOutfitItem({ data: v.id })
      const src = presets.find((p) => p.id === v.id)
      if (!src) throw new Error(t('library.notFound'))
      return createPreset({
        data: {
          name: nextCopyName(
            src.name,
            presets.map((p) => p.name),
          ),
          description: src.description ?? undefined,
          itemIds: src.entries,
        },
      })
    },
    onSuccess: async (row) => {
      await refresh()
      select(row.id)
    },
    onError,
  })

  const remove = useMutation({
    mutationFn: async (v: DeleteTarget) => {
      if (v.tab === 'characters') return deleteLibraryCharacter({ data: v.id })
      if (isItemTab(v.tab)) return deleteOutfitItem({ data: v.id })
      return deletePreset({ data: v.id })
    },
    onSuccess: async (_r, v) => {
      await refresh()
      if (selectedId === v.id) select(null)
    },
    onError,
  })

  async function askDelete(entry: ListEntry) {
    const target: DeleteTarget = { tab, id: entry.id, name: entry.title }
    if (tab === 'characters' || isItemTab(tab)) {
      try {
        const u = await getLibraryUsage({
          data: {
            kind: tab === 'characters' ? 'character' : 'item',
            id: entry.id,
          },
        })
        const parts: Array<string> = []
        if (u.slots > 0)
          parts.push(
            t('library.deleteUsed', { slots: u.slots, projects: u.projects }),
          )
        if (u.characters > 0)
          parts.push(t('library.deleteHairDefault', { count: u.characters }))
        if (u.scenes > 0)
          parts.push(t('library.deleteHairScenes', { count: u.scenes }))
        target.usage = parts.length
          ? parts.join(' ')
          : t('library.deleteUnused')
      } catch {
        // fall through without usage info
      }
    } else {
      target.usage = t('library.deletePresetDesc')
    }
    setDeleting(target)
  }

  function menuFor(entry: ListEntry): Array<MenuEntry> {
    return [
      {
        id: 'rename',
        label: t('library.rename'),
        icon: Edit02Icon,
        onSelect: () => setRenaming({ tab, id: entry.id, name: entry.title }),
      },
      {
        id: 'duplicate',
        label: t('library.duplicate'),
        icon: Copy01Icon,
        onSelect: () => duplicate.mutate({ tab, id: entry.id }),
      },
      {
        id: 'delete',
        label: t('library.delete'),
        icon: Delete02Icon,
        destructive: true,
        separator: true,
        onSelect: () => void askDelete(entry),
      },
    ]
  }

  // ─── List data per tab ────────────────────────────────────────────────────

  const filteredOutfits = useMemo(() => {
    if (areaFilter === null) return outfitItems
    return outfitItems.filter((i) =>
      itemMatchesTopArea(i.areaIds, areaFilter, areas),
    )
  }, [outfitItems, areaFilter, areas])

  const areaNameById = useMemo(
    () => new Map(areas.map((a) => [a.id, a.name])),
    [areas],
  )

  const entries: Array<ListEntry> =
    tab === 'characters'
      ? characters.map((c) => ({
          id: c.id,
          title: c.name,
          subtitle: t('library.fragmentCount', { count: c.fragments.length }),
          projectOnly: c.projectId !== null,
          hasThumb: true,
          thumbnailPath: c.thumbnailPath,
        }))
      : tab === 'presets'
        ? presets.map((p) => ({
            id: p.id,
            title: p.name,
            subtitle: t('library.itemCount', { count: p.itemIds.length }),
            hasThumb: true,
            thumbnailPath: p.thumbnailPath,
          }))
        : tab === 'hair'
          ? hairItems.map((c) => ({
              id: c.id,
              title: c.name,
              subtitle: t('library.fragmentCount', {
                count: c.fragments.length,
              }),
              projectOnly: c.projectId !== null,
              hasThumb: true,
              thumbnailPath: c.thumbnailPath,
            }))
          : filteredOutfits.map((c) => {
              const areaText = c.areaIds
                .map((id) => areaNameById.get(id))
                .filter(Boolean)
                .join(' · ')
              return {
                id: c.id,
                title: c.name,
                subtitle:
                  areaText ||
                  t('library.fragmentCount', { count: c.fragments.length }),
                projectOnly: c.projectId !== null,
                hasThumb: true,
                thumbnailPath: c.thumbnailPath,
              }
            })

  const tabLabels: Record<AssetTab, string> = {
    characters: t('library.tabCharacters'),
    presets: t('library.tabPresets'),
    outfits: t('library.tabOutfits'),
    hair: t('library.tabHair'),
  }
  const searchPlaceholders: Record<AssetTab, string> = {
    characters: t('library.searchCharacters'),
    presets: t('library.searchPresets'),
    outfits: t('library.searchOutfits'),
    hair: t('library.searchHair'),
  }
  const emptyTexts: Record<AssetTab, string> = {
    characters: t('library.emptyCharacters'),
    presets: t('library.emptyPresets'),
    outfits: t('library.emptyOutfits'),
    hair: t('library.emptyHair'),
  }
  const newTitles: Record<AssetTab, string> = {
    characters: t('library.newCharacter'),
    presets: t('library.newPreset'),
    outfits: t('library.newOutfit'),
    hair: t('library.newHair'),
  }
  const selectTexts: Record<AssetTab, string> = {
    characters: t('library.selectCharacter'),
    presets: t('library.selectPreset'),
    outfits: t('library.selectOutfit'),
    hair: t('library.selectHair'),
  }

  const header = (
    <Tabs value={tab} onValueChange={(v) => select(null, v as AssetTab)}>
      <TabsList className="grid w-full grid-cols-4">
        {ASSET_TABS.map((id) => (
          <TabsTrigger key={id} value={id} className="px-1 text-xs sm:text-sm">
            {tabLabels[id]}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  )

  const activeAreaName =
    areaFilter !== null ? areaNameById.get(areaFilter) : undefined
  const outfitAreaFilterAddon =
    tab === 'outfits' && topAreas.length > 0 ? (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-outfit-area-filter
            data-active={areaFilter !== null || undefined}
            title={t('library.itemAreas')}
            aria-label={t('library.itemAreas')}
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full transition-colors',
              areaFilter !== null
                ? 'h-5 max-w-24 truncate bg-primary/15 px-2 text-[11px] whitespace-nowrap text-primary'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {activeAreaName ?? (
              <HugeiconsIcon
                icon={FilterHorizontalIcon}
                className="size-3.5"
              />
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="max-h-72 w-auto min-w-44 overflow-y-auto"
        >
          <DropdownMenuRadioGroup
            value={areaFilter !== null ? String(areaFilter) : 'all'}
            onValueChange={(v) =>
              setAreaFilter(v === 'all' ? null : Number(v))
            }
          >
            <DropdownMenuRadioItem value="all">
              {t('ux.areaFilterAll')}
              <span className="ml-auto pl-3 text-xs text-muted-foreground tabular-nums">
                {outfitItems.length}
              </span>
            </DropdownMenuRadioItem>
            {topAreas.map((a) => {
              const count = outfitItems.filter((i) =>
                itemMatchesTopArea(i.areaIds, a.id, areas),
              ).length
              return (
                <DropdownMenuRadioItem key={a.id} value={String(a.id)}>
                  <span className="truncate">{a.name}</span>
                  <span className="ml-auto pl-3 text-xs text-muted-foreground tabular-nums">
                    {count}
                  </span>
                </DropdownMenuRadioItem>
              )
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : undefined

  const listPane = (
    <LibraryList
      header={header}
      entries={entries}
      selectedId={!isLegacyRulesUrl ? (selectedId ?? null) : null}
      onSelect={(id) => select(id)}
      searchPlaceholder={searchPlaceholders[tab]}
      searchAddon={outfitAreaFilterAddon}
      emptyText={emptyTexts[tab]}
      newTitle={newTitles[tab]}
      menuFor={(entry) => menuFor(entry)}
      renderNewForm={(close) => (
        <NameForm
          placeholder={t('library.namePlaceholder')}
          onSubmit={async (name) => {
            await create.mutateAsync({ name })
            close()
          }}
        />
      )}
    />
  )

  // ─── Detail ───────────────────────────────────────────────────────────────

  let detail: React.ReactNode = null
  if (!isLegacyRulesUrl && selectedId !== undefined && lib) {
    if (tab === 'characters' || isItemTab(tab)) {
      const row = (
        tab === 'characters'
          ? characters
          : tab === 'hair'
            ? hairItems
            : outfitItems
      ).find((r) => r.id === selectedId)
      detail = row ? (
        <OwnerDetail
          key={`${tab}-${row.id}`}
          kind={tab === 'characters' ? 'character' : 'item'}
          row={row}
          axes={lib.axes}
          areas={areas}
          items={items}
        />
      ) : null
    } else {
      const row = presets.find((p) => p.id === selectedId)
      detail = row ? (
        <PresetDetail
          key={row.id}
          preset={row}
          items={items}
          characters={characters}
          axes={lib.axes}
          areas={areas}
        />
      ) : null
    }
    if (!detail) {
      detail = (
        <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
          {t('library.notFound')}
        </div>
      )
    }
  } else {
    detail = (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {selectTexts[tab]}
      </div>
    )
  }

  return (
    <>
      <HeaderActions>
        <HeaderButton
          variant="outline"
          aria-label={t('ux.rulesButton')}
          title={t('ux.rulesButton')}
          data-open-rules
          onClick={() => {
            setRulesInitialTab('axes')
            setRulesOpen(true)
          }}
        >
          <HugeiconsIcon icon={Settings02Icon} />
          <span className="hidden sm:inline">{t('ux.rulesButton')}</span>
        </HeaderButton>
      </HeaderActions>

      <MasterDetail
        id={`characters-${tab}`}
        list={listPane}
        detail={detail}
        hasSelection={!isLegacyRulesUrl && selectedId !== undefined}
        onBack={() => select(null)}
        backLabel={tabLabels[tab]}
      />

      <LibraryRulesDialog
        open={rulesOpen}
        onOpenChange={(open) => {
          setRulesOpen(open)
          if (!open && isLegacyRulesUrl) select(null, 'characters')
        }}
        initialTab={rulesInitialTab}
        initialAxisId={isLegacyRulesUrl ? selectedId : undefined}
        globalAxes={globalAxes}
        areas={areas}
        items={items}
      />

      <Dialog
        open={renaming !== null}
        onOpenChange={(open) => !open && setRenaming(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('library.renameTitle')}</DialogTitle>
          </DialogHeader>
          {renaming && (
            <NameForm
              key={`${renaming.tab}-${renaming.id}`}
              placeholder={t('library.namePlaceholder')}
              initial={renaming.name}
              actionLabel={t('common.save')}
              onSubmit={async (name) => {
                await rename.mutateAsync({ ...renaming, name })
                setRenaming(null)
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t('library.deleteTitle', { name: deleting?.name ?? '' })}
        description={deleting?.usage ?? ''}
        onConfirm={async () => {
          if (deleting) await remove.mutateAsync(deleting)
        }}
      />
    </>
  )
}
