import { Link, createFileRoute, useRouter } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { Image02Icon, PlayIcon, Upload01Icon } from '@hugeicons/core-free-icons'
import type { ComponentProps } from 'react'
import type { NAIMetadata } from '@/lib/nai-metadata'
import type {
  CharacterEntry,
  QuickGenerateState,
  QuickImage,
} from '@/components/quick-generate/types'
import type { MobilePane } from '@/components/editor-shell/editor-shell'
import type { PartsPatch } from '@/components/quick-generate/quick-characters-tab'
import {
  EditorShell,
  useEditorShell,
} from '@/components/editor-shell/editor-shell'
import { EditorHeader } from '@/components/editor-shell/editor-header'
import {
  useGenerateCooldown,
  useGenerateShortcut,
} from '@/components/editor-shell/use-generate-shortcut'
import { Button } from '@/components/ui/button'
import { NumberStepper } from '@/components/ui/number-stepper'
import { ParameterForm } from '@/components/workspace/parameter-popover'
import {
  GenerateBlockedReason,
  editorPositions,
  isComfyEngine,
  toastComfyNotReady,
  useComfyGenerateBlock,
  useSelectedWorkflow,
} from '@/components/comfy/comfy-generate'
import { ComfyReferencePanel } from '@/components/comfy/comfy-reference-panel'
import { sanitizeComfyReference } from '@/lib/comfy-refs'
import {
  ReferencePanel,
  useReferenceImages,
} from '@/components/workspace/reference-panel'
import { GenerationProgress } from '@/components/workspace/generation-progress'
import { QuickPromptTab } from '@/components/quick-generate/quick-prompt-tab'
import { QuickCharactersTab } from '@/components/quick-generate/quick-characters-tab'
import { EditorStyleBar } from '@/components/styles/editor-style-bar'
import { paramsEngine, sanitizeStyleChoice } from '@/lib/styles'
import { buildQuickPromptInput, setAxisValue } from '@/lib/quick-parts'
import { ImageViewer } from '@/components/quick-generate/image-viewer'
import { HistoryStrip } from '@/components/quick-generate/history-strip'
import { ImportMetadataDialog } from '@/components/quick-generate/import-metadata-dialog'
import { useTranslation } from '@/lib/i18n'
import {
  ExternalChangeBar,
  useFieldFocus,
  useLocalStateListener,
} from '@/components/common/external-change-bar'
import { mergeChangedKeys, sameValue, syncFields } from '@/lib/agent/sync-draft'
import { getLibrary } from '@/server/functions/library'
import { duplicateName, moveItem, nextCharacterName } from '@/lib/characters'
import { parseMetadataFromFile } from '@/lib/nai-metadata'
import { mergeImportedParameters } from '@/lib/nai-import'
import { parsePositionSpec } from '@/lib/character-positions'
import { DEFAULT_NAI_MODEL } from '@/lib/nai-models'
import {
  createQuickGenerationJob,
  listQuickImages,
  listQuickJobs,
} from '@/server/functions/quick-generation'
import { updateImage } from '@/server/functions/gallery'
import { PostprocessDialog } from '@/components/postprocess/postprocess-dialog'
import { PostprocessHeaderButton } from '@/components/postprocess/postprocess-controls'
import { useQuickPostprocess } from '@/components/postprocess/use-postprocess'
import type { CutoutChangeEventDetail } from '@/components/postprocess/image-detail-postprocess-bar'

export const Route = createFileRoute('/generate/')({
  component: QuickGeneratePage,
})

let characterSeq = 0
function newCharacterId() {
  return 'char-' + Date.now() + '-' + characterSeq++
}

function QuickGenerateButton({
  count,
  disabled,
  onGenerate,
}: {
  count: number
  disabled: boolean
  onGenerate: () => void
}) {
  const { t } = useTranslation()

  return (
    <Button
      variant="brand"
      onClick={onGenerate}
      disabled={disabled}
      className="min-w-0 flex-1"
    >
      <HugeiconsIcon icon={PlayIcon} className="size-5" />
      <span className="truncate">
        {t('generation.generateCount', { count })}
      </span>
    </Button>
  )
}

const STORAGE_KEY = '87studio-quick-generate'

function loadState(): QuickGenerateState {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored) return JSON.parse(stored)
  } catch {
    /* ignore */
  }
  return {
    generalPrompt: '',
    negativePrompt: '',
    characters: [],
    parameters: {},
    count: 4,
  }
}

function saveState(state: QuickGenerateState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    /* ignore */
  }
}

/** Disables viewer shortcuts on mobile while the result pane is hidden. */
function QuickImageViewer(props: ComponentProps<typeof ImageViewer>) {
  const { isMobile, mobilePane } = useEditorShell()
  return (
    <ImageViewer
      {...props}
      shortcutsEnabled={!isMobile || mobilePane === 'result'}
    />
  )
}

function QuickGeneratePage() {
  const { t } = useTranslation()
  const router = useRouter()

  // ── State ──
  const [state, setState] = useState<QuickGenerateState>(loadState)
  // Character LoRAs (no-87-LoRA-node warning in Params; the style is counted by the form)
  const anyLinked = state.characters.some(
    (c) => (c.libraryCharacterId ?? null) !== null,
  )
  const { data: library } = useQuery({
    queryKey: ['library', null],
    queryFn: () => getLibrary({ data: { projectId: null } }),
    enabled: anyLinked,
  })
  const quickHasOtherLoras = state.characters.some((c) => {
    const libId = c.libraryCharacterId ?? null
    const libChar =
      libId !== null
        ? library?.characters.find((x) => x.id === libId)
        : undefined
    // a deleted library character → own LoRAs apply again
    if (libId !== null && (!library || libChar))
      return (libChar?.loras?.length ?? 0) > 0
    return (c.loras ?? []).length > 0
  })
  const [generating, setGenerating] = useState(false)
  const [mobilePane, setMobilePane] = useState<MobilePane>('edit')
  const [postprocessOpen, setPostprocessOpen] = useState(false)
  const quickPostprocess = useQuickPostprocess()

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

  // Image history
  const [images, setImages] = useState<Array<QuickImage>>([])
  const [selectedImageId, setSelectedImageId] = useState<number | null>(null)

  // DnD import
  const [dragging, setDragging] = useState(false)
  const [pendingMetadata, setPendingMetadata] = useState<NAIMetadata | null>(
    null,
  )
  const dragCounterRef = useRef(0)

  const handleDropFile = useCallback(
    async (file: File) => {
      if (!file.type.startsWith('image/')) return
      try {
        const result = await parseMetadataFromFile(file)
        if (result) {
          setPendingMetadata(result)
        } else {
          toast.error(t('quickGenerate.noMetadata'))
        }
      } catch {
        toast.error(t('quickGenerate.noMetadata'))
      }
    },
    [t],
  )

  const handleDropFileRef = useRef(handleDropFile)
  handleDropFileRef.current = handleDropFile

  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      e.preventDefault()
      dragCounterRef.current++
      if (dragCounterRef.current === 1) setDragging(true)
    }
    const onDragOver = (e: DragEvent) => {
      e.preventDefault()
    }
    const onDragLeave = (e: DragEvent) => {
      e.preventDefault()
      dragCounterRef.current--
      if (dragCounterRef.current === 0) setDragging(false)
    }
    const onDrop = (e: DragEvent) => {
      e.preventDefault()
      dragCounterRef.current = 0
      setDragging(false)
      const file = e.dataTransfer?.files[0]
      if (file) handleDropFileRef.current(file)
    }
    document.addEventListener('dragenter', onDragEnter)
    document.addEventListener('dragover', onDragOver)
    document.addEventListener('dragleave', onDragLeave)
    document.addEventListener('drop', onDrop)
    return () => {
      document.removeEventListener('dragenter', onDragEnter)
      document.removeEventListener('dragover', onDragOver)
      document.removeEventListener('dragleave', onDragLeave)
      document.removeEventListener('drop', onDrop)
    }
  }, [])

  // Polling ref
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // ── Router state (from metadata page) ──
  useEffect(() => {
    const routerState = (router.state.location.state as any) ?? {}
    if (
      routerState.generalPrompt != null ||
      routerState.negativePrompt != null ||
      routerState.characterPrompts != null ||
      routerState.parameters != null
    ) {
      setState((prev) => {
        const next = { ...prev }
        if (routerState.generalPrompt != null)
          next.generalPrompt = routerState.generalPrompt
        if (routerState.negativePrompt != null)
          next.negativePrompt = routerState.negativePrompt
        if (routerState.characterPrompts) {
          next.characters = routerState.characterPrompts.map(
            (c: any, i: number) => ({
              id: `imported-${i}`,
              name: c.name || `Character ${i + 1}`,
              prompt: c.prompt || c.charPrompt || '',
              negative: c.negative || c.charNegative || '',
              position: parsePositionSpec(c.position) ?? undefined,
            }),
          )
        }
        if (routerState.parameters) {
          next.parameters = mergeImportedParameters(
            prev.parameters,
            routerState.parameters,
          )
        }
        saveState(next)
        return next
      })
      // Clear the router state to prevent re-applying on navigation
      window.history.replaceState({}, '')
    }
  }, [])

  // ── Follow agent changes to the stored state (this tab: `87studio:local-state`,
  // other tabs: `storage`) per field. A prompt / the characters being typed
  // into keep the typed text (held + bar); everything else takes the new value.
  const quickFocus = useFieldFocus()
  const stateRef = useRef(state)
  stateRef.current = state
  // What localStorage holds as far as this tab knows (last persisted / read)
  const storedRef = useRef<QuickGenerateState>(state)
  const [quickHeld, setQuickHeld] = useState<ReadonlySet<string>>(new Set())
  const quickHeldRef = useRef(quickHeld)
  quickHeldRef.current = quickHeld
  /** Apply a stored value written elsewhere (agent action / other tab). */
  function applyStored(stored: QuickGenerateState) {
    const draft = stateRef.current
    const last = storedRef.current
    if (sameValue(stored, last)) return
    const r = syncFields<Record<string, unknown>>({
      server: stored as unknown as Record<string, unknown>,
      lastServer: last as unknown as Record<string, unknown>,
      draft: draft as unknown as Record<string, unknown>,
      focused: (k) => quickFocus.isFocused(k),
      dirty: (k) =>
        !sameValue(
          (draft as unknown as Record<string, unknown>)[k],
          (last as unknown as Record<string, unknown>)[k],
        ) || quickFocus.isTyped(k),
    })
    storedRef.current = r.lastServer as unknown as QuickGenerateState
    const held = new Set(quickHeldRef.current)
    for (const k of r.adopted) held.delete(k)
    for (const k of r.conflicts) held.add(k)
    quickHeldRef.current = held
    setQuickHeld(held)
    if (r.adopted.length > 0) {
      const next = r.draft as unknown as QuickGenerateState
      stateRef.current = next
      setState(next)
    }
  }
  useLocalStateListener(STORAGE_KEY, () => applyStored(loadState()))
  function loadQuickField(field: string) {
    const held = new Set(quickHeldRef.current)
    held.delete(field)
    quickHeldRef.current = held
    setQuickHeld(held)
    const value = (storedRef.current as unknown as Record<string, unknown>)[
      field
    ]
    setState((prev) => ({ ...prev, [field]: value }))
  }
  function keepQuickField(field: string) {
    const held = new Set(quickHeldRef.current)
    held.delete(field)
    quickHeldRef.current = held
    setQuickHeld(held)
  }

  // ── Persist state ── (held fields keep the stored, agent-written value
  // until [Load] / keep mine)
  // Only the fields changed here are written, over what is stored NOW, and
  // nothing is written when this tab changed nothing (a value it just took
  // from storage): another tab's localStorage copy can lag behind, so an
  // echo write would put stale fields back over a newer agent / tab write.
  useEffect(() => {
    const base = storedRef.current as unknown as Record<string, unknown>
    const current = loadState()
    if (!sameValue(current, base)) applyStored(current)
    const draft = { ...state } as unknown as Record<string, unknown>
    for (const k of quickHeldRef.current) draft[k] = base[k]
    const toStore = mergeChangedKeys(
      current as unknown as Record<string, unknown>,
      base,
      draft,
    ) as unknown as QuickGenerateState
    storedRef.current = toStore
    if (!sameValue(toStore, current)) saveState(toStore)
  }, [state, quickHeld])

  // ── Load initial images ──
  useEffect(() => {
    listQuickImages({ data: { limit: 100 } }).then((imgs) => {
      setImages(imgs)
      if (imgs.length > 0 && !selectedImageId) {
        setSelectedImageId(imgs[0].id)
      }
    })
  }, [])

  // ── Polling ──
  const startPolling = useCallback(() => {
    if (pollingRef.current) return
    pollingRef.current = setInterval(async () => {
      try {
        const [newImages, jobData] = await Promise.all([
          listQuickImages({ data: { limit: 100 } }),
          listQuickJobs(),
        ])

        setImages((prev) => {
          if (
            newImages.length > prev.length ||
            (newImages.length > 0 && newImages[0].id !== prev[0]?.id)
          ) {
            // Auto-select newest image (polling only runs during generation)
            if (newImages[0]) {
              setSelectedImageId(newImages[0].id)
            }
            return newImages
          }
          return prev
        })

        const active = jobData.jobs.some(
          (j) => j.status === 'pending' || j.status === 'running',
        )
        setGenerating(active)

        // Stop polling if no more active jobs
        if (!active && !jobData.queueStatus.processing) {
          stopPolling()
        }
      } catch {
        /* ignore polling errors */
      }
    }, 1000)
  }, [])

  const stopPolling = useCallback(() => {
    if (pollingRef.current) {
      clearInterval(pollingRef.current)
      pollingRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => stopPolling()
  }, [stopPolling])

  // Check if there are active jobs on mount
  useEffect(() => {
    listQuickJobs().then((jobData) => {
      const active = jobData.jobs.some(
        (j) => j.status === 'pending' || j.status === 'running',
      )
      setGenerating(active)
      if (active || jobData.queueStatus.processing) startPolling()
    })
  }, [])

  // ── Handlers ──
  async function handleGenerate() {
    if (!state.generalPrompt.trim()) {
      toast.error(t('quickGenerate.emptyState'))
      return
    }

    setGenerating(true)
    setMobilePane('result')
    try {
      await createQuickGenerationJob({
        data: {
          ...buildQuickPromptInput(state),
          parameters: state.parameters,
          count: state.count,
        },
      })
      toast.success(t('generation.generationStarted', { count: state.count }))
      window.dispatchEvent(new CustomEvent('queue-updated'))
      startPolling()
    } catch (err) {
      if (!toastComfyNotReady(err, t))
        toast.error(t('generation.generationFailed'))
      setGenerating(false)
    }
  }

  // ComfyUI: no workflow / workflow not ready → disabled + reason (spec §2.4)
  const comfyBlocked = useComfyGenerateBlock(state.parameters)
  const comfy = isComfyEngine(state.parameters)

  // Button and Ctrl/Cmd+Enter share one 1s cooldown
  const { cooldown, trigger: handleGenerateClick } =
    useGenerateCooldown(handleGenerate)
  useGenerateShortcut(
    handleGenerateClick,
    !!state.generalPrompt.trim() && !cooldown && !comfyBlocked,
  )

  function addCharacter(): string {
    const id = newCharacterId()
    setState((prev) => ({
      ...prev,
      characters: [
        ...prev.characters,
        {
          id,
          name: nextCharacterName(prev.characters.map((c) => c.name)),
          prompt: '',
          negative: '',
        },
      ],
    }))
    return id
  }

  function addCharacterFromLibrary(libChar: {
    id: number
    name: string
  }): string {
    const id = newCharacterId()
    setState((prev) => {
      const taken = prev.characters.map((c) => c.name)
      const name = taken.includes(libChar.name)
        ? duplicateName(libChar.name, taken)
        : libChar.name
      return {
        ...prev,
        characters: [
          ...prev.characters,
          {
            id,
            name,
            prompt: '',
            negative: '',
            libraryCharacterId: libChar.id,
          },
        ],
      }
    })
    return id
  }

  function duplicateCharacter(id: string): string | undefined {
    const source = state.characters.find((c) => c.id === id)
    if (!source) return undefined
    const copyId = newCharacterId()
    setState((prev) => {
      const index = prev.characters.findIndex((c) => c.id === id)
      if (index < 0) return prev
      const copy: CharacterEntry = {
        ...prev.characters[index],
        id: copyId,
        name: duplicateName(
          prev.characters[index].name,
          prev.characters.map((c) => c.name),
        ),
      }
      // Appended at the end, like the workspace
      return { ...prev, characters: [...prev.characters, copy] }
    })
    return copyId
  }

  function moveCharacter(id: string, direction: -1 | 1) {
    setState((prev) => ({
      ...prev,
      characters: moveItem(
        prev.characters,
        prev.characters.findIndex((c) => c.id === id),
        direction,
      ),
    }))
  }

  function reorderCharacters(ids: Array<string>) {
    setState((prev) => ({
      ...prev,
      characters: ids
        .map((id) => prev.characters.find((c) => c.id === id))
        .filter((c): c is (typeof prev.characters)[number] => !!c),
    }))
  }

  function removeCharacter(id: string) {
    setState((prev) => ({
      ...prev,
      characters: prev.characters.filter((c) => c.id !== id),
    }))
  }

  function updateCharacter(id: string, patch: PartsPatch) {
    quickFocus.noteEdit('characters')
    setState((prev) => ({
      ...prev,
      characters: prev.characters.map((c) =>
        c.id === id ? { ...c, ...patch } : c,
      ),
    }))
  }

  function setGlobalAxis(axisId: number, valueId: number) {
    setState((prev) => ({
      ...prev,
      globalAxisValues: setAxisValue(prev.globalAxisValues, axisId, valueId),
    }))
  }

  const selectedIndex = images.findIndex((img) => img.id === selectedImageId)
  const selectedImage = selectedIndex >= 0 ? images[selectedIndex] : null

  // images are newest-first: prev = newer (lower index), next = older
  function selectByIndex(i: number) {
    const img = images[i]
    setSelectedImageId(img.id)
  }

  function handleHistorySelect(id: number) {
    setSelectedImageId(id)
    setMobilePane('result')
  }

  // ── Tab badges ──
  const { data: references = [] } = useReferenceImages(null)
  const selectedComfyWorkflow = useSelectedWorkflow(state.parameters).workflow
  const comfyRefConfig = sanitizeComfyReference(state.parameters.comfyReference)
  const activeRefMode = state.parameters.referenceMode
  const enabledRefCount = comfy
    ? comfyRefConfig.enabled
      ? references.filter((r) => r.enabled && r.type === 'snapref').length
      : 0
    : activeRefMode === 'vibe' || activeRefMode === 'precise'
      ? references.filter((r) => r.enabled && r.type === activeRefMode).length
      : 0

  // ── Favorite toggle on selected image ──
  async function handleToggleFavorite() {
    if (!selectedImage) return
    const newVal = selectedImage.isFavorite ? 0 : 1
    await updateImage({ data: { id: selectedImage.id, isFavorite: newVal } })
    setImages((prev) =>
      prev.map((img) =>
        img.id === selectedImage.id ? { ...img, isFavorite: newVal } : img,
      ),
    )
  }

  // ── Rating on selected image ──
  async function handleSetRating(rating: number) {
    if (!selectedImage) return
    const newRating = selectedImage.rating === rating ? null : rating
    await updateImage({ data: { id: selectedImage.id, rating: newRating } })
    setImages((prev) =>
      prev.map((img) =>
        img.id === selectedImage.id ? { ...img, rating: newRating } : img,
      ),
    )
  }

  // Parse image metadata for display
  const imageParams = selectedImage?.metadata
    ? (() => {
        try {
          const meta = JSON.parse(selectedImage.metadata)
          return meta.parameters ?? null
        } catch {
          return null
        }
      })()
    : null

  const setParam = useCallback((key: string, value: unknown) => {
    setState((prev) => ({
      ...prev,
      parameters: { ...prev.parameters, [key]: value },
    }))
  }, [])

  return (
    <>
      {/* Full-screen drag overlay */}
      {dragging && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm border-2 border-dashed border-primary pointer-events-none">
          <div className="flex flex-col items-center gap-3">
            <div className="size-14 rounded-2xl bg-primary/10 flex items-center justify-center">
              <HugeiconsIcon
                icon={Upload01Icon}
                className="size-7 text-primary"
              />
            </div>
            <p className="text-base font-medium">
              {t('quickGenerate.dropToImport')}
            </p>
          </div>
        </div>
      )}

      {/* Import dialog */}
      {pendingMetadata && (
        <ImportMetadataDialog
          metadata={pendingMetadata}
          open={!!pendingMetadata}
          onOpenChange={(open) => {
            if (!open) setPendingMetadata(null)
          }}
          currentParameters={state.parameters}
          onApply={(applied) => {
            setState((prev) => {
              const next = { ...prev }
              if (applied.generalPrompt != null)
                next.generalPrompt = applied.generalPrompt
              if (applied.negativePrompt != null)
                next.negativePrompt = applied.negativePrompt
              if (applied.characters) next.characters = applied.characters
              if (applied.parameters)
                next.parameters = mergeImportedParameters(
                  prev.parameters,
                  applied.parameters,
                )
              saveState(next)
              return next
            })
            setPendingMetadata(null)
            toast.success(t('quickGenerate.imported'))
          }}
        />
      )}

      <PostprocessDialog
        open={postprocessOpen}
        onOpenChange={setPostprocessOpen}
        projectId={null}
        config={quickPostprocess.config}
        onSave={async (next) => {
          await quickPostprocess.save(next)
        }}
      />

      <EditorShell
        id="quick-generate"
        mobilePane={mobilePane}
        onMobilePaneChange={setMobilePane}
        header={
          <EditorHeader
            title={t('quickGenerate.title')}
            actions={
              <>
                <PostprocessHeaderButton
                  config={quickPostprocess.config}
                  onClick={() => setPostprocessOpen(true)}
                />
                <Button variant="ghost" size="sm" asChild>
                  <Link
                    to="/gallery"
                    search={{ quick: true, imageDetail: undefined }}
                  >
                    <HugeiconsIcon icon={Image02Icon} className="size-5" />
                    <span className="hidden sm:inline">{t('nav.gallery')}</span>
                  </Link>
                </Button>
              </>
            }
          />
        }
        tabs={[
          {
            id: 'prompt',
            label: t('editor.tabPrompt'),
            content: (
              <QuickPromptTab
                state={state}
                setState={setState}
                focus={quickFocus}
                externalChanges={quickHeld}
                onLoadExternal={loadQuickField}
                onKeepExternal={keepQuickField}
                headerSlot={
                  <EditorStyleBar
                    value={sanitizeStyleChoice(state.parameters.style)}
                    onChange={(next) =>
                      setParam('style', next.mode === 'none' ? undefined : next)
                    }
                    engine={paramsEngine(state.parameters)}
                  />
                }
              />
            ),
          },
          {
            id: 'chars',
            label: t('editor.tabCharacters'),
            badge: state.characters.length,
            content: (
              <div className="contents" {...quickFocus.bind('characters')}>
                {quickHeld.has('characters') && (
                  <ExternalChangeBar
                    className="mb-3"
                    onLoad={() => loadQuickField('characters')}
                    onKeep={() => keepQuickField('characters')}
                  />
                )}
                <QuickCharactersTab
                  state={state}
                  addCharacter={addCharacter}
                  addCharacterFromLibrary={addCharacterFromLibrary}
                  duplicateCharacter={duplicateCharacter}
                  moveCharacter={moveCharacter}
                  reorderCharacters={reorderCharacters}
                  removeCharacter={removeCharacter}
                  updateCharacter={updateCharacter}
                  setGlobalAxis={setGlobalAxis}
                  positions={editorPositions(state.parameters)}
                  engine={comfy ? 'comfyui' : 'nai'}
                />
              </div>
            ),
          },
          {
            id: 'refs',
            label: t('editor.tabReferences'),
            badge: enabledRefCount,
            content: comfy ? (
              <ComfyReferencePanel
                projectId={null}
                className="p-0 border-t-0"
                config={comfyRefConfig}
                onConfigChange={(next) => {
                  setState((prev) => ({
                    ...prev,
                    parameters: { ...prev.parameters, comfyReference: next },
                  }))
                }}
                workflow={selectedComfyWorkflow}
              />
            ) : (
              <ReferencePanel
                projectId={null}
                className="p-0 border-t-0"
                referenceMode={
                  (state.parameters.referenceMode as
                    | 'none'
                    | 'vibe'
                    | 'precise') ?? 'none'
                }
                currentModel={
                  (state.parameters.model as string) ?? DEFAULT_NAI_MODEL
                }
                onReferenceModeChange={(mode) => {
                  setState((prev) => ({
                    ...prev,
                    parameters: { ...prev.parameters, referenceMode: mode },
                  }))
                }}
              />
            ),
          },
          {
            id: 'params',
            label: t('editor.tabParameters'),
            content: (
              <ParameterForm
                localParams={state.parameters}
                set={setParam}
                loraScope="quick"
                hasOtherLoras={quickHasOtherLoras}
                postprocessConfig={quickPostprocess.config}
                onOpenPostprocess={() => setPostprocessOpen(true)}
              />
            ),
          },
        ]}
        footer={
          <div className="flex flex-col gap-2">
            <GenerationProgress />
            <GenerateBlockedReason reason={comfyBlocked} />
            <div
              className="flex items-center gap-2"
              data-quick-count={state.count}
            >
              <NumberStepper
                value={state.count}
                onChange={(v) =>
                  setState((prev) => ({ ...prev, count: Math.max(1, v ?? 1) }))
                }
                min={1}
                max={100}
                size="md"
              />
              <QuickGenerateButton
                count={state.count}
                disabled={
                  !state.generalPrompt.trim() || cooldown || !!comfyBlocked
                }
                onGenerate={handleGenerateClick}
              />
            </div>
          </div>
        }
        center={
          <QuickImageViewer
            image={selectedImage}
            imageParams={imageParams}
            postprocessConfig={quickPostprocess.config}
            onToggleFavorite={handleToggleFavorite}
            onSetRating={handleSetRating}
            onPrev={
              selectedIndex > 0
                ? () => selectByIndex(selectedIndex - 1)
                : undefined
            }
            onNext={
              selectedIndex >= 0 && selectedIndex < images.length - 1
                ? () => selectByIndex(selectedIndex + 1)
                : undefined
            }
            generating={generating}
          />
        }
        rightTitle={
          images.length > 0
            ? `${t('history.title')} · ${images.length}`
            : t('history.title')
        }
        right={
          <HistoryStrip
            images={images}
            selectedImageId={selectedImageId}
            onSelect={handleHistorySelect}
            postprocessConfig={quickPostprocess.config}
          />
        }
      />
    </>
  )
}
