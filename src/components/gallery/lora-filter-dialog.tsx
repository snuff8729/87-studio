import { useMemo } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { Tick02Icon } from '@hugeicons/core-free-icons'
import { LoraThumb } from '@/components/loras/lora-thumb'
import { groupByFolder } from '@/components/loras/lora-picker'
import { useLoraLibrary } from '@/components/loras/use-loras'
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { useTranslation } from '@/lib/i18n'

/** ＋ Filter → LoRA: pick a LoRA (search, folder groups) for `?lora=`. */
export function LoraFilterDialog({
  open,
  onOpenChange,
  current,
  onApply,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  current?: string
  onApply: (name: string) => void
}) {
  const { t } = useTranslation()
  const lib = useLoraLibrary()
  // LoRAs that were used for images first matter most, but every LoRA is
  // listed (missing files too: their images keep the name)
  const groups = useMemo(() => groupByFolder(lib.data?.items ?? []), [lib.data])

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('gallery.filterLora')}
      description={t('gallery.filterLoraDescription')}
      className="sm:max-w-lg"
    >
      <Command data-lora-filter-dialog>
        <CommandInput placeholder={t('loras.search')} />
        <CommandList className="max-h-[min(24rem,60vh)]">
          <CommandEmpty>
            {lib.isLoading ? t('common.loading') : t('loras.noResults')}
          </CommandEmpty>
          {groups.map((g) => (
            <CommandGroup key={g.folder} heading={g.folder || t('loras.root')}>
              {g.items.map((item) => (
                <CommandItem
                  key={item.name}
                  value={`${item.name} ${item.triggers.map((x) => x.text).join(' ')}`}
                  data-lora-filter-option={item.name}
                  onSelect={() => {
                    onApply(item.name)
                    onOpenChange(false)
                  }}
                  className="gap-2"
                >
                  <LoraThumb url={item.thumbUrl} className="size-7" />
                  <span className="min-w-0 flex-1 truncate text-sm">
                    {item.display}
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {t('gallery.loraImageCount', { count: item.imageCount })}
                  </span>
                  {current === item.name && <HugeiconsIcon icon={Tick02Icon} />}
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
