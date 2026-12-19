import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import { Add01Icon } from '@hugeicons/core-free-icons'
import { LoraThumb } from './lora-thumb'
import { useLoraLibrary } from './use-loras'
import type { LoraListItem } from '@/server/functions/loras'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { useTranslation } from '@/lib/i18n'

/** Folder groups (root first), items sorted by display name inside. */
export function groupByFolder(items: Array<LoraListItem>) {
  const groups = new Map<string, Array<LoraListItem>>()
  for (const item of items) {
    const list = groups.get(item.folder) ?? []
    list.push(item)
    groups.set(item.folder, list)
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)))
    .map(([folder, list]) => ({
      folder,
      items: [...list].sort((x, y) => x.display.localeCompare(y.display)),
    }))
}

/** ＋ Add LoRA: Popover + Command search (folder groups, thumbnails, keywords). */
export function LoraPicker({
  existing,
  onPick,
  disabled,
}: {
  /** Names already in the list (shown disabled) */
  existing: Array<string>
  onPick: (item: LoraListItem) => void
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const lib = useLoraLibrary()
  const groups = useMemo(
    () => groupByFolder((lib.data?.items ?? []).filter((i) => !i.missing)),
    [lib.data],
  )
  const unavailable = lib.data?.available === 'none'

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="xs"
          disabled={disabled}
          data-lora-add
        >
          <HugeiconsIcon icon={Add01Icon} />
          {t('loras.add')}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-80 p-0"
        data-block-shortcuts
        data-lora-picker
      >
        {unavailable ? (
          <p className="p-3 text-xs text-muted-foreground">
            {lib.data?.reason === 'noFolder'
              ? t('loras.unavailable.noFolder')
              : t('loras.unavailable.noDir')}{' '}
            <Link
              to="/settings"
              search={{ imageDetail: undefined }}
              hash="settings-comfyui"
              className="text-primary underline-offset-4 hover:underline"
            >
              {t('loras.openSettings')}
            </Link>
          </p>
        ) : (
          <Command>
            <CommandInput placeholder={t('loras.search')} />
            <CommandList className="max-h-80">
              <CommandEmpty>
                {lib.isLoading ? t('common.loading') : t('loras.noResults')}
              </CommandEmpty>
              {groups.map((g) => (
                <CommandGroup
                  key={g.folder}
                  heading={g.folder || t('loras.root')}
                >
                  {g.items.map((item) => {
                    const added = existing.includes(item.name)
                    return (
                      <CommandItem
                        key={item.name}
                        value={`${item.name} ${item.triggers.map((x) => x.text).join(' ')}`}
                        disabled={added}
                        data-lora-option={item.name}
                        onSelect={() => {
                          onPick(item)
                          setOpen(false)
                        }}
                        className="gap-2"
                      >
                        <LoraThumb url={item.thumbUrl} className="size-7" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm">
                            {item.display}
                          </span>
                          <span className="block truncate text-[11px] text-muted-foreground">
                            {added
                              ? t('loras.alreadyAdded')
                              : item.triggers.length > 0
                                ? item.triggers
                                    .slice(0, 4)
                                    .map((x) => x.text)
                                    .join(', ')
                                : t('loras.noKeywords')}
                          </span>
                        </span>
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        )}
      </PopoverContent>
    </Popover>
  )
}
