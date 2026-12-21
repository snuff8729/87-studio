import { HugeiconsIcon } from '@hugeicons/react'
import { Add01Icon, Cancel01Icon } from '@hugeicons/core-free-icons'
import type { StyleEngine, StyleParams } from '@/lib/style-bundles'
import { useComfySamplers } from '@/components/comfy/use-comfy'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Slider } from '@/components/ui/slider'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  ParamLabel,
  RESOLUTION_PRESETS,
  SAMPLER_OPTIONS,
  SCHEDULER_OPTIONS,
} from '@/components/workspace/parameter-popover'
import { useTranslation } from '@/lib/i18n'

/**
 * Progressive-disclosure generation settings stored in a style:
 * Only overridden items render full controls; unset items stay quiet as
 * compact "+ Add" pills so simple prompt-only styles aren't buried under
 * empty sliders.
 */
export function StyleSettingsForm({
  value,
  onChange,
  engine,
}: {
  value: StyleParams
  onChange: (next: StyleParams) => void
  engine: StyleEngine
}) {
  const { t } = useTranslation()
  const patch = (p: Partial<StyleParams>) => onChange({ ...value, ...p })
  const clear = (...keys: Array<keyof StyleParams>) => {
    const next = { ...value }
    for (const k of keys) delete next[k]
    onChange(next)
  }
  const unset = '—'
  const comfy = engine === 'comfyui'
  const comfyLists = useComfySamplers(comfy).data ?? null
  const comfyOptions = (list: Array<string> | undefined, current?: string) => {
    const items = [...(list ?? [])]
    if (current && !items.includes(current)) items.unshift(current)
    return items.map((o) => ({ value: o, label: o }))
  }
  const samplerFields: Array<{
    key: 'sampler' | 'scheduler' | 'comfySampler' | 'comfyScheduler'
    label: string
    options: ReadonlyArray<{ value: string; label: string }>
    attr: Record<string, string>
  }> = comfy
    ? [
        {
          key: 'comfySampler',
          label: t('params.sampler'),
          options: comfyOptions(comfyLists?.samplers, value.comfySampler),
          attr: { 'data-style-sampler': '' },
        },
        {
          key: 'comfyScheduler',
          label: t('params.scheduler'),
          options: comfyOptions(comfyLists?.schedulers, value.comfyScheduler),
          attr: { 'data-style-scheduler': '' },
        },
      ]
    : [
        {
          key: 'sampler',
          label: t('params.sampler'),
          options: SAMPLER_OPTIONS,
          attr: { 'data-style-sampler': '' },
        },
        {
          key: 'scheduler',
          label: t('params.scheduler'),
          options: SCHEDULER_OPTIONS,
          attr: { 'data-style-scheduler': '' },
        },
      ]

  const w = value.width
  const h = value.height
  const hasRes = w != null || h != null
  const hasSteps = value.steps != null
  const hasScale = value.scale != null
  const hasRescale = value.cfgRescale != null
  const hasSampler = comfy
    ? value.comfySampler != null || value.comfyScheduler != null
    : value.sampler != null || value.scheduler != null

  const activePreset =
    w != null && h != null
      ? RESOLUTION_PRESETS.find((p) => p.w === w && p.h === h)
      : undefined

  const clearBtn = (keys: Array<keyof StyleParams>) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('bundles.styleClear')}
          data-style-clear={keys[0]}
          onClick={() => clear(...keys)}
        >
          <HugeiconsIcon icon={Cancel01Icon} className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{t('bundles.styleClear')}</TooltipContent>
    </Tooltip>
  )

  const addPills: Array<{
    id: string
    label: string
    show: boolean
    onAdd: () => void
  }> = [
    {
      id: 'resolution',
      label: t('params.resolution'),
      show: !hasRes,
      onAdd: () => patch({ width: 832, height: 1216 }),
    },
    {
      id: 'steps',
      label: t('params.steps'),
      show: !hasSteps,
      onAdd: () => patch({ steps: 28 }),
    },
    {
      id: 'scale',
      label: t('params.scale'),
      show: !hasScale,
      onAdd: () => patch({ scale: 5 }),
    },
    {
      id: 'cfgRescale',
      label: t('params.cfgRescale'),
      show: !hasRescale,
      onAdd: () => patch({ cfgRescale: 0 }),
    },
    {
      id: 'sampler',
      label: `${t('params.sampler')} / ${t('params.scheduler')}`,
      show: !hasSampler,
      onAdd: () =>
        comfy
          ? patch({
              comfySampler: comfyLists?.samplers[0] ?? 'euler_ancestral',
              comfyScheduler: comfyLists?.schedulers[0] ?? 'normal',
            })
          : patch({
              sampler: 'k_euler_ancestral',
              scheduler: 'native',
            }),
    },
  ].filter((p) => p.show)

  const anyActive = hasRes || hasSteps || hasScale || hasRescale || hasSampler

  return (
    <div className="space-y-3" data-style-settings>
      {anyActive && (
        <div className="space-y-3 rounded-lg border border-border/70 bg-card/40 p-3">
          {hasRes && (
            <section className="space-y-2">
              <ParamLabel
                name="resolution"
                label={t('params.resolution')}
                value={w != null && h != null ? `${w} × ${h}` : unset}
                trailing={clearBtn(['width', 'height'])}
              />
              <div className="grid grid-cols-[1fr_1fr_1.2fr] gap-2">
                <Input
                  type="number"
                  min={64}
                  max={1856}
                  step={64}
                  value={w != null ? String(w) : ''}
                  placeholder={t('params.width')}
                  aria-label={t('params.width')}
                  data-style-width
                  onChange={(e) =>
                    e.target.value === ''
                      ? clear('width')
                      : patch({ width: Number(e.target.value) })
                  }
                  className="h-8 text-sm tabular-nums"
                />
                <Input
                  type="number"
                  min={64}
                  max={2624}
                  step={64}
                  value={h != null ? String(h) : ''}
                  placeholder={t('params.height')}
                  aria-label={t('params.height')}
                  data-style-height
                  onChange={(e) =>
                    e.target.value === ''
                      ? clear('height')
                      : patch({ height: Number(e.target.value) })
                  }
                  className="h-8 text-sm tabular-nums"
                />
                <Select
                  value={activePreset?.key ?? ''}
                  onValueChange={(key) => {
                    const p = RESOLUTION_PRESETS.find((x) => x.key === key)
                    if (p) patch({ width: p.w, height: p.h })
                  }}
                >
                  <SelectTrigger className="h-8 text-sm" aria-label="Preset">
                    <SelectValue placeholder={t('bundles.styleCustomSize')} />
                  </SelectTrigger>
                  <SelectContent>
                    {RESOLUTION_PRESETS.map((p) => (
                      <SelectItem key={p.key} value={p.key}>
                        {t(`params.${p.key}` as any)} · {p.w}×{p.h}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </section>
          )}

          {hasSteps && (
            <div className="space-y-2">
              <ParamLabel
                name="steps"
                label={t('params.steps')}
                value={value.steps}
                trailing={clearBtn(['steps'])}
              />
              <Slider
                min={1}
                max={50}
                step={1}
                value={[value.steps ?? 28]}
                onValueChange={([v]) => patch({ steps: v })}
              />
            </div>
          )}

          {hasScale && (
            <div className="space-y-2">
              <ParamLabel
                name="scale"
                label={t('params.scale')}
                value={value.scale}
                trailing={clearBtn(['scale'])}
              />
              <Slider
                min={0}
                max={20}
                step={0.1}
                value={[value.scale ?? 5]}
                onValueChange={([v]) =>
                  patch({ scale: Math.round(v * 10) / 10 })
                }
              />
            </div>
          )}

          {hasRescale && (
            <div className="space-y-2">
              <ParamLabel
                name="cfgRescale"
                label={t('params.cfgRescale')}
                value={value.cfgRescale}
                trailing={clearBtn(['cfgRescale'])}
              />
              <Slider
                min={0}
                max={1}
                step={0.01}
                value={[value.cfgRescale ?? 0]}
                onValueChange={([v]) =>
                  patch({ cfgRescale: Math.round(v * 100) / 100 })
                }
              />
            </div>
          )}

          {hasSampler && (
            <section className="space-y-2">
              <div className="grid grid-cols-2 gap-3">
                {samplerFields.map((f) => {
                  const current = value[f.key]
                  return (
                    <div key={f.key} className="min-w-0 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <Label className="text-sm">{f.label}</Label>
                        {current != null && clearBtn([f.key])}
                      </div>
                      <Select
                        value={current ?? ''}
                        disabled={f.options.length === 0}
                        onValueChange={(v) => patch({ [f.key]: v })}
                      >
                        <SelectTrigger className="h-8 w-full text-sm" {...f.attr}>
                          <SelectValue placeholder={unset} />
                        </SelectTrigger>
                        <SelectContent>
                          {f.options.map((o) => (
                            <SelectItem key={o.value} value={o.value}>
                              {o.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )
                })}
              </div>
              {comfy && !comfyLists && (
                <p
                  className="text-xs text-muted-foreground"
                  data-style-comfy-no-samplers
                >
                  {t('params.comfyNoSamplers')}
                </p>
              )}
            </section>
          )}
        </div>
      )}

      {!anyActive && (
        <p className="text-xs text-muted-foreground">
          {t('ux.styleSettingsNone')}
        </p>
      )}

      {addPills.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {addPills.map((pill) => (
            <Button
              key={pill.id}
              type="button"
              variant="outline"
              size="xs"
              data-style-add-param={pill.id}
              onClick={pill.onAdd}
              className="h-7 gap-1 border-dashed text-xs text-muted-foreground hover:text-foreground"
            >
              <HugeiconsIcon icon={Add01Icon} className="size-3" />
              {pill.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}
