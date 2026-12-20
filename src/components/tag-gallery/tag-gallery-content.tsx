import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Add01Icon,
  BookmarkAdd01Icon,
  Cancel01Icon,
  Delete02Icon,
  Image02Icon,
  Search01Icon,
  Upload04Icon,
} from '@hugeicons/core-free-icons'
import type { DanbooruTagDetail } from '@/server/functions/danbooru'
import { useDataset } from '@/components/datasets/use-data-files'
import { NeedsTagData } from '@/components/datasets/needs-tag-data'
import { MasterDetail } from '@/components/common/master-detail'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { PromptTagImages } from '@/components/tag-gallery/prompt-tag-images'
import { useTranslation } from '@/lib/i18n'
import { useAgentChanged } from '@/components/agent/use-agent-changed'
import { fineLabel } from '@/lib/tag-categories'
import { useTagSearch } from '@/components/tag-search/tag-search-provider'
import {
  addBookmarkImageUpload,
  createTagBookmark,
  deleteTagBookmark,
  getTagBookmark,
  listBookmarkTags,
  listTagBookmarks,
  removeBookmarkImage,
  setBookmarkTags,
  setBookmarkThumbnail,
  updateTagBookmark,
} from '@/server/functions/tag-bookmarks'
import {
  getDanbooruTagDetail,
  searchDanbooruTags,
} from '@/server/functions/danbooru'

interface TagGalleryContentProps {
  /** Currently selected tag name (controlled from outside for URL sync) */
  selectedTag: string | null
  /** Called when user selects a tag */
  onSelectTag: (tag: string | null) => void
  /** Called when user wants to insert a tag into the prompt editor */
  onInsertTag?: (tagName: string) => void
  /** Storage id of the pane layout (default: the page) */
  layoutId?: string
  /** Embedded in a dialog: fill the parent instead of the viewport */
  embedded?: boolean
  /** Reports the number of bookmarks (for the page header count) */
  onCountChange?: (count: number) => void
}

export function TagGalleryContent({
  selectedTag,
  onSelectTag,
  onInsertTag,
  layoutId = 'tags',
  embedded = false,
  onCountChange,
}: TagGalleryContentProps) {
  const { t, locale } = useTranslation()
  const { openSearch } = useTagSearch()
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')

  const [bookmarks, setBookmarks] = useState<
    Array<{
      id: number
      name: string
      thumbnailPath: string | null
      imageCount: number
      tags: Array<{ id: number; name: string }>
    }>
  >([])

  // Danbooru search results
  const tagDb = useDataset('danbooru')
  const noTagData = !!tagDb && tagDb.installedVersion == null
  const [danbooruResults, setDanbooruResults] = useState<
    Array<{
      name: string
      postCount: number
      category: number
      top: string
      fine: string
    }>
  >([])
  const danbooruSearchTimerRef =
    useRef<ReturnType<typeof setTimeout>>(undefined)

  // Search/filter state
  const [searchText, setSearchText] = useState('')
  const [filterTags, setFilterTags] = useState<Array<string>>([])
  const [showTagDropdown, setShowTagDropdown] = useState(false)
  const [tagSearchPart, setTagSearchPart] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)

  // Classification tags
  const [allTags, setAllTags] = useState<Array<{ id: number; name: string }>>(
    [],
  )

  // Danbooru detail
  const [danbooruInfo, setDanbooruInfo] = useState<DanbooruTagDetail | null>(
    null,
  )

  // Bookmark detail
  const [bookmarkDetail, setBookmarkDetail] = useState<{
    id: number
    name: string
    memo: string | null
    thumbnailImageId: number | null
    images: Array<{
      id: number
      source: string
      filePath: string
      thumbnailPath: string | null
    }>
    tags: Array<{ id: number; name: string }>
  } | null>(null)

  const [editMemo, setEditMemo] = useState('')
  const [editTags, setEditTags] = useState<Array<string>>([])
  const [tagInput, setTagInput] = useState('')
  const memoTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const tagTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  // Load bookmarks + tags on mount
  const refreshList = useCallback(async () => {
    setBookmarks(await listTagBookmarks({ data: {} }))
  }, [])

  const refreshTags = useCallback(async () => {
    setAllTags(await listBookmarkTags())
  }, [])

  useEffect(() => {
    refreshList()
    refreshTags()
  }, [refreshList, refreshTags])

  // The agent changed a bookmark: reload (the detail follows `bookmarks`)
  useAgentChanged(['bookmark', 'bookmark-image'], () => {
    refreshList()
    refreshTags()
  })

  useEffect(() => {
    onCountChange?.(bookmarks.length)
  }, [bookmarks.length, onCountChange])

  // Load detail when selected tag changes
  useEffect(() => {
    if (!selectedTag) {
      setDanbooruInfo(null)
      setBookmarkDetail(null)
      return
    }

    getDanbooruTagDetail({ data: selectedTag })
      .then(setDanbooruInfo)
      .catch(() => setDanbooruInfo(null))

    const bm = bookmarks.find((b) => b.name === selectedTag)
    if (bm) {
      getTagBookmark({ data: bm.id }).then((d) => {
        setBookmarkDetail(d)
        setEditMemo(d.memo ?? '')
        setEditTags(d.tags.map((tt) => tt.name))
        setTagInput('')
      })
    } else {
      setBookmarkDetail(null)
      setEditMemo('')
      setEditTags([])
      setTagInput('')
    }
  }, [selectedTag, bookmarks])

  // Cleanup
  useEffect(() => {
    return () => {
      if (memoTimerRef.current) clearTimeout(memoTimerRef.current)
      if (tagTimerRef.current) clearTimeout(tagTimerRef.current)
      if (danbooruSearchTimerRef.current)
        clearTimeout(danbooruSearchTimerRef.current)
    }
  }, [])

  // Danbooru search when searchText changes
  useEffect(() => {
    if (danbooruSearchTimerRef.current)
      clearTimeout(danbooruSearchTimerRef.current)
    if (searchText.trim().length < 2) {
      setDanbooruResults([])
      return
    }
    danbooruSearchTimerRef.current = setTimeout(async () => {
      try {
        const results = await searchDanbooruTags({
          data: { query: searchText.trim(), limit: 20 },
        })
        const bmNames = new Set(bookmarks.map((b) => b.name))
        setDanbooruResults(results.filter((r) => !bmNames.has(r.name)))
      } catch {
        setDanbooruResults([])
      }
    }, 300)
  }, [searchText, bookmarks])

  // ── Handlers ──

  function handleMemoChange(memo: string) {
    setEditMemo(memo)
    if (memoTimerRef.current) clearTimeout(memoTimerRef.current)
    memoTimerRef.current = setTimeout(async () => {
      if (!bookmarkDetail) return
      try {
        await updateTagBookmark({ data: { id: bookmarkDetail.id, memo } })
      } catch {
        toast.error(t('tagGallery.memoSaved'))
      }
    }, 800)
  }

  function scheduleTagSave(tags: Array<string>) {
    if (tagTimerRef.current) clearTimeout(tagTimerRef.current)
    tagTimerRef.current = setTimeout(async () => {
      if (!bookmarkDetail) return
      try {
        await setBookmarkTags({
          data: { bookmarkId: bookmarkDetail.id, tagNames: tags },
        })
        refreshList()
        refreshTags()
      } catch {
        toast.error(t('bundles.updateFailed'))
      }
    }, 800)
  }

  function handleAddTag(name: string) {
    const n = name.trim().toLowerCase()
    if (!n || editTags.includes(n)) return
    const next = [...editTags, n]
    setEditTags(next)
    setTagInput('')
    scheduleTagSave(next)
  }

  function handleRemoveTag(name: string) {
    const next = editTags.filter((tt) => tt !== name)
    setEditTags(next)
    scheduleTagSave(next)
  }

  async function handleCreateBookmark(name: string) {
    try {
      await createTagBookmark({ data: { name: name.trim() } })
      toast.success(t('tagGallery.bookmarkCreated'))
      await refreshList()
      onSelectTag(name.trim())
    } catch {
      toast.error(t('tagGallery.createFailed'))
    }
  }

  async function handleCreateFromInput() {
    const name = newName.trim().replace(/\s+/g, '_')
    if (!name) return
    await handleCreateBookmark(name)
    setNewName('')
    setCreating(false)
  }

  async function handleDelete(id: number) {
    try {
      await deleteTagBookmark({ data: id })
      toast.success(t('tagGallery.bookmarkDeleted'))
      refreshList()
    } catch {
      toast.error(t('tagGallery.deleteFailed'))
    }
  }

  async function handleSetThumbnail(imageId: number) {
    if (!bookmarkDetail) return
    await setBookmarkThumbnail({
      data: { bookmarkId: bookmarkDetail.id, imageId },
    })
    toast.success(t('tagGallery.thumbnailSet'))
    refreshList()
    setBookmarkDetail(await getTagBookmark({ data: bookmarkDetail.id }))
  }

  async function handleRemoveImage(imageId: number) {
    await removeBookmarkImage({ data: imageId })
    toast.success(t('tagGallery.imageRemoved'))
    if (bookmarkDetail)
      setBookmarkDetail(await getTagBookmark({ data: bookmarkDetail.id }))
    refreshList()
  }

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file || !bookmarkDetail) return
    const reader = new FileReader()
    reader.onload = async () => {
      const base64 = (reader.result as string).split(',')[1]
      await addBookmarkImageUpload({
        data: {
          bookmarkId: bookmarkDetail.id,
          imageData: base64,
          filename: file.name,
        },
      })
      setBookmarkDetail(await getTagBookmark({ data: bookmarkDetail.id }))
      refreshList()
    }
    reader.readAsDataURL(file)
  }

  function handleSearchInput(value: string) {
    const hashIdx = value.lastIndexOf('#')
    if (hashIdx >= 0) {
      setTagSearchPart(value.slice(hashIdx + 1))
      setSearchText(value.slice(0, hashIdx))
      setShowTagDropdown(true)
    } else {
      setSearchText(value)
      setTagSearchPart('')
      setShowTagDropdown(false)
    }
  }

  function handleSelectFilterTag(tagName: string) {
    if (!filterTags.includes(tagName)) setFilterTags([...filterTags, tagName])
    setTagSearchPart('')
    setShowTagDropdown(false)
    if (searchInputRef.current) searchInputRef.current.value = searchText
  }

  function handleRemoveFilterTag(tagName: string) {
    setFilterTags(filterTags.filter((tt) => tt !== tagName))
  }

  const filtered = bookmarks.filter((b) => {
    if (filterTags.length > 0) {
      const bNames = b.tags?.map((tt: { name: string }) => tt.name) ?? []
      if (!filterTags.some((ft) => bNames.includes(ft))) return false
    }
    if (searchText) {
      if (!b.name.toLowerCase().includes(searchText.toLowerCase())) return false
    }
    return true
  })

  const isBookmarked = bookmarkDetail !== null

  const listPane = (
    <div className="flex h-full min-h-0 flex-col">
      {/* Search */}
      <div className="space-y-2 border-b border-border p-3">
        <div className="flex items-start gap-2">
          <div className="relative min-w-0 flex-1">
            <HugeiconsIcon
              icon={Search01Icon}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground z-10"
            />
            <div className="flex flex-wrap items-center gap-1 pl-8 pr-2 border border-border rounded-md bg-background min-h-[32px]">
              {filterTags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-0.5 bg-primary/15 text-primary rounded px-1.5 py-0.5 text-xs"
                >
                  #{tag}
                  <button
                    type="button"
                    onClick={() => handleRemoveFilterTag(tag)}
                    className="hover:text-primary/70"
                  >
                    <HugeiconsIcon icon={Cancel01Icon} className="size-2.5" />
                  </button>
                </span>
              ))}
              <input
                ref={searchInputRef}
                defaultValue=""
                onChange={(e) => handleSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Backspace' &&
                    e.currentTarget.value === '' &&
                    filterTags.length > 0
                  )
                    handleRemoveFilterTag(filterTags[filterTags.length - 1])
                  if (e.key === 'Escape') setShowTagDropdown(false)
                }}
                onBlur={() => setTimeout(() => setShowTagDropdown(false), 200)}
                placeholder={
                  filterTags.length === 0 ? t('tagGallery.searchBookmarks') : ''
                }
                className="flex-1 min-w-[60px] h-[30px] bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
            </div>
            {showTagDropdown && (
              <div className="absolute left-0 right-0 top-full mt-1 z-50 rounded-md border border-border bg-popover shadow-md max-h-48 overflow-y-auto">
                {(() => {
                  const matched = allTags.filter(
                    (tt) =>
                      tt.name.includes(tagSearchPart.toLowerCase()) &&
                      !filterTags.includes(tt.name),
                  )
                  if (matched.length === 0) {
                    return (
                      <div className="px-3 py-2 text-sm text-muted-foreground">
                        {t('tagGallery.noMatchingTags')}
                      </div>
                    )
                  }
                  return matched.slice(0, 10).map((tag) => {
                    const count = bookmarks.filter((b) =>
                      b.tags?.some(
                        (bt: { name: string }) => bt.name === tag.name,
                      ),
                    ).length
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => handleSelectFilterTag(tag.name)}
                        className="w-full flex items-center justify-between px-3 py-1.5 text-sm hover:bg-accent"
                      >
                        <span>#{tag.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {count}
                        </span>
                      </button>
                    )
                  })
                })()}
              </div>
            )}
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-8 shrink-0"
            data-new-bookmark
            onClick={() => setCreating(true)}
          >
            <HugeiconsIcon icon={Add01Icon} className="size-4" />
            {t('tagGallery.newShort')}
          </Button>
        </div>
        {creating && (
          <div className="flex gap-1.5">
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={t('tagGallery.newTagName')}
              className="h-7 flex-1 text-sm"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleCreateFromInput()
                if (e.key === 'Escape') {
                  setCreating(false)
                  setNewName('')
                }
              }}
            />
            <Button
              size="xs"
              onClick={handleCreateFromInput}
              disabled={!newName.trim()}
            >
              {t('common.create')}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setCreating(false)
                setNewName('')
              }}
            >
              {t('common.cancel')}
            </Button>
          </div>
        )}
      </div>

      {/* Results */}
      <div className="flex-1 overflow-y-auto">
        {filtered.length > 0 && (
          <div className="space-y-0.5 p-1.5">
            {filtered.map((bm) => {
              const isActive = selectedTag === bm.name
              const thumbSrc = bm.thumbnailPath
                ? bm.thumbnailPath.startsWith('data/tag-images')
                  ? `/api/tag-images/${bm.thumbnailPath.replace('data/tag-images/', '')}`
                  : `/api/thumbnails/${bm.thumbnailPath.replace('data/thumbnails/', '')}`
                : null
              return (
                <button
                  key={bm.id}
                  onClick={() => onSelectTag(bm.name)}
                  data-list-row
                  data-bookmark-row={bm.name}
                  data-active={isActive || undefined}
                  className={`flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left transition-colors ${
                    isActive ? 'bg-primary/15' : 'hover:bg-accent'
                  }`}
                >
                  <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-secondary">
                    {thumbSrc ? (
                      <img
                        src={thumbSrc}
                        alt=""
                        className="h-full w-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <HugeiconsIcon
                        icon={Image02Icon}
                        className="size-4 text-muted-foreground/30"
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-sm font-medium">
                        {bm.name.replace(/_/g, ' ')}
                      </span>
                      {bm.imageCount > 0 && (
                        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                          {bm.imageCount}
                        </span>
                      )}
                    </div>
                    {bm.tags.length > 0 && (
                      <div className="mt-0.5 flex flex-wrap gap-0.5">
                        {bm.tags
                          .slice(0, 3)
                          .map((tag: { id: number; name: string }) => (
                            <span
                              key={tag.id}
                              className="rounded bg-secondary px-1 text-[10px] text-muted-foreground"
                            >
                              {tag.name}
                            </span>
                          ))}
                        {bm.tags.length > 3 && (
                          <span className="text-[10px] text-muted-foreground/60">
                            +{bm.tags.length - 3}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </button>
              )
            })}
          </div>
        )}

        {searchText.trim().length >= 2 && danbooruResults.length > 0 && (
          <>
            {filtered.length > 0 && (
              <div className="px-3 py-1.5">
                <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                  Danbooru
                </span>
              </div>
            )}
            <div className="divide-y divide-border">
              {danbooruResults.map((r) => (
                <button
                  key={r.name}
                  type="button"
                  onClick={() => onSelectTag(r.name)}
                  className={`w-full text-left px-3 py-2 hover:bg-accent transition-colors ${selectedTag === r.name ? 'bg-accent' : ''}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm truncate">
                      {r.name.replace(/_/g, ' ')}
                    </span>
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      {r.category === 0 && (
                        <span className="text-[10px]">
                          {fineLabel(r.fine, r.top, locale)}
                        </span>
                      )}
                      {r.postCount.toLocaleString()}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </>
        )}

        {noTagData && searchText.trim().length >= 2 && (
          <NeedsTagData className="border-t" />
        )}

        {filtered.length === 0 && danbooruResults.length === 0 && (
          <div className="flex flex-col items-center justify-center py-12 text-center px-4">
            <p className="text-sm text-muted-foreground">
              {searchText.trim().length >= 2
                ? t('tagGallery.noResults')
                : bookmarks.length === 0
                  ? t('tagGallery.noBookmarks')
                  : t('tagGallery.noBookmarksDesc')}
            </p>
          </div>
        )}
      </div>
    </div>
  )

  const detailPane = (
    <>
      {!selectedTag ? (
        <div className="flex items-center justify-center h-full text-muted-foreground">
          <p className="text-sm">{t('tagGallery.selectBookmark')}</p>
        </div>
      ) : (
        <div className="space-y-5 p-4 md:p-6">
          {noTagData && (
            <NeedsTagData className="rounded-lg border border-dashed" />
          )}
          {/* Header */}
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-lg font-medium">
                {selectedTag.replace(/_/g, ' ')}
              </h2>
              {danbooruInfo && (
                <>
                  <Badge variant="outline" className="text-xs">
                    {danbooruInfo.categoryLabel}
                  </Badge>
                  {danbooruInfo.category === 0 && (
                    <Badge variant="secondary" className="text-xs">
                      {fineLabel(danbooruInfo.fine, danbooruInfo.top, locale)}
                    </Badge>
                  )}
                  <span className="text-xs text-muted-foreground">
                    {danbooruInfo.postCount.toLocaleString()} posts
                  </span>
                  {danbooruInfo.isDeprecated && (
                    <Badge variant="destructive" className="text-xs">
                      deprecated
                    </Badge>
                  )}
                </>
              )}
              {!embedded && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => openSearch()}
                  data-open-tag-search
                >
                  {t('tagAssist.search.title')}
                </Button>
              )}
              {onInsertTag && (
                <Button
                  size="xs"
                  onClick={() => onInsertTag(selectedTag.replace(/_/g, ' '))}
                >
                  {t('tagGallery.insertTag')}
                </Button>
              )}
              {!isBookmarked && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => handleCreateBookmark(selectedTag)}
                >
                  <HugeiconsIcon
                    icon={BookmarkAdd01Icon}
                    className="size-3.5"
                  />
                  {t('tagGallery.addBookmark')}
                </Button>
              )}
            </div>

            {danbooruInfo && danbooruInfo.otherNames.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {danbooruInfo.otherNames.map((name) => (
                  <span
                    key={name}
                    className="text-xs bg-secondary rounded px-1.5 py-0.5 text-muted-foreground"
                  >
                    {name}
                  </span>
                ))}
              </div>
            )}

            {danbooruInfo && danbooruInfo.aliases.length > 0 && (
              <div className="text-xs text-muted-foreground">
                <span className="font-medium">Aliases: </span>
                {danbooruInfo.aliases
                  .map((a) => a.replace(/_/g, ' '))
                  .join(', ')}
              </div>
            )}

            {danbooruInfo && danbooruInfo.implications.length > 0 && (
              <div className="text-xs text-muted-foreground">
                <span className="font-medium">Implies: </span>
                {danbooruInfo.implications
                  .map((i) => i.replace(/_/g, ' '))
                  .join(', ')}
              </div>
            )}

            {danbooruInfo && danbooruInfo.impliedBy.length > 0 && (
              <div className="text-xs text-muted-foreground">
                <span className="font-medium">Implied by: </span>
                {danbooruInfo.impliedBy
                  .map((i) => i.replace(/_/g, ' '))
                  .join(', ')}
              </div>
            )}

            {danbooruInfo?.wikiBody && (
              <details className="text-xs">
                <summary className="text-muted-foreground cursor-pointer hover:text-foreground">
                  Wiki
                </summary>
                <pre className="mt-1 whitespace-pre-wrap text-muted-foreground bg-secondary/50 rounded-md p-2 max-h-40 overflow-y-auto font-sans">
                  {danbooruInfo.wikiBody}
                </pre>
              </details>
            )}
          </div>

          {/* Tag groups */}
          {danbooruInfo &&
            Object.keys(danbooruInfo.groupMembers).length > 0 && (
              <>
                <Separator />
                <div className="space-y-2">
                  {Object.entries(danbooruInfo.groupMembers).map(
                    ([group, members]) => (
                      <details key={group} className="text-xs">
                        <summary className="text-sm text-muted-foreground cursor-pointer hover:text-foreground font-medium">
                          {group.replace(/_/g, ' ')}
                          <span className="text-xs font-normal ml-1">
                            ({members.length})
                          </span>
                        </summary>
                        <div className="flex flex-wrap gap-1 mt-1.5">
                          {members.map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => onSelectTag(m)}
                              className={`rounded px-1.5 py-0.5 transition-colors ${
                                bookmarks.some((b) => b.name === m)
                                  ? 'bg-primary/15 text-primary hover:bg-primary/25'
                                  : 'bg-secondary hover:bg-accent text-secondary-foreground'
                              }`}
                            >
                              {m.replace(/_/g, ' ')}
                            </button>
                          ))}
                        </div>
                      </details>
                    ),
                  )}
                </div>
              </>
            )}

          {/* Bookmark sections */}
          {isBookmarked && bookmarkDetail && (
            <>
              <Separator />
              <div className="space-y-1.5">
                <Label className="text-sm text-muted-foreground">
                  {t('tagGallery.memo')}
                </Label>
                <Textarea
                  value={editMemo}
                  onChange={(e) => handleMemoChange(e.target.value)}
                  placeholder={t('tagGallery.memoPlaceholder')}
                  className="text-sm min-h-[80px]"
                  rows={3}
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-sm text-muted-foreground">
                  {t('tagGallery.tags')}
                </Label>
                <div className="flex flex-wrap gap-1.5 items-center p-2 rounded-md border border-border bg-background min-h-[38px]">
                  {editTags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 bg-secondary text-secondary-foreground rounded-md px-2 py-0.5 text-sm"
                    >
                      {tag}
                      <button
                        type="button"
                        onClick={() => handleRemoveTag(tag)}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <HugeiconsIcon icon={Cancel01Icon} className="size-3" />
                      </button>
                    </span>
                  ))}
                  <div className="relative flex-1 min-w-[80px]">
                    <input
                      value={tagInput}
                      onChange={(e) => setTagInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ',') {
                          e.preventDefault()
                          handleAddTag(tagInput)
                        }
                        if (
                          e.key === 'Backspace' &&
                          tagInput === '' &&
                          editTags.length > 0
                        )
                          handleRemoveTag(editTags[editTags.length - 1])
                      }}
                      placeholder={
                        editTags.length === 0
                          ? t('tagGallery.tagsPlaceholder')
                          : ''
                      }
                      className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                    />
                    {tagInput.length > 0 &&
                      (() => {
                        const suggestions = allTags.filter(
                          (tt) =>
                            tt.name.includes(tagInput.toLowerCase()) &&
                            !editTags.includes(tt.name),
                        )
                        const exactMatch = editTags.includes(
                          tagInput.trim().toLowerCase(),
                        )
                        if (suggestions.length === 0 && exactMatch) return null
                        return (
                          <div className="absolute left-0 top-full mt-1 z-50 w-56 rounded-md border border-border bg-popover shadow-md">
                            {suggestions.slice(0, 8).map((tag) => (
                              <button
                                key={tag.id}
                                type="button"
                                onClick={() => handleAddTag(tag.name)}
                                className="w-full text-left px-3 py-1.5 text-sm hover:bg-accent"
                              >
                                {tag.name}
                              </button>
                            ))}
                            {suggestions.length === 0 && !exactMatch && (
                              <div className="px-3 py-1.5 text-sm text-muted-foreground">
                                {t('tagGallery.createTagHint', {
                                  name: tagInput.trim(),
                                })}
                              </div>
                            )}
                          </div>
                        )
                      })()}
                  </div>
                </div>
              </div>

              <Separator />

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label className="text-sm text-muted-foreground uppercase tracking-wider">
                    {t('tagGallery.images')}
                  </Label>
                  <label>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={handleUpload}
                    />
                    <Button size="xs" variant="outline" asChild>
                      <span>
                        <HugeiconsIcon
                          icon={Upload04Icon}
                          className="size-3.5"
                        />
                        {t('tagGallery.uploadImage')}
                      </span>
                    </Button>
                  </label>
                </div>
                {bookmarkDetail.images.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-4 text-center">
                    {t('tagGallery.noImages')}
                  </p>
                ) : (
                  <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 gap-1.5">
                    {bookmarkDetail.images.map((img) => {
                      const src = img.thumbnailPath
                        ? img.source === 'upload'
                          ? `/api/tag-images/${img.thumbnailPath.replace('data/tag-images/', '')}`
                          : `/api/thumbnails/${img.thumbnailPath.replace('data/thumbnails/', '')}`
                        : null
                      return (
                        <div
                          key={img.id}
                          className={`relative aspect-square rounded-md overflow-hidden bg-secondary group ${bookmarkDetail.thumbnailImageId === img.id ? 'ring-2 ring-primary' : ''}`}
                        >
                          {src ? (
                            <img
                              src={src}
                              alt=""
                              className="w-full h-full object-cover cursor-pointer"
                              loading="lazy"
                              onClick={() => handleSetThumbnail(img.id)}
                              title={t('tagGallery.setThumbnail')}
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center">
                              <HugeiconsIcon
                                icon={Image02Icon}
                                className="size-4 text-muted-foreground/30"
                              />
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRemoveImage(img.id)}
                            className="absolute top-0.5 right-0.5 size-5 rounded-full bg-black/60 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                          >
                            <HugeiconsIcon
                              icon={Cancel01Icon}
                              className="size-3"
                            />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {!embedded && (
                <>
                  <Separator />
                  <PromptTagImages tag={bookmarkDetail.name} />
                </>
              )}

              <Separator />

              <div className="flex justify-end">
                <ConfirmDialog
                  trigger={
                    <Button variant="destructive" size="sm">
                      <HugeiconsIcon icon={Delete02Icon} className="size-4" />
                      {t('common.delete')}
                    </Button>
                  }
                  title={t('tagGallery.deleteBookmark')}
                  description={t('tagGallery.deleteBookmarkDesc', {
                    name: bookmarkDetail.name.replace(/_/g, ' '),
                  })}
                  onConfirm={() => handleDelete(bookmarkDetail.id)}
                />
              </div>
            </>
          )}
        </div>
      )}
    </>
  )

  return (
    <MasterDetail
      id={layoutId}
      list={listPane}
      detail={detailPane}
      hasSelection={selectedTag !== null}
      onBack={() => onSelectTag(null)}
      backLabel={t('nav.tags')}
      className={
        embedded
          ? 'h-full flex-1 rounded-none border-0 bg-transparent md:h-full'
          : undefined
      }
    />
  )
}
