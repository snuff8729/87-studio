import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon } from '@hugeicons/core-free-icons'
import type { ReactNode } from 'react'
import type { StyleFollowKey, StyleParams } from '@/lib/style-bundles'
import type { InputPin } from '@/lib/comfy-types'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Slider } from '@/components/ui/slider'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { useTranslation } from '@/lib/i18n'
import {
  DEFAULT_NAI_MODEL,
  NAI_MODELS,
  isDdimSampler,
  isVarietyPlusOn,
  supportsDecrisp,
  supportsSmea,
  supportsVarietyPlus,
} from '@/lib/nai-models'
import { normalizeStyleFollow, styleItemValue } from '@/lib/style-bundles'
import { DEFAULT_FILENAME_TEMPLATE } from '@/server/services/download'
import { Segmented } from '@/components/common/segmented'
import {
  COMFY_WORKFLOWS_KEY,
  useComfySamplers,
} from '@/components/comfy/use-comfy'
import {
  IssueList,
  WorkflowStatusBadge,
} from '@/components/comfy/workflow-status-badge'
import { useSelectedWorkflow } from '@/components/comfy/comfy-generate'
import { LoraListEditor, LoraRow } from '@/components/loras/lora-list-editor'
import { sanitizeLoras } from '@/lib/loras'
import { paramsEngine, sanitizeStyleChoice } from '@/lib/styles'
import { StyleChoicePicker } from '@/components/styles/style-choice-picker'
import { useStyleMap } from '@/components/styles/use-styles'
import { PostprocessSummary } from '@/components/postprocess/postprocess-controls'
import type { AssetPostprocessConfig } from '@/lib/postprocess'

// --- Resolution presets ---
export const RESOLUTION_PRESETS = [
  { key: 'portrait' as const, w: 832, h: 1216 },
  { key: 'landscape' as const, w: 1216, h: 832 },
  { key: 'square' as const, w: 1024, h: 1024 },
  { key: 'wide' as const, w: 1472, h: 832 },
  { key: 'tall' as const, w: 832, h: 1472 },
] as const

// --- Param label with tooltip ---
const PARAM_HELP: Record<string, string> = {
  model: 'params.modelHelp',
  resolution: 'params.resolutionHelp',
  steps: 'params.stepsHelp',
  scale: 'params.scaleHelp',
  cfgRescale: 'params.cfgRescaleHelp',
  sampler: 'params.samplerHelp',
  scheduler: 'params.schedulerHelp',
  ucPreset: 'params.ucPresetHelp',
  seed: 'params.seedHelp',
  smea: 'params.smeaHelp',
  smeaDyn: 'params.smeaDynHelp',
  varietyPlus: 'params.varietyPlusHelp',
  decrisp: 'params.decrispHelp',
  randomResolution: 'params.randomResolutionHelp',
}

export const SAMPLER_OPTIONS = [
  { value: 'k_euler_ancestral', label: 'Euler A' },
  { value: 'k_euler', label: 'Euler' },
  { value: 'k_dpmpp_2s_ancestral', label: 'DPM++ 2S A' },
  { value: 'k_dpmpp_2m', label: 'DPM++ 2M' },
  { value: 'k_dpmpp_sde', label: 'DPM++ SDE' },
  { value: 'ddim_v3', label: 'DDIM v3' },
] as const

export const SCHEDULER_OPTIONS = [
  { value: 'native', label: 'Native' },
  { value: 'karras', label: 'Karras' },
  { value: 'exponential', label: 'Exponential' },
  { value: 'polyexponential', label: 'Polyexponential' },
] as const

export function ParamLabel({
  name,
  label,
  value,
  trailing,
}: {
  name: string
  label: string
  value?: string | number
  /** Extra control right before the value (e.g. the Style switch) */
  trailing?: ReactNode
}) {
  const { t } = useTranslation()
  const helpKey = PARAM_HELP[name]
  const help = helpKey ? t(helpKey as any) : undefined
  const labelEl = (
    <div className="flex items-center justify-between">
      {help ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Label className="text-sm cursor-help border-b border-dashed border-muted-foreground/40">
              {label}
            </Label>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-52">
            <p className="text-sm">{help}</p>
          </TooltipContent>
        </Tooltip>
      ) : (
        <Label className="text-sm">{label}</Label>
      )}
      {(value !== undefined || trailing) && (
        <span className="flex items-center gap-2">
          {trailing}
          {value !== undefined && (
            <span
              className="text-xs tabular-nums text-muted-foreground"
              data-param-value={name}
            >
              {value}
            </span>
          )}
        </span>
      )}
    </div>
  )
  return labelEl
}

function ToggleRow({
  id,
  name,
  label,
  checked,
  disabled,
  onChange,
}: {
  id: string
  name: string
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <div className={cn('flex items-center gap-2', disabled && 'opacity-50')}>
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(v) => onChange(v === true)}
      />
      <ParamLabel name={name} label={label} />
    </div>
  )
}

/** ComfyUI: an item whose 87 input pin isn't wired in the workflow (spec §2.4). Value is kept. */
function UnusedInWorkflow({
  unused,
  name,
  children,
}: {
  unused: boolean
  name: string
  children: ReactNode
}) {
  const { t } = useTranslation()
  if (!unused) return <>{children}</>
  return (
    <div
      data-testid="param-unused"
      data-param={name}
      title={t('params.comfyUnused')}
    >
      <div className="opacity-50">{children}</div>
      <p className="mt-1 text-[11px] text-muted-foreground">
        {t('params.comfyUnused')}
      </p>
    </div>
  )
}

/** Select value for "keep the workflow's own value" (comfySampler/Scheduler unset) */
const WORKFLOW_VALUE = '__workflow__'

const STATUS_DOT: Record<string, string> = {
  ok: 'bg-emerald-400',
  missingFile: 'bg-destructive',
}

// --- Shared form ---
export interface ParameterFormProps {
  localParams: Record<string, unknown>
  set: (key: string, value: unknown) => void
  /** LoRA section title: project LoRAs (workspace) or Quick Generate LoRAs */
  loraScope?: 'project' | 'quick'
  /** Characters / scenes / scene styles carry LoRAs (no-87-LoRA-node warning; the chosen style is counted here) */
  hasOtherLoras?: boolean
  /** Current asset postprocess config (optional summary section) */
  postprocessConfig?: AssetPostprocessConfig
  onOpenPostprocess?: () => void
}

export function ParameterForm({
  localParams,
  set,
  loraScope = 'project',
  hasOtherLoras = false,
  postprocessConfig,
  onOpenPostprocess,
}: ParameterFormProps) {
  const { t } = useTranslation()
  const w = Number(localParams.width ?? 832)
  const h = Number(localParams.height ?? 1216)
  const steps = Number(localParams.steps ?? 28)
  const scale = Number(localParams.scale ?? 5)
  const cfgRescale = Number(localParams.cfgRescale ?? 0)

  const model = String(localParams.model ?? DEFAULT_NAI_MODEL)
  const sampler = String(localParams.sampler ?? 'k_euler_ancestral')
  const randomRes = localParams.randomResolution === true
  const showSmea = supportsSmea(model)
  const ddim = isDdimSampler(sampler)
  const smeaDyn = localParams.smeaDyn === true
  const smea = localParams.smea === true || smeaDyn
  const showVarPlus = supportsVarietyPlus(model)
  const varPlus = isVarietyPlusOn(
    model,
    typeof localParams.varietyPlus === 'boolean'
      ? localParams.varietyPlus
      : undefined,
  )
  const showDecrisp = supportsDecrisp(model)

  const activePreset = RESOLUTION_PRESETS.find((p) => p.w === w && p.h === h)

  // --- Style (그림체): `parameters.style`, none = no key ---
  const engine = paramsEngine(localParams)
  const styleChoice = sanitizeStyleChoice(localParams.style)
  const styleMap = useStyleMap()
  // styles made for the other engine stay in the choice but are skipped
  const chosenStyles = styleChoice.ids.flatMap((id) => {
    const s = styleMap.get(id)
    return s && s.engine === engine ? [s] : []
  })
  const style: { perImage: boolean; params: StyleParams | null } | null =
    chosenStyles.length === 0
      ? null
      : chosenStyles.length === 1
        ? { perImage: false, params: chosenStyles[0].params }
        : { perImage: true, params: null }
  const styleHasLoras = chosenStyles.some((s) => s.loras.length > 0)

  // "Follow the style" per item (rule 7: show what is followed, dim the rest)
  const follow = normalizeStyleFollow(localParams.styleFollow)
  const styleItem = (key: StyleFollowKey) => {
    if (!style) return null
    // sampler: the names of the style's engine (= the engine chosen above)
    const own = style.params
      ? styleItemValue(style.params, key, engine)
      : undefined
    // The style has nothing for this item: the project value is used
    if (!style.perImage && own === undefined) return null
    const blocked = key === 'resolution' && randomRes
    const following = follow[key] && !blocked
    const valueText = style.perImage
      ? t('params.stylePerImage')
      : t('params.styleValue', { value: own ?? '' })
    const switchEl = (
      <Switch
        size="sm"
        checked={follow[key] && !blocked}
        disabled={blocked}
        onCheckedChange={(v) => set('styleFollow', { ...follow, [key]: v })}
        aria-label={t('params.styleFollowLabel', { name: key })}
        data-style-follow={key}
      />
    )
    // A followed style value beyond the free generation range (may cost Anlas)
    const sp = style.params
    const overFree =
      following &&
      !style.perImage &&
      ((key === 'resolution' &&
        sp?.width != null &&
        sp.height != null &&
        sp.width * sp.height > 1024 * 1024) ||
        (key === 'steps' && sp?.steps != null && sp.steps > 28))
    const trailing = (
      <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        {overFree && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                className="text-destructive"
                data-style-over-free={key}
                aria-label={t('params.styleOverFree')}
              >
                <HugeiconsIcon icon={Alert02Icon} className="size-3.5" />
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-52">
              {t('params.styleOverFree')}
            </TooltipContent>
          </Tooltip>
        )}
        {blocked ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="flex items-center gap-1.5">
                {switchEl}
                {t('params.styleSwitch')}
              </span>
            </TooltipTrigger>
            <TooltipContent>{t('params.styleRandomRes')}</TooltipContent>
          </Tooltip>
        ) : (
          <>
            {switchEl}
            {/* The value text ("Style · 37") already names the style */}
            {!following && t('params.styleSwitch')}
          </>
        )}
      </label>
    )
    return { following, valueText, trailing }
  }
  const sRes = styleItem('resolution')
  const sSteps = styleItem('steps')
  const sScale = styleItem('scale')
  const sRescale = styleItem('cfgRescale')
  const sSampler = styleItem('sampler')

  // --- Engine (spec §2.4): ComfyUI values are stored apart from NAI ones ---
  const qc = useQueryClient()
  const comfy = engine === 'comfyui'
  const sel = useSelectedWorkflow(localParams)
  const samplerLists = useComfySamplers(comfy).data
  const connected = comfy ? sel.workflow?.connectedPins : undefined
  /** every given pin is unwired in the selected workflow */
  const unused = (...pins: Array<InputPin>) =>
    !!connected && pins.every((p) => !connected.includes(p))
  const comfySampler =
    typeof localParams.comfySampler === 'string'
      ? localParams.comfySampler
      : WORKFLOW_VALUE
  const comfyScheduler =
    typeof localParams.comfyScheduler === 'string'
      ? localParams.comfyScheduler
      : WORKFLOW_VALUE
  const comfyOptions = (list: Array<string> | undefined, current: string) => {
    const items = [...(list ?? [])]
    if (current !== WORKFLOW_VALUE && !items.includes(current))
      items.unshift(current)
    return items
  }

  const loras = sanitizeLoras(localParams.loras)
  /** Chosen styles (this engine) with LoRAs, shown under the LoRA list */
  const styleLoraGroups = chosenStyles.filter((s) => s.loras.length > 0)
  const noLoraNode =
    comfy &&
    !!sel.workflow &&
    !sel.workflow.hasLoraNode &&
    (loras.length > 0 || hasOtherLoras || styleHasLoras)
  // NovelAI: the section only shows when LoRAs are already set (kept, unused)
  const loraSection = (comfy || loras.length > 0) && (
    <section className="space-y-1.5">
      <LoraListEditor
        value={loras}
        onChange={(next) => set('loras', next.length > 0 ? next : undefined)}
        section="project"
        engine={comfy ? 'comfyui' : 'nai'}
        label={
          loraScope === 'project' ? t('loras.projectTitle') : t('loras.title')
        }
        hint={
          <p className="text-xs text-muted-foreground">
            {loraScope === 'project'
              ? t('loras.projectHint')
              : t('loras.quickHint')}
          </p>
        }
      />
      {noLoraNode && (
        <p
          className="flex items-start gap-1.5 text-xs text-amber-400"
          data-comfy-no-lora-node
        >
          <HugeiconsIcon
            icon={Alert02Icon}
            className="mt-0.5 size-3.5 shrink-0"
          />
          {t('loras.noLoraNode')}
        </p>
      )}
      {/* The chosen style's LoRAs (read-only): they come with the style */}
      {comfy && styleLoraGroups.length > 0 && (
        <div className="space-y-2 pt-1" data-style-loras>
          <p className="text-xs text-muted-foreground">
            {styleLoraGroups.length > 1
              ? t('loras.styleLorasPerImage')
              : t('loras.styleLorasHint')}
          </p>
          {styleLoraGroups.map((g) => (
            <div
              key={g.id}
              className="space-y-1.5"
              data-style-loras-group={g.id}
            >
              <Link
                to="/styles"
                search={{ style: g.id, imageDetail: undefined }}
                className="block truncate text-xs font-medium text-muted-foreground hover:text-foreground"
                data-style-loras-source
              >
                {t('loras.fromStyle', { name: g.name })}
              </Link>
              <div className="space-y-1.5">
                {g.loras.map((entry) => (
                  <LoraRow key={entry.name} entry={entry} dimmed />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )

  return (
    <div className="space-y-4">
      {/* Engine */}
      <section className="space-y-1.5">
        <Label className="text-sm">{t('params.engine')}</Label>
        <div data-testid="engine-seg" data-value={comfy ? 'comfyui' : 'nai'}>
          <Segmented
            value={comfy ? 'comfyui' : 'nai'}
            options={[
              { value: 'nai', label: 'NovelAI' },
              { value: 'comfyui', label: 'ComfyUI' },
            ]}
            // NovelAI = no key (existing projects stay byte-identical)
            onChange={(v) => set('engine', v === 'comfyui' ? v : undefined)}
            label={t('params.engine')}
            className="w-full"
          />
        </div>
      </section>

      {/* Style (그림체) — right under the engine */}
      <section className="space-y-1.5" data-style-section>
        <Label className="text-sm">{t('styleChoice.title')}</Label>
        <StyleChoicePicker
          value={styleChoice}
          onChange={(next) =>
            set('style', next.mode === 'none' ? undefined : next)
          }
          engine={engine}
        />
      </section>

      {comfy ? (
        /* Workflow */
        <section className="space-y-1.5" data-comfy-workflow-section>
          <Label className="text-sm">{t('params.workflow')}</Label>
          {sel.workflows && sel.workflows.length === 0 ? (
            <p
              className="rounded-md border border-dashed px-3 py-2.5 text-xs text-muted-foreground"
              data-comfy-no-workflows
            >
              {t('params.noWorkflows')}{' '}
              <Link
                to="/settings"
                search={{ imageDetail: undefined }}
                hash="settings-comfyui"
                className="text-primary underline-offset-4 hover:underline"
              >
                {t('params.openSettings')}
              </Link>
            </p>
          ) : (
            <Select
              value={sel.id != null ? String(sel.id) : ''}
              onValueChange={(v) => set('comfyWorkflowId', Number(v))}
              onOpenChange={(open) => {
                // re-check when the Select opens (spec §2.3)
                if (open)
                  void qc.invalidateQueries({ queryKey: COMFY_WORKFLOWS_KEY })
              }}
              disabled={!sel.workflows}
            >
              <SelectTrigger
                className="h-8 w-full text-sm"
                data-testid="comfy-workflow-select"
              >
                <SelectValue placeholder={t('params.selectWorkflow')} />
              </SelectTrigger>
              <SelectContent>
                {sel.workflows?.map((w) => (
                  <SelectItem
                    key={w.id}
                    value={String(w.id)}
                    data-workflow-id={w.id}
                  >
                    <span
                      className={cn(
                        'size-1.5 shrink-0 rounded-full',
                        w.status === 'ok' && w.offline
                          ? 'bg-muted-foreground/60'
                          : (STATUS_DOT[w.status] ?? 'bg-amber-400'),
                      )}
                      aria-hidden
                    />
                    <span className="truncate">{w.name}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {sel.id != null && sel.workflows && !sel.workflow && (
            <p className="text-xs text-amber-400" data-comfy-unregistered>
              {t('comfy.blocked.unregistered')}
            </p>
          )}
          {sel.workflow && (
            <WorkflowStatusBadge
              status={sel.workflow.status}
              offline={sel.workflow.offline}
              issues={sel.workflow.issues}
              className="w-full"
              data-comfy-selected-status
            />
          )}
          {sel.workflow &&
            (sel.workflow.status === 'ok'
              ? sel.workflow.issues.length > 0 && (
                  // warnings only (missing values): Generate stays allowed
                  <IssueList issues={sel.workflow.issues} warn />
                )
              : sel.workflow.issues.length > 1 && (
                  <IssueList issues={sel.workflow.issues} />
                ))}
        </section>
      ) : (
        /* Model */
        <section className="space-y-1.5">
          <ParamLabel name="model" label={t('params.model')} />
          <Select
            value={String(localParams.model ?? DEFAULT_NAI_MODEL)}
            onValueChange={(v) => set('model', v)}
          >
            <SelectTrigger className="h-8 text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {NAI_MODELS.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </section>
      )}

      {loraSection}

      <hr className="border-border" />

      {/* Resolution */}
      <UnusedInWorkflow unused={unused('width', 'height')} name="resolution">
        <section className="space-y-2.5">
          <ParamLabel
            name="resolution"
            label={t('params.resolution')}
            value={sRes?.following ? sRes.valueText : `${w} × ${h}`}
            trailing={sRes?.trailing}
          />
          <div
            className={cn(
              'space-y-2.5 transition-opacity',
              sRes?.following && 'pointer-events-none opacity-50',
            )}
            aria-disabled={sRes?.following || undefined}
          >
            <div className="flex flex-wrap gap-1.5">
              {RESOLUTION_PRESETS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  disabled={randomRes || sRes?.following}
                  onClick={() => {
                    set('width', p.w)
                    set('height', p.h)
                  }}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-xs font-medium transition-colors disabled:opacity-50 disabled:pointer-events-none',
                    activePreset?.key === p.key
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-secondary/60 text-secondary-foreground hover:bg-secondary',
                  )}
                >
                  {t(`params.${p.key}` as any)}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">
                  {t('params.width')}
                </Label>
                <Input
                  type="number"
                  min={64}
                  max={1856}
                  step={64}
                  value={String(w)}
                  disabled={randomRes || sRes?.following}
                  onChange={(e) => set('width', Number(e.target.value))}
                  className="h-8 text-sm tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">
                  {t('params.height')}
                </Label>
                <Input
                  type="number"
                  min={64}
                  max={2624}
                  step={64}
                  value={String(h)}
                  disabled={randomRes || sRes?.following}
                  onChange={(e) => set('height', Number(e.target.value))}
                  className="h-8 text-sm tabular-nums"
                />
              </div>
            </div>
          </div>
          <ToggleRow
            id="random-resolution"
            name="randomResolution"
            label={t('params.randomResolution')}
            checked={randomRes}
            onChange={(v) => set('randomResolution', v)}
          />
          {randomRes && (
            <p className="text-xs text-muted-foreground">
              {t('params.randomResolutionNote')}
            </p>
          )}
        </section>
      </UnusedInWorkflow>

      <hr className="border-border" />

      {/* Quality */}
      <section className="space-y-3">
        <UnusedInWorkflow unused={unused('steps')} name="steps">
          <div className="space-y-2">
            <ParamLabel
              name="steps"
              label={t('params.steps')}
              value={sSteps?.following ? sSteps.valueText : steps}
              trailing={sSteps?.trailing}
            />
            <Slider
              disabled={sSteps?.following}
              min={1}
              max={50}
              step={1}
              value={[steps]}
              onValueChange={([v]) => set('steps', v)}
            />
          </div>
        </UnusedInWorkflow>
        <UnusedInWorkflow unused={unused('cfg')} name="scale">
          <div className="space-y-2">
            <ParamLabel
              name="scale"
              label={t('params.scale')}
              value={sScale?.following ? sScale.valueText : scale}
              trailing={sScale?.trailing}
            />
            <Slider
              disabled={sScale?.following}
              min={0}
              max={20}
              step={0.1}
              value={[scale]}
              onValueChange={([v]) => set('scale', Math.round(v * 10) / 10)}
            />
          </div>
        </UnusedInWorkflow>
        <UnusedInWorkflow unused={unused('cfg_rescale')} name="cfgRescale">
          <div className="space-y-2">
            <ParamLabel
              name="cfgRescale"
              label={t('params.cfgRescale')}
              value={sRescale?.following ? sRescale.valueText : cfgRescale}
              trailing={sRescale?.trailing}
            />
            <Slider
              disabled={sRescale?.following}
              min={0}
              max={1}
              step={0.01}
              value={[cfgRescale]}
              onValueChange={([v]) =>
                set('cfgRescale', Math.round(v * 100) / 100)
              }
            />
          </div>
        </UnusedInWorkflow>
      </section>

      <hr className="border-border" />

      {/* Sampling */}
      <section className="grid grid-cols-2 gap-3">
        {sSampler && (
          <div
            className="col-span-2 flex items-center justify-between"
            data-style-sampler-row
          >
            <span className="text-xs text-muted-foreground">
              {t('params.sampler')} / {t('params.scheduler')}
            </span>
            <span className="flex items-center gap-2">
              {sSampler.trailing}
              <span
                className="text-xs tabular-nums text-muted-foreground"
                data-param-value="sampler"
              >
                {sSampler.following ? sSampler.valueText : ''}
              </span>
            </span>
          </div>
        )}
        {comfy ? (
          <>
            {/* ComfyUI KSampler names, stored apart (comfySampler/Scheduler) */}
            <UnusedInWorkflow unused={unused('sampler')} name="sampler">
              <div className="min-w-0 space-y-1.5">
                <ParamLabel name="sampler" label={t('params.sampler')} />
                <Select
                  disabled={sSampler?.following || !samplerLists}
                  value={comfySampler}
                  onValueChange={(v) =>
                    set('comfySampler', v === WORKFLOW_VALUE ? undefined : v)
                  }
                >
                  <SelectTrigger
                    className="h-8 w-full text-sm"
                    data-comfy-sampler
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={WORKFLOW_VALUE}>
                      {t('params.workflowValue')}
                    </SelectItem>
                    {comfyOptions(samplerLists?.samplers, comfySampler).map(
                      (o) => (
                        <SelectItem key={o} value={o}>
                          {o}
                        </SelectItem>
                      ),
                    )}
                  </SelectContent>
                </Select>
              </div>
            </UnusedInWorkflow>
            <UnusedInWorkflow unused={unused('scheduler')} name="scheduler">
              <div className="min-w-0 space-y-1.5">
                <ParamLabel name="scheduler" label={t('params.scheduler')} />
                <Select
                  disabled={sSampler?.following || !samplerLists}
                  value={comfyScheduler}
                  onValueChange={(v) =>
                    set('comfyScheduler', v === WORKFLOW_VALUE ? undefined : v)
                  }
                >
                  <SelectTrigger
                    className="h-8 w-full text-sm"
                    data-comfy-scheduler
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={WORKFLOW_VALUE}>
                      {t('params.workflowValue')}
                    </SelectItem>
                    {comfyOptions(samplerLists?.schedulers, comfyScheduler).map(
                      (o) => (
                        <SelectItem key={o} value={o}>
                          {o}
                        </SelectItem>
                      ),
                    )}
                  </SelectContent>
                </Select>
              </div>
            </UnusedInWorkflow>
            {!samplerLists && (
              <p
                className="col-span-2 text-xs text-muted-foreground"
                data-comfy-no-samplers
              >
                {t('params.comfyNoSamplers')}
              </p>
            )}
          </>
        ) : (
          <>
            <div className="space-y-1.5">
              <ParamLabel name="sampler" label={t('params.sampler')} />
              <Select
                disabled={sSampler?.following}
                value={String(localParams.sampler ?? 'k_euler_ancestral')}
                onValueChange={(v) => set('sampler', v)}
              >
                <SelectTrigger className="h-8 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SAMPLER_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <ParamLabel name="scheduler" label={t('params.scheduler')} />
              <Select
                disabled={sSampler?.following}
                value={String(localParams.scheduler ?? 'karras')}
                onValueChange={(v) => set('scheduler', v)}
              >
                <SelectTrigger className="h-8 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SCHEDULER_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </>
        )}
        {!comfy && (
          <div className="col-span-2 space-y-1.5">
            <ParamLabel name="ucPreset" label={t('params.ucPreset')} />
            <Select
              value={String(localParams.ucPreset ?? 0)}
              onValueChange={(v) => set('ucPreset', Number(v))}
            >
              <SelectTrigger className="h-8 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="0">Heavy</SelectItem>
                <SelectItem value="1">Light</SelectItem>
                <SelectItem value="2">Furry</SelectItem>
                <SelectItem value="3">Human Focus</SelectItem>
                <SelectItem value="4">None</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
      </section>

      <hr className="border-border" />

      {/* Generation options (NovelAI only) */}
      {!comfy && (showSmea || showVarPlus || showDecrisp) && (
        <>
          <section className="space-y-2">
            {showSmea && (
              <>
                <ToggleRow
                  id="opt-smea"
                  name="smea"
                  label="SMEA"
                  checked={!ddim && smea}
                  disabled={ddim}
                  onChange={(v) => {
                    set('smea', v)
                    if (!v) set('smeaDyn', false)
                  }}
                />
                <ToggleRow
                  id="opt-smea-dyn"
                  name="smeaDyn"
                  label="DYN"
                  checked={!ddim && smeaDyn}
                  disabled={ddim}
                  onChange={(v) => {
                    set('smeaDyn', v)
                    if (v) set('smea', true)
                  }}
                />
              </>
            )}
            {showVarPlus && (
              <ToggleRow
                id="opt-variety-plus"
                name="varietyPlus"
                label="VAR+"
                checked={varPlus}
                onChange={(v) => set('varietyPlus', v)}
              />
            )}
            {showDecrisp && (
              <ToggleRow
                id="opt-decrisp"
                name="decrisp"
                label="DECRISP"
                checked={localParams.decrisp === true}
                onChange={(v) => set('decrisp', v)}
              />
            )}
          </section>

          <hr className="border-border" />
        </>
      )}

      {/* Seed */}
      <UnusedInWorkflow unused={unused('seed')} name="seed">
        <section className="space-y-2">
          <div className="flex items-center gap-2">
            <Checkbox
              id="seed-fixed"
              checked={localParams.seed != null}
              onCheckedChange={(checked) => {
                if (checked) {
                  set('seed', 0)
                } else {
                  set('seed', undefined)
                }
              }}
            />
            <ParamLabel name="seed" label={t('params.seedFixed')} />
          </div>
          {localParams.seed != null ? (
            <Input
              type="number"
              min={0}
              max={4294967295}
              value={String(localParams.seed || 0)}
              onChange={(e) => {
                const v = Math.max(
                  0,
                  Math.min(4294967295, Math.floor(Number(e.target.value) || 0)),
                )
                set('seed', v)
              }}
              className="h-8 text-sm tabular-nums"
            />
          ) : (
            <p className="text-xs text-muted-foreground">
              {t('params.seedRandom')}
            </p>
          )}
        </section>
      </UnusedInWorkflow>

      {postprocessConfig && onOpenPostprocess && (
        <>
          <hr className="border-border" />
          <PostprocessSummary
            config={postprocessConfig}
            onOpen={onOpenPostprocess}
          />
        </>
      )}

      <hr className="border-border" />

      {/* Download Settings */}
      <section className="space-y-2">
        <Label className="text-sm font-medium">
          {t('export.exportSettings')}
        </Label>
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">
            {t('export.filenameTemplate')}
          </Label>
          <Input
            value={String(
              localParams.filenameTemplate ?? DEFAULT_FILENAME_TEMPLATE,
            )}
            onChange={(e) => set('filenameTemplate', e.target.value)}
            placeholder={DEFAULT_FILENAME_TEMPLATE}
            className="h-8 text-sm font-mono"
          />
          <p className="text-xs text-muted-foreground leading-relaxed">
            {t('export.templateHelp')}
          </p>
        </div>
      </section>
    </div>
  )
}
