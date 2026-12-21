import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowDown01Icon,
  InformationCircleIcon,
  Layers01Icon,
  Location01Icon,
  RotateLeft01Icon,
  SlidersHorizontalIcon,
  Tick02Icon,
  UserIcon,
} from '@hugeicons/core-free-icons'
import { usePendingSave } from './pending-saves'
import { SceneContextBar } from './scene-context-bar'
import { SceneHairRow } from './scene-hair-row'
import { slotHasParts } from './scene-parts-section'
import type {
  SceneViewCharacter,
  SceneViewCharacterOverride,
  SceneViewScene,
} from './scene-view'
import type { AxisValues, OutfitEntry, PartsAxis } from '@/lib/character-parts'
import type { PositionSpec, ScenePositionSpec } from '@/lib/character-positions'
import type { SceneHair } from '@/lib/hair'
import type { LoraEntry } from '@/lib/loras'
import type { PresenceSetting } from '@/lib/scene-characters'
import type { StyleChoice } from '@/lib/styles'
import type { StyleEngine } from '@/lib/style-bundles'
import type { OutfitItemWithThumb } from '@/components/parts/outfit-items-editor'
import type { OutfitPresetOption } from '@/components/parts/preset-picker-popover'
import {
  parseAxisValues,
  parseOutfitEntries,
  relevantAxes,
  summarizeEmptyItems,
} from '@/lib/character-parts'
import {
  AI_POSITION,
  applyOverride,
  cellLabel,
  parsePositionSpec,
} from '@/lib/character-positions'
import {
  hairIsEmpty,
  parseSceneHair,
  replaceOutfitKeepHair,
  resolveHair,
  splitHair,
} from '@/lib/hair'
import { findMatchingPreset } from '@/lib/preset-match'
import { effectivePresence, parsePresenceSetting } from '@/lib/scene-characters'
import {
  PositionStage,
  formatPoint,
  usePositionSnap,
} from '@/components/characters/position-stage'
import { Segmented } from '@/components/common/segmented'
import { AxisSegmented } from '@/components/parts/axis-segmented'
import { HairCommand, isHairItem } from '@/components/parts/hair-picker'
import {
  CoveredBadge,
  EmptyBadge,
  OutfitItemsEditor,
  PartlyCoveredBadge,
} from '@/components/parts/outfit-items-editor'
import {
  PresetCommand,
  SmallThumb,
} from '@/components/parts/preset-picker-popover'
import { PromptEditorHeader } from '@/components/prompt-editor/prompt-editor-header'
import { LazyPromptEditor } from '@/components/quick-generate/lazy-prompt-editor'
import {
  appendTag,
  useTagGallery,
} from '@/components/tag-gallery/use-tag-gallery'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { CommandGroup, CommandItem } from '@/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { useBundleNames } from '@/lib/use-bundles'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { previewPrompts } from '@/server/functions/generation'
import { getLibrary } from '@/server/functions/library'
import {
  setCharacterPositionOverride,
  setCharacterPresence,
  updateCharacterOverrideParts,
  updateSceneParts,
} from '@/server/functions/project-scenes'

interface PartsOverrideState {
  axisValues: AxisValues
  outfitItemIds: Array<OutfitEntry> | null
  hair: SceneHair
}

const EMPTY_PARTS_OV: PartsOverrideState = {
  axisValues: {},
  outfitItemIds: null,
  hair: null,
}

function parsePartsOverride(
  o: SceneViewCharacterOverride | undefined,
): PartsOverrideState {
  let outfit: Array<OutfitEntry> | null = null
  if (o && o.outfitItemIds != null) outfit = parseOutfitEntries(o.outfitItemIds)
  return {
    axisValues: parseAxisValues(o?.axisValues ?? '{}'),
    outfitItemIds: outfit,
    hair: parseSceneHair(o?.hair ?? null),
  }
}

function valueName(axis: PartsAxis, id: number | undefined) {
  return axis.values.find((v) => v.id === id)?.name
}

function usePersistedOpen(storageKey: string, initial = true) {
  const [open, setOpenState] = useState(initial)
  useEffect(() => {
    try {
      const stored = localStorage.getItem(storageKey)
      if (stored !== null) setOpenState(stored !== '0')
    } catch {
      setOpenState(initial)
    }
  }, [storageKey, initial])
  const setOpen = useCallback(
    (value: boolean) => {
      setOpenState(value)
      try {
        localStorage.setItem(storageKey, value ? '1' : '0')
      } catch {
        // ignore
      }
    },
    [storageKey],
  )
  return [open, setOpen] as const
}

/**
 * Unified Scene controls replacing 5 stacked accordions:
 * 1. `SceneContextBar` — Style · Global Axes · LoRAs · Prompt Preview
 * 2. `Characters` — 1 compact card per character combining Presence, Outfit/Preset,
 *    Hair, Position, and expandable Details (axes, raw outfit items, replace prompt).
 */
export function SceneRecipePanel({
  projectId,
  scene,
  characters,
  characterOverrides,
  positions,
  projectLoras,
  projectStyle,
  engine,
  projectPrompts,
  onSaved,
}: {
  projectId: number
  scene: SceneViewScene
  characters: Array<SceneViewCharacter>
  characterOverrides: Array<SceneViewCharacterOverride>
  positions?: { aspect: number } | false
  projectLoras: Array<LoraEntry>
  projectStyle: StyleChoice
  engine: StyleEngine
  projectPrompts?: { generalPrompt: string; negativePrompt: string }
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const sceneId = scene.id
  const bundleNames = useBundleNames()
  const tagGallery = useTagGallery()
  const [charsOpen, setCharsOpen] = usePersistedOpen(
    `87studio-scene-cast-open:${projectId}`,
    true,
  )
  const [previewOpen, setPreviewOpen] = useState(false)
  const [snap, setSnap] = usePositionSnap()

  // ── Shared library query ──
  const anyPartsSlot = characters.some(slotHasParts)
  const library = useQuery({
    queryKey: ['library', projectId],
    queryFn: () => getLibrary({ data: { projectId } }),
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    enabled: characters.length > 0,
  })
  const axes = library.data?.axes ?? []
  const globalAxes = useMemo(
    () =>
      axes.filter(
        (a) => a.ownerCharacterId === null && a.ownerItemId === null,
      ),
    [axes],
  )
  const items = library.data?.items ?? []
  const presets = library.data?.presets ?? []
  const libCharsById = useMemo(
    () => new Map((library.data?.characters ?? []).map((c) => [c.id, c])),
    [library.data?.characters],
  )

  const serverOvById = useMemo(
    () => new Map(characterOverrides.map((o) => [o.characterId, o])),
    [characterOverrides],
  )

  // ── 1. Presence & Replace text state ──
  const [presenceLocal, setPresenceLocal] = useState<
    Record<number, PresenceSetting>
  >({})
  useEffect(() => setPresenceLocal({}), [characterOverrides])
  const [replaceDrafts, setReplaceDrafts] = useState<
    Record<number, { prompt?: string; negative?: string }>
  >({})
  const replaceDraftsRef = useRef(replaceDrafts)
  replaceDraftsRef.current = replaceDrafts
  const pendingReplaceRef = useRef(new Set<number>())
  const replaceTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const replaceFlightRef = useRef<Promise<void>>(Promise.resolve())

  // ── 2. Parts (scene axes + per-character outfit / hair / axes) state ──
  const [sceneAxes, setSceneAxes] = useState<AxisValues>(() =>
    parseAxisValues(scene.axisValues ?? '{}'),
  )
  const [partsOv, setPartsOv] = useState<Record<number, PartsOverrideState>>(
    () => {
      const out: Record<number, PartsOverrideState> = {}
      for (const o of characterOverrides)
        out[o.characterId] = parsePartsOverride(o)
      return out
    },
  )
  const sceneAxesRef = useRef(sceneAxes)
  const partsOvRef = useRef(partsOv)
  const dirtySceneAxesRef = useRef(false)
  const dirtyPartsCharsRef = useRef(new Set<number>())
  const partsTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const partsFlightRef = useRef<Promise<void>>(Promise.resolve())
  const pendingPartsCountRef = useRef(0)
  const [previewVersion, setPreviewVersion] = useState(0)

  // ── 3. Position overrides state ──
  const [posLocal, setPosLocal] = useState<Record<number, ScenePositionSpec>>(
    {},
  )
  const posLocalRef = useRef(posLocal)
  posLocalRef.current = posLocal
  const pendingPosRef = useRef(new Set<number>())
  const posTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const posFlightRef = useRef<Promise<void>>(Promise.resolve())

  const onSavedRef = useRef(onSaved)
  onSavedRef.current = onSaved

  // Resync parts from server when nothing pending
  const partsPropsKey = JSON.stringify([
    scene.axisValues ?? '{}',
    characterOverrides.map((o) => [
      o.characterId,
      o.axisValues,
      o.outfitItemIds,
      o.hair,
    ]),
  ])
  useEffect(() => {
    if (
      dirtySceneAxesRef.current ||
      dirtyPartsCharsRef.current.size > 0 ||
      pendingPartsCountRef.current > 0
    ) {
      return
    }
    const nextScene = parseAxisValues(scene.axisValues ?? '{}')
    const nextOv: Record<number, PartsOverrideState> = {}
    for (const o of characterOverrides)
      nextOv[o.characterId] = parsePartsOverride(o)
    sceneAxesRef.current = nextScene
    partsOvRef.current = nextOv
    setSceneAxes(nextScene)
    setPartsOv(nextOv)
  }, [partsPropsKey])

  // Drop saved replace drafts
  useEffect(() => {
    setReplaceDrafts((prev) => {
      const ids = Object.keys(prev)
        .map(Number)
        .filter((id) => !pendingReplaceRef.current.has(id))
      if (ids.length === 0) return prev
      const next = { ...prev }
      for (const id of ids) delete next[id]
      return next
    })
  }, [characterOverrides])

  // Drop saved position drafts
  useEffect(() => {
    setPosLocal((prev) => {
      const ids = Object.keys(prev)
        .map(Number)
        .filter((id) => !pendingPosRef.current.has(id))
      if (ids.length === 0) return prev
      const next = { ...prev }
      for (const id of ids) delete next[id]
      return next
    })
  }, [characterOverrides])

  // ── Flush functions ──
  const flushParts = useCallback((): Promise<void> => {
    clearTimeout(partsTimerRef.current)
    partsTimerRef.current = undefined
    const saves: Array<Promise<unknown>> = []
    const sentScene = dirtySceneAxesRef.current
    const sentChars = [...dirtyPartsCharsRef.current]
    if (dirtySceneAxesRef.current) {
      dirtySceneAxesRef.current = false
      saves.push(
        updateSceneParts({
          data: { sceneId, axisValues: sceneAxesRef.current },
        }),
      )
    }
    for (const characterId of dirtyPartsCharsRef.current) {
      const st = partsOvRef.current[characterId] ?? EMPTY_PARTS_OV
      saves.push(
        updateCharacterOverrideParts({
          data: {
            sceneId,
            characterId,
            axisValues: st.axisValues,
            outfitItemIds: st.outfitItemIds,
            hair: st.hair,
          },
        }),
      )
    }
    dirtyPartsCharsRef.current = new Set()
    if (saves.length === 0) return partsFlightRef.current
    pendingPartsCountRef.current += 1
    const done = Promise.all(saves)
      .then(() => {
        setPreviewVersion((v) => v + 1)
        onSavedRef.current()
      })
      .catch(() => {
        toast.error(t('sceneParts.failedToSave'))
        if (sentScene) dirtySceneAxesRef.current = true
        for (const id of sentChars) dirtyPartsCharsRef.current.add(id)
      })
      .finally(() => {
        pendingPartsCountRef.current -= 1
      })
    partsFlightRef.current = Promise.all([partsFlightRef.current, done]).then(
      () => undefined,
    )
    return done
  }, [sceneId, t])

  const flushReplace = useCallback((): Promise<void> => {
    clearTimeout(replaceTimerRef.current)
    replaceTimerRef.current = undefined
    const ids = [...pendingReplaceRef.current]
    pendingReplaceRef.current.clear()
    if (ids.length === 0) return replaceFlightRef.current
    const run = (async () => {
      try {
        for (const id of ids) {
          const d = replaceDraftsRef.current[id]
          if (!d) continue
          await setCharacterPresence({
            data: {
              sceneId,
              characterId: id,
              replacePrompt: d.prompt,
              replaceNegative: d.negative,
            },
          })
        }
        onSavedRef.current()
      } catch {
        toast.error(t('sceneCast.saveFailed'))
        for (const id of ids) pendingReplaceRef.current.add(id)
      }
    })()
    replaceFlightRef.current = Promise.all([
      replaceFlightRef.current,
      run,
    ]).then(() => undefined)
    return run
  }, [sceneId, t])

  const flushPos = useCallback((): Promise<void> => {
    clearTimeout(posTimerRef.current)
    posTimerRef.current = undefined
    const ids = [...pendingPosRef.current]
    pendingPosRef.current.clear()
    if (ids.length === 0) return posFlightRef.current
    const run = (async () => {
      try {
        for (const id of ids) {
          const spec = posLocalRef.current[id]
          if (!spec) continue
          await setCharacterPositionOverride({
            data: {
              projectSceneIds: [sceneId],
              characterId: id,
              position: spec.mode === 'inherit' ? null : spec,
            },
          })
        }
        onSavedRef.current()
      } catch {
        toast.error(t('positions.saveFailed'))
        for (const id of ids) pendingPosRef.current.add(id)
      }
    })()
    posFlightRef.current = Promise.all([posFlightRef.current, run]).then(
      () => undefined,
    )
    return run
  }, [sceneId, t])

  const flushAllRef = useRef<() => Promise<void>>(async () => {})
  flushAllRef.current = () =>
    Promise.all([flushParts(), flushReplace(), flushPos()]).then(
      () => undefined,
    )

  usePendingSave({
    key: `scene:${sceneId}`,
    flush: () => flushAllRef.current(),
    discard: () => {
      clearTimeout(partsTimerRef.current)
      clearTimeout(replaceTimerRef.current)
      clearTimeout(posTimerRef.current)
      dirtySceneAxesRef.current = false
      dirtyPartsCharsRef.current = new Set()
      pendingReplaceRef.current.clear()
      pendingPosRef.current.clear()
    },
  })

  useEffect(
    () => () => {
      void flushAllRef.current()
    },
    [],
  )

  function scheduleParts() {
    clearTimeout(partsTimerRef.current)
    partsTimerRef.current = setTimeout(() => void flushParts(), 800)
  }

  function handleSceneAxis(axisId: number, valueId: number) {
    const next = { ...sceneAxesRef.current, [String(axisId)]: valueId }
    sceneAxesRef.current = next
    dirtySceneAxesRef.current = true
    setSceneAxes(next)
    scheduleParts()
  }

  function updatePartsOv(
    characterId: number,
    fn: (cur: PartsOverrideState) => PartsOverrideState,
  ) {
    const cur = partsOvRef.current[characterId] ?? EMPTY_PARTS_OV
    const next = { ...partsOvRef.current, [characterId]: fn(cur) }
    partsOvRef.current = next
    dirtyPartsCharsRef.current.add(characterId)
    setPartsOv(next)
    scheduleParts()
  }

  async function handlePresence(id: number, presence: PresenceSetting) {
    setPresenceLocal((prev) => ({ ...prev, [id]: presence }))
    try {
      await setCharacterPresence({
        data: { sceneId, characterId: id, presence },
      })
      setPreviewVersion((v) => v + 1)
      onSavedRef.current()
    } catch {
      setPresenceLocal((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
      toast.error(t('sceneCast.saveFailed'))
    }
  }

  function handleReplaceText(
    id: number,
    patch: { prompt?: string; negative?: string },
  ) {
    setReplaceDrafts((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }))
    pendingReplaceRef.current.add(id)
    clearTimeout(replaceTimerRef.current)
    replaceTimerRef.current = setTimeout(() => void flushReplace(), 800)
  }

  function handlePosition(id: number, spec: ScenePositionSpec) {
    const next = { ...posLocalRef.current, [id]: spec }
    posLocalRef.current = next
    setPosLocal(next)
    pendingPosRef.current.add(id)
    clearTimeout(posTimerRef.current)
    posTimerRef.current = setTimeout(() => void flushPos(), 600)
  }

  // ── Live preview query (drives Covered / Partly covered / Empty badges + preview drawer) ──
  const previewKey = JSON.stringify([
    projectPrompts?.generalPrompt ?? '',
    projectPrompts?.negativePrompt ?? '',
    scene.placeholders ?? '{}',
    scene.axisValues ?? '{}',
    scene.style ?? null,
    projectStyle,
    engine,
    library.data?.areas.map((a) => [a.id, a.parentId]),
    items.map((i) => [
      i.id,
      i.areaIds,
      i.coverRules,
      i.variables,
      i.fragments?.map((f) => f.areaIds),
    ]),
    presets.map((p) => [p.id, p.entries]),
    library.data?.characters.map((c) => [c.id, c.defaultHair]),
    characters.map((c) => [
      c.id,
      c.name,
      c.charPrompt,
      c.charNegative,
      c.appearance,
      c.libraryCharacterId,
      c.outfitItemIds,
      c.axisValues,
    ]),
    characterOverrides.map((o) => [
      o.characterId,
      o.placeholders,
      o.axisValues,
      o.outfitItemIds,
      o.hair,
      o.presence,
      o.replacePrompt,
      o.replaceNegative,
    ]),
  ])
  const preview = useQuery({
    queryKey: ['scene-preview', projectId, sceneId, previewVersion, previewKey],
    queryFn: () =>
      previewPrompts({ data: { projectId, projectSceneId: sceneId } }),
    enabled: previewOpen || (anyPartsSlot && !!library.data),
    placeholderData: (prev) => prev,
  })

  const presenceSettingOf = (id: number): PresenceSetting =>
    id in presenceLocal
      ? presenceLocal[id]
      : parsePresenceSetting(serverOvById.get(id)?.presence)

  const effectivePresenceOf = (c: SceneViewCharacter) =>
    effectivePresence(c.appearance, presenceSettingOf(c.id))

  const posSpecOf = (id: number): ScenePositionSpec =>
    posLocal[id] ??
    parsePositionSpec(serverOvById.get(id)?.position, true) ?? {
      mode: 'inherit',
    }

  const presentCount = characters.filter(
    (c) => effectivePresenceOf(c) !== 'off',
  ).length
  const anyPresentParts = characters.some(
    (c) => slotHasParts(c) && effectivePresenceOf(c) === 'on',
  )
  const showLoras =
    engine === 'comfyui' ||
    projectLoras.length > 0 ||
    (!!scene.loras && scene.loras !== '[]')

  // Occlusion & empty badges maps
  const nameOfItem = (id: number) => items.find((i) => i.id === id)?.name ?? ''
  const hiddenBySlot = new Map(
    (preview.data?.characterPrompts ?? []).map((c) => [
      c.characterId,
      c.hiddenItems ?? [],
    ]),
  )
  const partialBySlot = new Map(
    (preview.data?.characterPrompts ?? []).map((c) => [
      c.characterId,
      c.partialItems ?? [],
    ]),
  )
  const emptyInfoBySlot = new Map(
    (preview.data?.characterPrompts ?? []).map((c) => {
      const hiddenIds = (c.hiddenItems ?? []).map((h) => h.itemId)
      const s = summarizeEmptyItems(
        (c.outfitEntries ?? []).map((e) => e.id),
        hiddenIds,
        c.emptyItemIds ?? [],
      )
      const hairId = c.hairEntry?.id
      const hairEmpty = hairIsEmpty(hairId, hiddenIds, c.emptyItemIds ?? [])
      const values = globalAxes
        .map((a) => valueName(a, c.axisValues?.[String(a.id)]))
        .filter(Boolean)
        .join(' · ')
      return [
        c.characterId,
        {
          name: c.name,
          ...s,
          emptyIds:
            hairEmpty && hairId != null ? [hairId, ...s.emptyIds] : s.emptyIds,
          charEmpty: !!c.charEmpty,
          values,
          items: [
            ...(hairEmpty && hairId != null ? [hairId] : []),
            ...s.emptyIds,
          ].map(nameOfItem),
        },
      ] as const
    }),
  )
  const emptyLines = [...emptyInfoBySlot.values()].flatMap((e) => {
    const lines: Array<string> = []
    if (e.charEmpty) lines.push(t('sceneParts.charEmptyLine', { name: e.name }))
    if (e.allEmpty) lines.push(t('sceneParts.outfitAllEmpty', { name: e.name }))
    if (e.items.length > 0)
      lines.push(
        t('sceneParts.emptyItemsLine', {
          name: e.name,
          items: e.items.join(', '),
          values: e.values,
        }),
      )
    return lines
  })

  // Shared position dots for PositionStage preview inside popovers
  const allPositionDots = useMemo(() => {
    if (!positions) return []
    return characters
      .filter((c) => effectivePresenceOf(c) !== 'off')
      .flatMap((c, i) => {
        const def = parsePositionSpec(c.position) ?? AI_POSITION
        const eff = applyOverride(def, posSpecOf(c.id))
        if (eff.mode !== 'fixed') return []
        return [
          {
            id: c.id,
            index: i + 1,
            name: c.name,
            x: eff.x ?? 0.5,
            y: eff.y ?? 0.5,
          },
        ]
      })
  }, [characters, positions, posLocal, characterOverrides, presenceLocal])

  return (
    <>
      {/* 1. Compact Scene Context Bar */}
      <SceneContextBar
        sceneId={sceneId}
        storedStyle={scene.style}
        projectStyle={projectStyle}
        engine={engine}
        globalAxes={globalAxes}
        sceneAxes={sceneAxes}
        onSceneAxisChange={handleSceneAxis}
        showPartsControls={anyPresentParts}
        projectLoras={projectLoras}
        storedLoras={scene.loras}
        storedOff={scene.loraOff}
        showLoras={showLoras}
        previewOpen={previewOpen}
        onTogglePreview={() => {
          const next = !previewOpen
          setPreviewOpen(next)
          if (next && preview.isFetched) void preview.refetch()
        }}
        onSaved={onSaved}
      />

      {/* Optional inline Final Prompt Preview drawer */}
      {previewOpen && (
        <div
          className="max-h-[min(45%,24rem)] shrink-0 space-y-2 overflow-y-auto border-b bg-card/30 px-3 py-2.5 sm:px-4"
          data-testid="parts-preview"
        >
          {!preview.data ? (
            <p className="text-xs text-muted-foreground">
              {t('common.loading')}
            </p>
          ) : (
            <>
              <PreviewBlock
                label={t('sceneParts.generalPrompt')}
                text={preview.data.generalPrompt}
              />
              {preview.data.negativePrompt && (
                <PreviewBlock
                  label={t('placeholder.negativePrompt')}
                  text={preview.data.negativePrompt}
                />
              )}
              {preview.data.characterPrompts.map((c) => (
                <div key={c.characterId} className="space-y-1.5">
                  <PreviewBlock label={c.name} text={c.prompt} />
                  {c.negative && (
                    <PreviewBlock
                      label={`${c.name} · ${t('placeholder.negativePrompt')}`}
                      text={c.negative}
                    />
                  )}
                </div>
              ))}
            </>
          )}
        </div>
      )}

      {/* 2. Unified Characters Section */}
      {characters.length > 0 && (
        <section
          className={cn(
            'flex shrink-0 flex-col border-b',
            charsOpen && 'md:max-h-[min(48%,30rem)]',
          )}
          data-scene-cast
          data-testid="scene-parts-section"
        >
          <button
            type="button"
            onClick={() => setCharsOpen(!charsOpen)}
            aria-expanded={charsOpen}
            className="flex h-9 shrink-0 items-center gap-1.5 px-3 text-xs font-medium uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
          >
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className={cn(
                'size-4 transition-transform',
                !charsOpen && '-rotate-90',
              )}
            />
            {t('ux.sceneCharactersTitle')}
            <span className="tabular-nums text-muted-foreground/60">
              {presentCount}/{characters.length}
            </span>
          </button>

          {charsOpen && (
            <div className="min-h-0 space-y-2 overflow-y-auto px-3 pb-3 sm:px-4">
              {characters.map((c, idx) => {
                const libChar =
                  c.libraryCharacterId != null
                    ? libCharsById.get(c.libraryCharacterId)
                    : undefined
                const presenceSetting = presenceSettingOf(c.id)
                const effPresence = effectivePresenceOf(c)
                const ov = partsOv[c.id] ?? EMPTY_PARTS_OV
                const posSpec = posSpecOf(c.id)
                const defaultPos = parsePositionSpec(c.position) ?? AI_POSITION
                const effPos = applyOverride(defaultPos, posSpec)
                const replacePrompt =
                  replaceDrafts[c.id]?.prompt ??
                  serverOvById.get(c.id)?.replacePrompt ??
                  ''
                const replaceNegative =
                  replaceDrafts[c.id]?.negative ??
                  serverOvById.get(c.id)?.replaceNegative ??
                  ''

                return (
                  <UnifiedCharacterCard
                    key={c.id}
                    index={idx + 1}
                    character={c}
                    libCharThumb={libChar?.thumbnailPath}
                    characterDefaultHair={libChar?.defaultHair ?? null}
                    presenceSetting={presenceSetting}
                    effectivePresence={effPresence}
                    onPresence={(p) => void handlePresence(c.id, p)}
                    replacePrompt={replacePrompt}
                    replaceNegative={replaceNegative}
                    onReplaceText={(patch) => handleReplaceText(c.id, patch)}
                    partsState={ov}
                    onAxis={(axisId, v) =>
                      updatePartsOv(c.id, (cur) => {
                        const nextAxes = { ...cur.axisValues }
                        if (v === null) delete nextAxes[String(axisId)]
                        else nextAxes[String(axisId)] = v
                        return { ...cur, axisValues: nextAxes }
                      })
                    }
                    onOutfit={(entries) =>
                      updatePartsOv(c.id, (cur) => ({
                        ...cur,
                        outfitItemIds: entries,
                      }))
                    }
                    onHair={(hair) =>
                      updatePartsOv(c.id, (cur) => ({ ...cur, hair }))
                    }
                    onResetParts={() =>
                      updatePartsOv(c.id, () => EMPTY_PARTS_OV)
                    }
                    axes={axes}
                    globalAxes={globalAxes}
                    items={items}
                    areas={library.data?.areas}
                    presets={presets}
                    hidden={hiddenBySlot.get(c.id)}
                    partialItems={partialBySlot.get(c.id)}
                    empty={emptyInfoBySlot.get(c.id)}
                    positions={positions}
                    positionSpec={posSpec}
                    defaultPosition={defaultPos}
                    effectivePosition={effPos}
                    allPositionDots={allPositionDots}
                    snap={snap}
                    onSnapChange={setSnap}
                    onPosition={(spec) => handlePosition(c.id, spec)}
                    projectId={projectId}
                    bundleNames={bundleNames}
                    onOpenTagGallery={(cb) => tagGallery.openFor(cb)}
                  />
                )
              })}

              {emptyLines.length > 0 && (
                <div
                  className="space-y-0.5 pt-1 text-xs text-muted-foreground"
                  data-testid="parts-empty-info"
                >
                  {emptyLines.map((line, i) => (
                    <p key={i} className="flex items-start gap-1.5">
                      <HugeiconsIcon
                        icon={InformationCircleIcon}
                        className="mt-0.5 size-3.5 shrink-0"
                      />
                      <span data-empty-line>{line}</span>
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}
      {tagGallery.dialog}
    </>
  )
}

function PreviewBlock({ label, text }: { label: string; text: string }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-0.5">
      <div className="text-[11px] font-medium text-muted-foreground">
        {label}
      </div>
      <pre className="max-h-36 overflow-y-auto rounded bg-secondary/30 p-2 font-mono text-xs break-words whitespace-pre-wrap">
        {text || (
          <span className="text-muted-foreground">
            {t('sceneParts.emptyPrompt')}
          </span>
        )}
      </pre>
    </div>
  )
}

function UnifiedCharacterCard({
  index,
  character,
  libCharThumb,
  characterDefaultHair,
  presenceSetting,
  effectivePresence: effPresence,
  onPresence,
  replacePrompt,
  replaceNegative,
  onReplaceText,
  partsState,
  onAxis,
  onOutfit,
  onHair,
  onResetParts,
  axes,
  globalAxes,
  items,
  areas,
  presets,
  hidden,
  partialItems,
  empty,
  positions,
  positionSpec,
  defaultPosition,
  effectivePosition,
  allPositionDots,
  snap,
  onSnapChange,
  onPosition,
  projectId,
  bundleNames,
  onOpenTagGallery,
}: {
  index: number
  character: SceneViewCharacter
  libCharThumb?: string | null
  characterDefaultHair: OutfitEntry | null
  presenceSetting: PresenceSetting
  effectivePresence: 'on' | 'off' | 'replace'
  onPresence: (p: PresenceSetting) => void
  replacePrompt: string
  replaceNegative: string
  onReplaceText: (patch: { prompt?: string; negative?: string }) => void
  partsState: PartsOverrideState
  onAxis: (axisId: number, v: number | null) => void
  onOutfit: (entries: Array<OutfitEntry> | null) => void
  onHair: (hair: SceneHair) => void
  onResetParts: () => void
  axes: Array<PartsAxis>
  globalAxes: Array<PartsAxis>
  items: Array<
    OutfitItemWithThumb & { fragments?: Array<{ id: number; text: string }> }
  >
  areas?: Array<{ id: number; name: string; parentId?: number | null }>
  presets: Array<OutfitPresetOption>
  hidden: Array<{ itemId: number; coveredBy: Array<number> }> | undefined
  partialItems:
    | Array<{
        itemId: number
        details: Array<{ fragmentId: number; coveredBy: Array<number> }>
      }>
    | undefined
  empty: { emptyIds: Array<number>; values: string } | undefined
  positions?: { aspect: number } | false
  positionSpec: ScenePositionSpec
  defaultPosition: PositionSpec
  effectivePosition: PositionSpec
  allPositionDots: Array<{
    id: number
    index: number
    name: string
    x: number
    y: number
  }>
  snap: boolean
  onSnapChange: (v: boolean) => void
  onPosition: (spec: ScenePositionSpec) => void
  projectId: number
  bundleNames: ReturnType<typeof useBundleNames>
  onOpenTagGallery: (onPick: (tag: string) => void) => void
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [presenceOpen, setPresenceOpen] = useState(false)
  const [outfitOpen, setOutfitOpen] = useState(false)
  const [hairOpen, setHairOpen] = useState(false)
  const [posOpen, setPosOpen] = useState(false)
  const [negOpen, setNegOpen] = useState(!!replaceNegative)

  const hasParts = slotHasParts(character)
  const slotOutfit = useMemo(
    () => parseOutfitEntries(character.outfitItemIds ?? '[]'),
    [character.outfitItemIds],
  )
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const isHair = (id: number) => {
    const it = byId.get(id)
    return !!it && isHairItem(it)
  }

  const hair = resolveHair({
    sceneHair: partsState.hair,
    sceneOutfit: partsState.outfitItemIds,
    slotOutfit,
    characterDefault: characterDefaultHair,
    isHair,
  })
  const hairItem = hair.entry ? byId.get(hair.entry.id) : undefined
  const slotOutfitOnly = splitHair(slotOutfit, isHair).outfit
  const effectiveEntries = partsState.outfitItemIds ?? slotOutfit
  const effectiveOutfitOnly = splitHair(effectiveEntries, isHair).outfit
  const matchedPreset = useMemo(
    () =>
      findMatchingPreset(
        presets,
        effectiveEntries,
        hair.entry,
        isHair,
        (id) => byId.get(id)?.variables,
      ),
    [presets, effectiveEntries, hair.entry, byId],
  )

  const localAxes = useMemo(() => {
    const ids = [
      ...(hair.entry ? [hair.entry.id] : []),
      ...effectiveOutfitOnly.map((e) => e.id),
    ]
    return relevantAxes(
      axes,
      character.libraryCharacterId ?? null,
      ids,
    ).filter((a) => a.ownerCharacterId !== null || a.ownerItemId !== null)
  }, [axes, character.libraryCharacterId, hair.entry?.id, effectiveOutfitOnly])

  const axisOverrideCount = [...globalAxes, ...localAxes].filter(
    (a) => partsState.axisValues[String(a.id)] !== undefined,
  ).length
  const partsModified =
    axisOverrideCount > 0 ||
    partsState.outfitItemIds !== null ||
    partsState.hair !== null

  const covered: Record<number, string> = {}
  for (const h of hidden ?? []) {
    covered[h.itemId] = h.coveredBy
      .map((id) => byId.get(id)?.name)
      .filter(Boolean)
      .join(', ')
  }
  const partial: Record<number, Array<{ text: string; by: string }>> = {}
  for (const p of partialItems ?? []) {
    const item = byId.get(p.itemId)
    partial[p.itemId] = p.details.map((d) => ({
      text:
        item?.fragments?.find((f) => f.id === d.fragmentId)?.text.trim() ??
        `#${d.fragmentId}`,
      by: d.coveredBy
        .map((id) => byId.get(id)?.name)
        .filter(Boolean)
        .join(', '),
    }))
  }

  const posLabel = (spec: PositionSpec) =>
    spec.mode === 'fixed'
      ? cellLabel(spec.x ?? 0.5, spec.y ?? 0.5)
      : spec.mode === 'random'
        ? t('positions.random')
        : t('positions.ai')

  const outfitChipLabel = matchedPreset
    ? matchedPreset.name
    : effectiveOutfitOnly.length > 0
      ? t('ux.sceneCharOutfitCount', { count: effectiveOutfitOnly.length })
      : t('ux.presetEmpty')

  const hairChipLabel = hairItem
    ? hairItem.name
    : t('ux.sceneCharHairNone')

  const ownOutfit = partsState.outfitItemIds !== null
  const ownHair = partsState.hair !== null
  const ownPos = positionSpec.mode !== 'inherit'
  const ownPresence = presenceSetting !== null

  const showExpandedBody =
    effPresence === 'replace' || (effPresence === 'on' && expanded && hasParts)

  return (
    <div
      className={cn(
        'rounded-lg border transition-colors',
        effPresence === 'off'
          ? 'border-border/40 bg-card/20 opacity-70'
          : 'border-border/70 bg-card/40',
      )}
      data-scene-cast-row={character.id}
      data-presence={effPresence}
      data-testid={hasParts ? 'parts-character' : undefined}
    >
      {/* Main 1-row summary with quick inline popovers */}
      <div className="flex flex-wrap items-center gap-1.5 px-2 py-1.5">
        {/* Avatar + Name */}
        <div className="flex min-w-0 max-w-[9rem] items-center gap-1.5 pr-1">
          {libCharThumb ? (
            <SmallThumb path={libCharThumb} className="size-6 rounded-full" />
          ) : (
            <span className="grid size-6 shrink-0 place-content-center rounded-full bg-secondary text-xs font-medium text-muted-foreground">
              {index}
            </span>
          )}
          <span
            className={cn(
              'truncate text-sm font-medium',
              effPresence === 'off' && 'text-muted-foreground line-through',
            )}
          >
            {character.name || t('characters.unnamed')}
          </span>
        </div>

        {/* Presence quick picker */}
        <Popover open={presenceOpen} onOpenChange={setPresenceOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md border px-1.5 text-[11px] font-medium transition-colors',
                ownPresence
                  ? 'border-primary/40 bg-primary/15 text-primary'
                  : 'border-border/70 bg-background/50 text-muted-foreground hover:text-foreground',
              )}
            >
              <span>{t(`sceneCast.${effPresence}`)}</span>
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                className="size-3 opacity-60"
              />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-44 p-1"
            data-block-shortcuts
          >
            {(
              [
                { value: null, label: t('sceneCast.default') },
                { value: 'on', label: t('sceneCast.on') },
                { value: 'off', label: t('sceneCast.off') },
                { value: 'replace', label: t('sceneCast.replace') },
              ] as const
            ).map((opt) => {
              const active = presenceSetting === opt.value
              return (
                <button
                  key={opt.value ?? 'default'}
                  type="button"
                  onClick={() => {
                    onPresence(opt.value)
                    setPresenceOpen(false)
                  }}
                  className={cn(
                    'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                    active
                      ? 'bg-primary/15 font-medium text-primary'
                      : 'hover:bg-accent',
                  )}
                >
                  <span>{opt.label}</span>
                  {active && <HugeiconsIcon icon={Tick02Icon} className="size-3.5" />}
                </button>
              )
            })}
          </PopoverContent>
        </Popover>

        {effPresence === 'off' && (
          <span className="text-xs text-muted-foreground">
            {t('ux.sceneCharExcluded')}
          </span>
        )}

        {/* Outfit / Preset quick chip (when present & has parts) */}
        {effPresence === 'on' && hasParts && (
          <Popover open={outfitOpen} onOpenChange={setOutfitOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-scene-outfit-chip
                className={cn(
                  'inline-flex h-6 max-w-[11rem] items-center gap-1 rounded-md border px-1.5 text-[11px] transition-colors',
                  ownOutfit
                    ? 'border-primary/40 bg-primary/15 text-foreground'
                    : 'border-border/70 bg-background/50 text-muted-foreground hover:text-foreground',
                )}
              >
                <HugeiconsIcon
                  icon={Layers01Icon}
                  className="size-3 shrink-0 opacity-70"
                />
                <span
                  className={cn(
                    'min-w-0 truncate',
                    ownOutfit && 'font-medium text-primary',
                  )}
                >
                  {outfitChipLabel}
                </span>
                <HugeiconsIcon
                  icon={ArrowDown01Icon}
                  className="size-3 shrink-0 opacity-60"
                />
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="w-72 p-0"
              data-block-shortcuts
            >
              <PresetCommand
                presets={presets}
                activePresetId={matchedPreset?.id ?? null}
                onPick={(p) => {
                  const base = partsState.outfitItemIds ?? []
                  onOutfit(
                    replaceOutfitKeepHair(
                      base,
                      p.entries
                        .filter((e) => byId.has(e.id))
                        .map((e) => ({
                          ...e,
                          ...(e.vars ? { vars: { ...e.vars } } : {}),
                        })),
                      isHair,
                    ),
                  )
                  setOutfitOpen(false)
                }}
                topGroup={
                  <CommandGroup>
                    <CommandItem
                      value="__follow_default__"
                      onSelect={() => {
                        onOutfit(null)
                        setOutfitOpen(false)
                      }}
                      className="gap-2"
                    >
                      <HugeiconsIcon
                        icon={RotateLeft01Icon}
                        className="size-3.5 text-muted-foreground"
                      />
                      <span className="flex-1 text-xs">
                        {t('ux.presetFollowDefault')}
                      </span>
                      {!ownOutfit && (
                        <HugeiconsIcon
                          icon={Tick02Icon}
                          className="size-4 text-primary"
                        />
                      )}
                    </CommandItem>
                  </CommandGroup>
                }
                bottomGroup={
                  <CommandGroup>
                    <CommandItem
                      value="__edit_items__"
                      onSelect={() => {
                        if (!partsState.outfitItemIds) {
                          onOutfit([...slotOutfitOnly])
                        }
                        setExpanded(true)
                        setOutfitOpen(false)
                      }}
                      className="gap-2 text-muted-foreground"
                    >
                      <HugeiconsIcon
                        icon={SlidersHorizontalIcon}
                        className="size-3.5"
                      />
                      <span className="text-xs">{t('ux.presetEditItems')}</span>
                    </CommandItem>
                  </CommandGroup>
                }
              />
            </PopoverContent>
          </Popover>
        )}

        {/* Hair quick chip (when present & has parts) */}
        {effPresence === 'on' && hasParts && (
          <Popover open={hairOpen} onOpenChange={setHairOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-scene-hair={ownHair ? 'scene' : 'follow'}
                data-scene-hair-change
                className={cn(
                  'inline-flex h-6 max-w-[9.5rem] items-center gap-1 rounded-md border px-1.5 text-[11px] transition-colors',
                  ownHair
                    ? 'border-primary/40 bg-primary/15 text-foreground'
                    : 'border-border/70 bg-background/50 text-muted-foreground hover:text-foreground',
                )}
              >
                <HugeiconsIcon
                  icon={UserIcon}
                  className="size-3 shrink-0 opacity-70"
                />
                <span
                  className={cn(
                    'min-w-0 truncate',
                    ownHair && 'font-medium text-primary',
                  )}
                  data-scene-hair-name
                >
                  {hairChipLabel}
                </span>
                <HugeiconsIcon
                  icon={ArrowDown01Icon}
                  className="size-3 shrink-0 opacity-60"
                />
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="w-64 p-0"
              data-block-shortcuts
              data-scene-hair-popover
            >
              <HairCommand
                items={items}
                projectId={projectId}
                current={
                  partsState.hair && partsState.hair !== 'none'
                    ? partsState.hair.id
                    : null
                }
                onPick={(picked) => {
                  onHair({ id: picked.id })
                  setHairOpen(false)
                }}
                extra={
                  <CommandGroup>
                    <CommandItem
                      value="__follow__"
                      data-scene-hair-follow
                      onSelect={() => {
                        onHair(null)
                        setHairOpen(false)
                      }}
                    >
                      <span className="flex-1">
                        {t('sceneParts.hairFollow')}
                      </span>
                      {!ownHair && (
                        <HugeiconsIcon icon={Tick02Icon} className="size-4" />
                      )}
                    </CommandItem>
                    <CommandItem
                      value="__none__"
                      data-scene-hair-none
                      onSelect={() => {
                        onHair('none')
                        setHairOpen(false)
                      }}
                    >
                      <span className="flex-1">
                        {t('sceneParts.hairNoHair')}
                      </span>
                      {partsState.hair === 'none' && (
                        <HugeiconsIcon icon={Tick02Icon} className="size-4" />
                      )}
                    </CommandItem>
                  </CommandGroup>
                }
              />
            </PopoverContent>
          </Popover>
        )}

        {/* Position quick chip (when positions enabled & present) */}
        {positions && effPresence !== 'off' && (
          <Popover open={posOpen} onOpenChange={setPosOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-scene-position-row={character.id}
                className={cn(
                  'inline-flex h-6 items-center gap-1 rounded-md border px-1.5 text-[11px] transition-colors',
                  ownPos
                    ? 'border-primary/40 bg-primary/15 text-primary font-medium'
                    : 'border-border/70 bg-background/50 text-muted-foreground hover:text-foreground',
                )}
              >
                <HugeiconsIcon
                  icon={Location01Icon}
                  className="size-3 shrink-0 opacity-70"
                />
                <span>{posLabel(effectivePosition)}</span>
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className="w-72 space-y-3 p-3"
              data-block-shortcuts
            >
              <Segmented
                value={positionSpec.mode}
                label={character.name}
                onChange={(mode) => {
                  if (mode === 'fixed') {
                    const base =
                      positionSpec.mode === 'fixed'
                        ? positionSpec
                        : defaultPosition
                    onPosition({
                      mode: 'fixed',
                      x: base.mode === 'fixed' ? (base.x ?? 0.5) : 0.5,
                      y: base.mode === 'fixed' ? (base.y ?? 0.5) : 0.5,
                    })
                  } else {
                    onPosition({ mode })
                  }
                }}
                options={[
                  { value: 'inherit', label: t('positions.default') },
                  { value: 'ai', label: t('positions.ai') },
                  { value: 'random', label: t('positions.random') },
                  { value: 'fixed', label: t('positions.fixed') },
                ]}
                className="w-full"
              />
              {positionSpec.mode === 'inherit' && (
                <p className="text-xs text-muted-foreground">
                  {t('positions.defaultResolves', {
                    value: posLabel(defaultPosition),
                  })}
                </p>
              )}
              {effectivePosition.mode === 'fixed' && (
                <div className="space-y-2">
                  <PositionStage
                    aspect={positions.aspect}
                    dots={allPositionDots.map((d) => ({
                      ...d,
                      draggable:
                        d.id === character.id && positionSpec.mode === 'fixed',
                    }))}
                    activeId={character.id}
                    snap={snap}
                    onMove={(_id, x, y) =>
                      onPosition({ mode: 'fixed', x, y })
                    }
                  />
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>
                      {formatPoint(
                        effectivePosition.x ?? 0.5,
                        effectivePosition.y ?? 0.5,
                      )}
                    </span>
                    <label className="flex items-center gap-1.5">
                      <Checkbox
                        checked={snap}
                        onCheckedChange={(v) => onSnapChange(v === true)}
                      />
                      {t('positions.snap')}
                    </label>
                  </div>
                </div>
              )}
            </PopoverContent>
          </Popover>
        )}

        {/* Expand details button (for axes / raw outfit items / vars) */}
        {effPresence === 'on' && hasParts && (
          <button
            type="button"
            onClick={() => setExpanded((o) => !o)}
            aria-expanded={expanded}
            className={cn(
              'ml-auto inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] transition-colors',
              expanded || axisOverrideCount > 0
                ? 'bg-primary/10 text-primary'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            <span>
              {t('ux.sceneCharDetails')}
              {axisOverrideCount > 0 ? ` (${axisOverrideCount})` : ''}
            </span>
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className={cn(
                'size-3.5 transition-transform',
                !expanded && '-rotate-90',
              )}
            />
          </button>
        )}
      </div>

      {/* Expandable body: Replace prompt OR Detailed Parts */}
      {showExpandedBody && (
        <div className="space-y-3 border-t border-border/60 p-2.5">
          {effPresence === 'replace' ? (
            <div className="space-y-2" data-scene-cast-replace={character.id}>
              <p className="text-xs text-muted-foreground">
                {t('sceneCast.replaceHint')}
              </p>
              <PromptEditorHeader
                label={t('sceneCast.replacePrompt')}
                uppercase
                onOpenTagGallery={() =>
                  onOpenTagGallery((tag) =>
                    onReplaceText({ prompt: appendTag(replacePrompt, tag) }),
                  )
                }
              />
              <LazyPromptEditor
                value={replacePrompt}
                onChange={(v) => onReplaceText({ prompt: v })}
                placeholder={t('sceneCast.replacePlaceholder')}
                minHeight="3rem"
                bundleNames={bundleNames}
              />
              <button
                type="button"
                onClick={() => setNegOpen((o) => !o)}
                aria-expanded={negOpen || !!replaceNegative}
                className="flex items-center gap-1 text-xs uppercase tracking-wider text-muted-foreground hover:text-foreground"
              >
                <HugeiconsIcon
                  icon={ArrowDown01Icon}
                  className={cn(
                    'size-4 transition-transform',
                    !(negOpen || !!replaceNegative) && '-rotate-90',
                  )}
                />
                {t('sceneCast.replaceNegative')}
              </button>
              {(negOpen || !!replaceNegative) && (
                <LazyPromptEditor
                  value={replaceNegative}
                  onChange={(v) => onReplaceText({ negative: v })}
                  placeholder={t('sceneCast.replaceNegativePlaceholder')}
                  minHeight="3rem"
                  bundleNames={bundleNames}
                />
              )}
            </div>
          ) : (
            <>
              {/* Global & local axis overrides */}
              {globalAxes.map((axis) => (
                <AxisSegmented
                  key={axis.id}
                  axis={axis}
                  value={partsState.axisValues[String(axis.id)] ?? null}
                  onChange={(v) => onAxis(axis.id, v)}
                  inheritLabel={t('parts.inheritScene')}
                />
              ))}
              {localAxes.map((axis) => (
                <AxisSegmented
                  key={axis.id}
                  axis={axis}
                  value={partsState.axisValues[String(axis.id)] ?? null}
                  onChange={(v) => onAxis(axis.id, v)}
                  inheritLabel={t('parts.inheritDefault')}
                />
              ))}

              {/* Full Scene Hair row (with variable inputs & occlusion badges) */}
              <SceneHairRow
                hair={hair}
                sceneHair={partsState.hair}
                items={items}
                projectId={projectId}
                dimmed={!!hair.entry && covered[hair.entry.id] !== undefined}
                badges={
                  hair.entry ? (
                    covered[hair.entry.id] !== undefined ? (
                      <CoveredBadge by={covered[hair.entry.id]} />
                    ) : partial[hair.entry.id] ? (
                      <PartlyCoveredBadge lines={partial[hair.entry.id]} />
                    ) : empty?.emptyIds.includes(hair.entry.id) ? (
                      <EmptyBadge values={empty.values} />
                    ) : null
                  ) : null
                }
                onChange={onHair}
              />

              {/* Full Outfit override toggle & editor */}
              <div className="space-y-1.5">
                <Segmented
                  value={partsState.outfitItemIds ? 'replace' : 'default'}
                  onChange={(v) => {
                    if (v === 'replace') onOutfit([...slotOutfitOnly])
                    else onOutfit(null)
                  }}
                  label={t('sceneParts.outfit')}
                  options={[
                    { value: 'default', label: t('sceneParts.defaultOutfit') },
                    { value: 'replace', label: t('sceneParts.replaceOutfit') },
                  ]}
                />
                {partsState.outfitItemIds ? (
                  <OutfitItemsEditor
                    entries={partsState.outfitItemIds}
                    onChange={(next) => onOutfit(next)}
                    items={items}
                    areas={areas}
                    presets={presets}
                    projectId={projectId}
                    hairHint={t('parts.hairHintScene')}
                    resolvedHair={hair.entry}
                    covered={covered}
                    partial={partial}
                    empty={
                      empty
                        ? { ids: empty.emptyIds, values: empty.values }
                        : undefined
                    }
                  />
                ) : (
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
                    {slotOutfitOnly.length === 0 && t('parts.emptyOutfit')}
                    {slotOutfitOnly.map(({ id }, i) => {
                      const item = byId.get(id)
                      if (!item) return null
                      return (
                        <span
                          key={`${id}-${i}`}
                          className="inline-flex items-center"
                        >
                          <span
                            className={cn(
                              covered[id] !== undefined && 'opacity-50',
                            )}
                            data-covered={
                              covered[id] !== undefined ? '' : undefined
                            }
                          >
                            {item.name}
                            {i < slotOutfitOnly.length - 1 &&
                            covered[id] === undefined
                              ? ','
                              : ''}
                          </span>
                          {covered[id] !== undefined && (
                            <CoveredBadge by={covered[id]} />
                          )}
                          {covered[id] === undefined && partial[id] && (
                            <PartlyCoveredBadge lines={partial[id]} />
                          )}
                          {covered[id] === undefined &&
                            empty?.emptyIds.includes(id) && (
                              <EmptyBadge values={empty.values} />
                            )}
                        </span>
                      )
                    })}
                  </div>
                )}
              </div>

              {partsModified && (
                <Button variant="ghost" size="xs" onClick={onResetParts}>
                  {t('sceneParts.reset')}
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
