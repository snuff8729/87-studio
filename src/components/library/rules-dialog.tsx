import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  Delete02Icon,
} from '@hugeicons/core-free-icons'
import { AreasEditor } from './areas-editor'
import { AxisEditor } from './axis-editor'
import { NewAxisForm } from './local-axes'
import type { PartsAxis } from '@/lib/character-parts'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { InlineName } from '@/components/common/sortable-list/inline-name'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import {
  deleteAxis,
  renameAxis,
  reorderAxes,
} from '@/server/functions/library'

export type RulesTab = 'axes' | 'areas'

/**
 * Isolated settings dialog for Parts metadata rules:
 * Global Axes (View, Framing, …) and Body Areas (Top > Neck/Chest/Arms, …).
 * Keeps schema/rule management out of the primary creative asset tabs.
 */
export function LibraryRulesDialog({
  open,
  onOpenChange,
  initialTab = 'axes',
  initialAxisId,
  globalAxes,
  areas,
  items,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTab?: RulesTab
  initialAxisId?: number
  globalAxes: Array<PartsAxis>
  areas: Array<{ id: number; name: string; parentId: number | null }>
  items: Array<{
    areaIds: Array<number>
    fragments?: Array<{ areaIds?: Array<number> }>
  }>
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const refresh = () => qc.invalidateQueries({ queryKey: ['library'] })
  const onError = (e: Error) => toast.error(e.message || t('library.failed'))

  const [tab, setTab] = useState<RulesTab>(initialTab)
  const [selectedAxisId, setSelectedAxisId] = useState<number | null>(
    initialAxisId ?? globalAxes[0]?.id ?? null,
  )
  const [newAxisOpen, setNewAxisOpen] = useState(false)
  const [deletingAxis, setDeletingAxis] = useState<{
    id: number
    name: string
  } | null>(null)

  useEffect(() => {
    if (!open) return
    setTab(initialTab)
    if (initialAxisId != null) setSelectedAxisId(initialAxisId)
    else if (
      selectedAxisId == null ||
      !globalAxes.some((a) => a.id === selectedAxisId)
    ) {
      setSelectedAxisId(globalAxes[0]?.id ?? null)
    }
  }, [open, initialTab, initialAxisId, globalAxes])

  const rename = useMutation({
    mutationFn: (v: { id: number; name: string }) => renameAxis({ data: v }),
    onSuccess: () => refresh(),
    onError,
  })
  const move = useMutation({
    mutationFn: (ids: Array<number>) => reorderAxes({ data: { ids } }),
    onSuccess: () => refresh(),
    onError,
  })
  const remove = useMutation({
    mutationFn: (id: number) => deleteAxis({ data: id }),
    onSuccess: async (_r, id) => {
      await refresh()
      if (selectedAxisId === id) {
        const rest = globalAxes.filter((a) => a.id !== id)
        setSelectedAxisId(rest[0]?.id ?? null)
      }
    },
    onError,
  })

  const selectedAxis = globalAxes.find((a) => a.id === selectedAxisId) ?? null

  function swapAxis(index: number, dir: -1 | 1) {
    const ids = globalAxes.map((a) => a.id)
    const j = index + dir
    if (j < 0 || j >= ids.length) return
    ;[ids[index], ids[j]] = [ids[j], ids[index]]
    move.mutate(ids)
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="flex h-[min(82vh,44rem)] max-w-[min(56rem,94vw)] flex-col gap-0 p-0 sm:max-w-[min(56rem,94vw)]"
          data-rules-dialog
        >
          <DialogHeader className="shrink-0 border-b px-4 pt-4 pb-3 pr-10">
            <DialogTitle>{t('ux.rulesTitle')}</DialogTitle>
            <DialogDescription>{t('ux.rulesSubtitle')}</DialogDescription>
            <Tabs
              value={tab}
              onValueChange={(v) => setTab(v as RulesTab)}
              className="pt-2"
            >
              <TabsList className="grid w-full max-w-xs grid-cols-2">
                <TabsTrigger value="axes" className="text-xs sm:text-sm">
                  {t('ux.rulesTabAxes')} ({globalAxes.length})
                </TabsTrigger>
                <TabsTrigger
                  value="areas"
                  className="text-xs sm:text-sm"
                  data-areas-entry
                >
                  {t('ux.rulesTabAreas')} ({areas.length})
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </DialogHeader>

          <div className="min-h-0 flex-1 overflow-hidden">
            {tab === 'axes' ? (
              <div className="grid h-full min-h-0 grid-cols-1 md:grid-cols-[15rem_1fr]">
                {/* Left axis list */}
                <div className="flex min-h-0 flex-col border-b md:border-r md:border-b-0">
                  <div className="flex items-center justify-between border-b px-3 py-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      {t('ux.rulesTabAxes')}
                    </span>
                    <Popover open={newAxisOpen} onOpenChange={setNewAxisOpen}>
                      <PopoverTrigger asChild>
                        <Button size="xs" variant="outline" data-new-entry>
                          <HugeiconsIcon icon={Add01Icon} className="size-3.5" />
                          {t('library.newShort')}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent
                        align="end"
                        className="w-72 gap-3 p-3"
                        data-block-shortcuts
                      >
                        <div className="text-sm font-medium">
                          {t('library.newAxis')}
                        </div>
                        <NewAxisForm
                          autoFocus
                          onCreated={(axis) => {
                            setNewAxisOpen(false)
                            setSelectedAxisId(axis.id)
                          }}
                        />
                      </PopoverContent>
                    </Popover>
                  </div>
                  <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
                    {globalAxes.length === 0 ? (
                      <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                        {t('library.emptyAxes')}
                      </p>
                    ) : (
                      globalAxes.map((axis, idx) => {
                        const active = axis.id === selectedAxisId
                        return (
                          <div
                            key={axis.id}
                            className={cn(
                              'group flex items-center gap-1 rounded-lg px-2 py-1.5 transition-colors',
                              active ? 'bg-primary/15' : 'hover:bg-accent',
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedAxisId(axis.id)}
                              className="min-w-0 flex-1 text-left"
                            >
                              <div className="truncate text-sm font-medium">
                                {axis.name}
                              </div>
                              <div className="truncate text-[11px] text-muted-foreground">
                                {axis.values.map((v) => v.name).join(' · ')}
                              </div>
                            </button>
                            <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                disabled={idx === 0}
                                aria-label={t('library.moveUp')}
                                onClick={() => swapAxis(idx, -1)}
                              >
                                <HugeiconsIcon
                                  icon={ArrowUp01Icon}
                                  className="size-3.5"
                                />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                disabled={idx === globalAxes.length - 1}
                                aria-label={t('library.moveDown')}
                                onClick={() => swapAxis(idx, 1)}
                              >
                                <HugeiconsIcon
                                  icon={ArrowDown01Icon}
                                  className="size-3.5"
                                />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label={t('library.delete')}
                                onClick={() =>
                                  setDeletingAxis({
                                    id: axis.id,
                                    name: axis.name,
                                  })
                                }
                              >
                                <HugeiconsIcon
                                  icon={Delete02Icon}
                                  className="size-3.5 text-destructive"
                                />
                              </Button>
                            </div>
                          </div>
                        )
                      })
                    )}
                  </div>
                </div>

                {/* Right axis detail */}
                <div className="min-h-0 overflow-y-auto p-4">
                  {selectedAxis ? (
                    <div className="space-y-4" key={selectedAxis.id}>
                      <div>
                        <InlineName
                          value={selectedAxis.name}
                          onCommit={(name) =>
                            rename.mutate({ id: selectedAxis.id, name })
                          }
                          ariaLabel={t('library.renameAxis')}
                          className="-ml-2 h-9 text-lg font-medium"
                        />
                        <p className="mt-1 text-xs text-muted-foreground">
                          {t('library.globalAxesHint')}
                        </p>
                      </div>
                      <AxisEditor
                        axis={selectedAxis}
                        hideName
                        onDeleted={() => setSelectedAxisId(null)}
                      />
                    </div>
                  ) : (
                    <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                      {t('library.selectAxis')}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="h-full overflow-y-auto">
                <AreasEditor areas={areas} items={items} />
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deletingAxis !== null}
        onOpenChange={(o) => !o && setDeletingAxis(null)}
        title={t('library.deleteTitle', { name: deletingAxis?.name ?? '' })}
        description={t('library.deleteAxisDesc')}
        onConfirm={async () => {
          if (deletingAxis) await remove.mutateAsync(deletingAxis.id)
        }}
      />
    </>
  )
}
