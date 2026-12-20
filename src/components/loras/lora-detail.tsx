import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Add01Icon,
  Alert02Icon,
  Cancel01Icon,
  PinIcon,
  RefreshIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { LoraThumb } from './lora-thumb'
import { StrengthControl } from './lora-list-editor'
import { LORAS_KEY } from './use-loras'
import type { LoraTrigger } from '@/lib/lora-meta'
import {
  DragHandle,
  SortableList,
  SortableRow,
} from '@/components/common/sortable-list/sortable-list'
import { useDebouncedSave } from '@/components/library/use-debounced-save'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { formatBytes } from '@/lib/data-manifest'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { getLora, rereadLoraMeta, updateLora } from '@/server/functions/loras'

function thumbUrl(path: string) {
  return `/api/thumbnails/${path.replace('data/thumbnails/', '')}`
}

function AddKeywordPopover({
  existing,
  onAdd,
}: {
  existing: Array<string>
  onAdd: (texts: Array<string>) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const parts = text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const fresh = [...new Set(parts)].filter((p) => !existing.includes(p))
  const allExist = parts.length > 0 && fresh.length === 0

  function add() {
    if (fresh.length === 0) return
    onAdd(fresh)
    setOpen(false)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (o) setText('')
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" size="xs" data-lora-add-keyword>
          <HugeiconsIcon icon={Add01Icon} />
          {t('loras.detail.addKeyword')}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 gap-2 p-3" data-block-shortcuts>
        <Input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              add()
            }
          }}
          placeholder={t('loras.detail.keywordPlaceholder')}
          aria-label={t('loras.detail.addKeyword')}
          aria-invalid={allExist}
          className="h-8 text-sm"
        />
        {allExist && (
          <p className="text-xs text-destructive" role="alert">
            {t('loras.detail.keywordExists')}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
            {t('common.cancel')}
          </Button>
          <Button size="sm" disabled={fresh.length === 0} onClick={add}>
            {t('common.add')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** LoRA info: keywords (on by default, order), default strength, memo, images. */
export function LoraDetail({ name }: { name: string }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { data, isLoading } = useQuery({
    queryKey: ['lora', name],
    queryFn: () => getLora({ data: { name } }),
  })

  const [triggers, setTriggers] = useState<Array<LoraTrigger>>([])
  const [strength, setStrength] = useState(1)
  const [memo, setMemo] = useState('')
  const loadedRef = useRef(false)
  const pendingRef = useRef<{
    triggers?: Array<LoraTrigger>
    defaultStrength?: number
    memo?: string
  }>({})
  const saver = useDebouncedSave()
  const [rereading, setRereading] = useState(false)

  // Fill once per LoRA (the parent remounts with key = name); later server
  // values (e.g. an agent edit) replace only fields not edited here since the
  // last adopted value, and never while a save is pending
  const adoptedRef = useRef<{ triggers: string; strength: number; memo: string }>(
    { triggers: '', strength: 1, memo: '' },
  )
  useEffect(() => {
    if (!data) return
    const next = {
      triggers: JSON.stringify(data.triggers),
      strength: data.defaultStrength,
      memo: data.memo ?? '',
    }
    if (!loadedRef.current) {
      loadedRef.current = true
      adoptedRef.current = next
      setTriggers(data.triggers)
      setStrength(data.defaultStrength)
      setMemo(next.memo)
      return
    }
    if (saver.isPending()) return
    const prev = adoptedRef.current
    adoptedRef.current = next
    setTriggers((cur) =>
      JSON.stringify(cur) === prev.triggers ? data.triggers : cur,
    )
    setStrength((cur) => (cur === prev.strength ? next.strength : cur))
    setMemo((cur) => (cur === prev.memo ? next.memo : cur))
  }, [data, saver])

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: LORAS_KEY }),
      qc.invalidateQueries({ queryKey: ['lora', name] }),
    ])

  function schedule(patch: typeof pendingRef.current) {
    pendingRef.current = { ...pendingRef.current, ...patch }
    saver.schedule(async () => {
      const p = pendingRef.current
      pendingRef.current = {}
      try {
        await updateLora({ data: { name, ...p } })
        // The saved fields are now the server values: a later server change
        // (e.g. an agent edit) to them is adopted, not kept back as "edited"
        adoptedRef.current = {
          ...adoptedRef.current,
          ...(p.triggers !== undefined && {
            triggers: JSON.stringify(p.triggers),
          }),
          ...(p.defaultStrength !== undefined && {
            strength: p.defaultStrength,
          }),
          ...(p.memo !== undefined && { memo: p.memo }),
        }
        void qc.invalidateQueries({ queryKey: LORAS_KEY })
        void qc.invalidateQueries({ queryKey: ['lora', name] })
      } catch {
        toast.error(t('loras.detail.saveFailed'))
      }
    })
  }

  function commitTriggers(next: Array<LoraTrigger>) {
    setTriggers(next)
    schedule({ triggers: next })
  }

  async function reread() {
    setRereading(true)
    // the pending keyword edit must be saved before the reread merges with it
    await saver.flush()
    try {
      const r = await rereadLoraMeta({ data: { name } })
      setTriggers(r.triggers)
      toast.success(t('loras.detail.rereadDone'))
      await refresh()
    } catch {
      toast.error(t('loras.detail.rereadFailed'))
    } finally {
      setRereading(false)
    }
  }

  async function pin(imageId: number | null) {
    try {
      await updateLora({ data: { name, thumbnailImageId: imageId } })
      toast.success(
        imageId === null
          ? t('loras.detail.resetThumbnail')
          : t('loras.detail.thumbnailSet'),
      )
      await refresh()
    } catch {
      toast.error(t('loras.detail.saveFailed'))
    }
  }

  function openImage(imageId: number) {
    void navigate({
      search: (prev: Record<string, unknown>) => ({
        ...prev,
        imageDetail: imageId,
      }),
    } as any)
  }

  if (!data) {
    return (
      <div className="p-6 text-sm text-muted-foreground">
        {isLoading ? t('common.loading') : null}
      </div>
    )
  }

  const infoRows: Array<[string, string]> = []
  if (data.folder) infoRows.push([t('loras.detail.folder'), data.folder])
  if (data.sizeBytes !== undefined)
    infoRows.push([t('loras.detail.size'), formatBytes(data.sizeBytes)])
  if (data.baseModel)
    infoRows.push([t('loras.detail.baseModel'), data.baseModel])

  return (
    <div className="space-y-6 p-4 md:p-6" data-lora-detail={name}>
      {/* Header */}
      <div className="flex items-start gap-3">
        <LoraThumb
          url={data.thumbUrl}
          className="size-20 rounded-lg md:size-24"
        />
        <div className="min-w-0 flex-1 space-y-1">
          <h2
            className="break-all text-lg font-semibold leading-tight"
            title={data.name}
          >
            {data.display}
          </h2>
          {infoRows.length > 0 && (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
              {infoRows.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-muted-foreground">{k}</dt>
                  <dd className="break-all">{v}</dd>
                </div>
              ))}
            </dl>
          )}
          {data.missing && (
            <p
              className="flex items-start gap-1.5 text-xs text-amber-400"
              data-lora-missing
            >
              <HugeiconsIcon
                icon={Alert02Icon}
                className="mt-0.5 size-3.5 shrink-0"
              />
              {t('loras.detail.missing')}
            </p>
          )}
        </div>
      </div>

      {/* Keywords */}
      <section className="space-y-2" data-lora-keywords>
        <div className="flex flex-wrap items-center gap-2">
          <Label className="flex-1 whitespace-nowrap text-sm text-muted-foreground">
            {t('loras.detail.triggers')}
          </Label>
          {!data.missing && (
            <Button
              variant="ghost"
              size="xs"
              disabled={rereading}
              onClick={() => void reread()}
              data-lora-reread
            >
              <HugeiconsIcon icon={RefreshIcon} />
              {t('loras.detail.reread')}
            </Button>
          )}
          <AddKeywordPopover
            existing={triggers.map((x) => x.text)}
            onAdd={(texts) =>
              commitTriggers([
                ...triggers,
                ...texts.map((text) => ({
                  text,
                  defaultOn: false,
                  source: 'user' as const,
                })),
              ])
            }
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {t('loras.detail.triggersHint')}
        </p>
        {triggers.length === 0 ? (
          <p className="text-sm text-muted-foreground/70">
            {t('loras.noKeywords')}
          </p>
        ) : (
          <SortableList
            ids={triggers.map((x) => x.text)}
            orientation="horizontal"
            onReorder={(ids) =>
              commitTriggers(
                ids
                  .map((id) => triggers.find((x) => x.text === id))
                  .filter((x): x is LoraTrigger => !!x),
              )
            }
          >
            <div className="flex flex-wrap gap-1.5">
              {triggers.map((tr) => (
                <SortableRow
                  key={tr.text}
                  id={tr.text}
                  className={cn(
                    'flex h-7 items-center rounded-md border pr-0.5 text-sm',
                    tr.defaultOn
                      ? 'border-primary/40 bg-primary/15'
                      : 'border-border bg-background/40',
                  )}
                  data-lora-keyword={tr.text}
                  data-default-on={tr.defaultOn ? 'true' : 'false'}
                >
                  <DragHandle className="size-5" />
                  <button
                    type="button"
                    aria-pressed={tr.defaultOn}
                    title={t('loras.detail.defaultOn')}
                    onClick={() =>
                      commitTriggers(
                        triggers.map((x) =>
                          x.text === tr.text
                            ? { ...x, defaultOn: !x.defaultOn }
                            : x,
                        ),
                      )
                    }
                    className="flex h-full items-center gap-1 px-1"
                  >
                    {tr.defaultOn && (
                      <HugeiconsIcon
                        icon={Tick02Icon}
                        className="size-3.5 text-primary"
                      />
                    )}
                    <span className={cn(!tr.defaultOn && 'text-muted-foreground')}>
                      {tr.text}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={t('loras.detail.removeKeyword', {
                      text: tr.text,
                    })}
                    title={t('loras.detail.removeKeyword', { text: tr.text })}
                    onClick={() =>
                      commitTriggers(triggers.filter((x) => x.text !== tr.text))
                    }
                    className="flex size-5 items-center justify-center rounded text-muted-foreground/70 hover:bg-secondary hover:text-foreground"
                  >
                    <HugeiconsIcon icon={Cancel01Icon} className="size-3" />
                  </button>
                </SortableRow>
              ))}
            </div>
          </SortableList>
        )}
      </section>

      {/* Default strength */}
      <section className="space-y-1.5">
        <div className="flex items-center gap-3">
          <Label className="flex-1 whitespace-nowrap text-sm text-muted-foreground">
            {t('loras.detail.defaultStrength')}
          </Label>
          <div data-lora-default-strength>
            <StrengthControl
              value={strength}
              onChange={(v) => {
                setStrength(v)
                schedule({ defaultStrength: v })
              }}
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          {t('loras.detail.defaultStrengthHint')}
        </p>
      </section>

      {/* Memo */}
      <section className="space-y-1.5">
        <Label
          htmlFor="lora-memo"
          className="text-sm text-muted-foreground"
        >
          {t('loras.detail.memo')}
        </Label>
        <Textarea
          id="lora-memo"
          value={memo}
          onChange={(e) => {
            setMemo(e.target.value)
            schedule({ memo: e.target.value })
          }}
          placeholder={t('loras.detail.memoPlaceholder')}
          rows={3}
          className="text-sm"
          data-lora-memo
        />
      </section>

      {/* Images */}
      <section className="space-y-2" data-lora-images>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label className="text-sm text-muted-foreground">
            {t('loras.detail.images')}{' '}
            <span className="tabular-nums">({data.imageCount})</span>
          </Label>
          <div className="flex items-center gap-1.5">
            {data.thumbnailImageId !== null && (
              <Button size="xs" variant="ghost" onClick={() => void pin(null)}>
                {t('loras.detail.resetThumbnail')}
              </Button>
            )}
            {data.imageCount > 0 && (
              <Button size="xs" variant="outline" asChild>
                <Link
                  to="/gallery"
                  search={{ lora: name, imageDetail: undefined }}
                  data-view-in-gallery
                >
                  {t('loras.detail.viewInGallery')}
                </Link>
              </Button>
            )}
          </div>
        </div>
        {data.recentImages.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">
            {t('loras.detail.noImages')}
          </p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              {t('loras.detail.thumbnailHint')}
            </p>
            <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-5 md:grid-cols-6">
              {data.recentImages.map((img) => (
                <div
                  key={img.id}
                  className="group relative aspect-square overflow-hidden rounded-md bg-secondary"
                >
                  <button
                    type="button"
                    onClick={() => openImage(img.id)}
                    className="size-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    data-lora-image={img.id}
                  >
                    {img.thumbnailPath && (
                      <img
                        src={thumbUrl(img.thumbnailPath)}
                        alt=""
                        className="size-full object-cover"
                        loading="lazy"
                      />
                    )}
                  </button>
                  <button
                    type="button"
                    title={t('library.setThumbnail')}
                    aria-label={t('library.setThumbnail')}
                    onClick={() => void pin(img.id)}
                    className={cn(
                      'absolute right-1 top-1 flex size-6 items-center justify-center rounded-md bg-background/80 text-foreground backdrop-blur transition-opacity hover:bg-background',
                      'md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100',
                      data.thumbnailImageId === img.id &&
                        'text-primary md:opacity-100',
                    )}
                  >
                    <HugeiconsIcon icon={PinIcon} className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  )
}
