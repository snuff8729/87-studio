import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useVirtualizer } from '@tanstack/react-virtual'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Download04Icon,
  FolderOpenIcon,
  Image02Icon,
} from '@hugeicons/core-free-icons'
import { TournamentDialog } from './tournament-dialog'
import { CompareDialog } from './compare-dialog'
import type { GridSize } from '@/lib/use-image-grid-size'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Slider } from '@/components/ui/slider'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { getSceneDetail, getSceneImages } from '@/server/functions/workspace'
import {
  updateProjectScene,
  upsertCharacterOverride,
} from '@/server/functions/project-scenes'
import { bulkUpdateImages, updateImage } from '@/server/functions/gallery'
import { extractPlaceholders } from '@/lib/placeholder'
import { useTranslation } from '@/lib/i18n'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { DownloadDialog } from '@/components/common/download-dialog'
import { useImageGridSize } from '@/lib/use-image-grid-size'
import {
  useScopedPostprocessConfig,
  useShowOriginal,
} from '@/components/postprocess/use-postprocess'
import { resolveDisplayImage } from '@/lib/postprocess'
import type { CutoutChangeEventDetail } from '@/components/postprocess/image-detail-postprocess-bar'

interface SceneDetailProps {
  sceneId: number
  characters: Array<{
    id: number
    name: string
    charPrompt: string
    charNegative: string
  }>
  generalPlaceholderKeys: Array<string>
  projectId: number
  thumbnailImageId: number | null
  onThumbnailChange: (
    imageId: number | null,
    thumbnailPath?: string | null,
  ) => void
  projectThumbnailImageId?: number | null
  onProjectThumbnailChange?: (imageId: number | null) => void
  refreshKey?: number
  hidePlaceholders?: boolean
  sceneName?: string
  sortBy?: SortBy
  onSortByChange?: (sort: SortBy) => void
  /** Hide the scene-level actions (tournament, reset thumbnail) in the images
   * header — used when the parent renders them in its own scene header. */
  hideSceneActions?: boolean
  /** Controlled select mode (optional; falls back to internal state). */
  selectMode?: boolean
  onSelectModeChange?: (selectMode: boolean) => void
}

export type SceneImageSortBy =
  | 'newest'
  | 'tournament_winrate'
  | 'tournament_wins'
type SortBy = SceneImageSortBy

type SceneData = Awaited<ReturnType<typeof getSceneDetail>>
type ImageItem = SceneData['images'][number] & {
  tournamentWins?: number | null
  tournamentLosses?: number | null
}

const GAP = 6 // gap-1.5 = 6px

const GRID_SIZES: Array<GridSize> = ['sm', 'md', 'lg']

/** Minimum cell width per grid size. Columns derive from the grid's own width
 * so the grid adapts to the (resizable) panel instead of the viewport. */
const MIN_CELL_WIDTH: Record<GridSize, number> = {
  sm: 112,
  md: 160,
  lg: 240,
}

function columnsFor(width: number, gridSize: GridSize) {
  return Math.max(
    1,
    Math.floor((width + GAP) / (MIN_CELL_WIDTH[gridSize] + GAP)),
  )
}

function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  let current = el?.parentElement ?? null
  while (current) {
    const { overflowY } = getComputedStyle(current)
    if (overflowY === 'auto' || overflowY === 'scroll') return current
    current = current.parentElement
  }
  return null
}

export function SceneDetail({
  sceneId,
  characters,
  generalPlaceholderKeys,
  projectId: _projectId,
  thumbnailImageId,
  onThumbnailChange,
  projectThumbnailImageId,
  onProjectThumbnailChange,
  refreshKey,
  hidePlaceholders,
  sceneName,
  sortBy: externalSortBy,
  onSortByChange: externalOnSortByChange,
  hideSceneActions,
  selectMode: externalSelectMode,
  onSelectModeChange: externalOnSelectModeChange,
}: SceneDetailProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const ppConfig = useScopedPostprocessConfig()
  const [showOriginal] = useShowOriginal()
  const [loading, setLoading] = useState(true)
  const initialLoadDone = useRef(false)

  // Images with pagination
  const [images, setImages] = useState<Array<ImageItem>>([])
  const [totalImageCount, setTotalImageCount] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const hasMore = images.length < totalImageCount

  // Tournament & Compare
  const [tournamentOpen, setTournamentOpen] = useState(false)
  const [tournamentImageIds, setTournamentImageIds] = useState<
    Array<number> | undefined
  >(undefined)
  const [compareOpen, setCompareOpen] = useState(false)
  const [internalSortBy, setInternalSortBy] = useState<SortBy>('newest')
  const sortBy = externalSortBy ?? internalSortBy
  const setSortBy = externalOnSortByChange ?? setInternalSortBy

  // Bulk selection
  const [internalSelectMode, setInternalSelectMode] = useState(false)
  const selectMode = externalSelectMode ?? internalSelectMode
  const setSelectMode = externalOnSelectModeChange ?? setInternalSelectMode
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())

  // Placeholder values (general)
  const [placeholderValues, setPlaceholderValues] = useState<
    Record<string, string>
  >({})
  // Character override values
  const [charOverrides, setCharOverrides] = useState<
    Record<number, Record<string, string>>
  >({})

  useEffect(() => {
    const onCutout = (e: Event) => {
      const updates = (e as CustomEvent<Array<CutoutChangeEventDetail>>).detail
      if (!Array.isArray(updates) || updates.length === 0) return
      const map = new Map(updates.map((u) => [u.id, u]))
      setImages((prev) =>
        prev.map((img) => {
          const hit = map.get(img.id)
          return hit
            ? {
                ...img,
                cutoutPath: hit.cutoutPath,
                cutoutThumbnailPath: hit.cutoutThumbnailPath,
              }
            : img
        }),
      )
    }
    window.addEventListener('postprocess:cutout-updated', onCutout)
    return () =>
      window.removeEventListener('postprocess:cutout-updated', onCutout)
  }, [])

  const loadScene = useCallback(
    async (silent?: boolean, overrideSortBy?: SortBy) => {
      if (!silent) setLoading(true)
      try {
        const currentSort = overrideSortBy ?? sortBy
        const result = await getSceneDetail({
          data: { sceneId, sortBy: currentSort },
        })
        setTotalImageCount(result.totalImageCount)

        if (silent) {
          setImages((prev) => {
            const updatedMap = new Map(
              result.images.map((img) => [img.id, img]),
            )
            const existingIds = new Set(prev.map((img) => img.id))
            const newImages = result.images.filter(
              (img) => !existingIds.has(img.id),
            )
            const updated = prev.map((img) => updatedMap.get(img.id) ?? img)
            return newImages.length > 0 ? [...newImages, ...updated] : updated
          })
        } else {
          setImages(result.images)
        }

        if (!initialLoadDone.current) {
          setPlaceholderValues(JSON.parse(result.scene.placeholders || '{}'))
          const ov: Record<number, Record<string, string>> = {}
          for (const o of result.characterOverrides) {
            ov[o.characterId] = JSON.parse(o.placeholders || '{}')
          }
          setCharOverrides(ov)
          initialLoadDone.current = true
        }
      } catch {
        toast.error(t('scene.failedToLoad'))
      }
      if (!silent) setLoading(false)
    },
    [sceneId, sortBy],
  )

  useEffect(() => {
    initialLoadDone.current = false
    loadScene()
  }, [loadScene])

  useEffect(() => {
    if (refreshKey && initialLoadDone.current) {
      loadScene(true)
    }
  }, [refreshKey, loadScene])

  // Load more images
  const loadMoreRef = useRef(false)
  const handleLoadMore = useCallback(async () => {
    if (loadMoreRef.current) return
    loadMoreRef.current = true
    setLoadingMore(true)
    try {
      const more = await getSceneImages({
        data: { sceneId, offset: images.length, sortBy },
      })
      setImages((prev) => {
        const existingIds = new Set(prev.map((img) => img.id))
        const deduped = more.filter((img) => !existingIds.has(img.id))
        return [...prev, ...deduped]
      })
    } catch {
      toast.error(t('scene.failedToLoadMore'))
    }
    setLoadingMore(false)
    loadMoreRef.current = false
  }, [sceneId, images.length, sortBy])

  // ── Grid size ──
  const { gridSize, setGridSize } = useImageGridSize('scene')

  // ── Virtualized grid setup ──
  const rootRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)

  // Scroll container
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null)
  useEffect(() => {
    setScrollEl(findScrollParent(rootRef.current))
  }, [loading])

  // Grid container width for cell sizing
  const [gridWidth, setGridWidth] = useState(400)
  useEffect(() => {
    const el = gridRef.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) =>
      setGridWidth(entry.contentRect.width),
    )
    ro.observe(el)
    return () => ro.disconnect()
  }, [images.length > 0]) // re-observe when images first appear

  const cols = columnsFor(gridWidth, gridSize)
  const cellSize = Math.floor((gridWidth - GAP * (cols - 1)) / cols)
  const rowHeight = cellSize + GAP

  // Scroll margin: offset from scroll container top to grid top
  const [scrollMargin, setScrollMargin] = useState(0)
  useEffect(() => {
    const grid = gridRef.current
    if (!grid || !scrollEl) return
    const measure = () => {
      const gridRect = grid.getBoundingClientRect()
      const scrollRect = scrollEl.getBoundingClientRect()
      setScrollMargin(gridRect.top - scrollRect.top + scrollEl.scrollTop)
    }
    measure()
    const ro = new ResizeObserver(measure)
    if (rootRef.current) ro.observe(rootRef.current)
    // Mobile: the scene sections share this scroll container; opening one
    // moves the grid down without resizing it
    for (const child of Array.from(scrollEl.children)) ro.observe(child)
    return () => ro.disconnect()
  }, [scrollEl])

  // Row virtualizer
  const rowCount = Math.ceil(images.length / cols)
  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollEl,
    estimateSize: () => rowHeight,
    overscan: 3,
    scrollMargin,
    gap: 0,
  })

  // Force re-measurement when dimensions stabilize after mount
  useEffect(() => {
    rowVirtualizer.measure()
  }, [rowVirtualizer, cellSize, scrollMargin])

  // Trigger load more when nearing the end
  const virtualItems = rowVirtualizer.getVirtualItems()
  const lastVirtualRow = virtualItems.at(-1)
  useEffect(() => {
    if (!lastVirtualRow || !hasMore || loadMoreRef.current) return
    if (lastVirtualRow.index >= rowCount - 3) {
      handleLoadMore()
    }
  }, [lastVirtualRow?.index, rowCount, hasMore, handleLoadMore])

  // ── Placeholder / override editing ──
  const generalPlaceholders = generalPlaceholderKeys
  const charPlaceholders = characters.flatMap((c) => [
    ...extractPlaceholders(c.charPrompt),
    ...extractPlaceholders(c.charNegative),
  ])
  const uniqueCharPlaceholders = [...new Set(charPlaceholders)]

  const saveTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  function handlePlaceholderChange(key: string, value: string) {
    const updated = { ...placeholderValues, [key]: value }
    setPlaceholderValues(updated)
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(async () => {
      try {
        await updateProjectScene({
          data: { id: sceneId, placeholders: JSON.stringify(updated) },
        })
      } catch {
        toast.error(t('scene.failedToSave'))
      }
    }, 800)
  }

  function handleCharOverrideChange(
    charId: number,
    key: string,
    value: string,
  ) {
    const updated = {
      ...charOverrides,
      [charId]: { ...(charOverrides[charId] || {}), [key]: value },
    }
    setCharOverrides(updated)
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(async () => {
      try {
        await upsertCharacterOverride({
          data: {
            projectSceneId: sceneId,
            characterId: charId,
            placeholders: JSON.stringify(updated[charId] || {}),
          },
        })
      } catch {
        toast.error(t('scene.failedToSaveOverride'))
      }
    }, 800)
  }

  async function handleToggleFavorite(imageId: number, current: number | null) {
    const newVal = current ? 0 : 1
    await updateImage({ data: { id: imageId, isFavorite: newVal } })
    setImages((prev) =>
      prev.map((img) =>
        img.id === imageId ? { ...img, isFavorite: newVal } : img,
      ),
    )
  }

  function exitSelectMode() {
    setSelectMode(false)
    setSelectedIds(new Set())
  }

  function handleSortChange(value: SortBy) {
    setSortBy(value)
    exitSelectMode()
    // Reload images with new sort (non-silent to reset the list)
    setImages([])
    loadScene(false, value)
  }

  function handleTournamentClose() {
    setTournamentOpen(false)
    // Silent reload to reflect updated W/L stats without unmounting the grid
    loadScene(true)
  }

  // Reset selection when scene changes
  useEffect(() => {
    exitSelectMode()
  }, [sceneId])

  function toggleSelect(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function handleBulkFavorite() {
    try {
      await bulkUpdateImages({
        data: { imageIds: [...selectedIds], isFavorite: 1 },
      })
      setImages((prev) =>
        prev.map((img) =>
          selectedIds.has(img.id) ? { ...img, isFavorite: 1 } : img,
        ),
      )
      toast.success(
        t('gallery.bulkFavoriteSuccess', { count: selectedIds.size }),
      )
      exitSelectMode()
    } catch {
      toast.error(t('gallery.bulkFailed'))
    }
  }

  async function handleBulkDelete() {
    try {
      const count = selectedIds.size
      await bulkUpdateImages({
        data: { imageIds: [...selectedIds], delete: true },
      })
      setImages((prev) => prev.filter((img) => !selectedIds.has(img.id)))
      setTotalImageCount((prev) => prev - count)
      toast.success(t('gallery.bulkDeleteSuccess', { count }))
      exitSelectMode()
    } catch {
      toast.error(t('gallery.bulkDeleteFailed'))
    }
  }

  // ── Render ──
  if (loading) {
    return (
      <div className="p-4 space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    )
  }

  return (
    <>
      <div ref={rootRef} className="p-4 space-y-4">
        {/* General Placeholders */}
        {!hidePlaceholders && generalPlaceholders.length > 0 && (
          <div className="space-y-2">
            <Label className="text-sm text-muted-foreground uppercase tracking-wider">
              {t('scene.generalPlaceholders')}
            </Label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {generalPlaceholders.map((key) => (
                <div key={key} className="space-y-1">
                  <label className="text-sm font-mono text-muted-foreground">{`@{slot:${key}}`}</label>
                  <Input
                    value={placeholderValues[key] ?? ''}
                    onChange={(e) =>
                      handlePlaceholderChange(key, e.target.value)
                    }
                    className="h-8 text-base"
                    placeholder={t('scene.valueFor', { key })}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Character Overrides */}
        {!hidePlaceholders &&
          characters.length > 0 &&
          uniqueCharPlaceholders.length > 0 && (
            <div className="space-y-3">
              <Label className="text-sm text-muted-foreground uppercase tracking-wider">
                {t('scene.characterOverrides')}
              </Label>
              {characters.map((char) => {
                const charSpecificPlaceholders = [
                  ...new Set([
                    ...extractPlaceholders(char.charPrompt),
                    ...extractPlaceholders(char.charNegative),
                  ]),
                ]
                if (charSpecificPlaceholders.length === 0) return null

                return (
                  <div
                    key={char.id}
                    className="space-y-1.5 pl-3 border-l-2 border-border"
                  >
                    <span className="text-sm font-medium">{char.name}</span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {charSpecificPlaceholders.map((key) => {
                        const generalVal = placeholderValues[key]
                        const ownVal = charOverrides[char.id]?.[key] ?? ''
                        const isInherited = !ownVal && !!generalVal
                        return (
                          <div key={key} className="space-y-1">
                            <label className="text-sm font-mono text-muted-foreground flex items-center gap-1.5">
                              {`@{slot:${key}}`}
                              {isInherited && (
                                <span className="text-[10px] text-primary/80 bg-primary/10 rounded px-1 py-0.5 font-sans">
                                  {t('placeholder.defaultValue')}
                                </span>
                              )}
                            </label>
                            <Input
                              value={ownVal || generalVal || ''}
                              onChange={(e) =>
                                handleCharOverrideChange(
                                  char.id,
                                  key,
                                  e.target.value,
                                )
                              }
                              className="h-8 text-base"
                              placeholder={t('scene.valueFor', { key })}
                            />
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

        {/* Generated Images — Virtualized Grid */}
        {images.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <Label className="text-sm text-muted-foreground uppercase tracking-wider">
                {t('scene.images', { count: totalImageCount })}
              </Label>
              <div className="flex items-center gap-2">
                {!hideSceneActions && totalImageCount >= 2 && (
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setTournamentImageIds(undefined)
                      setTournamentOpen(true)
                    }}
                  >
                    {t('tournament.tournament')}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant={selectMode ? 'default' : 'outline'}
                  onClick={() => {
                    setSelectMode(!selectMode)
                    if (selectMode) setSelectedIds(new Set())
                  }}
                >
                  {selectMode ? t('gallery.deselect') : t('gallery.select')}
                </Button>
                <Select
                  value={sortBy}
                  onValueChange={(v) => handleSortChange(v as SortBy)}
                >
                  <SelectTrigger size="sm" className="h-7 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="newest">{t('scene.newest')}</SelectItem>
                    <SelectItem value="tournament_winrate">
                      {t('scene.winRate')}
                    </SelectItem>
                    <SelectItem value="tournament_wins">
                      {t('scene.totalWins')}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <Slider
                  className="w-16"
                  min={0}
                  max={GRID_SIZES.length - 1}
                  step={1}
                  value={[GRID_SIZES.indexOf(gridSize)]}
                  onValueChange={([v]) => setGridSize(GRID_SIZES[v] ?? 'md')}
                  aria-label={t('sceneView.imageSize')}
                  title={t('sceneView.imageSize')}
                />
                {!hideSceneActions && thumbnailImageId !== null && (
                  <button
                    onClick={() => onThumbnailChange(null, null)}
                    className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {t('scene.resetThumbnail')}
                  </button>
                )}
              </div>
            </div>

            <div ref={gridRef}>
              <div
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  position: 'relative',
                  width: '100%',
                }}
              >
                {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                  const startIdx = virtualRow.index * cols
                  const rowImages = images.slice(startIdx, startIdx + cols)

                  return (
                    <div
                      key={virtualRow.key}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        transform: `translateY(${virtualRow.start - scrollMargin}px)`,
                      }}
                    >
                      <div style={{ display: 'flex', gap: `${GAP}px` }}>
                        {rowImages.map((img) => {
                          const isThumbnail = thumbnailImageId === img.id
                          const isSelected = selectedIds.has(img.id)
                          const display = resolveDisplayImage(img, ppConfig, {
                            size: 'thumb',
                            showOriginal,
                          })

                          // Image thumbnail content (shared between modes)
                          const imageContent =
                            img.thumbnailPath || img.cutoutPath || img.filePath ? (
                              <img
                                src={display.src}
                                alt=""
                                className="w-full h-full object-cover"
                                loading="lazy"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-muted-foreground text-sm">
                                {t('scene.noThumb')}
                              </div>
                            )

                          if (selectMode) {
                            return (
                              <div
                                key={img.id}
                                style={{
                                  width: `${cellSize}px`,
                                  height: `${cellSize}px`,
                                }}
                                className={`relative group rounded-lg overflow-hidden shrink-0 cursor-pointer ${display.isTransparent ? 'bg-checkerboard' : 'bg-secondary'}`}
                                onClick={() => toggleSelect(img.id)}
                              >
                                {imageContent}
                                <div className="absolute top-1.5 left-1.5 z-10">
                                  <Checkbox
                                    checked={isSelected}
                                    onCheckedChange={() => toggleSelect(img.id)}
                                    onClick={(e) => e.stopPropagation()}
                                  />
                                </div>
                                {isSelected && (
                                  <div className="absolute inset-0 bg-primary/20 ring-2 ring-primary ring-inset rounded-lg" />
                                )}
                                {/* Thumbnail bar (keep in select mode) */}
                                {(isThumbnail ||
                                  projectThumbnailImageId === img.id) && (
                                  <div className="absolute bottom-0 inset-x-0 bg-primary/80 text-primary-foreground text-[10px] text-center py-0.5">
                                    {isThumbnail &&
                                    projectThumbnailImageId === img.id
                                      ? t('scene.scenePlusProjectThumb')
                                      : isThumbnail
                                        ? t('scene.sceneThumb')
                                        : t('scene.projectThumb')}
                                  </div>
                                )}
                                {/* Tournament W/L badge (keep in select mode) */}
                                {((img.tournamentWins ?? 0) > 0 ||
                                  (img.tournamentLosses ?? 0) > 0) && (
                                  <div className="absolute bottom-0.5 left-0.5 bg-black/70 text-white text-[9px] px-1 rounded z-10 pointer-events-none">
                                    {img.tournamentWins ?? 0}W-
                                    {img.tournamentLosses ?? 0}L
                                  </div>
                                )}
                              </div>
                            )
                          }

                          return (
                            <div
                              key={img.id}
                              style={{
                                width: `${cellSize}px`,
                                height: `${cellSize}px`,
                              }}
                              className={`relative group rounded-lg overflow-hidden shrink-0 ${display.isTransparent ? 'bg-checkerboard' : 'bg-secondary'} ${isThumbnail ? 'ring-2 ring-primary' : ''}`}
                            >
                              <button
                                onClick={() =>
                                  navigate({
                                    search: (
                                      prev: Record<string, unknown>,
                                    ) => ({ ...prev, imageDetail: img.id }),
                                  } as any)
                                }
                                className="absolute inset-0 z-0 cursor-pointer"
                              />
                              {imageContent}
                              {/* Overlay buttons */}
                              {/* Favorite button - always visible when favorited */}
                              <button
                                onClick={(e) => {
                                  e.stopPropagation()
                                  handleToggleFavorite(img.id, img.isFavorite)
                                }}
                                className={`absolute top-1 right-1 p-0.5 z-10 transition-opacity ${img.isFavorite ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}
                                aria-label={
                                  img.isFavorite
                                    ? t('gallery.unfavorite')
                                    : t('gallery.favorite')
                                }
                              >
                                <span
                                  className={`text-base ${img.isFavorite ? 'text-destructive' : 'text-white/70'}`}
                                >
                                  {img.isFavorite ? '\u2764' : '\u2661'}
                                </span>
                              </button>
                              {/* Overlay buttons */}
                              <div className="absolute inset-x-0 top-0 flex items-center p-1 opacity-0 group-hover:opacity-100 transition-opacity z-10">
                                <div className="flex items-center gap-0.5">
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      onThumbnailChange(
                                        isThumbnail ? null : img.id,
                                        isThumbnail ? null : img.thumbnailPath,
                                      )
                                    }}
                                    className={`p-0.5 ${isThumbnail ? 'text-primary' : 'text-white/70 hover:text-white'}`}
                                    title={t('scene.sceneThumb')}
                                  >
                                    <HugeiconsIcon
                                      icon={Image02Icon}
                                      className="size-5"
                                    />
                                  </button>
                                  {onProjectThumbnailChange &&
                                    (() => {
                                      const isProjectThumb =
                                        projectThumbnailImageId === img.id
                                      return (
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation()
                                            onProjectThumbnailChange(
                                              isProjectThumb ? null : img.id,
                                            )
                                          }}
                                          className={`p-0.5 ${isProjectThumb ? 'text-primary' : 'text-white/70 hover:text-white'}`}
                                          title={t('scene.projectThumb')}
                                        >
                                          <HugeiconsIcon
                                            icon={FolderOpenIcon}
                                            className="size-5"
                                          />
                                        </button>
                                      )
                                    })()}
                                </div>
                              </div>
                              {(isThumbnail ||
                                projectThumbnailImageId === img.id) && (
                                <div className="absolute bottom-0 inset-x-0 bg-primary/80 text-primary-foreground text-[10px] text-center py-0.5">
                                  {isThumbnail &&
                                  projectThumbnailImageId === img.id
                                    ? t('scene.scenePlusProjectThumb')
                                    : isThumbnail
                                      ? t('scene.sceneThumb')
                                      : t('scene.projectThumb')}
                                </div>
                              )}
                              {/* Tournament W/L badge */}
                              {((img.tournamentWins ?? 0) > 0 ||
                                (img.tournamentLosses ?? 0) > 0) && (
                                <div className="absolute bottom-0.5 left-0.5 bg-black/70 text-white text-[9px] px-1 rounded z-10 pointer-events-none">
                                  {img.tournamentWins ?? 0}W-
                                  {img.tournamentLosses ?? 0}L
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Load more indicator */}
            {hasMore && (
              <div className="flex justify-center py-2">
                {loadingMore ? (
                  <span className="text-sm text-muted-foreground">
                    {t('common.loading')}
                  </span>
                ) : (
                  <button
                    onClick={handleLoadMore}
                    className="text-sm text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {t('scene.loadMore', {
                      current: images.length,
                      total: totalImageCount,
                    })}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {!loading && images.length === 0 && (
          <div className="text-center py-8 text-base text-muted-foreground">
            {t('scene.noImagesYet')}
          </div>
        )}
      </div>

      {/* Bulk action bar — outside space-y-4 to prevent margin change triggering scrollbar/resize.
          `absolute`: anchors to the nearest positioned ancestor (the center
          panel), not the viewport — keep the scroll container unpositioned. */}
      {selectMode && selectedIds.size > 0 && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-40 bg-card border border-border rounded-xl px-3 py-2 flex items-center justify-center gap-2 flex-wrap shadow-lg w-max max-w-[calc(100%-1rem)]">
          <span className="text-base font-medium">
            {t('gallery.selectedCount', { count: selectedIds.size })}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={selectedIds.size < 2}
            onClick={() => setCompareOpen(true)}
          >
            {t('scene.compare')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={selectedIds.size < 2}
            onClick={() => {
              setTournamentImageIds([...selectedIds])
              setTournamentOpen(true)
            }}
          >
            {t('tournament.tournament')}
          </Button>
          <DownloadDialog
            trigger={
              <Button size="sm" variant="outline">
                <HugeiconsIcon icon={Download04Icon} className="size-4" />
                {t('export.export')}
              </Button>
            }
            selectedImageIds={[...selectedIds]}
          />
          <Button size="sm" variant="outline" onClick={handleBulkFavorite}>
            {t('gallery.addToFavorites')}
          </Button>
          <ConfirmDialog
            trigger={
              <Button size="sm" variant="destructive">
                {t('common.delete')}
              </Button>
            }
            title={t('gallery.deleteImages')}
            description={t('gallery.deleteImagesDesc', {
              count: selectedIds.size,
            })}
            variant="destructive"
            onConfirm={handleBulkDelete}
          />
          <Button size="sm" variant="ghost" onClick={exitSelectMode}>
            {t('common.cancel')}
          </Button>
        </div>
      )}

      {/* Compare Dialog */}
      <CompareDialog
        open={compareOpen}
        onOpenChange={setCompareOpen}
        images={images.filter((img) => selectedIds.has(img.id))}
      />

      {/* Tournament Dialog */}
      <TournamentDialog
        open={tournamentOpen}
        onOpenChange={(open) => {
          if (!open) handleTournamentClose()
          else setTournamentOpen(true)
        }}
        projectSceneId={sceneId}
        sceneName={sceneName ?? 'Scene'}
        imageIds={tournamentImageIds}
      />
    </>
  )
}
