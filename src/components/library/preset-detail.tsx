import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useDebouncedSave } from './use-debounced-save'
import { useSerialSave } from './use-serial-save'
import { LibraryImagesSection } from './library-images-section'
import type { OwnerRow } from './owner-detail'
import type {
  AxisValues,
  OutfitEntry,
  PartsAxis,
  PartsItem,
} from '@/lib/character-parts'
import {
  applyParts,
  composeParts,
  effectiveAxisValues,
  relevantAxes,
  resolveVarValues,
} from '@/lib/character-parts'
import { splitHair } from '@/lib/hair'
import { AxisSegmented } from '@/components/parts/axis-segmented'
import { isHairItem } from '@/components/parts/hair-picker'
import { OutfitItemsEditor } from '@/components/parts/outfit-items-editor'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { updatePreset } from '@/server/functions/library'
import { useTranslation } from '@/lib/i18n'

interface PresetRow {
  id: number
  name: string
  description: string | null
  entries: Array<OutfitEntry>
  imageCount: number
  thumbnailImageId: number | null
}

/**
 * Preset (코디) detail:
 * - Name, description
 * - Hair + ordered outfit layers with real-time Covered / Partly covered / Empty badges
 * - Live Outfit Simulator (test across global/local axes & optional test character)
 * - Images linked to this preset
 */
export function PresetDetail({
  preset,
  items,
  characters = [],
  axes = [],
  areas,
}: {
  preset: PresetRow
  items: Array<OwnerRow & { thumbnailPath?: string | null }>
  characters?: Array<OwnerRow>
  axes?: Array<PartsAxis>
  areas?: Array<{ id: number; name: string; parentId: number | null }>
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [name, setName] = useState(preset.name)
  const [description, setDescription] = useState(preset.description ?? '')
  const [testCharId, setTestCharId] = useState<number | null>(null)
  const [previewValues, setPreviewValues] = useState<AxisValues>({})
  const saver = useDebouncedSave()
  const refresh = () => qc.invalidateQueries({ queryKey: ['library'] })

  function scheduleSave(nextName: string, nextDesc: string) {
    saver.schedule(async () => {
      try {
        await updatePreset({
          data: {
            id: preset.id,
            description: nextDesc,
            ...(nextName.trim() ? { name: nextName.trim() } : {}),
          },
        })
        void refresh()
      } catch {
        toast.error(t('library.saveFailed'))
      }
    })
  }

  const entries = useSerialSave<Array<OutfitEntry>>(
    preset.entries,
    async (next) => {
      await updatePreset({ data: { id: preset.id, itemIds: next } })
      await refresh()
    },
    () => toast.error(t('library.saveFailed')),
  )

  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const isHair = (id: number) => {
    const it = byId.get(id)
    return !!it && isHairItem(it)
  }

  const { hair: presetHair, outfit: outfitEntries } = useMemo(
    () => splitHair(entries.value, isHair),
    [entries.value, byId],
  )
  const testChar =
    testCharId != null
      ? characters.find((c) => c.id === testCharId) ?? null
      : null
  const effectiveHairEntry = presetHair ?? testChar?.defaultHair ?? null

  const relevant = useMemo(() => {
    const ids = [
      ...(effectiveHairEntry ? [effectiveHairEntry.id] : []),
      ...outfitEntries.map((e) => e.id),
    ]
    return relevantAxes(axes, testChar?.id ?? null, ids)
  }, [axes, testChar?.id, effectiveHairEntry?.id, outfitEntries])

  const effective = useMemo(
    () => effectiveAxisValues(relevant, [previewValues]),
    [relevant, previewValues],
  )

  const simulation = useMemo(() => {
    const toPartsItem = (entry: OutfitEntry): PartsItem | null => {
      const row = byId.get(entry.id)
      if (!row) return null
      return {
        id: row.id,
        kind: row.kind,
        conditions: row.conditions ?? {},
        fragments: row.fragments,
        areaIds: row.areaIds,
        coverRules: row.coverRules,
        varValues: resolveVarValues(row.variables, entry.vars),
      }
    }
    const hairPart = effectiveHairEntry ? toPartsItem(effectiveHairEntry) : null
    const outfitParts = outfitEntries
      .map(toPartsItem)
      .filter((x): x is PartsItem => x !== null)

    return composeParts({
      axes: relevant,
      character: testChar
        ? { id: testChar.id, fragments: testChar.fragments }
        : null,
      items: outfitParts,
      hair: hairPart,
      values: effective,
      areas: areas?.map((a) => ({ id: a.id, parentId: a.parentId })),
    })
  }, [byId, effectiveHairEntry, outfitEntries, relevant, testChar, effective, areas])

  const covered: Record<number, string> = {}
  for (const h of simulation.hidden) {
    covered[h.itemId] = h.coveredBy
      .map((id) => byId.get(id)?.name)
      .filter(Boolean)
      .join(', ')
  }
  const partial: Record<number, Array<{ text: string; by: string }>> = {}
  for (const p of simulation.partial) {
    const row = byId.get(p.itemId)
    partial[p.itemId] = p.details.map((d) => ({
      text:
        row?.fragments.find((f) => f.id === d.fragmentId)?.text.trim() ??
        `#${d.fragmentId}`,
      by: d.coveredBy
        .map((id) => byId.get(id)?.name)
        .filter(Boolean)
        .join(', '),
    }))
  }
  const activeAxisNames = relevant
    .filter((a) => a.ownerCharacterId === null && a.ownerItemId === null)
    .map(
      (a) => a.values.find((v) => v.id === effective[String(a.id)])?.name ?? '',
    )
    .filter(Boolean)
    .join(' · ')

  const simulatedPrompt = applyParts('', {
    char: simulation.char,
    outfit: simulation.outfit,
    hair: simulation.hair,
  })
  const hiddenNames = simulation.hidden
    .map((h) => byId.get(h.itemId)?.name)
    .filter(Boolean)
    .join(', ')
  const partialNames = simulation.partial
    .map((p) => byId.get(p.itemId)?.name)
    .filter(Boolean)
    .join(', ')

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="space-y-2">
        <Input
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            scheduleSave(e.target.value, description)
          }}
          aria-label={t('library.name')}
          placeholder={t('library.namePlaceholder')}
          className="h-10 text-base font-medium"
        />
        <Textarea
          value={description}
          onChange={(e) => {
            setDescription(e.target.value)
            scheduleSave(name, e.target.value)
          }}
          aria-label={t('library.description')}
          placeholder={t('library.descriptionPlaceholder')}
          rows={1}
          className="min-h-[2.5rem] text-sm"
        />
      </div>

      <section className="space-y-2">
        <Label className="text-sm text-muted-foreground">
          {t('library.presetItems')}
        </Label>
        <OutfitItemsEditor
          entries={entries.value}
          onChange={(next) => entries.commit(() => next)}
          items={items}
          areas={areas}
          showPresetMenu={false}
          hairHint={t('parts.hairHintPreset')}
          covered={covered}
          partial={partial}
          empty={{ ids: simulation.emptyItemIds, values: activeAxisNames }}
        />
      </section>

      {/* Live Dress-Up & Occlusion Simulator */}
      {entries.value.length > 0 && (
        <section
          className="space-y-3 rounded-xl border border-border bg-card/40 p-3"
          data-preset-simulator
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <Label className="text-sm">{t('ux.presetSimTitle')}</Label>
              <p className="text-xs text-muted-foreground">
                {t('ux.presetSimHint')}
              </p>
            </div>
            {characters.length > 0 && (
              <Select
                value={testCharId != null ? String(testCharId) : '__none__'}
                onValueChange={(v) =>
                  setTestCharId(v === '__none__' ? null : Number(v))
                }
              >
                <SelectTrigger
                  className="h-8 w-44 text-xs"
                  aria-label={t('ux.presetSimTestChar')}
                >
                  <SelectValue placeholder={t('ux.presetSimNoChar')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">
                    {t('ux.presetSimNoChar')}
                  </SelectItem>
                  {characters.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {relevant.length > 0 && (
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
          )}

          <div
            data-preview-output
            className="min-h-10 whitespace-pre-wrap break-words rounded-md border border-border bg-background px-3 py-2 font-mono text-sm"
          >
            {simulatedPrompt || (
              <span className="text-muted-foreground">
                {t('library.previewEmpty')}
              </span>
            )}
          </div>

          {(hiddenNames || partialNames) && (
            <div className="space-y-0.5 text-xs text-muted-foreground">
              {hiddenNames && (
                <p>{t('ux.presetSimCoveredNote', { items: hiddenNames })}</p>
              )}
              {partialNames && (
                <p>{t('ux.presetSimPartialNote', { items: partialNames })}</p>
              )}
            </div>
          )}
        </section>
      )}

      <LibraryImagesSection
        kind="preset"
        id={preset.id}
        imageCount={preset.imageCount}
        thumbnailImageId={preset.thumbnailImageId}
      />
    </div>
  )
}
