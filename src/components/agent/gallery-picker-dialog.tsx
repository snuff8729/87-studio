/**
 * 📎 → "From gallery…": recent images grid with a project filter, pick up to
 * `max` images → `{type:'image', imageId}` attachments.
 */
import { useEffect, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import { Tick02Icon } from '@hugeicons/core-free-icons'
import { imageThumbUrl } from '@/lib/agent/urls'
import { listImages, listProjectsForFilter } from '@/server/functions/gallery'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const PAGE = 40

export function GalleryPickerDialog({
  open,
  onOpenChange,
  max,
  onPick,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  max: number
  onPick: (ids: Array<number>) => void
}) {
  const { t } = useTranslation()
  const [projectId, setProjectId] = useState<string>('all')
  const [picked, setPicked] = useState<Array<number>>([])

  useEffect(() => {
    if (open) setPicked([])
  }, [open])

  const { data: projects = [] } = useQuery({
    queryKey: ['agent-picker-projects'],
    queryFn: () => listProjectsForFilter(),
    enabled: open,
  })

  const images = useInfiniteQuery({
    queryKey: ['agent-picker-images', projectId],
    queryFn: ({ pageParam }) =>
      listImages({
        data: {
          page: pageParam,
          limit: PAGE,
          ...(projectId !== 'all' && { projectId: Number(projectId) }),
        },
      }),
    initialPageParam: 1,
    getNextPageParam: (last, all) =>
      last.length >= PAGE ? all.length + 1 : undefined,
    enabled: open,
  })
  const list = images.data?.pages.flat() ?? []

  function toggle(id: number) {
    setPicked((p) =>
      p.includes(id)
        ? p.filter((x) => x !== id)
        : p.length >= max
          ? p
          : [...p, id],
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[min(720px,85vh)] flex-col gap-3 sm:max-w-3xl"
        data-agent-dialog
        data-agent-gallery-picker
      >
        <DialogHeader>
          <DialogTitle>{t('agent.picker.title')}</DialogTitle>
          <DialogDescription>
            {t('agent.picker.limit', { n: max })}
          </DialogDescription>
        </DialogHeader>
        <Select value={projectId} onValueChange={setProjectId}>
          <SelectTrigger className="w-60" data-agent-picker-project>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('agent.picker.allProjects')}</SelectItem>
            {projects.map((p) => (
              <SelectItem key={p.id} value={String(p.id)}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {list.length === 0 && !images.isLoading ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {t('agent.picker.empty')}
            </p>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2">
              {list.map((img) => {
                const on = picked.includes(img.id)
                const full = !on && picked.length >= max
                return (
                  <button
                    key={img.id}
                    type="button"
                    onClick={() => toggle(img.id)}
                    disabled={full}
                    data-agent-pick={img.id}
                    aria-pressed={on}
                    className={cn(
                      'relative aspect-square overflow-hidden rounded-md border-2 transition-colors',
                      on ? 'border-primary' : 'border-transparent',
                      full && 'opacity-40',
                    )}
                  >
                    <img
                      src={imageThumbUrl(img.thumbnailPath, img.filePath)}
                      alt=""
                      loading="lazy"
                      className="size-full object-cover"
                    />
                    {on && (
                      <span className="absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground">
                        <HugeiconsIcon icon={Tick02Icon} className="size-3.5" />
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          )}
          {images.hasNextPage && (
            <div className="flex justify-center py-3">
              <Button
                variant="outline"
                size="sm"
                disabled={images.isFetchingNextPage}
                onClick={() => void images.fetchNextPage()}
              >
                {t('agent.picker.loadMore')}
              </Button>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            disabled={picked.length === 0}
            data-agent-picker-attach
            onClick={() => {
              onPick(picked)
              onOpenChange(false)
            }}
          >
            {t('agent.picker.attach', { count: picked.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
