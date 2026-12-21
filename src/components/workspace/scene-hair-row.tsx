import { useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import type { ReactNode } from 'react'
import type { OutfitEntry } from '@/lib/character-parts'
import type { HairSource, SceneHair } from '@/lib/hair'
import type { OutfitItemInfo } from '@/components/parts/hair-picker'
import { withEntryVar } from '@/lib/character-parts'
import { HairCommand } from '@/components/parts/hair-picker'
import { VarInput } from '@/components/parts/var-input'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CommandGroup, CommandItem } from '@/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

/**
 * Scene hair line: "Hair: <name> · <source>" + [Change ▾] (follow / hair
 * list / no hair). A scene pick shows "This scene only" + back to follow.
 */
export function SceneHairRow({
  hair,
  sceneHair,
  items,
  projectId,
  badges,
  dimmed = false,
  onChange,
}: {
  /** Resolved hair for this character in this scene */
  hair: { entry: OutfitEntry | null; source: HairSource | null }
  sceneHair: SceneHair
  items: Array<OutfitItemInfo>
  projectId?: number
  /** Covered / partly covered / empty badges of the resolved hair */
  badges?: ReactNode
  /** Resolved hair fully covered here */
  dimmed?: boolean
  onChange: (next: SceneHair) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const item = hair.entry
    ? items.find((i) => i.id === hair.entry?.id)
    : undefined
  const own = sceneHair !== null
  const ownEntry = sceneHair && sceneHair !== 'none' ? sceneHair : null
  const vars = ownEntry ? (item?.variables ?? []) : []

  return (
    <div className="space-y-1" data-scene-hair={own ? 'scene' : 'follow'}>
      <div className="flex min-h-8 flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
        <span
          className={cn('min-w-0 truncate', dimmed && 'opacity-50')}
          data-scene-hair-name
        >
          {item
            ? t('sceneParts.hairName', { name: item.name })
            : t('sceneParts.hairNone')}
        </span>
        {item && hair.source && hair.source !== 'scene' && (
          <span
            className="text-xs text-muted-foreground"
            data-scene-hair-source={hair.source}
          >
            · {t(`sceneParts.hairSource.${hair.source}`)}
          </span>
        )}
        {own && (
          <Badge
            variant="outline"
            className="h-5 border-primary/40 px-1.5 text-[11px] text-primary"
            data-scene-hair-own
          >
            {t('sceneParts.hairSource.scene')}
          </Badge>
        )}
        {badges}
        <span className="flex-1" />
        {own && (
          <Button
            variant="ghost"
            size="xs"
            data-scene-hair-reset
            onClick={() => onChange(null)}
          >
            {t('sceneParts.hairReset')}
          </Button>
        )}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="xs"
              className="gap-1"
              data-scene-hair-change
            >
              {t('sceneParts.hairChange')}
              <HugeiconsIcon icon={ArrowDown01Icon} className="size-3.5" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-64 p-0"
            data-scene-hair-popover
          >
            <HairCommand
              items={items}
              projectId={projectId}
              current={ownEntry?.id ?? null}
              onPick={(picked) => {
                if (picked.id !== ownEntry?.id) onChange({ id: picked.id })
                setOpen(false)
              }}
              extra={
                <CommandGroup>
                  <CommandItem
                    value="__follow__"
                    data-scene-hair-follow
                    onSelect={() => {
                      onChange(null)
                      setOpen(false)
                    }}
                  >
                    <span className="flex-1">{t('sceneParts.hairFollow')}</span>
                    {!own && (
                      <HugeiconsIcon
                        icon={Tick02Icon}
                        strokeWidth={2}
                        className="size-4"
                      />
                    )}
                  </CommandItem>
                  <CommandItem
                    value="__none__"
                    data-scene-hair-none
                    onSelect={() => {
                      onChange('none')
                      setOpen(false)
                    }}
                  >
                    <span className="flex-1">{t('sceneParts.hairNoHair')}</span>
                    {sceneHair === 'none' && (
                      <HugeiconsIcon
                        icon={Tick02Icon}
                        strokeWidth={2}
                        className="size-4"
                      />
                    )}
                  </CommandItem>
                </CommandGroup>
              }
            />
          </PopoverContent>
        </Popover>
      </div>
      {ownEntry && vars.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-1" data-outfit-vars>
          {vars.map((v) => (
            <VarInput
              key={v.name}
              name={v.name}
              placeholder={v.default || t('parts.varEmpty')}
              value={ownEntry.vars?.[v.name] ?? ''}
              onCommit={(next) =>
                onChange(withEntryVar(ownEntry, v.name, next))
              }
            />
          ))}
        </div>
      )}
    </div>
  )
}
