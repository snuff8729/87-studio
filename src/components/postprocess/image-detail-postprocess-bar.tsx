import { useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Eraser01Icon,
  Loading03Icon,
  RotateClockwiseIcon,
} from '@hugeicons/core-free-icons'
import { usePreviewBg, useShowOriginal } from './use-postprocess'
import type { PreviewBgMode } from './use-postprocess'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/common/segmented'
import {
  removeImageBackground,
  restoreImageBackground,
} from '@/server/functions/postprocess'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export interface CutoutChangeEventDetail {
  id: number
  cutoutPath: string | null
  cutoutThumbnailPath: string | null
}

export function emitCutoutUpdated(updates: Array<CutoutChangeEventDetail>) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent('postprocess:cutout-updated', { detail: updates }),
  )
}

export function ImageDetailPostprocessBar({
  imageId,
  hasAlpha,
  hasCutout,
  outlineEnabled,
  onCutoutChange,
}: {
  imageId: number
  hasAlpha: boolean
  hasCutout: boolean
  outlineEnabled: boolean
  onCutoutChange: (next: CutoutChangeEventDetail) => void
}) {
  const { t } = useTranslation()
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [showOriginal, setShowOriginal] = useShowOriginal()
  const [bgMode, setBgMode] = usePreviewBg()

  const isTransparent = (showOriginal ? hasAlpha : hasCutout || hasAlpha)
  const canToggleOriginal = hasCutout || (hasAlpha && outlineEnabled)

  async function handleRemoveBg() {
    setBusy(true)
    try {
      const res = await removeImageBackground({ data: { imageId } })
      const update: CutoutChangeEventDetail = {
        id: res.id,
        cutoutPath: res.cutoutPath,
        cutoutThumbnailPath: res.cutoutThumbnailPath,
      }
      onCutoutChange(update)
      emitCutoutUpdated([update])
      if (showOriginal) setShowOriginal(false)
      toast.success(t('postprocess.removeBgSuccess'))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.includes('BG_REMOVE_MODEL_NOT_INSTALLED')) {
        toast.error(t('postprocess.removeBgNeedModel'), {
          action: {
            label: t('nav.settings'),
            onClick: () =>
              router.navigate({
                to: '/settings',
                search: { imageDetail: undefined },
              }),
          },
        })
      } else if (msg.includes('EMPTY_FOREGROUND')) {
        toast.error(t('postprocess.removeBgEmpty'))
      } else {
        toast.error(t('postprocess.removeBgFailed'))
      }
    } finally {
      setBusy(false)
    }
  }

  async function handleRestoreBg() {
    setBusy(true)
    try {
      const res = await restoreImageBackground({ data: { imageId } })
      const update: CutoutChangeEventDetail = {
        id: res.id,
        cutoutPath: null,
        cutoutThumbnailPath: null,
      }
      onCutoutChange(update)
      emitCutoutUpdated([update])
      toast.success(t('postprocess.restoreBgSuccess'))
    } catch {
      toast.error(t('postprocess.removeBgFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-lg border border-border bg-card/90 px-2 py-1.5 shadow-lg backdrop-blur-md">
      {!hasCutout ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          disabled={busy}
          onClick={handleRemoveBg}
          data-detail-remove-bg
        >
          <HugeiconsIcon
            icon={busy ? Loading03Icon : Eraser01Icon}
            className={cn('size-3.5', busy && 'animate-spin')}
          />
          {busy ? t('postprocess.removingBg') : t('postprocess.removeBg')}
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          disabled={busy}
          onClick={handleRestoreBg}
          data-detail-restore-bg
        >
          <HugeiconsIcon
            icon={busy ? Loading03Icon : RotateClockwiseIcon}
            className={cn('size-3.5', busy && 'animate-spin')}
          />
          {t('postprocess.restoreBg')}
        </Button>
      )}

      {canToggleOriginal && (
        <>
          <div className="h-4 w-px bg-border" />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={cn(
              'h-7 px-2 text-xs',
              showOriginal && 'bg-primary/15 text-primary',
            )}
            onClick={() => setShowOriginal(!showOriginal)}
            data-detail-toggle-original
          >
            {showOriginal
              ? t('postprocess.viewOriginal')
              : t('postprocess.viewProcessed')}
          </Button>
        </>
      )}

      {isTransparent && (
        <>
          <div className="h-4 w-px bg-border" />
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
        </>
      )}
    </div>
  )
}
