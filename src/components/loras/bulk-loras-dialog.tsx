import { useEffect, useState } from 'react'
import { LoraListEditor } from './lora-list-editor'
import { useLoraLibrary } from './use-loras'
import type { LoraEntry } from '@/lib/loras'
import { loraDisplayName } from '@/lib/loras'
import { Segmented } from '@/components/common/segmented'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useTranslation } from '@/lib/i18n'

export interface BulkLorasChange {
  add?: Array<LoraEntry>
  remove?: Array<string>
  projectOff?: Array<{ name: string; off: boolean }>
}

type OffChoice = 'keep' | 'on' | 'off'

/** Selection mode "LoRAs…": add / remove scene LoRAs, project LoRAs on/off. */
export function BulkLorasDialog({
  open,
  onOpenChange,
  count,
  projectLoras,
  sceneLoraNames,
  onApply,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Checked scenes */
  count: number
  projectLoras: Array<LoraEntry>
  /** Scene LoRAs present in any checked scene (remove candidates) */
  sceneLoraNames: Array<string>
  onApply: (change: BulkLorasChange) => Promise<void>
}) {
  const { t } = useTranslation()
  const lib = useLoraLibrary()
  const [add, setAdd] = useState<Array<LoraEntry>>([])
  const [remove, setRemove] = useState<Array<string>>([])
  const [offChoices, setOffChoices] = useState<Record<string, OffChoice>>({})
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setAdd([])
    setRemove([])
    setOffChoices({})
  }, [open])

  const projectOff = Object.entries(offChoices)
    .filter(([, v]) => v !== 'keep')
    .map(([name, v]) => ({ name, off: v === 'off' }))
  const empty = add.length === 0 && remove.length === 0 && projectOff.length === 0
  const label = (name: string) =>
    lib.byName.get(name)?.display ?? loraDisplayName(name)

  async function apply() {
    setBusy(true)
    try {
      await onApply({
        ...(add.length > 0 && { add }),
        ...(remove.length > 0 && { remove }),
        ...(projectOff.length > 0 && { projectOff }),
      })
      onOpenChange(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-lg"
        data-bulk-loras
      >
        <DialogHeader className="px-4 pt-4 pb-3 pr-10">
          <DialogTitle>{t('loras.bulk.title')}</DialogTitle>
          <DialogDescription>{t('loras.bulk.desc', { count })}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 pb-4">
          <LoraListEditor
            value={add}
            onChange={setAdd}
            section="scene"
            label={t('loras.bulk.add')}
            hint={
              <p className="text-xs text-muted-foreground">
                {t('loras.bulk.addHint')}
              </p>
            }
          />

          {sceneLoraNames.length > 0 && (
            <div className="space-y-1.5" data-bulk-loras-remove>
              <div className="text-sm uppercase tracking-wider text-muted-foreground">
                {t('loras.bulk.remove')}
              </div>
              <p className="text-xs text-muted-foreground">
                {t('loras.bulk.removeHint')}
              </p>
              {sceneLoraNames.map((name) => (
                <label
                  key={name}
                  className="flex cursor-pointer items-center gap-2.5 py-1 text-sm"
                >
                  <Checkbox
                    checked={remove.includes(name)}
                    onCheckedChange={(v) =>
                      setRemove((cur) =>
                        v === true
                          ? [...cur, name]
                          : cur.filter((n) => n !== name),
                      )
                    }
                    data-bulk-lora-remove={name}
                  />
                  <span className="truncate" title={name}>
                    {label(name)}
                  </span>
                </label>
              ))}
            </div>
          )}

          <div className="space-y-2" data-bulk-loras-project>
            <div className="text-sm uppercase tracking-wider text-muted-foreground">
              {t('loras.bulk.projectOff')}
            </div>
            {projectLoras.length === 0 ? (
              <p className="text-xs text-muted-foreground/70">
                {t('loras.bulk.noProjectLoras')}
              </p>
            ) : (
              projectLoras.map((l) => (
                <div
                  key={l.name}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1"
                  data-bulk-lora-project={l.name}
                >
                  <span
                    className="min-w-0 max-w-[12rem] flex-1 truncate text-sm"
                    title={l.name}
                  >
                    {label(l.name)}
                  </span>
                  <Segmented
                    value={offChoices[l.name] ?? 'keep'}
                    label={label(l.name)}
                    onChange={(v) =>
                      setOffChoices((p) => ({ ...p, [l.name]: v }))
                    }
                    options={[
                      { value: 'keep', label: t('loras.bulk.keep') },
                      { value: 'on', label: t('loras.bulk.on') },
                      { value: 'off', label: t('loras.bulk.off') },
                    ]}
                  />
                </div>
              ))
            )}
          </div>
        </div>
        <DialogFooter className="border-t px-4 py-3">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            data-bulk-loras-apply
            disabled={busy || empty}
            onClick={() => void apply()}
          >
            {t('loras.bulk.apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
