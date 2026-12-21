import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Alert02Icon,
  Loading03Icon,
  RotateClockwiseIcon,
} from '@hugeicons/core-free-icons'
import { previewBgClass, usePreviewBg } from './use-postprocess'
import type { AssetPostprocessConfig, OutlineConfig } from '@/lib/postprocess'
import type { PreviewBgMode } from './use-postprocess'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { Segmented } from '@/components/common/segmented'
import { useDataActions, useDataStatus } from '@/components/datasets/use-data-files'
import {
  listPreviewCandidates,
  previewOutline,
} from '@/server/functions/postprocess'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import {
  DEFAULT_OUTLINE_CONFIG,
  OUTLINE_LIMITS,
  cutoutThumbUrl,
  originalThumbnailUrl,
  sanitizeHexColor,
  sanitizePostprocessConfig,
} from '@/lib/postprocess'

const COLOR_SWATCHES = ['#ffffff', '#000000', '#18181b', '#ff6b8b']

interface Candidate {
  id: number
  filePath: string
  thumbnailPath: string | null
  hasAlpha: number
  cutoutPath: string | null
  cutoutThumbnailPath: string | null
}

export interface PostprocessDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Project id, or null for Quick Generate */
  projectId: number | null
  config: AssetPostprocessConfig
  onSave: (next: AssetPostprocessConfig) => Promise<void> | void
}

export function PostprocessDialog({
  open,
  onOpenChange,
  projectId,
  config,
  onSave,
}: PostprocessDialogProps) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<AssetPostprocessConfig>(() =>
    sanitizePostprocessConfig(config),
  )
  const [colorInput, setColorInput] = useState(config.outline.color)
  const [saving, setSaving] = useState(false)

  // Live preview state
  const [candidates, setCandidates] = useState<Array<Candidate>>([])
  const [selectedImageId, setSelectedImageId] = useState<number | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewMeta, setPreviewMeta] = useState<{
    isSample: boolean
    hasAlpha: boolean
    applied: boolean
  }>({ isSample: true, hasAlpha: true, applied: false })
  const [previewLoading, setPreviewLoading] = useState(false)
  const [bgMode, setBgMode] = usePreviewBg()

  // Background removal dataset install status
  const { data: dataStatus } = useDataStatus()
  const { install } = useDataActions()
  const bgDataset = dataStatus?.datasets.find((d) => d.key === 'bgRemove')
  const bgInstalled = bgDataset?.installedVersion != null
  const bgDownloading = bgDataset?.state === 'downloading'

  // Reset draft & load candidates when dialog opens
  useEffect(() => {
    if (!open) return
    const clean = sanitizePostprocessConfig(config)
    setDraft(clean)
    setColorInput(clean.outline.color)
    let cancelled = false
    listPreviewCandidates({ data: { projectId } })
      .then((res) => {
        if (cancelled) return
        setCandidates(res.candidates)
        const firstTransparent = res.candidates.find(
          (c) => c.cutoutPath || c.hasAlpha === 1,
        )
        setSelectedImageId(firstTransparent?.id ?? null)
      })
      .catch(() => {
        if (!cancelled) {
          setCandidates([])
          setSelectedImageId(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [open, projectId, config])

  // Debounced live outline preview
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setPreviewLoading(true)
    const timer = setTimeout(() => {
      previewOutline({
        data: {
          imageId: selectedImageId,
          outline: draft.outline,
        },
      })
        .then((res) => {
          if (cancelled) return
          setPreviewUrl(res.dataUrl)
          setPreviewMeta({
            isSample: res.isSample,
            hasAlpha: res.hasAlpha,
            applied: res.applied,
          })
        })
        .catch(() => {
          /* keep previous preview */
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false)
        })
    }, 150)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, selectedImageId, draft.outline])

  function setOutline(patch: Partial<OutlineConfig>) {
    setDraft((prev) => ({
      ...prev,
      outline: { ...prev.outline, ...patch },
    }))
  }

  function handleColorTextChange(val: string) {
    setColorInput(val)
    const trimmed = val.trim()
    if (/^#?[0-9a-fA-F]{6}$/.test(trimmed)) {
      setOutline({ color: sanitizeHexColor(trimmed) })
    }
  }

  function handleColorPickerChange(val: string) {
    const clean = sanitizeHexColor(val)
    setColorInput(clean)
    setOutline({ color: clean })
  }

  async function handleSave() {
    setSaving(true)
    try {
      await onSave(sanitizePostprocessConfig(draft))
      toast.success(t('postprocess.saved'))
      onOpenChange(false)
    } catch {
      toast.error(t('postprocess.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[90vh] w-[calc(100%-2rem)] max-w-4xl flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl"
        data-block-shortcuts
      >
        <DialogHeader className="border-b border-border px-6 py-4">
          <DialogTitle>{t('postprocess.title')}</DialogTitle>
          <DialogDescription>{t('postprocess.subtitle')}</DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[320px_1fr]">
          {/* Left column: Controls */}
          <div className="space-y-5 border-b border-border p-5 md:border-r md:border-b-0">
            {/* Auto background transparency */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <Label
                  htmlFor="pp-auto-bg"
                  className="cursor-pointer text-sm font-medium"
                >
                  {t('postprocess.autoBgTitle')}
                </Label>
                <Switch
                  id="pp-auto-bg"
                  checked={draft.autoRemoveBackground}
                  onCheckedChange={(checked) =>
                    setDraft((prev) => ({
                      ...prev,
                      autoRemoveBackground: checked,
                    }))
                  }
                />
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('postprocess.autoBgDesc')}
              </p>

              {!bgInstalled && (
                <div className="rounded-lg border border-border bg-secondary/40 p-3 text-xs space-y-2">
                  <div className="flex items-start gap-2 text-muted-foreground">
                    <HugeiconsIcon
                      icon={Alert02Icon}
                      className="mt-0.5 size-4 shrink-0 text-amber-400"
                    />
                    <span>
                      {bgDownloading
                        ? t('postprocess.modelInstalling', {
                            pct: bgDataset?.pct ?? 0,
                          })
                        : t('postprocess.modelMissing')}
                    </span>
                  </div>
                  {bgDownloading && bgDataset?.pct != null ? (
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full bg-brand-gradient transition-[width]"
                        style={{ width: `${bgDataset.pct}%` }}
                      />
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-7 text-xs"
                        disabled={install.isPending}
                        onClick={() => install.mutate('bgRemove')}
                      >
                        {t('postprocess.modelInstall')}
                      </Button>
                      <Link
                        to="/settings"
                        search={{ imageDetail: undefined }}
                        onClick={() => onOpenChange(false)}
                        className="text-xs text-muted-foreground hover:text-foreground underline"
                      >
                        {t('postprocess.modelSettingsLink')}
                      </Link>
                    </div>
                  )}
                </div>
              )}
            </section>

            <hr className="border-border" />

            {/* Character outline */}
            <section className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <Label
                  htmlFor="pp-outline-enabled"
                  className="cursor-pointer text-sm font-medium"
                >
                  {t('postprocess.outlineTitle')}
                </Label>
                <Switch
                  id="pp-outline-enabled"
                  checked={draft.outline.enabled}
                  onCheckedChange={(checked) => setOutline({ enabled: checked })}
                />
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('postprocess.outlineDesc')}
              </p>

              <div
                className={cn(
                  'space-y-4 transition-opacity',
                  !draft.outline.enabled && 'pointer-events-none opacity-45',
                )}
              >
                {/* Color */}
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">
                    {t('postprocess.color')}
                  </Label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      aria-label={t('postprocess.color')}
                      value={draft.outline.color}
                      onChange={(e) => handleColorPickerChange(e.target.value)}
                      className="h-8 w-10 cursor-pointer rounded border border-input bg-transparent p-0.5"
                    />
                    <Input
                      value={colorInput}
                      onChange={(e) => handleColorTextChange(e.target.value)}
                      onBlur={() => setColorInput(draft.outline.color)}
                      className="h-8 w-24 font-mono text-xs"
                      maxLength={7}
                    />
                    <div className="ml-auto flex items-center gap-1">
                      {COLOR_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => handleColorPickerChange(hex)}
                          aria-label={hex}
                          className={cn(
                            'size-5 rounded-full border border-white/20 transition-transform hover:scale-110',
                            draft.outline.color === hex &&
                              'ring-2 ring-primary ring-offset-1 ring-offset-background',
                          )}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                {/* Width */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <Label className="text-xs text-muted-foreground">
                      {t('postprocess.width')}
                    </Label>
                    <span className="tabular-nums text-foreground">
                      {draft.outline.width} px
                    </span>
                  </div>
                  <Slider
                    min={OUTLINE_LIMITS.width.min}
                    max={OUTLINE_LIMITS.width.max}
                    step={1}
                    value={[draft.outline.width]}
                    onValueChange={([v]) => setOutline({ width: v })}
                  />
                </div>

                {/* Feather */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <Label className="text-xs text-muted-foreground">
                      {t('postprocess.feather')}
                    </Label>
                    <span className="tabular-nums text-foreground">
                      {draft.outline.feather.toFixed(1)} px
                    </span>
                  </div>
                  <Slider
                    min={OUTLINE_LIMITS.feather.min}
                    max={OUTLINE_LIMITS.feather.max}
                    step={0.5}
                    value={[draft.outline.feather]}
                    onValueChange={([v]) => setOutline({ feather: v })}
                  />
                </div>

                {/* Opacity */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <Label className="text-xs text-muted-foreground">
                      {t('postprocess.opacity')}
                    </Label>
                    <span className="tabular-nums text-foreground">
                      {draft.outline.opacity}%
                    </span>
                  </div>
                  <Slider
                    min={OUTLINE_LIMITS.opacity.min}
                    max={OUTLINE_LIMITS.opacity.max}
                    step={1}
                    value={[draft.outline.opacity]}
                    onValueChange={([v]) => setOutline({ opacity: v })}
                  />
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs text-muted-foreground"
                  onClick={() => {
                    setOutline({
                      color: DEFAULT_OUTLINE_CONFIG.color,
                      width: DEFAULT_OUTLINE_CONFIG.width,
                      feather: DEFAULT_OUTLINE_CONFIG.feather,
                      opacity: DEFAULT_OUTLINE_CONFIG.opacity,
                    })
                    setColorInput(DEFAULT_OUTLINE_CONFIG.color)
                  }}
                >
                  <HugeiconsIcon
                    icon={RotateClockwiseIcon}
                    className="size-3.5"
                  />
                  {t('postprocess.resetOutline')}
                </Button>
              </div>
            </section>
          </div>

          {/* Right column: Live preview */}
          <div className="flex min-h-[340px] min-w-0 flex-col bg-background/50 p-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t('postprocess.previewTitle')}
              </span>
              <Segmented<PreviewBgMode>
                label={t('postprocess.previewTitle')}
                value={bgMode}
                onChange={setBgMode}
                options={[
                  { value: 'checker', label: t('postprocess.bgChecker') },
                  { value: 'dark', label: t('postprocess.bgDark') },
                  { value: 'light', label: t('postprocess.bgLight') },
                ]}
              />
            </div>

            <div
              className={cn(
                'relative flex flex-1 items-center justify-center overflow-hidden rounded-lg border border-border min-h-[260px]',
                previewBgClass(bgMode),
              )}
            >
              {previewUrl && (
                <img
                  src={previewUrl}
                  alt={t('postprocess.previewTitle')}
                  className="max-h-[420px] max-w-full object-contain select-none"
                />
              )}
              {previewLoading && (
                <div className="absolute right-2.5 top-2.5 rounded-md bg-background/80 p-1.5 backdrop-blur-sm">
                  <HugeiconsIcon
                    icon={Loading03Icon}
                    className="size-4 animate-spin text-muted-foreground"
                  />
                </div>
              )}
            </div>

            {previewMeta.isSample && (
              <p className="mt-2 text-xs text-muted-foreground">
                {t('postprocess.previewSampleNote')}
              </p>
            )}
            {!previewMeta.isSample &&
              !previewMeta.hasAlpha &&
              draft.outline.enabled && (
                <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-400">
                  <HugeiconsIcon
                    icon={Alert02Icon}
                    className="size-3.5 shrink-0"
                  />
                  {t('postprocess.previewOpaqueNote')}
                </p>
              )}

            {/* Candidate image selector strip */}
            {candidates.length > 0 && (
              <div className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setSelectedImageId(null)}
                  className={cn(
                    'flex h-11 shrink-0 items-center rounded-md border px-2.5 text-xs transition-colors',
                    selectedImageId === null
                      ? 'border-primary bg-primary/15 text-foreground'
                      : 'border-border bg-secondary/50 text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t('postprocess.previewSample')}
                </button>
                {candidates.map((c) => {
                  const isTransparent = Boolean(c.cutoutPath || c.hasAlpha === 1)
                  const thumbSrc = c.cutoutPath
                    ? cutoutThumbUrl(c.cutoutThumbnailPath, c.cutoutPath)
                    : originalThumbnailUrl(c.thumbnailPath, c.filePath)
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setSelectedImageId(c.id)}
                      className={cn(
                        'relative size-11 shrink-0 overflow-hidden rounded-md border transition-colors',
                        isTransparent && 'bg-checkerboard',
                        selectedImageId === c.id
                          ? 'border-primary ring-1 ring-primary'
                          : 'border-border opacity-75 hover:opacity-100',
                      )}
                    >
                      <img
                        src={thumbSrc}
                        alt=""
                        className="size-full object-cover"
                      />
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="border-t border-border px-6 py-3">
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            {t('common.cancel')}
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? t('common.saving') : t('postprocess.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
