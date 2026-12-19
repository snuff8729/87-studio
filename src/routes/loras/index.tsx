import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowDown01Icon,
  PuzzleIcon,
  RefreshIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons'
import { LoraDetail } from '@/components/loras/lora-detail'
import { LoraThumb } from '@/components/loras/lora-thumb'
import { groupByFolder } from '@/components/loras/lora-picker'
import { LORAS_KEY, useLoraLibrary } from '@/components/loras/use-loras'
import { MasterDetail } from '@/components/common/master-detail'
import {
  HeaderActions,
  usePageHeader,
} from '@/components/layout/breadcrumb-context'
import { HeaderButton } from '@/components/layout/header-button'
import { Input } from '@/components/ui/input'
import { useIsMobile } from '@/hooks/use-mobile'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export const Route = createFileRoute('/loras/')({
  component: LorasPage,
  validateSearch: (search: Record<string, unknown>) => ({
    lora: typeof search.lora === 'string' && search.lora ? search.lora : undefined,
  }),
})

const COLLAPSED_KEY = '87studio-lora-groups-collapsed'

function useCollapsedFolders() {
  const [collapsed, setCollapsed] = useState<Array<string>>([])
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
      if (Array.isArray(v)) setCollapsed(v.filter((x) => typeof x === 'string'))
    } catch {
      // ignore
    }
  }, [])
  function toggle(folder: string) {
    setCollapsed((cur) => {
      const next = cur.includes(folder)
        ? cur.filter((f) => f !== folder)
        : [...cur, folder]
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next))
      } catch {
        // ignore
      }
      return next
    })
  }
  return [collapsed, toggle] as const
}

function LorasPage() {
  const { t } = useTranslation()
  const { lora: selected } = Route.useSearch()
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const qc = useQueryClient()
  const lib = useLoraLibrary()
  const items = lib.data?.items ?? []
  const [query, setQuery] = useState('')
  const [collapsed, toggleFolder] = useCollapsedFolders()

  usePageHeader({ count: items.length })

  function select(name: string | null) {
    void navigate({
      to: '/loras',
      search: { lora: name ?? undefined, imageDetail: undefined },
      // Opening a detail from the mobile list is a real step (phone Back)
      replace: !(isMobile && name !== null && !selected),
    })
  }

  const q = query.trim().toLowerCase()
  const filtered = useMemo(
    () =>
      q
        ? items.filter(
            (i) =>
              i.name.toLowerCase().includes(q) ||
              i.triggers.some((x) => x.text.toLowerCase().includes(q)),
          )
        : items,
    [items, q],
  )
  const groups = useMemo(() => groupByFolder(filtered), [filtered])

  // A selected LoRA in a collapsed folder: show it
  useEffect(() => {
    if (!selected) return
    const folder = items.find((i) => i.name === selected)?.folder
    if (folder !== undefined && collapsed.includes(folder)) toggleFolder(folder)
  }, [selected, items.length])

  const unavailable = lib.data?.available === 'none'

  const listPane = (
    <div className="flex h-full min-h-0 flex-col" data-lora-list>
      <div className="shrink-0 space-y-2 border-b p-2">
        <div className="relative">
          <HugeiconsIcon
            icon={Search01Icon}
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('loras.search')}
            className="h-8 pl-8 text-sm"
            aria-label={t('loras.search')}
            data-lora-search
          />
        </div>
        {lib.data?.available === 'folder' && (
          <p className="px-1 text-[11px] text-muted-foreground">
            {t('loras.folderOnly')}
          </p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {unavailable ? (
          <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
            <HugeiconsIcon
              icon={PuzzleIcon}
              className="size-6 text-muted-foreground/40"
            />
            <p className="text-sm text-muted-foreground" data-lora-unavailable>
              {lib.data?.reason === 'noFolder'
                ? t('loras.unavailable.noFolder')
                : t('loras.unavailable.noDir')}
            </p>
            <HeaderButton variant="outline" asChild>
              <Link
                to="/settings"
                search={{ imageDetail: undefined }}
                hash="settings-comfyui"
              >
                {t('loras.openSettings')}
              </Link>
            </HeaderButton>
          </div>
        ) : groups.length === 0 ? (
          <p className="px-4 py-12 text-center text-sm text-muted-foreground">
            {lib.isLoading ? t('common.loading') : t('loras.noResults')}
          </p>
        ) : (
          groups.map((g) => {
            // Searching shows every match (collapse state is kept)
            const open = !!q || !collapsed.includes(g.folder)
            return (
              <div key={g.folder} className="mb-1" data-lora-group={g.folder}>
                <button
                  type="button"
                  onClick={() => toggleFolder(g.folder)}
                  aria-expanded={open}
                  className="flex h-7 w-full items-center gap-1 px-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  <HugeiconsIcon
                    icon={ArrowDown01Icon}
                    className={cn(
                      'size-3.5 transition-transform',
                      !open && '-rotate-90',
                    )}
                  />
                  <span className="truncate">{g.folder || t('loras.root')}</span>
                  <span className="tabular-nums text-muted-foreground/60">
                    {g.items.length}
                  </span>
                </button>
                {open &&
                  g.items.map((item) => {
                    const active = item.name === selected
                    return (
                      <button
                        key={item.name}
                        type="button"
                        onClick={() => select(item.name)}
                        data-list-row
                        data-lora-item={item.name}
                        data-active={active || undefined}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left transition-colors',
                          active ? 'bg-primary/15' : 'hover:bg-accent',
                        )}
                      >
                        <LoraThumb url={item.thumbUrl} className="size-10" />
                        <span className="min-w-0 flex-1">
                          <span
                            className={cn(
                              'block truncate text-sm font-medium',
                              item.missing && 'text-muted-foreground line-through',
                            )}
                            title={item.name}
                          >
                            {item.display}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {item.missing
                              ? t('loras.missing')
                              : t('loras.keywordCount', {
                                  count: item.triggers.length,
                                })}
                          </span>
                        </span>
                        {item.imageCount > 0 && (
                          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                            {item.imageCount}
                          </span>
                        )}
                      </button>
                    )
                  })}
              </div>
            )
          })
        )}
      </div>
    </div>
  )

  const detailPane = selected ? (
    <LoraDetail key={selected} name={selected} />
  ) : (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
      <HugeiconsIcon
        icon={PuzzleIcon}
        className="size-6 text-muted-foreground/30"
      />
      <p className="text-sm text-muted-foreground">{t('loras.selectOne')}</p>
    </div>
  )

  return (
    <>
      <HeaderActions>
        <HeaderButton
          variant="ghost"
          onClick={() => void qc.invalidateQueries({ queryKey: LORAS_KEY })}
          aria-label={t('loras.refresh')}
          title={t('loras.refresh')}
          data-lora-refresh
        >
          <HugeiconsIcon icon={RefreshIcon} />
          <span className="max-md:hidden">{t('loras.refresh')}</span>
        </HeaderButton>
      </HeaderActions>
      <MasterDetail
        id="loras"
        list={listPane}
        detail={detailPane}
        hasSelection={!!selected}
        onBack={() => select(null)}
        backLabel={t('loras.title')}
      />
    </>
  )
}
