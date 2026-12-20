import { HugeiconsIcon } from '@hugeicons/react'
import { Tick02Icon } from '@hugeicons/core-free-icons'
import { StyleThumb } from '@/components/styles/style-thumb'
import { useStyles } from '@/components/styles/use-styles'
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { useTranslation } from '@/lib/i18n'

/** ＋ Filter → Style: pick a style (search) for `?style=<id>`. */
export function StyleFilterDialog({
  open,
  onOpenChange,
  current,
  onApply,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  current?: number
  onApply: (id: number) => void
}) {
  const { t } = useTranslation()
  const { data, isLoading } = useStyles()

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('styles.filter.title')}
      description={t('styles.filter.description')}
      className="sm:max-w-lg"
    >
      <Command data-style-filter-dialog>
        <CommandInput placeholder={t('styles.search')} />
        <CommandList className="max-h-[min(24rem,60vh)]">
          <CommandEmpty>
            {isLoading ? t('common.loading') : t('styles.filter.empty')}
          </CommandEmpty>
          {(data ?? []).map((s) => (
            <CommandItem
              key={s.id}
              value={`${s.name} #${s.id}`}
              data-style-filter-option={s.id}
              onSelect={() => {
                onApply(s.id)
                onOpenChange(false)
              }}
              className="gap-2"
            >
              <StyleThumb url={s.thumbUrl} className="size-7" />
              <span className="min-w-0 flex-1 truncate text-sm">{s.name}</span>
              <span className="text-xs tabular-nums text-muted-foreground">
                {t('styles.filter.imageCount', { count: s.imageCount })}
              </span>
              {current === s.id && <HugeiconsIcon icon={Tick02Icon} />}
            </CommandItem>
          ))}
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
