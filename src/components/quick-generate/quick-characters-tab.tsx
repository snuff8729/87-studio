import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowDown01Icon,
  InformationCircleIcon,
} from '@hugeicons/core-free-icons'
import type { CharacterEntry, QuickGenerateState } from './types'
import type {
  CharacterPatch,
  LibraryCharacterOption,
} from '@/components/characters/characters-editor'
import type { PartsAxis } from '@/lib/character-parts'
import type { QuickPartsFields } from '@/lib/quick-parts'
import { CharactersEditor } from '@/components/characters/characters-editor'
import {
  CharacterPartsView,
  PartsPromptHint,
} from '@/components/workspace/character-parts-panel'
import { AxisSegmented } from '@/components/parts/axis-segmented'
import { CharacterLorasField } from '@/components/loras/character-loras-field'
import { AI_POSITION } from '@/lib/character-positions'
import { summarizeEmptyItems } from '@/lib/character-parts'
import { hairIsEmpty } from '@/lib/hair'
import {
  buildQuickPromptInput,
  quickCharHasParts,
  setAxisValue,
} from '@/lib/quick-parts'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { getLibrary } from '@/server/functions/library'
import { previewQuickPrompts } from '@/server/functions/quick-generation'

export type PartsPatch = CharacterPatch & QuickPartsFields

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms)
    return () => clearTimeout(id)
  }, [value, ms])
  return v
}

function valueName(axis: PartsAxis, id: number | undefined) {
  return axis.values.find((v) => v.id === id)?.name
}

export function QuickCharactersTab({
  state,
  addCharacter,
  addCharacterFromLibrary,
  duplicateCharacter,
  moveCharacter,
  reorderCharacters,
  removeCharacter,
  updateCharacter,
  setGlobalAxis,
  positions,
  engine,
}: {
  state: QuickGenerateState
  addCharacter: () => string
  addCharacterFromLibrary: (libChar: LibraryCharacterOption) => string
  duplicateCharacter: (id: string) => string | undefined
  moveCharacter: (id: string, direction: -1 | 1) => void
  reorderCharacters: (ids: Array<string>) => void
  removeCharacter: (id: string) => void
  updateCharacter: (id: string, patch: PartsPatch) => void
  setGlobalAxis: (axisId: number, valueId: number) => void
  positions: { aspect: number } | false
  /** Generation engine (ComfyUI shows a note above Position) */
  engine?: 'nai' | 'comfyui'
}) {
  const { t } = useTranslation()
  const { characters } = state
  const anyParts = characters.some(quickCharHasParts)
  const library = useQuery({
    queryKey: ['library', null],
    queryFn: () => getLibrary({ data: { projectId: null } }),
    staleTime: 0,
    refetchOnWindowFocus: 'always',
  })
  const items = useMemo(
    () =>
      characters.map((c) => {
        const libChar =
          c.libraryCharacterId != null
            ? library.data?.characters.find(
                (x) => x.id === c.libraryCharacterId,
              )
            : undefined
        return {
          ...c,
          position: c.position ?? AI_POSITION,
          loraCount: libChar
            ? (libChar.loras?.length ?? 0)
            : (c.loras?.length ?? 0),
          hasParts: quickCharHasParts(c),
        }
      }),
    [characters, library.data?.characters],
  )
  const globalAxes = useMemo(
    () =>
      (library.data?.axes ?? []).filter(
        (a) => a.ownerCharacterId === null && a.ownerItemId === null,
      ),
    [library.data?.axes],
  )

  // Final composed prompts (debounced; also drives the badges)
  const input = useDebounced(
    JSON.stringify(
      buildQuickPromptInput({
        generalPrompt: state.generalPrompt,
        negativePrompt: state.negativePrompt,
        characters,
        globalAxisValues: state.globalAxisValues,
      }),
    ),
    300,
  )
  const preview = useQuery({
    queryKey: ['quick-parts-preview', input, library.dataUpdatedAt],
    queryFn: () =>
      previewQuickPrompts({
        data: JSON.parse(input) as Parameters<
          typeof previewQuickPrompts
        >[0]['data'],
      }),
    enabled: anyParts && !!library.data,
    placeholderData: (prev) => prev,
  })

  return (
    <div className="space-y-3">
      {anyParts && globalAxes.length > 0 && (
        <div
          className="space-y-1.5 rounded-lg border border-border/60 bg-card/40 p-2.5"
          data-testid="quick-global-axes"
        >
          <div className="text-xs font-medium text-muted-foreground">
            {t('quickParts.globalAxes')}
          </div>
          {globalAxes.map((axis) => (
            <AxisSegmented
              key={axis.id}
              axis={axis}
              value={
                state.globalAxisValues?.[String(axis.id)] ??
                axis.values[0]?.id ??
                null
              }
              onChange={(v) => v !== null && setGlobalAxis(axis.id, v)}
              defaultBadge
            />
          ))}
        </div>
      )}
      <CharactersEditor
        characters={items}
        positions={positions}
        engine={engine}
        onAdd={addCharacter}
        onAddFromLibrary={addCharacterFromLibrary}
        libraryCharacters={library.data?.characters ?? []}
        onUpdate={updateCharacter}
        onDuplicate={duplicateCharacter}
        onMove={moveCharacter}
        onReorder={reorderCharacters}
        onDelete={removeCharacter}
        renderParts={(c) => {
          const index = characters.findIndex((x) => x.id === c.id)
          if (index < 0) return null
          return (
            <QuickPartsCard
              character={characters[index]}
              resolved={preview.data?.characterPrompts[index]}
              loading={anyParts && !preview.data}
              globalAxes={globalAxes}
              items={library.data?.items ?? []}
              onChange={(patch) => updateCharacter(c.id, patch)}
            />
          )
        }}
        renderLoras={(c) => {
          const x = characters.find((e) => e.id === c.id)
          if (!x) return null
          const libId = x.libraryCharacterId ?? null
          const libChar =
            libId !== null
              ? library.data?.characters.find((e) => e.id === libId)
              : undefined
          // A deleted library character is ignored: own LoRAs apply again
          const linked =
            libId !== null && (!library.data || libChar)
              ? { id: libId, loras: libChar?.loras ?? [] }
              : undefined
          return (
            <CharacterLorasField
              linked={linked}
              value={x.loras ?? []}
              onChange={(loras) =>
                updateCharacter(c.id, {
                  loras: loras.length > 0 ? loras : undefined,
                })
              }
              engine={engine}
            />
          )
        }}
        renderPromptHint={(c) => {
          const x = characters.find((e) => e.id === c.id)
          return x && quickCharHasParts(x) ? <PartsPromptHint /> : null
        }}
      />
    </div>
  )
}

type Resolved = Awaited<
  ReturnType<typeof previewQuickPrompts>
>['characterPrompts'][number]

function QuickPartsCard({
  character,
  resolved,
  loading,
  globalAxes,
  items,
  onChange,
}: {
  character: CharacterEntry
  resolved: Resolved | undefined
  loading: boolean
  globalAxes: Array<PartsAxis>
  items: Array<{
    id: number
    name: string
    fragments?: Array<{ id: number; text: string }>
  }>
  onChange: (patch: QuickPartsFields) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(true)
  const hasParts = quickCharHasParts(character)

  const nameOf = (id: number) => items.find((i) => i.id === id)?.name
  const covered: Record<number, string> = {}
  for (const h of resolved?.hiddenItems ?? [])
    covered[h.itemId] = h.coveredBy.map(nameOf).filter(Boolean).join(', ')
  const partial: Record<number, Array<{ text: string; by: string }>> = {}
  for (const p of resolved?.partialItems ?? []) {
    const item = items.find((i) => i.id === p.itemId)
    partial[p.itemId] = p.details.map((d) => ({
      text:
        item?.fragments?.find((f) => f.id === d.fragmentId)?.text.trim() ??
        `#${d.fragmentId}`,
      by: d.coveredBy.map(nameOf).filter(Boolean).join(', '),
    }))
  }
  const hiddenIds = (resolved?.hiddenItems ?? []).map((h) => h.itemId)
  const summary = summarizeEmptyItems(
    (resolved?.outfitEntries ?? []).map((e) => e.id),
    hiddenIds,
    resolved?.emptyItemIds ?? [],
  )
  // The resolved hair gets the same "Empty" badge / line as outfit items
  const hairId = resolved?.hairEntry?.id
  const emptyIds =
    hairId != null &&
    hairIsEmpty(hairId, hiddenIds, resolved?.emptyItemIds ?? [])
      ? [hairId, ...summary.emptyIds]
      : summary.emptyIds
  const listed = summary.allEmpty
    ? emptyIds.filter((id) => id === hairId)
    : emptyIds
  const values = globalAxes
    .map((a) => valueName(a, resolved?.axisValues?.[String(a.id)]))
    .filter(Boolean)
    .join(' · ')
  const emptyLines: Array<string> = []
  if (resolved?.charEmpty)
    emptyLines.push(t('quickParts.charEmptyLine', { name: character.name }))
  if (summary.allEmpty)
    emptyLines.push(t('quickParts.outfitAllEmpty', { name: character.name }))
  if (listed.length > 0)
    emptyLines.push(
      t('quickParts.emptyItemsLine', {
        name: character.name,
        items: listed.map(nameOf).filter(Boolean).join(', '),
        values,
      }),
    )

  return (
    <CharacterPartsView
      slotName={character.name}
      state={{
        libraryCharacterId: character.libraryCharacterId ?? null,
        outfitItemIds: character.outfit ?? [],
        axisValues: character.axisValues ?? {},
      }}
      onLink={(id) => onChange({ libraryCharacterId: id })}
      onOutfit={(outfit) => onChange({ outfit })}
      onAxis={(axisId, v) =>
        onChange({ axisValues: setAxisValue(character.axisValues, axisId, v) })
      }
      outfitDecor={{
        covered,
        partial,
        empty: { ids: emptyIds, values },
      }}
    >
      {hasParts && (
        <div className="space-y-2" data-testid="quick-parts-preview">
          {emptyLines.length > 0 && (
            <div
              className="space-y-0.5 text-xs text-muted-foreground"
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
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className={cn(
                'size-4 transition-transform',
                !open && '-rotate-90',
              )}
            />
            {t('quickParts.preview')}
          </button>
          {open && (
            <pre
              className="max-h-40 overflow-y-auto rounded bg-secondary/30 p-2 font-mono text-xs break-words whitespace-pre-wrap"
              data-testid="quick-parts-preview-text"
            >
              {loading ? (
                <span className="text-muted-foreground">
                  {t('common.loading')}
                </span>
              ) : (
                resolved?.prompt || (
                  <span className="text-muted-foreground">
                    {t('sceneParts.emptyPrompt')}
                  </span>
                )
              )}
            </pre>
          )}
        </div>
      )}
    </CharacterPartsView>
  )
}
