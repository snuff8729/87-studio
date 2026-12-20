import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowDown01Icon,
  Copy01Icon,
  Delete02Icon,
  MoreHorizontalIcon,
  PinIcon,
} from '@hugeicons/core-free-icons'
import { StyleThumb } from './style-thumb'
import { STYLES_KEY, styleKey, useStyle, useStyles } from './use-styles'
import type { StyleEngine, StyleParams } from '@/lib/style-bundles'
import type { LoraEntry } from '@/lib/loras'
import type { ServerSync } from '@/components/common/external-change-bar'
import { paramsForEngine } from '@/lib/style-bundles'
import { engineSwitchLosses } from '@/lib/styles'
import { Segmented } from '@/components/common/segmented'
import { StyleSettingsForm } from '@/components/bundles/style-settings-form'
import { LoraListEditor } from '@/components/loras/lora-list-editor'
import { useDebouncedSave } from '@/components/library/use-debounced-save'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { sameValue } from '@/lib/agent/sync-draft'
import { targetIs } from '@/lib/agent/agent-change-log'
import {
  ExternalChangeBar,
  useFieldFocus,
  useServerSync,
} from '@/components/common/external-change-bar'
import { ExpandedEditorDialog } from '@/components/prompt-editor/expanded-editor-dialog'
import { PromptEditorHeader } from '@/components/prompt-editor/prompt-editor-header'
import { TagGalleryDialog } from '@/components/tag-gallery/tag-gallery-dialog'
import { appendTag } from '@/components/tag-gallery/use-tag-gallery'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Textarea } from '@/components/ui/textarea'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useBundleNames } from '@/lib/use-bundles'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import {
  deleteStyle,
  duplicateStyle,
  updateStyle,
} from '@/server/functions/styles'

const PromptEditor = lazy(() =>
  import('@/components/prompt-editor/prompt-editor').then((m) => ({
    default: m.PromptEditor,
  })),
)

function LazyPromptEditor(props: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  minHeight?: string
}) {
  const bundleNames = useBundleNames()
  return (
    <Suspense
      fallback={
        <Textarea
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          placeholder={props.placeholder}
          className="min-h-[120px] font-mono text-base"
        />
      }
    >
      <PromptEditor {...props} bundleNames={bundleNames} />
    </Suspense>
  )
}

function thumbnailUrl(path: string) {
  return `/api/thumbnails/${path.replace('data/thumbnails/', '')}`
}

interface Draft {
  name?: string
  prompt?: string
  negative?: string
  params?: StyleParams
  loras?: Array<LoraEntry>
  engine?: StyleEngine
}

type StyleFields = Required<Draft>

const EMPTY_FIELDS: StyleFields = {
  name: '',
  prompt: '',
  negative: '',
  params: {},
  loras: [],
  engine: 'nai',
}

const ENGINE_LABEL: Record<StyleEngine, string> = {
  nai: 'NovelAI',
  comfyui: 'ComfyUI',
}

/**
 * Style detail (/styles): name, prompt, negative, settings, LoRAs, images.
 * Edits are saved automatically (800 ms, flushed on switch / leave); the
 * parent remounts it per style (key = id).
 */
export function StyleDetail({
  id,
  autoFocusName,
  onDeleted,
  onSelect,
}: {
  id: number
  autoFocusName?: boolean
  onDeleted: () => void
  onSelect: (id: number) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { data, isLoading, isError } = useStyle(id)
  const { data: list } = useStyles()

  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [negative, setNegative] = useState('')
  const [params, setParams] = useState<StyleParams>({})
  const [loras, setLoras] = useState<Array<LoraEntry>>([])
  const [engine, setEngine] = useState<StyleEngine>('nai')
  /** Engine switch waiting for the confirm (values would be cleared) */
  const [engineAsk, setEngineAsk] = useState<StyleEngine | null>(null)
  const [negativeOpen, setNegativeOpen] = useState(false)
  const [lorasOpen, setLorasOpen] = useState(false)
  const [serverDuplicate, setServerDuplicate] = useState(false)
  const [expand, setExpand] = useState<'prompt' | 'negative' | null>(null)
  const [tagTarget, setTagTarget] = useState<'prompt' | 'negative' | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const loadedRef = useRef(false)
  const pendingRef = useRef<Draft>({})
  // Edit count per field: a save only writes back fields not edited since
  const editsRef = useRef<Record<string, number>>({})
  const saver = useDebouncedSave()
  const nameRef = useRef<HTMLInputElement>(null)

  // Fill once per style (the parent remounts with key = id)
  useEffect(() => {
    if (!data || loadedRef.current) return
    loadedRef.current = true
    setName(data.name)
    setPrompt(data.prompt)
    setNegative(data.negative)
    setParams(data.params)
    setLoras(data.loras)
    setEngine(data.engine)
    setNegativeOpen(!!data.negative)
    setLorasOpen(data.loras.length > 0)
  }, [data])

  // ── Follow outside (agent) changes per field ──
  // Server values = the style query, except fields with an unsaved edit
  // (the cache already holds them optimistically)
  const fieldFocus = useFieldFocus()
  const syncRef = useRef<ServerSync<StyleFields>>(null)
  const serverFields: StyleFields = data
    ? {
        name: data.name,
        prompt: data.prompt,
        negative: data.negative,
        params: data.params,
        loras: data.loras,
        engine: data.engine,
      }
    : EMPTY_FIELDS
  if (syncRef.current) {
    // a field still showing the optimistic value of its unsaved edit has not
    // changed on the server; a refetched different value is an outside change
    const last = syncRef.current.lastServer()
    const pending = pendingRef.current as Record<string, unknown>
    for (const k of Object.keys(pending) as Array<keyof Draft>) {
      if (sameValue(serverFields[k], pending[k]))
        (serverFields as Record<string, unknown>)[k] = last[k]
    }
  }
  const draftRef = useRef<StyleFields>(EMPTY_FIELDS)
  draftRef.current = {
    name: name.trim(),
    prompt,
    negative,
    params,
    loras,
    engine,
  }
  const styleSync = useServerSync<StyleFields>({
    server: serverFields,
    resetKey: data ? id : null,
    focus: fieldFocus,
    agentMatch: targetIs('style', id),
    getDraft: () => draftRef.current,
    applyDraft: (patch) => {
      if (patch.name !== undefined) setName(patch.name)
      if (patch.prompt !== undefined) setPrompt(patch.prompt)
      if (patch.negative !== undefined) setNegative(patch.negative)
      if (patch.params !== undefined) setParams(patch.params)
      if (patch.loras !== undefined) setLoras(patch.loras)
      if (patch.engine !== undefined) setEngine(patch.engine)
    },
    dropPending: (fields) => {
      const next = { ...pendingRef.current }
      for (const k of fields) delete next[k as keyof Draft]
      pendingRef.current = next
    },
  })
  syncRef.current = styleSync

  function externalBar(field: 'name' | 'prompt' | 'negative') {
    if (!styleSync.conflicts.has(field)) return null
    return (
      <ExternalChangeBar
        onLoad={() => styleSync.load(field)}
        onKeep={() => {
          styleSync.keep(field)
          if (field === 'name') handleName(name)
          else if (field === 'prompt') schedule({ prompt })
          else schedule({ negative })
        }}
      />
    )
  }

  // A just-created style: focus + select its name (once it is filled in)
  const focusedRef = useRef(false)
  useEffect(() => {
    if (!autoFocusName || focusedRef.current || !name) return
    focusedRef.current = true
    nameRef.current?.focus()
    nameRef.current?.select()
  }, [autoFocusName, name])

  const trimmed = name.trim()
  const duplicate =
    serverDuplicate ||
    (!!trimmed && (list ?? []).some((s) => s.id !== id && s.name === trimmed))
  const nameError = !trimmed
    ? t('styles.nameRequired')
    : duplicate
      ? t('styles.nameDuplicate')
      : null

  /**
   * Keep `['style', id]` in step with the edits: coming back to this style
   * (remount, fields filled from the cache) must never show pre-edit text.
   * A refetch still in flight (started before the write) is cancelled so it
   * can't put the old text back.
   *
   * Written right away AND after the cancel, always with the newest unsaved
   * value of each field: two quick edits (or an edit during a save) must
   * never leave an older value in the cache, even for a moment — the sync
   * below would read it as a server change and drop the newer edit.
   */
  async function patchCache(patch: Draft) {
    const write = () =>
      qc.setQueryData(styleKey(id), (old: typeof data) => {
        if (!old) return old
        const pending = pendingRef.current as Record<string, unknown>
        const next: Record<string, unknown> = { ...patch }
        for (const k of Object.keys(patch))
          if (k in pending) next[k] = pending[k]
        return { ...old, ...next }
      })
    write()
    await qc.cancelQueries({ queryKey: styleKey(id), exact: true })
    write()
  }

  function schedule(patch: Draft) {
    pendingRef.current = { ...pendingRef.current, ...patch }
    const edits = { ...editsRef.current }
    for (const k of Object.keys(patch)) edits[k] = (edits[k] ?? 0) + 1
    editsRef.current = edits
    void patchCache(patch)
    saver.schedule(async () => {
      const p = pendingRef.current
      const sent = editsRef.current
      pendingRef.current = {}
      try {
        await updateStyle({ data: { id, ...p } })
        // our own save landing is not an outside change
        syncRef.current?.noteSaved(p)
        // Fields edited again meanwhile already hold their newer text in the
        // cache (optimistic): never put the older saved text over it
        const settled: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(p))
          if (editsRef.current[k] === sent[k]) settled[k] = v
        await patchCache(settled)
        void qc.invalidateQueries({ queryKey: STYLES_KEY })
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.includes('DUPLICATE_STYLE_NAME')
        ) {
          setServerDuplicate(true)
          // the other edits of this save still matter
          const { name: _name, ...rest } = p
          if (Object.keys(rest).length > 0) {
            await updateStyle({ data: { id, ...rest } }).catch(() =>
              toast.error(t('styles.saveFailed')),
            )
          }
        } else {
          toast.error(t('styles.saveFailed'))
        }
        // the cache may hold text that wasn't saved: read it back
        void qc.invalidateQueries({ queryKey: styleKey(id), exact: true })
      }
    })
  }

  function handleName(v: string) {
    setName(v)
    fieldFocus.noteEdit('name')
    // held after an outside change: saved only after [Load] / keep mine
    if (syncRef.current?.isHeld('name')) return
    setServerDuplicate(false)
    const n = v.trim()
    const dup = (list ?? []).some((s) => s.id !== id && s.name === n)
    if (n && !dup) schedule({ name: n })
    else {
      // an invalid name is never saved (the last valid one stays)
      const { name: _name, ...rest } = pendingRef.current
      pendingRef.current = rest
    }
  }
  function handlePrompt(v: string) {
    setPrompt(v)
    fieldFocus.noteEdit('prompt')
    if (syncRef.current?.isHeld('prompt')) return
    schedule({ prompt: v })
  }
  function handleNegative(v: string) {
    setNegative(v)
    fieldFocus.noteEdit('negative')
    if (syncRef.current?.isHeld('negative')) return
    schedule({ negative: v })
  }
  function handleParams(v: StyleParams) {
    setParams(v)
    schedule({ params: v })
  }
  function handleLoras(v: Array<LoraEntry>) {
    setLoras(v)
    schedule({ loras: v })
  }
  /** Switch the engine; what the new engine can't use is cleared */
  function applyEngine(next: StyleEngine) {
    const nextParams = paramsForEngine(params, next)
    const nextLoras = next === 'nai' ? [] : loras
    setEngine(next)
    setParams(nextParams)
    setLoras(nextLoras)
    schedule({ engine: next, params: nextParams, loras: nextLoras })
  }
  function handleEngine(next: StyleEngine) {
    if (next === engine) return
    const lost = engineSwitchLosses({ params, loras }, next)
    if (lost.sampler || lost.loras > 0) setEngineAsk(next)
    else applyEngine(next)
  }

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: STYLES_KEY }),
      qc.invalidateQueries({ queryKey: styleKey(id) }),
    ])

  async function pin(imageId: number | null) {
    try {
      await updateStyle({ data: { id, thumbnailImageId: imageId } })
      toast.success(
        imageId === null
          ? t('styles.detail.resetThumbnail')
          : t('styles.detail.thumbnailSet'),
      )
      await refresh()
    } catch {
      toast.error(t('styles.saveFailed'))
    }
  }

  async function handleDuplicate() {
    await saver.flush()
    try {
      const row = await duplicateStyle({ data: { id } })
      await qc.invalidateQueries({ queryKey: STYLES_KEY })
      toast.success(t('styles.detail.duplicated', { name: row.name }))
      onSelect(row.id)
    } catch {
      toast.error(t('styles.detail.duplicateFailed'))
    }
  }

  async function handleDelete() {
    // save pending edits first: if the delete fails they are not lost
    await saver.flush()
    try {
      await deleteStyle({ data: { id } })
      qc.removeQueries({ queryKey: styleKey(id) })
      await qc.invalidateQueries({ queryKey: STYLES_KEY })
      toast.success(t('styles.detail.deleted'))
      onDeleted()
    } catch {
      toast.error(t('styles.detail.deleteFailed'))
    }
  }

  function openImage(imageId: number) {
    void navigate({
      search: (prev: Record<string, unknown>) => ({
        ...prev,
        imageDetail: imageId,
        detailStyle: id,
      }),
    } as any)
  }

  if (!data) {
    return (
      <div className="p-6 text-sm text-muted-foreground">
        {isLoading
          ? t('common.loading')
          : isError
            ? t('styles.noResults')
            : null}
      </div>
    )
  }

  const usageText =
    data.usage.projects > 0 || data.usage.scenes > 0
      ? t('styles.detail.deleteUsage', {
          projects: data.usage.projects,
          scenes: data.usage.scenes,
        })
      : ''

  return (
    <div className="space-y-5 p-4 md:p-6" data-style-detail={id}>
      {/* Header: thumbnail + name + ⋯ */}
      <div className="flex items-start gap-3">
        <StyleThumb
          url={data.thumbUrl}
          className="size-16 rounded-lg md:size-20"
        />
        <div className="min-w-0 flex-1 space-y-1" {...fieldFocus.bind('name')}>
          <Label htmlFor="style-name" className="text-sm text-muted-foreground">
            {t('styles.detail.name')}
          </Label>
          <Input
            id="style-name"
            ref={nameRef}
            value={name}
            onChange={(e) => handleName(e.target.value)}
            aria-invalid={!!nameError}
            className="text-base font-medium"
            data-style-name
          />
          {nameError && (
            <p
              className="text-xs text-destructive"
              role="alert"
              data-style-name-error
            >
              {nameError}
            </p>
          )}
          {externalBar('name')}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="mt-6 shrink-0"
              aria-label={t('styles.detail.more')}
              title={t('styles.detail.more')}
              data-style-menu
            >
              <HugeiconsIcon icon={MoreHorizontalIcon} className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() => void handleDuplicate()}
              data-style-duplicate
            >
              <HugeiconsIcon icon={Copy01Icon} />
              {t('styles.detail.duplicate')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => setDeleteOpen(true)}
              data-style-delete
            >
              <HugeiconsIcon icon={Delete02Icon} />
              {t('styles.detail.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Engine: the style applies only to generations of this engine */}
      <div className="space-y-1.5" data-style-engine={engine}>
        <Label className="text-sm uppercase tracking-wider text-muted-foreground">
          {t('styles.detail.engine')}
        </Label>
        <Segmented
          value={engine}
          options={[
            { value: 'nai', label: ENGINE_LABEL.nai },
            { value: 'comfyui', label: ENGINE_LABEL.comfyui },
          ]}
          onChange={handleEngine}
          label={t('styles.detail.engine')}
          className="w-full sm:w-72"
        />
        <p className="text-xs text-muted-foreground">
          {t('styles.detail.engineHint')}
        </p>
      </div>

      {/* Prompt */}
      <div
        className="space-y-1.5"
        data-style-prompt
        {...fieldFocus.bind('prompt')}
      >
        <PromptEditorHeader
          label={t('styles.detail.prompt')}
          uppercase
          onExpand={() => setExpand('prompt')}
          onOpenTagGallery={() => setTagTarget('prompt')}
        />
        <p className="text-xs text-muted-foreground">
          {t('styles.detail.promptHint')}
        </p>
        <LazyPromptEditor
          value={prompt}
          onChange={handlePrompt}
          placeholder={t('styles.detail.promptPlaceholder')}
          minHeight="160px"
        />
        {externalBar('prompt')}
      </div>

      {/* Negative (collapsible; closed while empty) */}
      <div
        className="space-y-1.5"
        data-style-negative
        {...fieldFocus.bind('negative')}
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setNegativeOpen((o) => !o)}
            aria-expanded={negativeOpen}
            aria-label={t('styles.detail.negative')}
            className="text-muted-foreground hover:text-foreground"
          >
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className={cn(
                'size-4 transition-transform',
                !negativeOpen && '-rotate-90',
              )}
            />
          </button>
          {negativeOpen ? (
            <div className="min-w-0 flex-1">
              <PromptEditorHeader
                label={t('styles.detail.negative')}
                uppercase
                onExpand={() => setExpand('negative')}
                onOpenTagGallery={() => setTagTarget('negative')}
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setNegativeOpen(true)}
              className="flex items-center gap-1.5 text-sm uppercase tracking-wider text-muted-foreground hover:text-foreground"
            >
              {t('styles.detail.negative')}
              {!negative && (
                <span className="normal-case tracking-normal text-muted-foreground/60">
                  {t('styles.detail.emptyHint')}
                </span>
              )}
            </button>
          )}
        </div>
        {negativeOpen && (
          <>
            <p className="text-xs text-muted-foreground">
              {t('styles.detail.negativeHint')}
            </p>
            <LazyPromptEditor
              value={negative}
              onChange={handleNegative}
              placeholder={t('styles.detail.negativePlaceholder')}
              minHeight="100px"
            />
            {externalBar('negative')}
          </>
        )}
      </div>

      {/* Settings */}
      <div className="space-y-2" data-style-settings>
        <Label className="text-sm uppercase tracking-wider text-muted-foreground">
          {t('styles.detail.settings')}
        </Label>
        <p className="text-xs text-muted-foreground">
          {t('styles.detail.settingsDesc')}
        </p>
        <StyleSettingsForm
          value={params}
          onChange={handleParams}
          engine={engine}
        />
      </div>

      {/* LoRAs (ComfyUI styles only) */}
      {engine === 'comfyui' && (
        <LoraListEditor
          value={loras}
          onChange={handleLoras}
          section="style"
          collapsible={{
            open: lorasOpen,
            onToggle: () => setLorasOpen((o) => !o),
          }}
          hint={
            <p className="text-xs text-muted-foreground">
              {t('styles.detail.lorasHint')}
            </p>
          }
        />
      )}

      <Separator />

      {/* Images */}
      <section className="space-y-2" data-style-images>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label className="text-sm text-muted-foreground">
            {t('styles.detail.images')}{' '}
            <span className="tabular-nums">({data.imageCount})</span>
          </Label>
          <div className="flex items-center gap-1.5">
            {data.thumbnailImageId !== null && (
              <Button size="xs" variant="ghost" onClick={() => void pin(null)}>
                {t('styles.detail.resetThumbnail')}
              </Button>
            )}
            {data.imageCount > 0 && (
              <Button size="xs" variant="outline" asChild>
                <Link
                  to="/gallery"
                  search={{ style: id, imageDetail: undefined }}
                  data-view-in-gallery
                >
                  {t('styles.detail.viewInGallery')}
                </Link>
              </Button>
            )}
          </div>
        </div>
        {data.recentImages.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">
            {t('styles.detail.noImages')}
          </p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              {t('styles.detail.thumbnailHint')}
            </p>
            <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-5 md:grid-cols-6">
              {data.recentImages.map((img) => (
                <div
                  key={img.id}
                  className={cn(
                    'group relative aspect-square overflow-hidden rounded-md bg-secondary',
                    data.thumbnailImageId === img.id && 'ring-2 ring-primary',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => openImage(img.id)}
                    className="size-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    data-style-image={img.id}
                  >
                    {img.thumbnailPath && (
                      <img
                        src={thumbnailUrl(img.thumbnailPath)}
                        alt=""
                        className="size-full object-cover"
                        loading="lazy"
                      />
                    )}
                  </button>
                  <button
                    type="button"
                    title={t('styles.detail.setThumbnail')}
                    aria-label={t('styles.detail.setThumbnail')}
                    onClick={() => void pin(img.id)}
                    data-style-set-thumb={img.id}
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

      <ConfirmDialog
        open={engineAsk !== null}
        onOpenChange={(o) => {
          if (!o) setEngineAsk(null)
        }}
        title={t('styles.detail.engineSwitchTitle', {
          engine: ENGINE_LABEL[engineAsk ?? 'nai'],
        })}
        description={t('styles.detail.engineSwitchDesc', {
          engine: ENGINE_LABEL[engineAsk ?? 'nai'],
        })}
        actionLabel={t('styles.detail.engineSwitchAction')}
        variant="default"
        contentAttrs={{ 'data-style-engine-confirm': '' }}
        onConfirm={() => {
          if (engineAsk) applyEngine(engineAsk)
          setEngineAsk(null)
        }}
      >
        {engineAsk && (
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-muted-foreground">
            {engineSwitchLosses({ params, loras }, engineAsk).sampler && (
              <li data-style-engine-loss="sampler">
                {t('styles.detail.engineSwitchSampler')}
              </li>
            )}
            {loras.length > 0 && engineAsk === 'nai' && (
              <li data-style-engine-loss="loras">
                {t('styles.detail.engineSwitchLoras', { count: loras.length })}
              </li>
            )}
          </ul>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('styles.detail.deleteTitle')}
        description={t('styles.detail.deleteDesc', { name: data.name })}
        onConfirm={handleDelete}
      >
        {usageText && (
          <p className="text-sm text-muted-foreground" data-style-usage>
            {usageText}
          </p>
        )}
      </ConfirmDialog>
      <ExpandedEditorDialog
        open={expand !== null}
        onOpenChange={(o) => {
          if (!o) setExpand(null)
        }}
        title={
          expand === 'negative'
            ? t('styles.detail.negative')
            : t('styles.detail.prompt')
        }
        value={expand === 'negative' ? negative : prompt}
        onChange={expand === 'negative' ? handleNegative : handlePrompt}
      />
      <TagGalleryDialog
        open={tagTarget !== null}
        onOpenChange={(o) => {
          if (!o) setTagTarget(null)
        }}
        onInsertTag={(tag) => {
          if (tagTarget === 'negative') handleNegative(appendTag(negative, tag))
          else handlePrompt(appendTag(prompt, tag))
        }}
      />
    </div>
  )
}
