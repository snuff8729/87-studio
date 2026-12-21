import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Add01Icon,
  PaintBrush02Icon,
  Search01Icon,
} from '@hugeicons/core-free-icons'
import type { StyleEngine } from '@/lib/style-bundles'
import { StyleDetail } from '@/components/styles/style-detail'
import { StyleThumb } from '@/components/styles/style-thumb'
import { EngineBadge } from '@/components/styles/engine-badge'
import { STYLES_KEY, useStyles } from '@/components/styles/use-styles'
import { MasterDetail } from '@/components/common/master-detail'
import { usePageHeader } from '@/components/layout/breadcrumb-context'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { useIsMobile } from '@/hooks/use-mobile'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { createStyle } from '@/server/functions/styles'

export const Route = createFileRoute('/styles/')({
  component: StylesPage,
  validateSearch: (search: Record<string, unknown>): { style?: number } => {
    const n = Number(search.style)
    return { style: Number.isInteger(n) && n > 0 ? n : undefined }
  },
})

/** First free "New style", "New style 2", … */
function freeName(base: string, taken: ReadonlyArray<string>): string {
  if (!taken.includes(base)) return base
  for (let n = 2; ; n++) {
    const name = `${base} ${n}`
    if (!taken.includes(name)) return name
  }
}

function StylesPage() {
  const { t } = useTranslation()
  const { style: selected } = Route.useSearch()
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const qc = useQueryClient()
  const { data, isLoading } = useStyles()
  const styles = useMemo(() => data ?? [], [data])
  const [query, setQuery] = useState('')
  const [engineFilter, setEngineFilter] = useState<'all' | StyleEngine>('all')
  const [creating, setCreating] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  /** The style just created: its name field gets the focus */
  const [focusNameId, setFocusNameId] = useState<number | null>(null)

  usePageHeader({ count: styles.length })

  function select(id: number | null) {
    void navigate({
      to: '/styles',
      search: { style: id ?? undefined, imageDetail: undefined },
      // Opening a detail from the mobile list is a real step (phone Back)
      replace: !(isMobile && id !== null && !selected),
    })
  }

  const hasBothEngines = useMemo(() => {
    const engines = new Set(styles.map((s) => s.engine))
    return engines.has('nai') && engines.has('comfyui')
  }, [styles])

  const q = query.trim().toLowerCase()
  const filtered = styles.filter((s) => {
    if (engineFilter !== 'all' && s.engine !== engineFilter) return false
    if (q && !s.name.toLowerCase().includes(q)) return false
    return true
  })

  async function handleCreate(engine: StyleEngine) {
    if (creating) return
    setCreating(true)
    setNewOpen(false)
    try {
      const row = await createStyle({
        data: {
          engine,
          name: freeName(
            t('styles.defaultName'),
            styles.map((s) => s.name),
          ),
        },
      })
      await qc.invalidateQueries({ queryKey: STYLES_KEY })
      setQuery('')
      setFocusNameId(row.id)
      select(row.id)
    } catch {
      toast.error(t('styles.createFailed'))
    } finally {
      setCreating(false)
    }
  }

  // Keep the selected row visible (after create / deep link)
  useEffect(() => {
    if (!selected) return
    listRef.current
      ?.querySelector(`[data-style-item="${selected}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [selected, styles.length])

  const listPane = (
    <div className="flex h-full min-h-0 flex-col" data-style-list>
      <div className="shrink-0 space-y-2 border-b p-2">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <HugeiconsIcon
              icon={Search01Icon}
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('styles.search')}
              aria-label={t('styles.search')}
              className="h-8 pl-8 text-sm"
              data-style-search
            />
          </div>
          <Popover open={newOpen} onOpenChange={setNewOpen}>
            <PopoverTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                className="h-8 shrink-0"
                disabled={creating}
                data-new-style
              >
                <HugeiconsIcon icon={Add01Icon} className="size-4" />
                {t('styles.newShort')}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className="w-60 space-y-1 p-1.5"
              data-block-shortcuts
              data-new-style-popover
            >
              <p className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">
                {t('styles.newFor')}
              </p>
              {(['nai', 'comfyui'] as const).map((e) => (
                <button
                  key={e}
                  type="button"
                  onClick={() => void handleCreate(e)}
                  data-new-style-engine={e}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                >
                  <EngineBadge engine={e} />
                  {e === 'nai' ? t('styles.newNai') : t('styles.newComfy')}
                </button>
              ))}
            </PopoverContent>
          </Popover>
        </div>
        {hasBothEngines && (
          <div className="flex items-center gap-1">
            {(['all', 'nai', 'comfyui'] as const).map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => setEngineFilter(e)}
                className={cn(
                  'h-6 rounded-md px-2 text-xs font-medium transition-colors',
                  engineFilter === e
                    ? 'bg-primary/15 text-primary'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >
                {e === 'all'
                  ? t('ux.styleEngineAll')
                  : e === 'nai'
                    ? 'NovelAI'
                    : 'ComfyUI'}
              </button>
            ))}
          </div>
        )}
      </div>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
            {styles.length === 0 && !isLoading && (
              <HugeiconsIcon
                icon={PaintBrush02Icon}
                className="size-6 text-muted-foreground/40"
              />
            )}
            <p className="text-sm text-muted-foreground">
              {isLoading
                ? t('common.loading')
                : styles.length === 0
                  ? t('styles.noStyles')
                  : t('styles.noResults')}
            </p>
            {styles.length === 0 && !isLoading && (
              <p className="text-xs text-muted-foreground">
                {t('styles.noStylesDesc')}
              </p>
            )}
          </div>
        ) : (
          filtered.map((s) => {
            const active = s.id === selected
            const summary = [
              s.summary,
              s.loras.length > 0
                ? t('styles.loraCount', { count: s.loras.length })
                : '',
            ]
              .filter(Boolean)
              .join(' · ')
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => select(s.id)}
                data-list-row
                data-style-item={s.id}
                data-active={active || undefined}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left transition-colors',
                  active ? 'bg-primary/15' : 'hover:bg-accent',
                )}
              >
                <StyleThumb url={s.thumbUrl} className="size-10" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-sm font-medium">
                      {s.name}
                    </span>
                    <EngineBadge engine={s.engine} />
                  </span>
                  {summary && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {summary}
                    </span>
                  )}
                </span>
                {s.imageCount > 0 && (
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {s.imageCount}
                  </span>
                )}
              </button>
            )
          })
        )}
      </div>
    </div>
  )

  const detailPane = selected ? (
    <StyleDetail
      key={selected}
      id={selected}
      autoFocusName={focusNameId === selected}
      onDeleted={() => select(null)}
      onSelect={select}
    />
  ) : (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
      <HugeiconsIcon
        icon={PaintBrush02Icon}
        className="size-6 text-muted-foreground/30"
      />
      <p className="text-sm text-muted-foreground">{t('styles.selectOne')}</p>
    </div>
  )

  return (
    <MasterDetail
      id="styles"
      list={listPane}
      detail={detailPane}
      hasSelection={!!selected}
      onBack={() => select(null)}
      backLabel={t('nav.styles')}
    />
  )
}
