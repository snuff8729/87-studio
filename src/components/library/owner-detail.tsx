import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { Add01Icon, ArrowDown01Icon } from '@hugeicons/core-free-icons'
import { CombinationGrid } from './combination-grid'
import { DefaultHairField } from './default-hair-field'
import { ConditionEditor } from './condition-editor'
import { ItemVariables } from './item-variables'
import { FragmentRow } from './fragment-row'
import { ItemAreasSection, ItemCoverRulesSection } from './item-occlusion'
import { LibraryImagesSection } from './library-images-section'
import { LocalAxes } from './local-axes'
import { useDebouncedSave } from './use-debounced-save'
import { useSerialSave } from './use-serial-save'
import type { AreaOption } from './area-chips'
import type {
  AxisValues,
  Condition,
  CoverRule,
  ItemVariable,
  OutfitEntry,
  PartsAxis,
  PartsItem,
} from '@/lib/character-parts'
import type { LoraEntry } from '@/lib/loras'
import { useSortableOrder } from '@/components/common/sortable-list/use-sortable-order'
import { SortableList } from '@/components/common/sortable-list/sortable-list'
import { AddRowButton } from '@/components/common/sortable-list/add-row'
import {
  applyParts,
  composeParts,
  effectiveAxisValues,
  relevantAxes,
  resolveVarValues,
} from '@/lib/character-parts'
import { AxisSegmented } from '@/components/parts/axis-segmented'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { getProject } from '@/server/functions/projects'
import {
  createFragment,
  reorderFragments,
  updateLibraryCharacter,
  updateOutfitItem,
} from '@/server/functions/library'
import { useBundleNames } from '@/lib/use-bundles'
import { LoraListEditor } from '@/components/loras/lora-list-editor'
import { useDraftSave } from '@/components/loras/use-lora-draft'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export interface OwnerRow {
  id: number
  name: string
  description: string | null
  projectId: number | null
  conditions?: Condition
  areaIds?: Array<number>
  coverRules?: Array<CoverRule>
  variables?: Array<ItemVariable>
  imageCount: number
  thumbnailImageId: number | null
  /** Library character LoRAs */
  loras?: Array<LoraEntry>
  /** Items: 'hair' = hair item (no occlusion section) */
  kind?: 'outfit' | 'hair'
  /** Characters: default hair entry */
  defaultHair?: OutfitEntry | null
  fragments: Array<{
    id: number
    text: string
    conditions: Condition
    areaIds?: Array<number>
  }>
}

/**
 * 2-Tier Progressive-Disclosure detail editor for characters, outfits & hair:
 * - Tier 1 (always shown): Name/Description, Body Areas (outfits) or Default Hair
 *   (characters), and Prompt Fragments.
 * - Tier 2 (quiet "+ Add rule" bar when empty, auto-expanded when configured):
 *   Cover Rules, Variables, Local Axes, Item Condition, Character LoRAs.
 * - Smart Preview: auto-shown when conditions/axes/variables/hair are used,
 *   collapsed behind a toggle for plain static items.
 */
export function OwnerDetail({
  kind,
  row,
  axes,
  areas,
  items = [],
}: {
  kind: 'character' | 'item'
  row: OwnerRow
  axes: Array<PartsAxis>
  areas: Array<AreaOption>
  /** Library items (characters: default hair picker + preview) */
  items?: Array<OwnerRow>
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const bundleNames = useBundleNames()
  const refresh = () => qc.invalidateQueries({ queryKey: ['library'] })

  const [name, setName] = useState(row.name)
  const [description, setDescription] = useState(row.description ?? '')
  const nameRef = useRef(name)
  const descRef = useRef(description)
  const saver = useDebouncedSave()

  const dirtyNameRef = useRef(false)
  const dirtyDescRef = useRef(false)

  useEffect(() => {
    if (dirtyNameRef.current) return
    setName(row.name)
    nameRef.current = row.name
  }, [row.name])
  useEffect(() => {
    if (dirtyDescRef.current) return
    setDescription(row.description ?? '')
    descRef.current = row.description ?? ''
  }, [row.description])

  const { data: project } = useQuery({
    queryKey: ['project', row.projectId],
    queryFn: () => getProject({ data: row.projectId as number }),
    enabled: row.projectId !== null,
  })

  function scheduleSave() {
    const id = row.id
    saver.schedule(async () => {
      const n = nameRef.current.trim()
      const sendName = dirtyNameRef.current && !!n
      const sendDesc = dirtyDescRef.current
      dirtyNameRef.current = false
      dirtyDescRef.current = false
      const payload = {
        id,
        ...(sendDesc ? { description: descRef.current } : {}),
        ...(sendName ? { name: n } : {}),
      }
      if (!sendName && !sendDesc) return
      try {
        if (kind === 'character')
          await updateLibraryCharacter({ data: payload })
        else await updateOutfitItem({ data: payload })
        void refresh()
      } catch {
        toast.error(t('library.saveFailed'))
      }
    })
  }

  const itemCond = useSerialSave<Condition>(
    row.conditions ?? {},
    async (conditions) => {
      await updateOutfitItem({ data: { id: row.id, conditions } })
      await refresh()
    },
    () => toast.error(t('library.saveFailed')),
  )

  // Default hair (characters): draft drives the preview, saved debounced
  const [defaultHair, setDefaultHair] = useDraftSave<OutfitEntry | null>(
    row.defaultHair ?? null,
    async (next) => {
      try {
        await updateLibraryCharacter({
          data: { id: row.id, defaultHair: next },
        })
        await refresh()
      } catch {
        toast.error(t('library.saveFailed'))
      }
    },
  )
  const hairRow =
    kind === 'character' && defaultHair
      ? items.find((i) => i.id === defaultHair.id && i.kind === 'hair')
      : undefined
  const hairItem: PartsItem | null = hairRow
    ? {
        id: hairRow.id,
        kind: 'hair',
        conditions: hairRow.conditions ?? {},
        fragments: hairRow.fragments,
        areaIds: hairRow.areaIds,
        varValues: resolveVarValues(hairRow.variables, defaultHair?.vars),
      }
    : null

  const ownerAxes = axes.filter((a) =>
    kind === 'character'
      ? a.ownerCharacterId === row.id
      : a.ownerItemId === row.id,
  )
  const relevant = useMemo(
    () =>
      relevantAxes(
        axes,
        kind === 'character' ? row.id : null,
        kind === 'item' ? [row.id] : hairItem ? [hairItem.id] : [],
      ),
    [axes, kind, row.id, hairItem?.id],
  )

  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const fragOrder = useSortableOrder(
    row.fragments,
    (f) => f.id,
    async (ids) => {
      await reorderFragments({ data: { ids: ids as Array<number> } })
      await refresh()
    },
    () => toast.error(t('library.failed')),
  )
  const fragments = fragOrder.items.map((f) => ({
    ...f,
    text: drafts[f.id] ?? f.text,
  }))

  async function addFragment() {
    try {
      await createFragment({
        data:
          kind === 'character'
            ? { characterId: row.id, text: '' }
            : { itemId: row.id, text: '' },
      })
      await refresh()
    } catch {
      toast.error(t('library.failed'))
    }
  }

  // ── Tier 2 Progressive Disclosure state (auto-revealed if already configured) ──
  const [revealed, setRevealed] = useState<{
    cover?: boolean
    vars?: boolean
    axes?: boolean
    cond?: boolean
    loras?: boolean
  }>({})

  const showCover =
    kind === 'item' &&
    row.kind !== 'hair' &&
    ((row.coverRules?.length ?? 0) > 0 || !!revealed.cover)
  const showVars =
    kind === 'item' && ((row.variables?.length ?? 0) > 0 || !!revealed.vars)
  const showAxes = ownerAxes.length > 0 || !!revealed.axes
  const showCond =
    kind === 'item' &&
    (Object.keys(itemCond.value).length > 0 || !!revealed.cond)
  const showLoras =
    kind === 'character' && ((row.loras?.length ?? 0) > 0 || !!revealed.loras)

  const hiddenRuleButtons: Array<{
    key: keyof typeof revealed
    label: string
    available: boolean
  }> = (
    [
      {
        key: 'cover',
        label: t('ux.addCoverRules'),
        available: kind === 'item' && row.kind !== 'hair' && !showCover,
      },
      {
        key: 'vars',
        label: t('ux.addVariables'),
        available: kind === 'item' && !showVars,
      },
      {
        key: 'axes',
        label: t('ux.addLocalAxes'),
        available: !showAxes,
      },
      {
        key: 'cond',
        label: t('ux.addItemCondition'),
        available: kind === 'item' && !showCond,
      },
      {
        key: 'loras',
        label: t('ux.addCharLoras'),
        available: kind === 'character' && !showLoras,
      },
    ] as const
  ).filter((b) => b.available)

  // ── Preview ──
  const [previewValues, setPreviewValues] = useState<AxisValues>({})
  const effective = effectiveAxisValues(relevant, [previewValues])
  const composeFor = (values: AxisValues) => {
    const composed = composeParts({
      axes: relevant,
      character: kind === 'character' ? { id: row.id, fragments } : null,
      items:
        kind === 'item'
          ? [
              {
                id: row.id,
                conditions: itemCond.value,
                fragments,
                varValues: resolveVarValues(row.variables, undefined),
              },
            ]
          : [],
      hair: hairItem,
      values,
    })
    return kind === 'character'
      ? applyParts('', { char: composed.char, outfit: '', hair: composed.hair })
      : composed.outfit
  }
  const previewText = composeFor(effective)

  const referenced = new Set<string>(
    fragments.flatMap((f) => Object.keys(f.conditions)),
  )
  if (kind === 'item')
    for (const k of Object.keys(itemCond.value)) referenced.add(k)
  if (hairItem) {
    for (const k of Object.keys(hairItem.conditions)) referenced.add(k)
    for (const f of hairItem.fragments)
      for (const k of Object.keys(f.conditions)) referenced.add(k)
  }
  const referencedAxes = relevant.filter(
    (a) => referenced.has(String(a.id)) && a.values.length > 0,
  )
  const gridAxes = referencedAxes.filter(
    (a) => a.ownerCharacterId === null && a.ownerItemId === null,
  )
  const emptyValues = referencedAxes
    .map(
      (a) => a.values.find((v) => v.id === effective[String(a.id)])?.name ?? '',
    )
    .filter(Boolean)
    .join(' · ')

  const isDynamic =
    referencedAxes.length > 0 ||
    ownerAxes.length > 0 ||
    (row.variables?.length ?? 0) > 0 ||
    !!hairItem ||
    fragments.length > 1
  const [previewExpanded, setPreviewExpanded] = useState(isDynamic)

  return (
    <div className="space-y-5 p-4 md:p-6">
      {/* ── Tier 1: Name & Description ── */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              nameRef.current = e.target.value
              dirtyNameRef.current = true
              scheduleSave()
            }}
            aria-label={t('library.name')}
            placeholder={t('library.namePlaceholder')}
            className="h-10 min-w-0 flex-1 text-base font-medium"
          />
          {row.projectId !== null && (
            <Badge variant="outline" data-project-only>
              {project
                ? t('library.projectOnlyOf', { name: project.name })
                : t('library.projectOnly')}
            </Badge>
          )}
        </div>
        <Textarea
          value={description}
          onChange={(e) => {
            setDescription(e.target.value)
            descRef.current = e.target.value
            dirtyDescRef.current = true
            scheduleSave()
          }}
          aria-label={t('library.description')}
          placeholder={t('library.descriptionPlaceholder')}
          rows={1}
          className="min-h-[2.5rem] text-sm"
        />
      </div>

      {/* ── Tier 1: Body areas (for outfit items) or Default Hair (for characters) ── */}
      {kind === 'item' && row.kind !== 'hair' && (
        <ItemAreasSection
          itemId={row.id}
          areas={areas}
          areaIds={row.areaIds ?? []}
        />
      )}

      {kind === 'character' && (
        <DefaultHairField
          value={defaultHair}
          onChange={setDefaultHair}
          items={items}
          projectId={row.projectId ?? undefined}
        />
      )}

      {/* ── Tier 1: Prompt Fragments ── */}
      <section className="space-y-2">
        <Label className="text-sm text-muted-foreground">
          {t('library.fragments')}
        </Label>
        {row.fragments.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {t('library.noFragments')}
          </p>
        )}
        <SortableList
          ids={fragOrder.ids}
          onReorder={(ids) => fragOrder.reorder(ids)}
        >
          <div className="space-y-2">
            {fragOrder.items.map((f) => (
              <FragmentRow
                key={f.id}
                id={f.id}
                initialText={f.text}
                conditions={f.conditions}
                axes={relevant}
                bundleNames={bundleNames}
                areas={kind === 'item' ? areas : undefined}
                areaIds={f.areaIds}
                varNames={
                  kind === 'item'
                    ? (row.variables ?? []).map((v) => v.name)
                    : []
                }
                hairToken={kind === 'character'}
                onTextChange={(id, text) =>
                  setDrafts((d) => ({ ...d, [id]: text }))
                }
              />
            ))}
          </div>
        </SortableList>
        <AddRowButton
          label={t('library.addFragment')}
          data-add-fragment
          className="max-w-[32rem]"
          onClick={() => void addFragment()}
        />
      </section>

      {/* ── Tier 2: Advanced Rules (only shown when configured or explicitly added) ── */}
      <div className="space-y-4">
        {showCover && (
          <ItemCoverRulesSection
            itemId={row.id}
            areas={areas}
            coverRules={row.coverRules ?? []}
            relevant={relevant}
          />
        )}

        {showVars && (
          <ItemVariables itemId={row.id} variables={row.variables ?? []} />
        )}

        {showAxes && (
          <section className="space-y-2">
            <Label className="text-sm text-muted-foreground">
              {t('library.localAxes')}
            </Label>
            <LocalAxes
              axes={ownerAxes}
              owner={
                kind === 'character'
                  ? { characterId: row.id }
                  : { itemId: row.id }
              }
            />
          </section>
        )}

        {showCond && (
          <section className="space-y-2">
            <Label className="text-sm text-muted-foreground">
              {t('library.itemCondition')}
            </Label>
            <div>
              <ConditionEditor
                condition={itemCond.value}
                axes={relevant}
                onChange={itemCond.commit}
                prefix={t('library.onlyWhen')}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              {t('library.itemConditionHint')}
            </p>
          </section>
        )}

        {showLoras && (
          <LibraryCharacterLoras id={row.id} stored={row.loras ?? []} />
        )}

        {hiddenRuleButtons.length > 0 && (
          <div
            className="flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed border-border/70 bg-card/20 px-3 py-2"
            data-advanced-rules-bar
          >
            <span className="mr-1 text-xs font-medium text-muted-foreground">
              {t('ux.advancedRules')}
            </span>
            {hiddenRuleButtons.map((btn) => (
              <Button
                key={btn.key}
                type="button"
                variant="outline"
                size="xs"
                data-reveal-rule={btn.key}
                onClick={() =>
                  setRevealed((prev) => ({ ...prev, [btn.key]: true }))
                }
                className="h-6 gap-1 border-dashed px-2 text-xs text-muted-foreground hover:text-foreground"
              >
                <HugeiconsIcon icon={Add01Icon} className="size-3" />
                {btn.label}
              </Button>
            ))}
          </div>
        )}
      </div>

      {/* ── Smart Combination Grid & Preview ── */}
      {gridAxes.length > 0 && (
        <CombinationGrid
          axes={gridAxes}
          effective={effective}
          isEmpty={(pick) =>
            !composeFor(effectiveAxisValues(relevant, [previewValues, pick]))
          }
          onPick={(pick) => {
            setPreviewExpanded(true)
            setPreviewValues((p) => ({ ...p, ...pick }))
          }}
        />
      )}

      <section className="rounded-xl border border-border bg-card/40">
        <button
          type="button"
          onClick={() => setPreviewExpanded((o) => !o)}
          aria-expanded={previewExpanded}
          className="flex h-10 w-full items-center gap-1.5 px-3 text-left text-sm font-medium transition-colors hover:bg-accent/40"
        >
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            className={cn(
              'size-4 text-muted-foreground transition-transform',
              !previewExpanded && '-rotate-90',
            )}
          />
          <span>{t('ux.previewToggle')}</span>
          {!previewExpanded && previewText && (
            <span className="min-w-0 flex-1 truncate pl-2 font-mono text-xs font-normal text-muted-foreground">
              {previewText}
            </span>
          )}
        </button>
        {previewExpanded && (
          <div className="space-y-3 border-t border-border/60 p-3">
            <p className="text-xs text-muted-foreground">
              {t('library.previewHint')}
            </p>
            <div className="space-y-2">
              {relevant.map((axis) => (
                <AxisSegmented
                  key={axis.id}
                  axis={axis}
                  value={effective[String(axis.id)] ?? null}
                  defaultBadge
                  onChange={(v) =>
                    setPreviewValues((p) => {
                      const next = { ...p }
                      if (v === null) delete next[String(axis.id)]
                      else next[String(axis.id)] = v
                      return next
                    })
                  }
                />
              ))}
            </div>
            <div
              data-preview-output
              className="min-h-10 whitespace-pre-wrap break-words rounded-md border border-border bg-background px-3 py-2 font-mono text-sm"
            >
              {previewText || (
                <span className="text-muted-foreground" data-preview-empty>
                  {emptyValues
                    ? t(
                        kind === 'character'
                          ? 'library.previewEmptyChar'
                          : 'library.previewEmptyItem',
                        { values: emptyValues },
                      )
                    : t('library.previewEmpty')}
                </span>
              )}
            </div>
          </div>
        )}
      </section>

      <LibraryImagesSection
        kind={kind}
        id={row.id}
        imageCount={row.imageCount}
        thumbnailImageId={row.thumbnailImageId}
      />
    </div>
  )
}

/** Library character "LoRAs": followed by every linked slot / Quick character. */
function LibraryCharacterLoras({
  id,
  stored,
}: {
  id: number
  stored: Array<LoraEntry>
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [value, setValue] = useDraftSave(stored, async (loras) => {
    try {
      await updateLibraryCharacter({ data: { id, loras } })
      await qc.invalidateQueries({ queryKey: ['library'] })
    } catch {
      toast.error(t('loras.saveFailed'))
    }
  })
  return (
    <LoraListEditor
      value={value}
      onChange={setValue}
      section="character"
      label={t('loras.characterTitle')}
    />
  )
}
