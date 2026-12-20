import { useEffect, useState } from 'react'
import { StyleChoicePicker } from './style-choice-picker'
import { useStyleSummary } from './use-styles'
import type { StyleChoice } from '@/lib/styles'
import type { StyleEngine } from '@/lib/style-bundles'
import { NO_STYLE } from '@/lib/styles'
import { Segmented } from '@/components/common/segmented'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useTranslation } from '@/lib/i18n'

type Target = 'follow' | 'set'

/** Selection mode "그림체…": checked scenes follow the project, or all get one choice. */
export function BulkStyleDialog({
  open,
  onOpenChange,
  count,
  projectStyle,
  engine,
  onApply,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Checked scenes */
  count: number
  projectStyle: StyleChoice
  /** Project engine: only its styles are offered */
  engine: StyleEngine
  /** null = follow the project */
  onApply: (style: StyleChoice | null) => Promise<void>
}) {
  const { t } = useTranslation()
  const summary = useStyleSummary()
  const [target, setTarget] = useState<Target>('follow')
  const [choice, setChoice] = useState<StyleChoice>(NO_STYLE)
  const [resetKey, setResetKey] = useState(0)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setTarget('follow')
    setChoice(projectStyle)
    setResetKey((k) => k + 1)
  }, [open, projectStyle])

  const projectText = summary(projectStyle) || t('styleChoice.none')
  const newText =
    target === 'follow'
      ? t('styleChoice.followProject', { value: projectText })
      : summary(choice) || t('styleChoice.none')

  async function apply() {
    setBusy(true)
    try {
      await onApply(target === 'follow' ? null : choice)
      onOpenChange(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-md"
        data-bulk-style
      >
        <DialogHeader className="px-4 pt-4 pb-3 pr-10">
          <DialogTitle>{t('styleChoice.bulk.title')}</DialogTitle>
          <DialogDescription>
            {t('styleChoice.bulk.desc', { count })}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
          <Segmented
            value={target}
            options={[
              { value: 'follow', label: t('styleChoice.bulk.follow') },
              { value: 'set', label: t('styleChoice.bulk.set') },
            ]}
            onChange={setTarget}
            label={t('styleChoice.bulk.title')}
            className="w-full"
          />
          {target === 'set' && (
            <StyleChoicePicker
              key={resetKey}
              value={choice}
              onChange={setChoice}
              engine={engine}
            />
          )}
          <p
            className="rounded-md bg-secondary/40 px-3 py-2 text-xs"
            data-bulk-style-result
          >
            <span className="text-muted-foreground">
              {t('styleChoice.bulk.result')}
            </span>{' '}
            {newText}
          </p>
        </div>
        <DialogFooter className="border-t px-4 py-3">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            data-bulk-style-apply
            disabled={busy}
            onClick={() => void apply()}
          >
            {t('styleChoice.bulk.apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
