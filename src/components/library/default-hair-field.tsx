import type { OutfitEntry } from '@/lib/character-parts'
import type { OutfitItemInfo } from '@/components/parts/hair-picker'
import { HairPicker } from '@/components/parts/hair-picker'
import { Label } from '@/components/ui/label'
import { useTranslation } from '@/lib/i18n'

/**
 * Library character "Default hair": empty or one hair item (vars like outfit
 * rows). Controlled — the detail keeps the draft so its preview is live.
 */
export function DefaultHairField({
  value,
  onChange,
  items,
  projectId,
}: {
  value: OutfitEntry | null
  onChange: (entry: OutfitEntry | null) => void
  items: Array<OutfitItemInfo>
  /** Project-only character: its project's hair items are offered too */
  projectId?: number
}) {
  const { t } = useTranslation()
  return (
    <section className="space-y-2" data-default-hair>
      <Label className="text-sm text-muted-foreground">
        {t('library.defaultHair')}
      </Label>
      <HairPicker
        className="max-w-[32rem]"
        value={value}
        onChange={onChange}
        items={items}
        projectId={projectId}
        placeholder={t('parts.hairHintNone')}
      />
      <p className="text-xs text-muted-foreground">
        {t('library.defaultHairHint')}
      </p>
    </section>
  )
}
