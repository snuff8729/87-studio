import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { usePendingSave } from './pending-saves'
import {
  CharacterPartsPanel,
  PartsPromptHint,
  slotHasParts,
} from './character-parts-panel'
import type {
  CharacterPatch,
  LibraryCharacterOption,
} from '@/components/characters/characters-editor'
import type { PositionSpec } from '@/lib/character-positions'
import type { Appearance } from '@/lib/scene-characters'
import type { SavedEcho } from '@/lib/agent/sync-draft'
import { CharactersEditor } from '@/components/characters/characters-editor'
import { Segmented } from '@/components/common/segmented'
import { ExternalChangeBar } from '@/components/common/external-change-bar'
import { dropStaleEchoes, sameValue, syncFields } from '@/lib/agent/sync-draft'
import {
  hasAgentChange,
  settledAgentSeq,
  targetIs,
} from '@/lib/agent/agent-change-log'
import { Label } from '@/components/ui/label'
import { WorkspaceCharacterLoras } from '@/components/loras/character-loras-field'
import { parseLoras } from '@/lib/loras'
import { getLibrary } from '@/server/functions/library'
import { parseAppearance } from '@/lib/scene-characters'
import { duplicateName, nextCharacterName } from '@/lib/characters'
import { useTranslation } from '@/lib/i18n'
import { AI_POSITION, parsePositionSpec } from '@/lib/character-positions'
import {
  createCharacter,
  deleteCharacter,
  duplicateCharacter,
  moveCharacter,
  reorderCharacters,
  updateCharacter,
} from '@/server/functions/characters'

interface ProjectCharacter {
  id: number
  name: string
  charPrompt: string
  charNegative: string
  slotIndex: number | null
  libraryCharacterId: number | null
  outfitItemIds: string | null
  axisValues: string | null
  /** Stored JSON PositionSpec (NULL = ai) */
  position: string | null
  /** 'all' | 'selected' */
  appearance?: string | null
  /** Stored JSON LoraEntry[] (used while not linked to a library character) */
  loras?: string | null
}

interface Draft {
  name: string
  prompt: string
  negative: string
  position: PositionSpec
}

const SAVE_DELAY_MS = 1000

type DraftField = keyof Draft

function serverDraft(c: ProjectCharacter): Draft {
  return {
    name: c.name,
    prompt: c.charPrompt,
    negative: c.charNegative,
    position: parsePositionSpec(c.position) ?? AI_POSITION,
  }
}

/**
 * Workspace Chars tab: edits are kept as local drafts and saved debounced
 * (flushed by Generate through the pending-saves registry).
 */
export function CharactersPanel({
  projectId,
  characters,
  positions,
  appearsIn,
  engine,
}: {
  projectId: number
  characters: Array<ProjectCharacter>
  positions: { aspect: number } | false
  /** Generation engine (ComfyUI shows a note above Position) */
  engine?: 'nai' | 'comfyui'
  /** Scenes each "Only selected scenes" character appears in */
  appearsIn?: Record<number, number>
}) {
  const router = useRouter()
  const { t } = useTranslation()
  // Same query as the parts panel (library character LoRAs for linked slots)
  const { data: library } = useQuery({
    queryKey: ['library', projectId],
    queryFn: () => getLibrary({ data: { projectId } }),
  })
  const [drafts, setDrafts] = useState<Record<number, Draft | undefined>>({})
  const draftsRef = useRef(drafts)
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pendingIdRef = useRef<number | null>(null)
  const inFlightRef = useRef<Promise<void>>(Promise.resolve())
  const charactersRef = useRef(characters)
  charactersRef.current = characters

  // Editor protection (outside/agent changes), per character and field:
  // the server values each draft was last synced with (or last sent), which
  // fields were typed into during the current focus, and fields held because
  // the server changed while the user was typing (not saved until [Load] /
  // keep mine)
  const lastServerRef = useRef<Record<number, Draft | undefined>>({})
  // Fields saved here whose refetch may still show the pre-save value
  const echoesRef = useRef<Record<number, Map<string, SavedEcho> | undefined>>(
    {},
  )
  // Agent changes already in each character's baseline (only a newer one
  // can hold a field; anything else is our own save coming back)
  const agentSeqRef = useRef<Record<number, number | undefined>>({})
  const focusedRef = useRef(false)
  const typedRef = useRef<Record<number, Set<DraftField> | undefined>>({})
  const [held, setHeld] = useState<
    Record<number, Array<DraftField> | undefined>
  >({})
  const heldRef = useRef(held)
  heldRef.current = held
  function setHeldNow(next: Record<number, Array<DraftField> | undefined>) {
    heldRef.current = next
    setHeld(next)
  }

  function setDraftsNow(next: Record<number, Draft | undefined>) {
    draftsRef.current = next
    setDrafts(next)
  }

  function dropDraft(id: number) {
    if (!(id in draftsRef.current)) return
    const rest = { ...draftsRef.current }
    delete rest[id]
    setDraftsNow(rest)
    delete lastServerRef.current[id]
    delete echoesRef.current[id]
    delete agentSeqRef.current[id]
  }

  async function save(id: number, draft: Draft) {
    // Only the fields changed here (not held ones), so an outside change to
    // another field is not written back
    const last = lastServerRef.current[id]
    const holding = heldRef.current[id] ?? []
    const changed = (k: DraftField) =>
      !holding.includes(k) && (!last || !sameValue(draft[k], last[k]))
    const writes: Partial<Draft> = {
      ...(changed('name') && draft.name.trim() ? { name: draft.name } : {}),
      ...(changed('prompt') && { prompt: draft.prompt }),
      ...(changed('negative') && { negative: draft.negative }),
      ...(changed('position') && { position: draft.position }),
    }
    try {
      await updateCharacter({
        data: {
          id,
          // An empty name would leave an unlabeled chip: keep the stored one
          ...(changed('name') && draft.name.trim() ? { name: draft.name } : {}),
          ...(changed('prompt') && { charPrompt: draft.prompt }),
          ...(changed('negative') && { charNegative: draft.negative }),
          ...(changed('position') && { position: draft.position }),
        },
      })
      // The baseline moves only now that the save landed; a refetch from
      // before it (old values) is not an outside change
      const cur = lastServerRef.current[id]
      if (cur) {
        const echoes = new Map(echoesRef.current[id] ?? [])
        for (const [k, v] of Object.entries(writes)) {
          const before = cur[k as DraftField]
          if (!sameValue(before, v)) echoes.set(k, { before, saved: v })
        }
        echoesRef.current[id] = echoes
        lastServerRef.current[id] = { ...cur, ...writes }
      }
      await router.invalidate()
      // Keep the draft when it changed again while this save was running,
      // or while the name is blank (restored on blur instead)
      if (
        draftsRef.current[id] === draft &&
        pendingIdRef.current !== id &&
        draft.name.trim() &&
        !heldRef.current[id]?.length
      ) {
        dropDraft(id)
      }
    } catch {
      toast.error(t('workspace.characterSaveFailed'))
      // Let the next flush (Generate) retry this edit
      if (pendingIdRef.current === null && draftsRef.current[id]) {
        pendingIdRef.current = id
      }
    }
  }

  function flush(): Promise<void> {
    clearTimeout(timerRef.current)
    timerRef.current = undefined
    const id = pendingIdRef.current
    pendingIdRef.current = null
    if (id === null) return inFlightRef.current
    const draft = draftsRef.current[id]
    if (!draft) return inFlightRef.current
    const run = save(id, draft)
    inFlightRef.current = Promise.all([inFlightRef.current, run]).then(() => {})
    return run
  }

  usePendingSave({ flush })

  // Outside (agent) changes to a character with a local draft: per field,
  // take the new value unless the user is typing in that field
  useEffect(() => {
    let nextDrafts: Record<number, Draft | undefined> | null = null
    let nextHeld: Record<number, Array<DraftField> | undefined> | null = null
    for (const c of characters) {
      const draft = draftsRef.current[c.id]
      const last = lastServerRef.current[c.id]
      if (!draft || !last) continue
      const fresh = dropStaleEchoes(
        serverDraft(c),
        last,
        echoesRef.current[c.id] ?? new Map(),
      )
      echoesRef.current[c.id] = fresh.echoes
      const server = fresh.server
      if (sameValue(server, last)) continue
      const typed = typedRef.current[c.id]
      const now = Date.now()
      const seen = agentSeqRef.current[c.id] ?? settledAgentSeq(now)
      const outside = hasAgentChange(targetIs('character', c.id), seen, now)
      agentSeqRef.current[c.id] = Math.max(seen, settledAgentSeq(now))
      const r = syncFields<Draft>({
        server,
        lastServer: last,
        draft,
        focused: () => focusedRef.current,
        outside: () => outside,
        dirty: (k) =>
          !sameValue(draft[k as DraftField], last[k as DraftField]) ||
          (typed?.has(k as DraftField) ?? false),
      })
      lastServerRef.current[c.id] = r.lastServer
      if (r.adopted.length > 0) {
        nextDrafts = { ...(nextDrafts ?? draftsRef.current), [c.id]: r.draft }
      }
      const prevHeld = heldRef.current[c.id] ?? []
      const holding = [
        ...prevHeld.filter(
          (k) => !r.adopted.includes(k) && !sameValue(draft[k], server[k]),
        ),
        ...r.conflicts.filter((k) => !prevHeld.includes(k)),
      ]
      if (!sameValue(holding, prevHeld)) {
        nextHeld = { ...(nextHeld ?? heldRef.current), [c.id]: holding }
      }
    }
    if (nextDrafts) setDraftsNow(nextDrafts)
    if (nextHeld) setHeldNow(nextHeld)
  }, [characters])

  function loadHeld(id: number) {
    const draft = draftsRef.current[id]
    const last = lastServerRef.current[id]
    const holding = heldRef.current[id] ?? []
    setHeldNow({ ...heldRef.current, [id]: [] })
    if (!draft || !last) return
    const next = { ...draft }
    for (const k of holding) (next as Record<string, unknown>)[k] = last[k]
    setDraftsNow({ ...draftsRef.current, [id]: next })
  }

  function keepHeld(id: number) {
    setHeldNow({ ...heldRef.current, [id]: [] })
    pendingIdRef.current = id
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => void flush(), SAVE_DELAY_MS)
  }

  // Unmount: save a pending edit instead of dropping it
  const flushRef = useRef(flush)
  flushRef.current = flush
  useEffect(() => {
    return () => {
      void flushRef.current()
    }
  }, [])

  async function handleAppearance(id: number, appearance: Appearance) {
    try {
      await updateCharacter({ data: { id, appearance } })
      await router.invalidate()
    } catch {
      toast.error(t('sceneCast.saveFailed'))
    }
  }

  function handleUpdate(id: number, patch: CharacterPatch) {
    // Another character's pending edit is saved before switching targets
    if (pendingIdRef.current !== null && pendingIdRef.current !== id) {
      void flush()
    }
    const base =
      draftsRef.current[id] ??
      (() => {
        const c = charactersRef.current.find((ch) => ch.id === id)
        return c
          ? {
              name: c.name,
              prompt: c.charPrompt,
              negative: c.charNegative,
              position: parsePositionSpec(c.position) ?? AI_POSITION,
            }
          : null
      })()
    if (!base) return
    if (!lastServerRef.current[id]) {
      const c = charactersRef.current.find((ch) => ch.id === id)
      if (c) lastServerRef.current[id] = serverDraft(c)
      agentSeqRef.current[id] = settledAgentSeq()
    }
    if (focusedRef.current) {
      const typed = (typedRef.current[id] ??= new Set())
      for (const k of Object.keys(patch) as Array<DraftField>) typed.add(k)
    }
    setDraftsNow({
      ...draftsRef.current,
      [id]: {
        name: patch.name ?? base.name,
        prompt: patch.prompt ?? base.prompt,
        negative: patch.negative ?? base.negative,
        position: patch.position ?? base.position,
      },
    })
    pendingIdRef.current = id
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => void flush(), SAVE_DELAY_MS)
  }

  /** Blank names fall back to the stored one once the field loses focus. */
  function handleNameBlur(id: number) {
    const draft = draftsRef.current[id]
    if (!draft || draft.name.trim()) return
    const stored = charactersRef.current.find((c) => c.id === id)
    if (stored) handleUpdate(id, { name: stored.name })
  }

  async function handleAdd() {
    try {
      await flush()
      const result = await createCharacter({
        data: {
          projectId,
          name: nextCharacterName(characters.map((c) => c.name)),
        },
      })
      void router.invalidate()
      return result.id
    } catch {
      toast.error(t('workspace.addCharacterFailed'))
      return undefined
    }
  }

  async function handleAddFromLibrary(libChar: LibraryCharacterOption) {
    try {
      await flush()
      const taken = characters.map((c) => c.name)
      const name = taken.includes(libChar.name)
        ? duplicateName(libChar.name, taken)
        : libChar.name
      const result = await createCharacter({
        data: { projectId, name },
      })
      await updateCharacter({
        data: { id: result.id, libraryCharacterId: libChar.id },
      })
      void router.invalidate()
      return result.id
    } catch {
      toast.error(t('workspace.addCharacterFailed'))
      return undefined
    }
  }

  async function handleDuplicate(id: number) {
    const source = characters.find((c) => c.id === id)
    if (!source) return undefined
    try {
      await flush()
      const draftName = draftsRef.current[id]?.name
      const copy = await duplicateCharacter({
        data: {
          id,
          name: duplicateName(
            draftName?.trim() || source.name,
            characters.map((c) => c.name),
          ),
        },
      })
      void router.invalidate()
      return copy.id
    } catch {
      toast.error(t('workspace.addCharacterFailed'))
      return undefined
    }
  }

  async function handleMove(id: number, direction: -1 | 1) {
    try {
      await flush()
      await moveCharacter({ data: { id, direction } })
      await router.invalidate()
    } catch {
      toast.error(t('workspace.characterSaveFailed'))
    }
  }

  async function handleReorder(ids: Array<number>) {
    try {
      await flush()
      await reorderCharacters({ data: { ids } })
      await router.invalidate()
    } catch {
      toast.error(t('workspace.characterSaveFailed'))
    }
  }

  async function handleDelete(id: number) {
    const name = characters.find((c) => c.id === id)?.name ?? ''
    // A pending edit of the deleted character must not be saved afterwards
    if (pendingIdRef.current === id) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
      pendingIdRef.current = null
    }
    dropDraft(id)
    try {
      await deleteCharacter({ data: id })
      toast.success(t('workspace.characterDeleted', { name }))
      await router.invalidate()
    } catch {
      toast.error(t('workspace.deleteCharacterFailed'))
    }
  }

  const items = useMemo(
    () =>
      characters.map((c) => {
        const d = drafts[c.id]
        const libChar =
          c.libraryCharacterId != null
            ? library?.characters.find((x) => x.id === c.libraryCharacterId)
            : undefined
        const loraCount = libChar
          ? (libChar.loras?.length ?? 0)
          : parseLoras(c.loras).length
        return {
          id: c.id,
          name: d?.name ?? c.name,
          prompt: d?.prompt ?? c.charPrompt,
          negative: d?.negative ?? c.charNegative,
          position: d?.position ?? parsePositionSpec(c.position) ?? AI_POSITION,
          appearance: parseAppearance(c.appearance),
          loraCount,
          hasParts: slotHasParts(c),
        }
      }),
    [characters, drafts, library],
  )

  return (
    <div
      className="contents"
      onFocus={() => {
        focusedRef.current = true
      }}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null
        if (next && e.currentTarget.contains(next)) return
        focusedRef.current = false
        typedRef.current = {}
      }}
    >
      <CharactersEditor
        characters={items}
        onAdd={handleAdd}
        onAddFromLibrary={handleAddFromLibrary}
        libraryCharacters={library?.characters ?? []}
        onUpdate={handleUpdate}
        onNameBlur={handleNameBlur}
        onDuplicate={handleDuplicate}
        onMove={handleMove}
        onReorder={handleReorder}
        onDelete={handleDelete}
        slots
        renderParts={(c) => {
          const slot = characters.find((x) => x.id === c.id)
          return slot ? (
            <CharacterPartsPanel
              projectId={projectId}
              slotId={slot.id}
              slotName={c.name}
              slot={slot}
            />
          ) : null
        }}
        renderAppearance={(c) => {
          const slot = characters.find((x) => x.id === c.id)
          if (!slot) return null
          const appearance = parseAppearance(slot.appearance)
          return (
            <div className="space-y-1.5" data-character-appearance>
              <Label className="text-sm text-muted-foreground uppercase tracking-wider">
                {t('sceneCast.appearance')}
              </Label>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Segmented
                  value={appearance}
                  label={t('sceneCast.appearance')}
                  onChange={(v) => void handleAppearance(slot.id, v)}
                  options={[
                    { value: 'all', label: t('sceneCast.allScenes') },
                    { value: 'selected', label: t('sceneCast.selectedScenes') },
                  ]}
                />
                {appearance === 'selected' && appearsIn && (
                  <span
                    className="text-xs text-muted-foreground"
                    data-appears-in
                  >
                    {t('sceneCast.appearsIn', {
                      count: appearsIn[slot.id] ?? 0,
                    })}
                  </span>
                )}
              </div>
            </div>
          )
        }}
        renderLoras={(c) => {
          const slot = characters.find((x) => x.id === c.id)
          if (!slot) return null
          const libChar =
            slot.libraryCharacterId != null
              ? library?.characters.find(
                  (x) => x.id === slot.libraryCharacterId,
                )
              : undefined
          const linked =
            slot.libraryCharacterId != null && (!library || libChar)
              ? {
                  id: slot.libraryCharacterId,
                  loras: libChar?.loras ?? [],
                  projectId: libChar?.projectId ?? null,
                }
              : undefined
          return (
            <WorkspaceCharacterLoras
              key={slot.id}
              stored={parseLoras(slot.loras)}
              linked={linked}
              engine={engine}
              save={async (loras) => {
                await updateCharacter({ data: { id: slot.id, loras } })
                await router.invalidate()
              }}
            />
          )
        }}
        renderPromptHint={(c) => {
          const slot = characters.find((x) => x.id === c.id)
          const hint = slot && slotHasParts(slot) ? <PartsPromptHint /> : null
          if (!held[c.id]?.length) return hint
          return (
            <>
              <ExternalChangeBar
                onLoad={() => loadHeld(c.id)}
                onKeep={() => keepHeld(c.id)}
              />
              {hint}
            </>
          )
        }}
        positions={positions}
        engine={engine}
      />
    </div>
  )
}
