import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowExpand01Icon,
  BookmarkCheck01Icon,
  Cancel01Icon,
  TextIcon,
} from '@hugeicons/core-free-icons'
import { planPlaceholderSaves } from './placeholder-save-plan'
import { usePendingSave } from './pending-saves'
import { ExternalChangeBar } from '@/components/common/external-change-bar'
import { syncDraft } from '@/lib/agent/sync-draft'
import {
  anyTarget,
  hasAgentChange,
  settledAgentSeq,
  targetIs,
} from '@/lib/agent/agent-change-log'
import { ExpandedTextareaDialog } from '@/components/common/expanded-textarea-dialog'
import { TagGalleryDialog } from '@/components/tag-gallery/tag-gallery-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { resolvePlaceholders } from '@/lib/placeholder'
import { resolveBundlesPreview } from '@/lib/wildcard'
import { useBundleDefs, useBundleNames } from '@/lib/use-bundles'
import { useTranslation } from '@/lib/i18n'

const PromptEditor = lazy(() =>
  import('@/components/prompt-editor/prompt-editor').then((m) => ({
    default: m.PromptEditor,
  })),
)

function PlaceholderPromptEditor(props: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  bundleNames?: Array<{ name: string; content: string }>
}) {
  return (
    <Suspense
      fallback={
        <Textarea
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          placeholder={props.placeholder}
          className="font-mono text-base min-h-12 sm:min-h-[5rem]"
          rows={2}
        />
      }
    >
      <PromptEditor {...props} minHeight="3rem" />
    </Suspense>
  )
}

function StatusDot({
  filled,
  template,
}: {
  filled: boolean
  template?: boolean
}) {
  if (!filled)
    return (
      <span className="inline-block size-1.5 rounded-full shrink-0 bg-muted-foreground/25 ring-1 ring-muted-foreground/20" />
    )
  if (template)
    return (
      <span className="inline-block size-1.5 rounded-full shrink-0 bg-primary" />
    )
  return (
    <span className="inline-block size-1.5 rounded-full shrink-0 bg-emerald-500" />
  )
}

interface CharacterPlaceholderKeyEntry {
  characterId: number
  characterName: string
  keys: Array<string>
}

export interface PlaceholderEditorProps {
  sceneId: number
  /** Parsed scene-level placeholders: { key: value } */
  scenePlaceholders: Record<string, string>
  /** Parsed character overrides: charId → { key: value } */
  characterOverrides: Record<number, Record<string, string>>
  /** Keys extracted from prompt templates */
  generalPlaceholderKeys: Array<string>
  characterPlaceholderKeys: Array<CharacterPlaceholderKeyEntry>
  characters: Array<{
    id: number
    name: string
    charPrompt?: string
    charNegative?: string
  }>
  /** Save merged general placeholders (full JSON string) */
  onSaveGeneral: (mergedJson: string) => Promise<void>
  /** Save merged character override (full JSON string) */
  onSaveCharOverride: (charId: number, mergedJson: string) => Promise<void>
  onPlaceholdersChange?: () => void
  /** Stable callback to get latest prompt text (avoids re-renders). When provided, shows Prompt Preview. */
  getPrompts?: () => { generalPrompt: string; negativePrompt: string }
}

export const PlaceholderEditor = memo(function PlaceholderEditor({
  sceneId,
  scenePlaceholders,
  characterOverrides,
  generalPlaceholderKeys,
  characterPlaceholderKeys,
  characters,
  onSaveGeneral,
  onSaveCharOverride,
  onPlaceholdersChange,
  getPrompts,
}: PlaceholderEditorProps) {
  const { t } = useTranslation()
  const bundleMap = useBundleDefs()
  const bundleNamesForEditor = useBundleNames()

  // ── Collapsed state ──
  const [collapsedSections, setCollapsedSections] = useState<Set<number>>(
    new Set(),
  )
  const [filledCollapsed, setFilledCollapsed] = useState(false)
  const [unusedCollapsed, setUnusedCollapsed] = useState(true)

  // ── Pin focused field to prevent section jump on save ──
  const pinnedCellRef = useRef<{
    key: string
    section: 'unfilled' | 'filled'
  } | null>(null)
  const [blurTick, setBlurTick] = useState(0)

  // ── Scene Data management ──
  const [addingSceneData, setAddingSceneData] = useState(false)
  const [newSceneDataKey, setNewSceneDataKey] = useState('')

  function toggleSection(charId: number) {
    setCollapsedSections((prev) => {
      const next = new Set(prev)
      if (next.has(charId)) next.delete(charId)
      else next.add(charId)
      return next
    })
  }

  // ── Local editing state with debounced save ──
  // NOTE: callers should key this component by scene (`key={sceneId}`) so a
  // scene switch remounts it: the overlay and the editors' internal docs
  // never carry over to another scene.
  const [localValues, setLocalValues] = useState<Record<string, string>>({})
  const saveTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  // Editor protection (outside/agent changes): the server value each overlay
  // cell was last synced with (or last sent), and the cells held because the
  // server changed while the user was typing there (not saved until [Load] /
  // keep mine)
  const lastServerRef = useRef<Record<string, string>>({})
  // Cells saved here whose refetch may still show the pre-save value
  const echoesRef = useRef<Map<string, { before: string; saved: string }>>(
    new Map(),
  )
  // Agent changes already in the baseline: only a newer one to this scene
  // (or a character's override in it) can hold a cell (-1 = not yet set)
  const agentSeqRef = useRef(-1)
  const [heldCells, setHeldCells] = useState<ReadonlySet<string>>(new Set())
  const heldRef = useRef(heldCells)
  heldRef.current = heldCells
  // Focused plain "scene data" input (the prompt cells use pinnedCellRef)
  const focusedInputRef = useRef<string | null>(null)

  // Last committed inputs of a save. Updated in an effect (not during render)
  // so that the [sceneId] cleanup below still sees the PREVIOUS scene's
  // values and save callbacks when the scene changes.
  const saveInputsRef = useRef({
    localValues,
    scenePlaceholders,
    characterOverrides,
    onSaveGeneral,
    onSaveCharOverride,
    onPlaceholdersChange,
    t,
  })
  useEffect(() => {
    saveInputsRef.current = {
      localValues,
      scenePlaceholders,
      characterOverrides,
      onSaveGeneral,
      onSaveCharOverride,
      onPlaceholdersChange,
      t,
    }
  })

  // Saves started by the last flush (awaited by a Generate flush).
  const inFlightRef = useRef<Promise<void>>(Promise.resolve())

  /** Saves the overlay of the last committed render (debounce target). */
  const flushSave = useCallback((): Promise<void> => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = undefined
    const inputs = saveInputsRef.current
    const toSave: Record<string, string> = {}
    for (const [ck, v] of Object.entries(inputs.localValues)) {
      if (heldRef.current.has(ck)) continue
      toSave[ck] = v
    }
    // After a save landed: the baseline moves to the saved values, and a
    // refetch still showing the old value is not an outside change
    const landed = (prefix: string) => {
      for (const [ck, v] of Object.entries(toSave)) {
        if (!ck.startsWith(prefix)) continue
        // the echo already arrived and the overlay is gone: nothing to track
        if (!(ck in saveInputsRef.current.localValues)) continue
        const parts = ck.split(':')
        const before =
          lastServerRef.current[ck] ??
          (parts[0] === 'g'
            ? inputs.scenePlaceholders[parts[1]]
            : inputs.characterOverrides[Number(parts[1])]?.[parts[2]]) ??
          ''
        if (before !== v) echoesRef.current.set(ck, { before, saved: v })
        lastServerRef.current[ck] = v
      }
    }
    const plan = planPlaceholderSaves(
      toSave,
      inputs.scenePlaceholders,
      inputs.characterOverrides,
    )
    const saves: Array<Promise<void>> = []
    if (plan.general !== null) {
      saves.push(
        inputs
          .onSaveGeneral(plan.general)
          .then(() => {
            landed('g:')
            return inputs.onPlaceholdersChange?.()
          })
          .catch(() => {
            toast.error(inputs.t('placeholder.failedToSave'))
          }),
      )
    }
    for (const { charId, json } of plan.characters) {
      saves.push(
        inputs
          .onSaveCharOverride(charId, json)
          .then(() => {
            landed(`c:${charId}:`)
            return inputs.onPlaceholdersChange?.()
          })
          .catch(() => {
            toast.error(inputs.t('placeholder.failedToSaveOverride'))
          }),
      )
    }
    // The overlay is kept until the props catch up (see effect below).
    const all = Promise.all(saves).then(() => undefined)
    inFlightRef.current = all
    return all
  }, [])

  // Generate flushes a pending save (or awaits one in flight); deleting the
  // scene discards it via `discard('scene:<id>')`.
  usePendingSave({
    key: `scene:${sceneId}`,
    flush: () => (saveTimerRef.current ? flushSave() : inFlightRef.current),
    discard: () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      saveTimerRef.current = undefined
    },
  })

  // Scene change / unmount: flush a pending debounced save for the scene
  // being left (uses the previous scene's inputs), then reset the overlay.
  useEffect(() => {
    setLocalValues({})
    lastServerRef.current = {}
    agentSeqRef.current = settledAgentSeq()
    echoesRef.current = new Map()
    setHeldCells(new Set())
    pinnedCellRef.current = null
    return () => {
      if (saveTimerRef.current) void flushSave()
    }
  }, [sceneId, flushSave])

  function serverValueOf(ck: string): string {
    const parts = ck.split(':')
    if (parts[0] === 'g') return scenePlaceholders[parts[1]] ?? ''
    return characterOverrides[Number(parts[1])]?.[parts[2]] ?? ''
  }

  // Clear local overlays once server props reflect the saved values. An
  // outside (agent) change to a cell: a focused cell keeps the typed text
  // (held + bar), any other cell takes the new value.
  useEffect(() => {
    const prev = localValues
    if (Object.keys(prev).length === 0) return
    const next: Record<string, string> = {}
    const held = new Set(heldRef.current)
    const now = Date.now()
    if (agentSeqRef.current < 0) agentSeqRef.current = settledAgentSeq(now)
    const seen = agentSeqRef.current
    const sceneTarget = targetIs('scene', sceneId)
    const outsideFor = (ck: string) => {
      const parts = ck.split(':')
      const match =
        parts[0] === 'g'
          ? sceneTarget
          : anyTarget(
              sceneTarget,
              targetIs('override', `${sceneId}:${parts[1]}`),
            )
      return hasAgentChange(match, seen, now)
    }
    agentSeqRef.current = Math.max(seen, settledAgentSeq(now))
    for (const [ck, v] of Object.entries(prev)) {
      const server = serverValueOf(ck)
      const echo = echoesRef.current.get(ck)
      if (echo) {
        if (server === echo.before) {
          // a refetch from before our save landed: not an outside change
          next[ck] = v
          continue
        }
        echoesRef.current.delete(ck)
      }
      const r = syncDraft({
        server,
        lastServer: lastServerRef.current[ck] ?? server,
        draft: v,
        focused:
          pinnedCellRef.current?.key === ck || focusedInputRef.current === ck,
        dirty: true,
        outside: outsideFor(ck),
      })
      lastServerRef.current[ck] = r.lastServer
      if (r.conflict) held.add(ck)
      if (r.draft !== server) {
        next[ck] = v // server hasn't caught up (or held) — keep overlay
      } else {
        delete lastServerRef.current[ck]
        held.delete(ck)
      }
    }
    if (Object.keys(next).length !== Object.keys(prev).length)
      setLocalValues(next)
    if (
      held.size !== heldRef.current.size ||
      [...held].some((k) => !heldRef.current.has(k))
    ) {
      heldRef.current = held
      setHeldCells(held)
    }
  }, [scenePlaceholders, characterOverrides])

  function loadHeldCell(ck: string) {
    const held = new Set(heldRef.current)
    held.delete(ck)
    heldRef.current = held
    setHeldCells(held)
    delete lastServerRef.current[ck]
    setLocalValues((prev) => {
      const { [ck]: _drop, ...rest } = prev
      return rest
    })
  }

  function keepHeldCell(ck: string) {
    const held = new Set(heldRef.current)
    held.delete(ck)
    heldRef.current = held
    setHeldCells(held)
    scheduleSave()
  }

  function heldBar(ck: string) {
    if (!heldCells.has(ck)) return null
    return (
      <ExternalChangeBar
        className="mt-1"
        onLoad={() => loadHeldCell(ck)}
        onKeep={() => keepHeldCell(ck)}
      />
    )
  }

  function cellKey(context: 'general' | number, placeholder: string) {
    return context === 'general'
      ? `g:${placeholder}`
      : `c:${context}:${placeholder}`
  }

  function getCellValue(key: string, context: 'general' | number): string {
    const ck = cellKey(context, key)
    if (ck in localValues) return localValues[ck]
    if (context === 'general') return scenePlaceholders[key] ?? ''
    return characterOverrides[context]?.[key] ?? ''
  }

  function getGeneralValue(key: string): string {
    const ck = cellKey('general', key)
    if (ck in localValues) return localValues[ck]
    return scenePlaceholders[key] ?? ''
  }

  function getEffectiveCharValue(key: string, charId: number): string {
    return getCellValue(key, charId) || getGeneralValue(key)
  }

  function handleCellChange(
    context: 'general' | number,
    key: string,
    value: string,
  ) {
    const ck = cellKey(context, key)
    // Editors echo external value syncs as changes; equal to the saved
    // value with no pending edit → nothing to save.
    if (!(ck in localValues) && value === getCellValue(key, context)) return
    if (!(ck in lastServerRef.current))
      lastServerRef.current[ck] = serverValueOf(ck)
    setLocalValues((prev) => ({ ...prev, [ck]: value }))
    // held after an outside change: saved only after [Load] / keep mine
    if (heldRef.current.has(ck)) return
    scheduleSave()
  }

  function scheduleSave() {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(() => flushSave(), 800)
  }

  function handleSectionBlur(ck: string) {
    requestAnimationFrame(() => {
      if (pinnedCellRef.current?.key === ck) {
        pinnedCellRef.current = null
        setBlurTick((t) => t + 1)
      }
    })
  }

  // ── Scene Data key management ──
  async function handleAddSceneDataKey() {
    const key = newSceneDataKey.trim()
    if (!key) return
    if (generalPlaceholderKeys.includes(key) || key in scenePlaceholders) {
      toast.error(t('placeholder.keyAlreadyExists'))
      return
    }
    try {
      await onSaveGeneral(JSON.stringify({ ...scenePlaceholders, [key]: '' }))
      onPlaceholdersChange?.()
      setNewSceneDataKey('')
      setAddingSceneData(false)
    } catch {
      toast.error(t('placeholder.failedToAddKey'))
    }
  }

  async function handleRemoveGeneralKey(key: string) {
    const { [key]: _, ...remaining } = scenePlaceholders
    setLocalValues((prev) => {
      const next = { ...prev }
      delete next[cellKey('general', key)]
      return next
    })
    try {
      await onSaveGeneral(JSON.stringify(remaining))
      onPlaceholdersChange?.()
    } catch {
      toast.error(t('placeholder.failedToRemoveKey'))
    }
  }

  // ── Classification: use SERVER data + pin focused field in its section ──
  const classifiedKeys = useMemo(() => {
    const pinned = pinnedCellRef.current

    const unfilledGeneral = generalPlaceholderKeys.filter((key) => {
      if (pinned?.key === `g:${key}`) return pinned.section === 'unfilled'
      return !scenePlaceholders[key]
    })
    const filledGeneral = generalPlaceholderKeys.filter((key) => {
      if (pinned?.key === `g:${key}`) return pinned.section === 'filled'
      return !!scenePlaceholders[key]
    })

    const unfilledChars: Array<{
      charId: number
      charName: string
      keys: Array<string>
    }> = []
    const filledChars: Array<{
      charId: number
      charName: string
      keys: Array<{ key: string; isTemplate: boolean; generalValue: string }>
    }> = []

    for (const char of characters) {
      const keys =
        characterPlaceholderKeys.find((c) => c.characterId === char.id)?.keys ??
        []
      const unfilled: Array<string> = []
      const filled: Array<{
        key: string
        isTemplate: boolean
        generalValue: string
      }> = []

      for (const key of keys) {
        const ownValue = characterOverrides[char.id]?.[key] ?? ''
        const generalValue = scenePlaceholders[key] ?? ''
        const ck = `c:${char.id}:${key}`

        if (pinned?.key === ck) {
          if (pinned.section === 'unfilled') {
            unfilled.push(key)
          } else {
            filled.push({
              key,
              isTemplate: !ownValue && !!generalValue,
              generalValue,
            })
          }
        } else if (!ownValue && !generalValue) {
          unfilled.push(key)
        } else {
          filled.push({
            key,
            isTemplate: !ownValue && !!generalValue,
            generalValue,
          })
        }
      }

      if (unfilled.length > 0)
        unfilledChars.push({
          charId: char.id,
          charName: char.name,
          keys: unfilled,
        })
      if (filled.length > 0)
        filledChars.push({ charId: char.id, charName: char.name, keys: filled })
    }

    const totalUnfilled =
      unfilledGeneral.length +
      unfilledChars.reduce((s, e) => s + e.keys.length, 0)
    const totalFilled =
      filledGeneral.length + filledChars.reduce((s, e) => s + e.keys.length, 0)

    return {
      unfilledGeneral,
      filledGeneral,
      unfilledChars,
      filledChars,
      totalUnfilled,
      totalFilled,
    }
  }, [
    scenePlaceholders,
    characterOverrides,
    generalPlaceholderKeys,
    characterPlaceholderKeys,
    characters,
    blurTick,
  ])

  const filledCounts = useMemo(() => {
    let filled = 0
    let total = 0
    for (const key of generalPlaceholderKeys) {
      total++
      if (getCellValue(key, 'general')) filled++
    }
    for (const char of characters) {
      const keys =
        characterPlaceholderKeys.find((c) => c.characterId === char.id)?.keys ??
        []
      for (const key of keys) {
        total++
        if (getEffectiveCharValue(key, char.id)) filled++
      }
    }
    return { filled, total }
  }, [
    generalPlaceholderKeys,
    characters,
    characterPlaceholderKeys,
    localValues,
    scenePlaceholders,
    characterOverrides,
  ])

  // Extra keys from scene data not in prompt template
  const extraGeneralKeys = useMemo(
    () =>
      Object.keys(scenePlaceholders).filter(
        (k) => !generalPlaceholderKeys.includes(k),
      ),
    [scenePlaceholders, generalPlaceholderKeys],
  )

  const extraCharacterKeys = useMemo(() => {
    return characters
      .map((char) => {
        const parsed = characterOverrides[char.id] ?? {}
        const promptKeys =
          characterPlaceholderKeys.find((c) => c.characterId === char.id)
            ?.keys ?? []
        return {
          characterId: char.id,
          characterName: char.name,
          keys: Object.keys(parsed).filter((k) => !promptKeys.includes(k)),
        }
      })
      .filter((c) => c.keys.length > 0)
  }, [characters, characterOverrides, characterPlaceholderKeys])

  const unusedCount =
    extraGeneralKeys.length +
    extraCharacterKeys.reduce((s, c) => s + c.keys.length, 0)

  // ── Expanded textarea dialog ──
  const [expandTarget, setExpandTarget] = useState<{
    key: string
    owner: 'general' | number
  } | null>(null)

  // ── Tag gallery dialog ──
  const [tagGalleryOpen, setTagGalleryOpen] = useState(false)
  const [tagGalleryTarget, setTagGalleryTarget] = useState<{
    key: string
    owner: 'general' | number
  } | null>(null)

  function handleInsertTagFromGallery(tagName: string) {
    if (!tagGalleryTarget) return
    const { key, owner } = tagGalleryTarget
    const current =
      owner === 'general'
        ? getCellValue(key, 'general')
        : getCellValue(key, owner)
    const newValue = current ? current.trimEnd() + ', ' + tagName : tagName
    handleCellChange(owner, key, newValue)
  }

  // ── Prompt Preview (throttled) ──
  const [previewOpen, setPreviewOpen] = useState(false)
  const previewRef = useRef<HTMLDivElement>(null)
  const previewScrolledRef = useRef(false)
  const [resolvedPrompts, setResolvedPrompts] = useState<{
    general: string
    negative: string
    characters: Array<{ name: string; prompt: string; negative: string }>
  } | null>(null)

  // Pack latest computation inputs into a ref so the interval always reads fresh data
  const previewInputsRef = useRef({
    getCellValue,
    getPrompts,
    characters,
    generalPlaceholderKeys,
    characterPlaceholderKeys,
    scenePlaceholders,
    characterOverrides,
    localValues,
    bundleMap,
  })
  previewInputsRef.current = {
    getCellValue,
    getPrompts,
    characters,
    generalPlaceholderKeys,
    characterPlaceholderKeys,
    scenePlaceholders,
    characterOverrides,
    localValues,
    bundleMap,
  }

  useEffect(() => {
    if (!previewOpen || !getPrompts) return

    function compute() {
      const ref = previewInputsRef.current
      if (!ref.getPrompts) return
      const { generalPrompt, negativePrompt } = ref.getPrompts()

      // Build general values
      const allGeneralKeys = new Set([
        ...ref.generalPlaceholderKeys,
        ...Object.keys(ref.scenePlaceholders),
      ])
      const generalValues: Record<string, string> = {}
      for (const key of allGeneralKeys) {
        const ck = `g:${key}`
        generalValues[key] =
          (ck in ref.localValues
            ? ref.localValues[ck]
            : ref.scenePlaceholders[key]) ?? ''
      }

      const resolvedChars = ref.characters
        .filter((c) => c.charPrompt || c.charNegative)
        .map((char) => {
          const charKeys =
            ref.characterPlaceholderKeys.find((c) => c.characterId === char.id)
              ?.keys ?? []
          const charValues: Record<string, string> = {}
          for (const key of charKeys) {
            const ck = `c:${char.id}:${key}`
            const ownValue =
              (ck in ref.localValues
                ? ref.localValues[ck]
                : ref.characterOverrides[char.id]?.[key]) ?? ''
            charValues[key] = ownValue || generalValues[key] || ''
          }
          return {
            name: char.name,
            prompt: resolvePlaceholders(
              resolveBundlesPreview(
                char.charPrompt || '',
                (n) => ref.bundleMap[n],
              ),
              charValues,
            ),
            negative: resolvePlaceholders(
              resolveBundlesPreview(
                char.charNegative || '',
                (n) => ref.bundleMap[n],
              ),
              charValues,
            ),
          }
        })

      setResolvedPrompts({
        general: resolvePlaceholders(
          resolveBundlesPreview(generalPrompt, (n) => ref.bundleMap[n]),
          generalValues,
        ),
        negative: negativePrompt
          ? resolvePlaceholders(
              resolveBundlesPreview(negativePrompt, (n) => ref.bundleMap[n]),
              generalValues,
            )
          : '',
        characters: resolvedChars,
      })
    }

    compute()
    const interval = setInterval(compute, 2000)
    return () => clearInterval(interval)
  }, [previewOpen, getPrompts])

  // Scroll the preview fully into view once, after its content first renders
  useEffect(() => {
    if (!previewOpen) {
      previewScrolledRef.current = false
      return
    }
    if (!resolvedPrompts || previewScrolledRef.current) return
    previewScrolledRef.current = true
    requestAnimationFrame(() => {
      previewRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      })
    })
  }, [previewOpen, resolvedPrompts])

  const hasPromptKeys =
    generalPlaceholderKeys.length > 0 ||
    characterPlaceholderKeys.some((c) => c.keys.length > 0)

  function scrollToSlot(type: 'g' | 'c', key: string, charId?: number) {
    const id = type === 'g' ? `slot-g-${key}` : `slot-c-${charId}-${key}`
    const el = document.getElementById(id)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      const textarea = el.querySelector('textarea')
      textarea?.focus()
    }
  }

  // ── Empty state ──
  if (!hasPromptKeys && extraGeneralKeys.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center">
        <div className="rounded-xl bg-secondary/30 p-4 mb-3">
          <HugeiconsIcon
            icon={TextIcon}
            className="size-6 text-muted-foreground/25"
          />
        </div>
        <p className="text-sm text-muted-foreground max-w-48">
          {t('placeholder.addPlaceholders')}
        </p>
      </div>
    )
  }

  // ── No prompt keys but has scene data ──
  if (!hasPromptKeys) {
    return (
      <div className="space-y-2.5">
        <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
          {t('placeholder.sceneData', { count: extraGeneralKeys.length })}
        </span>
        {extraGeneralKeys.map((key) => (
          <div key={key} data-scene-data={key}>
            <div className="flex items-center gap-2">
              <span
                className="text-xs font-mono text-muted-foreground/70 shrink-0 min-w-0 truncate max-w-[8rem]"
                title={key}
              >
                {key}
              </span>
              <input
                type="text"
                value={getCellValue(key, 'general')}
                onFocus={() => {
                  focusedInputRef.current = `g:${key}`
                }}
                onBlur={() => {
                  focusedInputRef.current = null
                }}
                onChange={(e) =>
                  handleCellChange('general', key, e.target.value)
                }
                className="flex-1 h-8 rounded-lg border border-dashed border-border bg-input/20 px-2.5 text-sm font-mono placeholder:text-muted-foreground/40 focus:border-primary/50 focus:ring-1 focus:ring-primary/20 focus:outline-none transition-all min-w-0"
                placeholder={t('scene.valueFor', { key })}
              />
              <button
                onClick={() => handleRemoveGeneralKey(key)}
                className="text-muted-foreground/50 hover:text-destructive transition-colors p-1 rounded shrink-0"
                title={t('common.delete')}
              >
                <HugeiconsIcon icon={Cancel01Icon} className="size-3.5" />
              </button>
            </div>
            {heldBar(`g:${key}`)}
          </div>
        ))}
        <p className="text-xs text-muted-foreground/50 mt-2">
          {t('placeholder.addPlaceholders')}
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-4" data-onboarding="placeholder-editor">
      {/* ── Keys Section ── */}
      <div>
        <div className="flex items-center justify-between mb-2.5">
          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
            {t('placeholder.keys')}
          </span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {filledCounts.total - filledCounts.filled > 0 ? (
              <>
                <span className="text-primary">
                  {t('placeholder.unfilledCount', {
                    unfilled: filledCounts.total - filledCounts.filled,
                    total: filledCounts.total,
                  })}
                </span>
              </>
            ) : (
              <>
                {t('placeholder.filledCount', {
                  filled: filledCounts.total,
                  total: filledCounts.total,
                })}
              </>
            )}
          </span>
        </div>

        {/* General keys */}
        {generalPlaceholderKeys.length > 0 && (
          <div className="mb-2.5">
            {characters.length > 0 && (
              <div className="text-[11px] text-muted-foreground/60 mb-1">
                {t('workspace.general')}
              </div>
            )}
            <div className="flex flex-wrap gap-1">
              {generalPlaceholderKeys.map((key) => (
                <Badge
                  key={key}
                  variant="secondary"
                  className="cursor-pointer text-xs gap-1 h-5 px-1.5"
                  onClick={() => scrollToSlot('g', key)}
                >
                  <StatusDot filled={!!getCellValue(key, 'general')} />
                  {key}
                </Badge>
              ))}
            </div>
          </div>
        )}

        {/* Character keys */}
        {characters.map((char) => {
          const keys =
            characterPlaceholderKeys.find((c) => c.characterId === char.id)
              ?.keys ?? []
          if (keys.length === 0) return null
          return (
            <div key={char.id} className="mb-2.5">
              <div className="text-[11px] text-muted-foreground/60 mb-1">
                {char.name}
              </div>
              <div className="flex flex-wrap gap-1">
                {keys.map((key) => {
                  const ownValue = getCellValue(key, char.id)
                  const generalValue = getGeneralValue(key)
                  const isFilled = !!ownValue
                  const isTemplate = !ownValue && !!generalValue
                  return (
                    <Badge
                      key={key}
                      variant="secondary"
                      className="cursor-pointer text-xs gap-1 h-5 px-1.5"
                      onClick={() => scrollToSlot('c', key, char.id)}
                    >
                      <StatusDot
                        filled={isFilled || isTemplate}
                        template={isTemplate}
                      />
                      {key}
                    </Badge>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>

      {/* ── Divider ── */}
      <div className="border-t border-border/50 my-1" />

      {/* ── Unfilled Section ── */}
      {classifiedKeys.totalUnfilled > 0 && (
        <div className="space-y-2.5">
          <span className="text-xs font-medium text-primary/80 uppercase tracking-wider">
            {t('placeholder.unfilled', { count: classifiedKeys.totalUnfilled })}
          </span>

          {classifiedKeys.unfilledGeneral.length > 0 && (
            <div className="space-y-2.5">
              {characters.length > 0 && (
                <div className="text-xs text-muted-foreground/60">
                  {t('workspace.general')}
                </div>
              )}
              {classifiedKeys.unfilledGeneral.map((key) => (
                <div key={key} id={`slot-g-${key}`}>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="flex items-center gap-1.5 text-xs font-mono text-muted-foreground">
                      <StatusDot filled={!!getCellValue(key, 'general')} />
                      <span className="inline-block rounded bg-secondary/80 px-1.5 py-0.5">
                        {`@{slot:${key}}`}
                      </span>
                    </label>
                    <div className="flex gap-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setTagGalleryTarget({ key, owner: 'general' })
                          setTagGalleryOpen(true)
                        }}
                        className="text-muted-foreground hover:text-foreground p-0.5 rounded transition-colors"
                        title={t('tagGallery.panelTitle')}
                      >
                        <HugeiconsIcon
                          icon={BookmarkCheck01Icon}
                          className="size-3.5"
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandTarget({ key, owner: 'general' })
                        }
                        className="text-muted-foreground hover:text-foreground p-0.5 rounded transition-colors"
                        title={t('workspace.expandEditor')}
                      >
                        <HugeiconsIcon
                          icon={ArrowExpand01Icon}
                          className="size-3.5"
                        />
                      </button>
                    </div>
                  </div>
                  <div
                    onFocus={() => {
                      pinnedCellRef.current = {
                        key: `g:${key}`,
                        section: 'unfilled',
                      }
                    }}
                    onBlur={() => handleSectionBlur(`g:${key}`)}
                  >
                    <PlaceholderPromptEditor
                      value={getCellValue(key, 'general')}
                      onChange={(v) => handleCellChange('general', key, v)}
                      placeholder={t('scene.valueFor', { key })}
                      bundleNames={bundleNamesForEditor}
                    />
                  </div>
                  {heldBar(`g:${key}`)}
                </div>
              ))}
            </div>
          )}

          {classifiedKeys.unfilledChars.map(({ charId, charName, keys }) => (
            <div key={charId} className="space-y-2.5">
              <div className="text-xs text-muted-foreground/60">{charName}</div>
              {keys.map((key) => (
                <div key={key} id={`slot-c-${charId}-${key}`}>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="flex items-center gap-1.5 text-xs font-mono text-muted-foreground">
                      <StatusDot filled={false} />
                      <span className="inline-block rounded bg-secondary/80 px-1.5 py-0.5">
                        {`@{slot:${key}}`}
                      </span>
                    </label>
                    <div className="flex gap-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setTagGalleryTarget({ key, owner: charId })
                          setTagGalleryOpen(true)
                        }}
                        className="text-muted-foreground hover:text-foreground p-0.5 rounded transition-colors"
                        title={t('tagGallery.panelTitle')}
                      >
                        <HugeiconsIcon
                          icon={BookmarkCheck01Icon}
                          className="size-3.5"
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => setExpandTarget({ key, owner: charId })}
                        className="text-muted-foreground hover:text-foreground p-0.5 rounded transition-colors"
                        title={t('workspace.expandEditor')}
                      >
                        <HugeiconsIcon
                          icon={ArrowExpand01Icon}
                          className="size-3.5"
                        />
                      </button>
                    </div>
                  </div>
                  <div
                    onFocus={() => {
                      pinnedCellRef.current = {
                        key: `c:${charId}:${key}`,
                        section: 'unfilled',
                      }
                    }}
                    onBlur={() => handleSectionBlur(`c:${charId}:${key}`)}
                  >
                    <PlaceholderPromptEditor
                      value={getCellValue(key, charId)}
                      onChange={(v) => handleCellChange(charId, key, v)}
                      placeholder={`${charName}: ${key}`}
                      bundleNames={bundleNamesForEditor}
                    />
                  </div>
                  {heldBar(`c:${charId}:${key}`)}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {/* ── Filled Section ── */}
      {classifiedKeys.totalFilled > 0 && (
        <div>
          <button
            onClick={() => setFilledCollapsed(!filledCollapsed)}
            className="w-full flex items-center justify-between text-left py-1"
          >
            <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
              {t('placeholder.filled', { count: classifiedKeys.totalFilled })}
            </span>
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className={`size-4 text-muted-foreground transition-transform duration-200 ${filledCollapsed ? '-rotate-90' : ''}`}
            />
          </button>

          {!filledCollapsed && (
            <div className="mt-2.5 space-y-2.5">
              {/* General filled */}
              {classifiedKeys.filledGeneral.length > 0 && (
                <div className="space-y-2.5">
                  {characters.length > 0 && (
                    <div className="text-xs text-muted-foreground/60">
                      {t('workspace.general')}
                    </div>
                  )}
                  {classifiedKeys.filledGeneral.map((key) => (
                    <div key={key} id={`slot-g-${key}`}>
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="flex items-center gap-1.5 text-xs font-mono text-muted-foreground">
                          <StatusDot filled={!!getCellValue(key, 'general')} />
                          <span className="inline-block rounded bg-secondary/80 px-1.5 py-0.5">
                            {`@{slot:${key}}`}
                          </span>
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandTarget({ key, owner: 'general' })
                          }
                          className="text-muted-foreground hover:text-foreground p-0.5 rounded transition-colors"
                          title={t('workspace.expandEditor')}
                        >
                          <HugeiconsIcon
                            icon={ArrowExpand01Icon}
                            className="size-3.5"
                          />
                        </button>
                      </div>
                      <div
                        onFocus={() => {
                          pinnedCellRef.current = {
                            key: `g:${key}`,
                            section: 'filled',
                          }
                        }}
                        onBlur={() => handleSectionBlur(`g:${key}`)}
                      >
                        <PlaceholderPromptEditor
                          value={getCellValue(key, 'general')}
                          onChange={(v) => handleCellChange('general', key, v)}
                          placeholder={t('scene.valueFor', { key })}
                          bundleNames={bundleNamesForEditor}
                        />
                      </div>
                      {heldBar(`g:${key}`)}
                    </div>
                  ))}
                </div>
              )}

              {/* Character filled */}
              {classifiedKeys.filledChars.map(({ charId, charName, keys }) => {
                const isCollapsed = collapsedSections.has(charId)
                return (
                  <div
                    key={charId}
                    className="rounded-lg bg-secondary/15 border-l-2 border-primary/30"
                  >
                    <button
                      onClick={() => toggleSection(charId)}
                      className="w-full flex items-center justify-between px-4 py-2.5 text-left hover:bg-secondary/25 transition-colors rounded-t-lg"
                    >
                      <span className="text-base font-medium">{charName}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {keys.length}
                        </span>
                        <HugeiconsIcon
                          icon={ArrowDown01Icon}
                          className={`size-5 text-muted-foreground transition-transform duration-200 ${isCollapsed ? '-rotate-90' : ''}`}
                        />
                      </div>
                    </button>

                    {!isCollapsed && (
                      <div className="px-4 pb-3 space-y-2.5">
                        {keys.map(({ key, isTemplate }) => (
                          <div key={key} id={`slot-c-${charId}-${key}`}>
                            <div className="flex items-center justify-between mb-1.5">
                              <label className="flex items-center gap-1.5 text-xs font-mono text-muted-foreground">
                                <StatusDot
                                  filled={true}
                                  template={isTemplate}
                                />
                                <span className="inline-block rounded bg-secondary/80 px-1.5 py-0.5">
                                  {`@{slot:${key}}`}
                                </span>
                                {isTemplate && (
                                  <span className="text-[10px] text-primary/80 bg-primary/10 rounded px-1 py-0.5">
                                    {t('placeholder.defaultValue')}
                                  </span>
                                )}
                              </label>
                              <div className="flex gap-0.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setTagGalleryTarget({ key, owner: charId })
                                    setTagGalleryOpen(true)
                                  }}
                                  className="text-muted-foreground hover:text-foreground p-0.5 rounded transition-colors"
                                  title={t('tagGallery.panelTitle')}
                                >
                                  <HugeiconsIcon
                                    icon={BookmarkCheck01Icon}
                                    className="size-3.5"
                                  />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandTarget({ key, owner: charId })
                                  }
                                  className="text-muted-foreground hover:text-foreground p-0.5 rounded transition-colors"
                                  title={t('workspace.expandEditor')}
                                >
                                  <HugeiconsIcon
                                    icon={ArrowExpand01Icon}
                                    className="size-3.5"
                                  />
                                </button>
                              </div>
                            </div>
                            <div
                              onFocus={() => {
                                pinnedCellRef.current = {
                                  key: `c:${charId}:${key}`,
                                  section: 'filled',
                                }
                              }}
                              onBlur={() =>
                                handleSectionBlur(`c:${charId}:${key}`)
                              }
                            >
                              <PlaceholderPromptEditor
                                value={getEffectiveCharValue(key, charId)}
                                onChange={(v) =>
                                  handleCellChange(charId, key, v)
                                }
                                placeholder={`${charName}: ${key}`}
                                bundleNames={bundleNamesForEditor}
                              />
                            </div>
                            {heldBar(`c:${charId}:${key}`)}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* ── Scene Data / Unused Section ── */}
      {unusedCount > 0 && (
        <>
          <div className="border-t border-border/50 my-1" />
          <div className="space-y-2.5">
            <button
              onClick={() => setUnusedCollapsed(!unusedCollapsed)}
              className="w-full flex items-center justify-between text-left py-1"
            >
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                {t('placeholder.sceneData', { count: unusedCount })}
              </span>
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                className={`size-4 text-muted-foreground transition-transform duration-200 ${unusedCollapsed ? '-rotate-90' : ''}`}
              />
            </button>

            {!unusedCollapsed && (
              <div className="space-y-2.5">
                {extraGeneralKeys.map((key) => (
                  <div key={key} data-scene-data={key}>
                    <div className="flex items-center gap-2">
                      <span
                        className="text-xs font-mono text-muted-foreground/70 shrink-0 min-w-0 truncate max-w-[8rem]"
                        title={key}
                      >
                        {key}
                      </span>
                      <input
                        type="text"
                        value={getCellValue(key, 'general')}
                        onFocus={() => {
                          focusedInputRef.current = `g:${key}`
                        }}
                        onBlur={() => {
                          focusedInputRef.current = null
                        }}
                        onChange={(e) =>
                          handleCellChange('general', key, e.target.value)
                        }
                        className="flex-1 h-8 rounded-lg border border-dashed border-border bg-input/20 px-2.5 text-sm font-mono placeholder:text-muted-foreground/40 focus:border-primary/50 focus:ring-1 focus:ring-primary/20 focus:outline-none transition-all min-w-0"
                        placeholder={t('scene.valueFor', { key })}
                      />
                      <button
                        onClick={() => handleRemoveGeneralKey(key)}
                        className="text-muted-foreground/50 hover:text-destructive transition-colors p-1 rounded shrink-0"
                        title={t('common.delete')}
                      >
                        <HugeiconsIcon
                          icon={Cancel01Icon}
                          className="size-3.5"
                        />
                      </button>
                    </div>
                    {heldBar(`g:${key}`)}
                  </div>
                ))}

                {addingSceneData ? (
                  <div className="flex items-center gap-2">
                    <Input
                      value={newSceneDataKey}
                      onChange={(e) => setNewSceneDataKey(e.target.value)}
                      placeholder={t('common.name')}
                      className="h-8 text-sm w-32 font-mono"
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleAddSceneDataKey()
                        if (e.key === 'Escape') {
                          setAddingSceneData(false)
                          setNewSceneDataKey('')
                        }
                      }}
                    />
                    <Button
                      size="xs"
                      onClick={handleAddSceneDataKey}
                      disabled={!newSceneDataKey.trim()}
                    >
                      {t('common.add')}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setAddingSceneData(false)
                        setNewSceneDataKey('')
                      }}
                    >
                      {t('common.cancel')}
                    </Button>
                  </div>
                ) : (
                  <button
                    onClick={() => setAddingSceneData(true)}
                    className="flex items-center gap-1 text-xs text-muted-foreground/50 hover:text-muted-foreground transition-colors py-1 px-2 rounded-lg border border-dashed border-border/50 hover:border-border"
                  >
                    <HugeiconsIcon icon={Add01Icon} className="size-3.5" />
                    {t('placeholder.addData')}
                  </button>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* ── Prompt Preview ── */}
      {getPrompts && (
        <>
          <div className="border-t border-border/50 my-1" />
          <div ref={previewRef}>
            <button
              onClick={() => setPreviewOpen(!previewOpen)}
              className="w-full flex items-center justify-between text-left py-1"
            >
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                {t('placeholder.promptPreview')}
              </span>
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                className={`size-4 text-muted-foreground transition-transform duration-200 ${previewOpen ? '' : '-rotate-90'}`}
              />
            </button>

            {previewOpen && resolvedPrompts && (
              <div className="mt-2 space-y-3">
                <div>
                  <div className="text-[11px] text-muted-foreground/60 mb-1">
                    {t('placeholder.generalPrompt')}
                  </div>
                  <pre className="text-xs font-mono bg-secondary/30 rounded-lg p-3 whitespace-pre-wrap break-words text-foreground/80 max-h-48 overflow-y-auto">
                    {resolvedPrompts.general || (
                      <span className="text-muted-foreground/40 italic">
                        {t('placeholder.empty')}
                      </span>
                    )}
                  </pre>
                </div>

                {resolvedPrompts.negative && (
                  <div>
                    <div className="text-[11px] text-muted-foreground/60 mb-1">
                      {t('placeholder.negativePrompt')}
                    </div>
                    <pre className="text-xs font-mono bg-secondary/30 rounded-lg p-3 whitespace-pre-wrap break-words text-foreground/80 max-h-48 overflow-y-auto">
                      {resolvedPrompts.negative}
                    </pre>
                  </div>
                )}

                {resolvedPrompts.characters.map((char) => (
                  <div key={char.name}>
                    <div className="text-[11px] text-muted-foreground/60 mb-1">
                      {char.name}
                    </div>
                    <pre className="text-xs font-mono bg-secondary/30 rounded-lg p-3 whitespace-pre-wrap break-words text-foreground/80 max-h-48 overflow-y-auto">
                      {char.prompt || (
                        <span className="text-muted-foreground/40 italic">
                          {t('placeholder.empty')}
                        </span>
                      )}
                    </pre>
                    {char.negative && (
                      <>
                        <div className="text-[11px] text-muted-foreground/60 mt-2 mb-1">
                          {char.name} {t('placeholder.negativePrompt')}
                        </div>
                        <pre className="text-xs font-mono bg-secondary/30 rounded-lg p-3 whitespace-pre-wrap break-words text-foreground/80 max-h-48 overflow-y-auto">
                          {char.negative}
                        </pre>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
      <ExpandedTextareaDialog
        open={expandTarget !== null}
        onOpenChange={(open) => {
          if (!open) setExpandTarget(null)
        }}
        title={expandTarget ? `@{slot:${expandTarget.key}}` : ''}
        value={
          expandTarget
            ? typeof expandTarget.owner === 'number'
              ? getEffectiveCharValue(expandTarget.key, expandTarget.owner)
              : getCellValue(expandTarget.key, 'general')
            : ''
        }
        onChange={(val) => {
          if (expandTarget)
            handleCellChange(expandTarget.owner, expandTarget.key, val)
        }}
        placeholder={
          expandTarget ? t('scene.valueFor', { key: expandTarget.key }) : ''
        }
      />
      <TagGalleryDialog
        open={tagGalleryOpen}
        onOpenChange={setTagGalleryOpen}
        onInsertTag={handleInsertTagFromGallery}
      />
    </div>
  )
})
