import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import type { StyleChoice, StyleSummaryLabels } from '@/lib/styles'
import { styleChoiceSummary } from '@/lib/styles'
import { useTranslation } from '@/lib/i18n'
import { getStyle, listStyles } from '@/server/functions/styles'

export const STYLES_KEY = ['styles'] as const
export const styleKey = (id: number) => ['style', id] as const

export type StyleListItem = Awaited<ReturnType<typeof listStyles>>[number]

/** All styles (`['styles']`, shared with the /styles page). */
export function useStyles() {
  return useQuery({
    queryKey: STYLES_KEY,
    queryFn: () => listStyles(),
    staleTime: 30_000,
  })
}

/** One style with its images / usage (`['style', id]`). */
export function useStyle(id: number | null) {
  return useQuery({
    queryKey: styleKey(id ?? 0),
    queryFn: () => getStyle({ data: { id: id ?? 0 } }),
    enabled: id != null,
  })
}

/** id → style (list rows). */
export function useStyleMap(): Map<number, StyleListItem> {
  const { data } = useStyles()
  return useMemo(() => new Map((data ?? []).map((s) => [s.id, s])), [data])
}

/** Localized summary labels for `styleChoiceSummary`. */
export function useStyleSummary() {
  const { t } = useTranslation()
  const map = useStyleMap()
  return useMemo(() => {
    const names = new Map([...map].map(([id, s]) => [id, s.name]))
    const labels: StyleSummaryLabels = {
      others: (count) => t('styleChoice.others', { count }),
      random: t('styleChoice.random'),
      sequential: t('styleChoice.sequential'),
    }
    return (choice: StyleChoice) => styleChoiceSummary(choice, names, labels)
  }, [map, t])
}
