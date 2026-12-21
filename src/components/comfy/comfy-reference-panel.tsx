import { useCallback, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Alert02Icon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  Delete02Icon,
  Image02Icon,
  InformationCircleIcon,
} from '@hugeicons/core-free-icons'
import { useComfySnapRefStatus } from './use-comfy'
import type {
  ComfyReferenceConfig,
  SnapRefBackend,
  SnapRefBackendHint,
  SnapRefBackground,
} from '@/lib/comfy-types'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import {
  referencesQueryKey,
  useReferenceImages,
} from '@/components/workspace/reference-panel'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import {
  evaluateItemLimits,
  normalizeSnapRefMode,
  resolveAnimaMode,
  resolveEffectiveBackend,
  snapRefPromptHint,
  snapRefWarnings,
  stripAdapterPrefix,
} from '@/lib/comfy-refs'
import {
  deleteReference,
  reorderReferences,
  updateReference,
  uploadReference,
} from '@/server/functions/references'

const WORKFLOW_ADAPTER = '__workflow__'

interface ComfyRefWorkflowInfo {
  hasRefNode: boolean
  refBackendHint: SnapRefBackendHint
  refDefaultAdapter?: string
}

interface ComfyReferencePanelProps {
  projectId: number | null
  config: ComfyReferenceConfig
  onConfigChange: (next: ComfyReferenceConfig) => void
  workflow?: ComfyRefWorkflowInfo
  className?: string
}

export function ComfyReferencePanel({
  projectId,
  config,
  onConfigChange,
  workflow,
  className,
}: ComfyReferencePanelProps) {
  const { t } = useTranslation()
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const queryClient = useQueryClient()
  const { data: references = [] } = useReferenceImages(projectId)
  const { data: snapRefStatus } = useComfySnapRefStatus(true)

  const reload = useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: referencesQueryKey(projectId),
      }),
    [queryClient, projectId],
  )

  const snapRefs = references.filter((r) => r.type === 'snapref')
  const backend = resolveEffectiveBackend({
    workflowHint: workflow?.refBackendHint,
    adapterOverride: config.adapter,
    status: snapRefStatus,
  })

  const evaluated = evaluateItemLimits(
    snapRefs,
    backend,
    config.twoCharacters,
  )
  const activeCount = snapRefs.filter((r) => r.enabled).length
  const animaMode =
    backend === 'anima'
      ? resolveAnimaMode(
          snapRefs
            .filter((r) => r.enabled)
            .map((r) => ({
              mode: normalizeSnapRefMode(r.referenceMode),
              strength: r.strength,
            })),
        )
      : null

  const warnings = snapRefWarnings({
    enabled: config.enabled,
    hasRefNode: workflow?.hasRefNode ?? true,
    backend,
    config,
    items: snapRefs,
    defaultAdapter: workflow?.refDefaultAdapter,
    status: snapRefStatus,
  })

  const promptHint = snapRefPromptHint(backend, config, snapRefs)

  // Available adapters from ComfyUI diagnostics (Anima + Moss prefixed)
  const animaAdapters = Object.keys(snapRefStatus?.anima.adapters ?? {})
  const mossAdapters = (snapRefStatus?.moss.adapters ?? []).map(
    (name) => `moss:${name}`,
  )
  const adapterOptions =
    backend === 'moss'
      ? [...mossAdapters, ...animaAdapters]
      : [...animaAdapters, ...mossAdapters]
  const currentAdapter = config.adapter ?? WORKFLOW_ADAPTER
  if (
    currentAdapter !== WORKFLOW_ADAPTER &&
    !adapterOptions.includes(currentAdapter)
  ) {
    adapterOptions.unshift(currentAdapter)
  }

  async function handleUpload(file: File) {
    setUploading(true)
    try {
      const buffer = await file.arrayBuffer()
      const base64 = btoa(
        new Uint8Array(buffer).reduce(
          (data, byte) => data + String.fromCharCode(byte),
          '',
        ),
      )
      await uploadReference({
        data: { projectId, type: 'snapref', imageBase64: base64 },
      })
      await reload()
    } catch {
      toast.error(t('reference.uploadFailed'))
    } finally {
      setUploading(false)
    }
  }

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (file) void handleUpload(file)
    e.target.value = ''
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    const file = e.dataTransfer.files?.[0]
    if (file && file.type.startsWith('image/')) void handleUpload(file)
  }

  function handlePaste(e: React.ClipboardEvent) {
    const item = [...e.clipboardData.items].find((it) =>
      it.type.startsWith('image/'),
    )
    const file = item?.getAsFile()
    if (file) {
      e.preventDefault()
      void handleUpload(file)
    }
  }

  async function handleUpdate(id: number, updates: Record<string, unknown>) {
    try {
      await updateReference({ data: { id, ...updates } })
      await reload()
    } catch {
      toast.error(t('reference.updateFailed'))
    }
  }

  async function handleDelete(id: number) {
    try {
      await deleteReference({ data: id })
      await reload()
    } catch {
      toast.error(t('reference.deleteFailed'))
    }
  }

  async function handleMove(index: number, delta: -1 | 1) {
    const nextIdx = index + delta
    if (nextIdx < 0 || nextIdx >= snapRefs.length) return
    const ids = snapRefs.map((r) => r.id)
    const [moved] = ids.splice(index, 1)
    ids.splice(nextIdx, 0, moved)
    try {
      await reorderReferences({ data: { projectId, orderedIds: ids } })
      await reload()
    } catch {
      toast.error(t('reference.updateFailed'))
    }
  }

  function patchConfig(patch: Partial<ComfyReferenceConfig>) {
    onConfigChange({ ...config, ...patch })
  }

  const warningText = (w: (typeof warnings)[number]) => {
    switch (w) {
      case 'noRefNode':
        return t('comfy.snapRef.warnNoRefNode')
      case 'nodeNotInstalled':
        return backend === 'moss'
          ? t('comfy.snapRef.warnNotInstalledMoss')
          : t('comfy.snapRef.warnNotInstalledAnima')
      case 'adapterNoStyle':
        return t('comfy.snapRef.warnAdapterNoStyle')
      case 'adapterNoDuo':
        return t('comfy.snapRef.warnAdapterNoDuo')
      case 'mossNoMatting':
        return t('comfy.snapRef.warnMossNoMatting')
    }
  }

  return (
    <div
      className={cn('p-3 border-t border-border space-y-2.5', className)}
      onPaste={config.enabled ? handlePaste : undefined}
      data-comfy-refs-panel
      data-snapref-backend={backend}
    >
      <div className="flex items-center justify-between gap-2">
        <Label className="text-sm text-muted-foreground uppercase tracking-wider">
          {t('reference.title')}
        </Label>
        {(config.enabled || workflow?.hasRefNode) && (
          <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
            {backend === 'moss'
              ? t('comfy.snapRef.labelMoss')
              : t('comfy.snapRef.labelAnima')}
            {backend === 'anima' && animaMode === 'mix'
              ? ` · ${t('comfy.snapRef.modeMix')}`
              : ''}
          </span>
        )}
      </div>

      {/* 2-way toggle: None | SnapRef */}
      <div className="flex items-center bg-muted rounded-lg p-[3px] h-8 min-w-0">
        {([false, true] as const).map((on) => (
          <button
            key={String(on)}
            type="button"
            data-snapref-toggle={on ? 'on' : 'off'}
            onClick={() => patchConfig({ enabled: on })}
            className={`flex-1 h-full rounded-md text-xs font-medium transition-all whitespace-nowrap px-1 ${
              config.enabled === on
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {on ? t('comfy.snapRef.title') : t('reference.none')}
          </button>
        ))}
      </div>

      {/* Non-blocking warnings */}
      {warnings.map((w) => (
        <div
          key={w}
          data-snapref-warning={w}
          className="flex items-start gap-1.5 text-xs text-amber-400 bg-amber-400/10 rounded-md px-2 py-1.5"
        >
          <HugeiconsIcon
            icon={Alert02Icon}
            className="size-3.5 mt-0.5 shrink-0"
          />
          <span>{warningText(w)}</span>
        </div>
      ))}

      {config.enabled && (
        <div className="space-y-2.5">
          {/* Global SnapRef settings */}
          <div className="rounded-lg border border-border p-2.5 space-y-2.5">
            {backend === 'moss' && (
              <SnapRefSlider
                label={t('reference.strength')}
                value={config.strength}
                min={0}
                max={2}
                step={0.05}
                onCommit={(v) => patchConfig({ strength: v })}
              />
            )}

            <SnapRefSlider
              label={t('reference.fidelity')}
              value={config.fidelity}
              min={0}
              max={1}
              step={0.05}
              onCommit={(v) => patchConfig({ fidelity: v })}
            />

            {backend === 'anima' && (
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <div className="min-w-0">
                  <div className="text-xs font-medium">
                    {t('comfy.snapRef.twoCharacters')}
                  </div>
                  <p className="text-[10px] text-muted-foreground leading-snug">
                    {animaMode === 'style'
                      ? t('comfy.snapRef.twoCharactersDisabledStyle')
                      : t('comfy.snapRef.twoCharactersHint')}
                  </p>
                </div>
                <Switch
                  checked={config.twoCharacters}
                  disabled={animaMode === 'style'}
                  onCheckedChange={(checked) =>
                    patchConfig({ twoCharacters: checked })
                  }
                  aria-label={t('comfy.snapRef.twoCharacters')}
                  data-snapref-two-chars
                />
              </div>
            )}

            {backend === 'moss' && (
              <div className="space-y-1">
                <span className="text-[10px] text-muted-foreground block">
                  {t('comfy.snapRef.background')}
                </span>
                <div className="flex items-center bg-muted rounded-md p-[2px] h-7">
                  {(['auto', 'remove', 'keep'] as Array<SnapRefBackground>).map(
                    (bg) => (
                      <button
                        key={bg}
                        type="button"
                        onClick={() => patchConfig({ background: bg })}
                        className={`flex-1 h-full rounded text-[11px] font-medium transition-all ${
                          config.background === bg
                            ? 'bg-background text-foreground shadow-sm'
                            : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        {bg === 'auto'
                          ? t('comfy.snapRef.bgAuto')
                          : bg === 'remove'
                            ? t('comfy.snapRef.bgRemove')
                            : t('comfy.snapRef.bgKeep')}
                      </button>
                    ),
                  )}
                </div>
              </div>
            )}

            {/* Adapter override (Default -> Override) */}
            {(adapterOptions.length > 0 || config.adapter) && (
              <div className="space-y-1">
                <span className="text-[10px] text-muted-foreground block">
                  {t('comfy.snapRef.adapter')}
                </span>
                <Select
                  value={currentAdapter}
                  onValueChange={(v) =>
                    patchConfig({
                      adapter: v === WORKFLOW_ADAPTER ? undefined : v,
                    })
                  }
                >
                  <SelectTrigger className="h-7 text-xs w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={WORKFLOW_ADAPTER}>
                      {workflow?.refDefaultAdapter
                        ? t('comfy.snapRef.adapterWorkflow', {
                            name: stripAdapterPrefix(
                              workflow.refDefaultAdapter,
                            ),
                          })
                        : t('comfy.snapRef.adapterWorkflowAuto')}
                    </SelectItem>
                    {adapterOptions.map((opt) => (
                      <SelectItem key={opt} value={opt}>
                        {opt.startsWith('moss:')
                          ? `[MOSS] ${stripAdapterPrefix(opt)}`
                          : opt}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          {/* Reference image cards */}
          <div className="space-y-2">
            {evaluated.map(({ item: ref_, applied, reason }, index) => (
              <SnapRefImageCard
                key={ref_.id}
                ref_={ref_}
                backend={backend}
                showMossWeight={backend === 'moss' && activeCount >= 2}
                applied={applied}
                skipReason={reason}
                canMoveUp={index > 0}
                canMoveDown={index < snapRefs.length - 1}
                onMoveUp={() => void handleMove(index, -1)}
                onMoveDown={() => void handleMove(index, 1)}
                onUpdate={handleUpdate}
                onDelete={handleDelete}
              />
            ))}

            {/* Upload area */}
            <div
              onDrop={handleDrop}
              onDragOver={(e) => e.preventDefault()}
              onClick={() => fileInputRef.current?.click()}
              data-snapref-upload
              className="border border-dashed border-border rounded-lg p-3 flex flex-col items-center gap-1.5 cursor-pointer hover:border-muted-foreground/50 hover:bg-muted/30 transition-colors"
            >
              {uploading ? (
                <span className="text-xs text-muted-foreground">
                  {t('common.processing')}
                </span>
              ) : (
                <>
                  <HugeiconsIcon
                    icon={Image02Icon}
                    className="size-5 text-muted-foreground"
                  />
                  <span className="text-xs text-muted-foreground">
                    {t('reference.dropOrClick')}
                  </span>
                </>
              )}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleFileSelect}
            />
          </div>

          {/* Prompt writing guide */}
          {activeCount > 0 && (
            <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground px-0.5">
              <HugeiconsIcon
                icon={InformationCircleIcon}
                className="size-3.5 mt-0.5 shrink-0"
              />
              <span>
                {promptHint === 'styleOnly'
                  ? t('comfy.snapRef.hintStyleOnly')
                  : promptHint === 'twoCharacters'
                    ? t('comfy.snapRef.hintTwoCharacters')
                    : t('comfy.snapRef.hintSceneOnly')}
              </span>
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function SnapRefImageCard({
  ref_,
  backend,
  showMossWeight,
  applied,
  skipReason,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onUpdate,
  onDelete,
}: {
  ref_: {
    id: number
    thumbnailPath: string | null
    strength: number
    referenceMode: string
    enabled: number
  }
  backend: SnapRefBackend
  showMossWeight: boolean
  applied: boolean
  skipReason?: 'zero' | 'cap' | 'duoCap'
  canMoveUp: boolean
  canMoveDown: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  onUpdate: (
    id: number,
    updates: Record<string, unknown>,
  ) => Promise<void> | void
  onDelete: (id: number) => void
}) {
  const { t } = useTranslation()
  const thumbnailUrl = ref_.thumbnailPath
    ? `/api/references/${ref_.thumbnailPath.replace('data/references/', '')}`
    : undefined

  return (
    <div
      data-reference-id={ref_.id}
      data-reference-enabled={ref_.enabled ? 'on' : 'off'}
      className={cn(
        'rounded-lg border border-border p-2 space-y-2',
        (!ref_.enabled || !applied) && 'opacity-55',
      )}
    >
      <div className="flex items-start gap-2">
        {thumbnailUrl ? (
          <img
            src={thumbnailUrl}
            alt=""
            className="size-14 rounded-md object-cover shrink-0 bg-muted"
          />
        ) : (
          <div className="size-14 rounded-md bg-muted shrink-0 flex items-center justify-center">
            <HugeiconsIcon
              icon={Image02Icon}
              className="size-5 text-muted-foreground"
            />
          </div>
        )}

        <div className="flex-1 min-w-0 space-y-1">
          {backend === 'anima' ? (
            <Select
              value={normalizeSnapRefMode(ref_.referenceMode)}
              onValueChange={(v) => onUpdate(ref_.id, { referenceMode: v })}
            >
              <SelectTrigger className="h-6 text-xs w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="character&style">
                  {t('reference.modeCharacterStyle')}
                </SelectItem>
                <SelectItem value="character">
                  {t('reference.modeCharacter')}
                </SelectItem>
                <SelectItem value="style">
                  {t('reference.modeStyle')}
                </SelectItem>
              </SelectContent>
            </Select>
          ) : (
            <span className="text-xs text-muted-foreground block pt-0.5">
              {t('comfy.snapRef.mossRole')}
            </span>
          )}

          {ref_.enabled && skipReason && (
            <span className="text-[10px] text-amber-400 leading-tight block">
              {skipReason === 'duoCap'
                ? t('comfy.snapRef.duoCapSkipped')
                : skipReason === 'zero'
                  ? t('comfy.snapRef.zeroSkipped')
                  : t('comfy.snapRef.capSkipped')}
            </span>
          )}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-0.5 shrink-0">
          {(canMoveUp || canMoveDown) && (
            <div className="flex flex-col">
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-5"
                disabled={!canMoveUp}
                onClick={onMoveUp}
                aria-label={t('comfy.snapRef.moveUp')}
                title={t('comfy.snapRef.moveUp')}
              >
                <HugeiconsIcon icon={ArrowUp01Icon} className="size-3" />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-5"
                disabled={!canMoveDown}
                onClick={onMoveDown}
                aria-label={t('comfy.snapRef.moveDown')}
                title={t('comfy.snapRef.moveDown')}
              >
                <HugeiconsIcon icon={ArrowDown01Icon} className="size-3" />
              </Button>
            </div>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => onUpdate(ref_.id, { enabled: ref_.enabled ? 0 : 1 })}
            title={
              ref_.enabled ? t('reference.enabled') : t('reference.disabled')
            }
            className={
              ref_.enabled ? 'text-foreground' : 'text-muted-foreground'
            }
          >
            <span className="text-xs">{ref_.enabled ? 'ON' : 'OFF'}</span>
          </Button>
          <ConfirmDialog
            trigger={
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground hover:text-destructive"
              >
                <HugeiconsIcon icon={Delete02Icon} className="size-4" />
              </Button>
            }
            title={t('reference.deleteConfirm')}
            description={t('reference.deleteDesc')}
            onConfirm={() => onDelete(ref_.id)}
          />
        </div>
      </div>

      {/* Per-card Strength (Anima) or relative Weight (Moss, 2+ cards) */}
      {(backend === 'anima' || showMossWeight) && (
        <div className="px-0.5">
          <SnapRefSlider
            label={
              backend === 'moss'
                ? t('comfy.snapRef.weight')
                : t('reference.strength')
            }
            value={ref_.strength}
            min={0}
            max={2}
            step={0.05}
            onCommit={(v) => onUpdate(ref_.id, { strength: v })}
          />
        </div>
      )}
    </div>
  )
}

function SnapRefSlider({
  label,
  value,
  min,
  max,
  step,
  onCommit,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onCommit: (v: number) => Promise<void> | void
}) {
  const [drag, setDrag] = useState<number | null>(null)
  const shown = drag ?? value
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between">
        <span className="text-[10px] text-muted-foreground">{label}</span>
        <span className="text-[10px] tabular-nums text-muted-foreground">
          {shown.toFixed(2)}
        </span>
      </div>
      <Slider
        min={min}
        max={max}
        step={step}
        value={[shown]}
        onValueChange={([v]) => setDrag(Math.round(v * 100) / 100)}
        onValueCommit={async ([v]) => {
          const rounded = Math.round(v * 100) / 100
          setDrag(rounded)
          try {
            await onCommit(rounded)
          } finally {
            setDrag(null)
          }
        }}
        className="h-4"
      />
    </div>
  )
}
