import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowDown01Icon,
  PaintBrush02Icon,
  PuzzleIcon,
  RotateLeft01Icon,
  Tick02Icon,
  ViewIcon,
} from '@hugeicons/core-free-icons'
import type { AxisValues, PartsAxis } from '@/lib/character-parts'
import type { LoraEntry } from '@/lib/loras'
import type { StyleChoice } from '@/lib/styles'
import type { StyleEngine } from '@/lib/style-bundles'
import { parseLoraOff, parseLoras } from '@/lib/loras'
import { parseSceneStyle } from '@/lib/styles'
import { LoraListEditor, LoraRow } from '@/components/loras/lora-list-editor'
import { useDraftSave } from '@/components/loras/use-lora-draft'
import { StyleChoicePicker } from '@/components/styles/style-choice-picker'
import { StyleThumb } from '@/components/styles/style-thumb'
import { useStyleMap, useStyleSummary } from '@/components/styles/use-styles'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import {
  updateSceneLoras,
  updateSceneStyle,
} from '@/server/functions/project-scenes'

type SceneLoraDraft = { loras: Array<LoraEntry>; loraOff: Array<string> }

/**
 * Compact 1-2 row bar at the top of SceneView replacing separate Style,
 * Global Axes, LoRAs, and Preview sections.
 * Follows design-rules.md §0.4: quiet when following project defaults,
 * highlighted (`bg-primary/15`) only when overridden for this scene.
 */
export function SceneContextBar({
  sceneId,
  storedStyle,
  projectStyle,
  engine,
  globalAxes,
  sceneAxes,
  onSceneAxisChange,
  showPartsControls,
  projectLoras,
  storedLoras,
  storedOff,
  showLoras,
  previewOpen,
  onTogglePreview,
  onSaved,
}: {
  sceneId: number
  storedStyle: string | null | undefined
  projectStyle: StyleChoice
  engine: StyleEngine
  globalAxes: Array<PartsAxis>
  sceneAxes: AxisValues
  onSceneAxisChange: (axisId: number, valueId: number) => void
  showPartsControls: boolean
  projectLoras: Array<LoraEntry>
  storedLoras: string | null | undefined
  storedOff: string | null | undefined
  showLoras: boolean
  previewOpen: boolean
  onTogglePreview: () => void
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const styleSummary = useStyleSummary()
  const styleMap = useStyleMap()

  // ── Scene style state ──
  const [styleOpen, setStyleOpen] = useState(false)
  const [styleResetKey, setStyleResetKey] = useState(0)
  const serverStyle = useMemo(() => parseSceneStyle(storedStyle), [storedStyle])
  const [styleDraft, setStyleDraft] = useDraftSave<StyleChoice | null>(
    serverStyle,
    async (v) => {
      try {
        await updateSceneStyle({ data: { sceneId, style: v } })
        onSaved()
      } catch {
        toast.error(t('styleChoice.saveFailed'))
      }
    },
  )
  const ownStyle = styleDraft !== null
  const effectiveStyle = styleDraft ?? projectStyle
  const styleText = styleSummary(effectiveStyle) || t('styleChoice.none')
  const firstStyleThumb =
    effectiveStyle.mode !== 'none' && effectiveStyle.ids[0] != null
      ? styleMap.get(effectiveStyle.ids[0])?.thumbUrl
      : null

  // ── Scene LoRA state ──
  const [loraOpen, setLoraOpen] = useState(false)
  const serverLoras = useMemo<SceneLoraDraft>(
    () => ({
      loras: parseLoras(storedLoras),
      loraOff: parseLoraOff(storedOff),
    }),
    [storedLoras, storedOff],
  )
  const [loraDraft, setLoraDraft] = useDraftSave(serverLoras, async (v) => {
    try {
      await updateSceneLoras({
        data: { sceneId, loras: v.loras, loraOff: v.loraOff },
      })
      onSaved()
    } catch {
      toast.error(t('loras.saveFailed'))
    }
  })
  const offSet = new Set(loraDraft.loraOff)
  const appliedLoraCount =
    projectLoras.filter((l) => !offSet.has(l.name)).length +
    loraDraft.loras.length
  const loraModified = loraDraft.loras.length > 0 || loraDraft.loraOff.length > 0

  function toggleProjectLoraOff(name: string) {
    const next = offSet.has(name)
      ? loraDraft.loraOff.filter((n) => n !== name)
      : [...loraDraft.loraOff, name]
    setLoraDraft({ ...loraDraft, loraOff: next })
  }

  return (
    <section
      className="flex shrink-0 flex-wrap items-center gap-1.5 border-b bg-card/20 px-3 py-2"
      data-scene-context-bar
    >
      {/* 1. Scene Style Chip */}
      <Popover open={styleOpen} onOpenChange={setStyleOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-scene-style={ownStyle ? 'scene' : 'follow'}
            data-scene-style-change
            title={
              ownStyle
                ? styleText
                : t('styleChoice.followProject', { value: styleText })
            }
            className={cn(
              'inline-flex h-7 max-w-[15rem] items-center gap-1.5 rounded-md border px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
              ownStyle
                ? 'border-primary/40 bg-primary/15 text-foreground'
                : 'border-border/70 bg-background/60 text-muted-foreground hover:bg-accent/60 hover:text-foreground',
            )}
          >
            {firstStyleThumb ? (
              <StyleThumb url={firstStyleThumb} className="size-4 rounded-sm" />
            ) : (
              <HugeiconsIcon
                icon={PaintBrush02Icon}
                className="size-3.5 shrink-0 opacity-70"
              />
            )}
            <span className="shrink-0 opacity-75">
              {t('ux.sceneContextStyle')}:
            </span>
            <span
              className={cn(
                'min-w-0 truncate',
                ownStyle && 'font-medium text-primary',
              )}
              data-scene-style-value
            >
              {styleText}
            </span>
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              className="size-3 shrink-0 opacity-60"
            />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[min(20rem,calc(100vw-1rem))] space-y-3 p-3"
          data-block-shortcuts
          data-scene-style-popover
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {t('styleChoice.sceneHint')}
            </span>
            {ownStyle && (
              <span
                className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary"
                data-scene-style-own
              >
                {t('styleChoice.sceneOnly')}
              </span>
            )}
          </div>
          <StyleChoicePicker
            key={styleResetKey}
            value={effectiveStyle}
            onChange={(next, { explicit }) => {
              if (!explicit && !ownStyle) return
              setStyleDraft(next)
            }}
            engine={engine}
          />
          <Button
            variant="outline"
            size="xs"
            className="w-full"
            disabled={!ownStyle}
            onClick={() => {
              setStyleDraft(null)
              setStyleResetKey((k) => k + 1)
            }}
            data-scene-style-reset
          >
            <HugeiconsIcon icon={RotateLeft01Icon} data-icon="inline-start" />
            {t('styleChoice.backToProject')}
          </Button>
        </PopoverContent>
      </Popover>

      {/* 2. Global Axes Chips (View, Framing, ...) */}
      {showPartsControls &&
        globalAxes.map((axis) => {
          const defaultVal = axis.values[0]
          const currentId = sceneAxes[String(axis.id)] ?? defaultVal?.id
          const currentVal =
            axis.values.find((v) => v.id === currentId) ?? defaultVal
          const isNonDefault =
            defaultVal != null &&
            currentVal != null &&
            currentVal.id !== defaultVal.id
          return (
            <AxisChip
              key={axis.id}
              axis={axis}
              currentId={currentVal?.id ?? null}
              currentName={currentVal?.name ?? '—'}
              isNonDefault={isNonDefault}
              onChange={(valId) => onSceneAxisChange(axis.id, valId)}
            />
          )
        })}

      {/* 3. Scene LoRAs Chip */}
      {showLoras && (
        <Popover open={loraOpen} onOpenChange={setLoraOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-scene-loras
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                loraModified
                  ? 'border-primary/40 bg-primary/15 text-foreground'
                  : 'border-border/70 bg-background/60 text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              )}
            >
              <HugeiconsIcon
                icon={PuzzleIcon}
                className="size-3.5 shrink-0 opacity-70"
              />
              <span>{t('ux.sceneContextLoras')}</span>
              {appliedLoraCount > 0 && (
                <span
                  className={cn(
                    'tabular-nums font-medium',
                    loraModified ? 'text-primary' : 'text-foreground',
                  )}
                >
                  {appliedLoraCount}
                </span>
              )}
              <HugeiconsIcon
                icon={ArrowDown01Icon}
                className="size-3 shrink-0 opacity-60"
              />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="max-h-[70vh] w-[min(24rem,calc(100vw-1rem))] space-y-4 overflow-y-auto p-3"
            data-block-shortcuts
          >
            {engine === 'nai' && (
              <p className="text-xs text-muted-foreground" data-lora-nai-note>
                {t('loras.naiOnly')}
              </p>
            )}
            {projectLoras.length > 0 && (
              <div className="space-y-2" data-lora-section="scene-project">
                <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  {t('loras.fromProject')}
                </div>
                <div
                  className={cn('space-y-1.5', engine === 'nai' && 'opacity-60')}
                >
                  {projectLoras.map((entry) => {
                    const isOff = offSet.has(entry.name)
                    return (
                      <LoraRow
                        key={entry.name}
                        entry={entry}
                        dimmed={isOff}
                        trailing={
                          <button
                            type="button"
                            aria-pressed={isOff}
                            onClick={() => toggleProjectLoraOff(entry.name)}
                            data-lora-off={entry.name}
                            className={cn(
                              'h-7 shrink-0 rounded-md border px-2 text-xs transition-colors',
                              isOff
                                ? 'border-primary/40 bg-primary/15 text-foreground'
                                : 'border-border text-muted-foreground hover:text-foreground',
                            )}
                          >
                            {t('loras.offInScene')}
                          </button>
                        }
                      />
                    )
                  })}
                </div>
              </div>
            )}
            <LoraListEditor
              value={loraDraft.loras}
              onChange={(loras) => setLoraDraft({ ...loraDraft, loras })}
              section="scene"
              engine={engine}
              hideNaiNote
              label={
                projectLoras.length > 0
                  ? t('loras.sceneOwn')
                  : t('loras.sceneTitle')
              }
            />
          </PopoverContent>
        </Popover>
      )}

      {/* 4. Final Prompt Preview Toggle */}
      <Button
        type="button"
        variant={previewOpen ? 'secondary' : 'ghost'}
        size="xs"
        onClick={onTogglePreview}
        aria-expanded={previewOpen}
        className={cn(
          'ml-auto h-7 gap-1 px-2 text-xs',
          previewOpen
            ? 'bg-primary/15 text-primary hover:bg-primary/20'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <HugeiconsIcon icon={ViewIcon} className="size-3.5" />
        {t('ux.sceneContextPreview')}
      </Button>
    </section>
  )
}

function AxisChip({
  axis,
  currentId,
  currentName,
  isNonDefault,
  onChange,
}: {
  axis: PartsAxis
  currentId: number | null
  currentName: string
  isNonDefault: boolean
  onChange: (valueId: number) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-scene-axis-chip={axis.id}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            isNonDefault
              ? 'border-primary/40 bg-primary/15 text-foreground'
              : 'border-border/70 bg-background/60 text-muted-foreground hover:bg-accent/60 hover:text-foreground',
          )}
        >
          <span className="opacity-75">{axis.name}:</span>
          <span
            className={cn(isNonDefault && 'font-medium text-primary')}
          >
            {currentName}
          </span>
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            className="size-3 shrink-0 opacity-60"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-44 p-1" data-block-shortcuts>
        <div className="space-y-0.5">
          {axis.values.map((v, i) => {
            const active = v.id === currentId
            return (
              <button
                key={v.id}
                type="button"
                onClick={() => {
                  onChange(v.id)
                  setOpen(false)
                }}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                  active
                    ? 'bg-primary/15 font-medium text-primary'
                    : 'hover:bg-accent',
                )}
              >
                <span className="min-w-0 flex-1 truncate">{v.name}</span>
                {i === 0 && (
                  <span className="text-[10px] text-muted-foreground">
                    default
                  </span>
                )}
                {active && (
                  <HugeiconsIcon
                    icon={Tick02Icon}
                    className="size-3.5 shrink-0"
                  />
                )}
              </button>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}
