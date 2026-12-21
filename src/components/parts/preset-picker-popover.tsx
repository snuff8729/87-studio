import { HugeiconsIcon } from '@hugeicons/react'
import { Image01Icon, Layers01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import type { ReactNode } from 'react'
import type { OutfitEntry } from '@/lib/character-parts'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { useTranslation } from '@/lib/i18n'

export interface OutfitPresetOption {
  id: number
  name: string
  entries: Array<OutfitEntry>
  thumbnailPath?: string | null
}

function thumbUrl(path: string) {
  return `/api/thumbnails/${path.replace('data/thumbnails/', '')}`
}

/**
 * Searchable visual preset list (thumbnails + item count + active tick).
 * Shared by OutfitItemsEditor (Chars/Quick) and SceneUnifiedCharacters (SceneView).
 */
export function PresetCommand({
  presets,
  activePresetId,
  onPick,
  topGroup,
  bottomGroup,
}: {
  presets: ReadonlyArray<OutfitPresetOption>
  activePresetId?: number | null
  onPick: (preset: OutfitPresetOption) => void
  topGroup?: ReactNode
  bottomGroup?: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <Command>
      <CommandInput placeholder={t('ux.presetSearch')} />
      <CommandList className="max-h-72">
        <CommandEmpty>{t('ux.presetNone')}</CommandEmpty>
        {topGroup}
        {presets.length > 0 && (
          <CommandGroup heading={t('library.tabPresets')}>
            {presets.map((p) => {
              const active = activePresetId === p.id
              return (
                <CommandItem
                  key={p.id}
                  value={`${p.name} #${p.id}`}
                  data-preset-option={p.id}
                  onSelect={() => onPick(p)}
                  className="gap-2"
                >
                  <div className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-md bg-secondary text-muted-foreground">
                    {p.thumbnailPath ? (
                      <img
                        src={thumbUrl(p.thumbnailPath)}
                        alt=""
                        className="size-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <HugeiconsIcon
                        icon={Layers01Icon}
                        className="size-3.5 opacity-60"
                      />
                    )}
                  </div>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{p.name}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {t('library.itemCount', { count: p.entries.length })}
                    </span>
                  </span>
                  {active && (
                    <HugeiconsIcon
                      icon={Tick02Icon}
                      strokeWidth={2}
                      className="size-4 shrink-0 text-primary"
                    />
                  )}
                </CommandItem>
              )
            })}
          </CommandGroup>
        )}
        {bottomGroup}
      </CommandList>
    </Command>
  )
}

export function SmallThumb({
  path,
  className = 'size-6',
}: {
  path?: string | null
  className?: string
}) {
  return (
    <div
      className={`flex shrink-0 items-center justify-center overflow-hidden rounded bg-secondary text-muted-foreground ${className}`}
    >
      {path ? (
        <img
          src={thumbUrl(path)}
          alt=""
          className="size-full object-cover"
          loading="lazy"
        />
      ) : (
        <HugeiconsIcon icon={Image01Icon} className="size-3.5 opacity-50" />
      )}
    </div>
  )
}
