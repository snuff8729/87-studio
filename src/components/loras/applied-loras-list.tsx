import { Link } from '@tanstack/react-router'
import type { AppliedLora } from '@/lib/loras'
import { formatStrength } from '@/components/loras/use-loras'
import { loraDisplayName, sanitizeLoras } from '@/lib/loras'
import { useTranslation } from '@/lib/i18n'

/** `metadata.loras` → AppliedLora[] (invalid entries dropped). */
export function parseAppliedLoras(value: unknown): Array<AppliedLora> {
  if (!Array.isArray(value)) return []
  const base = sanitizeLoras(value)
  return base.map((l) => {
    const raw = value.find(
      (v) =>
        v && typeof v === 'object' && (v as { name?: unknown }).name === l.name,
    ) as Record<string, unknown> | undefined
    const from = raw?.from
    const out: AppliedLora = {
      ...l,
      from:
        from === 'character' || from === 'scene' || from === 'style'
          ? from
          : 'project',
    }
    if (typeof raw?.character === 'string') out.character = raw.character
    if (typeof raw?.bundle === 'string') out.bundle = raw.bundle
    return out
  })
}

/** Source badge text: Project / Scene / character name / style name */
export function useLoraSourceLabel() {
  const { t } = useTranslation()
  return (l: AppliedLora) =>
    l.from === 'character'
      ? (l.character ?? t('loras.characterTitle'))
      : l.from === 'style'
        ? (l.bundle ?? t('bundles.kindStyle'))
        : l.from === 'scene'
          ? t('loras.info.fromScene')
          : t('loras.info.fromProject')
}

/**
 * LoRAs an image used (image detail / metadata inspector): name (→ /loras
 * info when `linkable`), strength, source badge, turned-on keywords.
 */
export function AppliedLorasList({
  loras,
  linkable = true,
}: {
  loras: Array<AppliedLora>
  linkable?: boolean
}) {
  const { t } = useTranslation()
  const sourceLabel = useLoraSourceLabel()
  if (loras.length === 0) return null
  return (
    <div data-image-loras>
      <span className="mb-1 block text-xs text-muted-foreground">
        {t('loras.info.title')}
      </span>
      <ul className="space-y-1">
        {loras.map((l) => (
          <li
            key={l.name}
            className="rounded-md bg-secondary/40 px-2 py-1 text-xs"
            data-image-lora={l.name}
          >
            <div className="flex min-w-0 items-center gap-2">
              {linkable ? (
                <Link
                  to="/loras"
                  search={{ lora: l.name, imageDetail: undefined }}
                  className="min-w-0 truncate font-medium hover:text-primary hover:underline"
                  title={l.name}
                >
                  {loraDisplayName(l.name)}
                </Link>
              ) : (
                <span className="min-w-0 truncate font-medium" title={l.name}>
                  {loraDisplayName(l.name)}
                </span>
              )}
              <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                {formatStrength(l.strength)}
              </span>
              <span
                className="ml-auto max-w-[45%] shrink-0 truncate rounded border border-border px-1 text-[10px] text-muted-foreground"
                data-lora-from={l.from}
              >
                {sourceLabel(l)}
              </span>
            </div>
            {l.triggers.length > 0 && (
              <div className="mt-0.5 flex flex-wrap gap-1">
                {l.triggers.map((x) => (
                  <span
                    key={x}
                    className="rounded border border-primary/30 bg-primary/10 px-1 text-[10px]"
                  >
                    {x}
                  </span>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
