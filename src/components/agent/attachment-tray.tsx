/** Chips above the input: current screen (✕ = not for this message) and images. */
import { useQuery } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Cancel01Icon,
  ComputerIcon,
  Image01Icon,
} from '@hugeicons/core-free-icons'
import type { Attachment, ScreenContext } from '@/lib/agent/types'
import { screenLabel } from '@/lib/agent/screen'
import { attachmentUrl } from '@/lib/agent/urls'
import { getAgentImageThumbs } from '@/server/functions/agent'
import { useTranslation } from '@/lib/i18n'

function RemoveButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={t('agent.composer.remove')}
      title={t('agent.composer.remove')}
      data-agent-chip-remove
      className="rounded-full p-0.5 text-muted-foreground hover:text-foreground"
    >
      <HugeiconsIcon icon={Cancel01Icon} className="size-3" />
    </button>
  )
}

export function AttachmentTray({
  screen,
  onRemoveScreen,
  attachments,
  onRemove,
}: {
  screen: ScreenContext | null
  onRemoveScreen: () => void
  attachments: Array<Attachment>
  onRemove: (index: number) => void
}) {
  const { t } = useTranslation()
  const ids = attachments
    .filter((a) => a.type === 'image')
    .map((a) => (a as { imageId: number }).imageId)
  const { data: thumbs = [] } = useQuery({
    queryKey: ['agent-thumbs', ids],
    queryFn: () => getAgentImageThumbs({ data: { ids } }),
    enabled: ids.length > 0,
    staleTime: Infinity,
  })
  if (!screen && attachments.length === 0) return null
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 px-2 pt-2"
      data-agent-tray
    >
      {screen && (
        <span
          data-agent-chip="screen"
          className="inline-flex h-6 max-w-full items-center gap-1 rounded-full border bg-muted/40 pr-1 pl-2 text-xs text-muted-foreground"
          title={screen.route}
        >
          <HugeiconsIcon icon={ComputerIcon} className="size-3 shrink-0" />
          <span className="truncate">
            {t('agent.composer.screenChip', { label: screenLabel(screen) })}
          </span>
          <RemoveButton onClick={onRemoveScreen} />
        </span>
      )}
      {attachments.map((a, i) => {
        if (a.type === 'screen') return null
        const src =
          a.type === 'upload'
            ? attachmentUrl(a.path)
            : thumbs.find((x) => x.id === a.imageId)?.thumb
        return (
          <span
            key={i}
            data-agent-chip={a.type}
            className="inline-flex h-6 items-center gap-1 rounded-full border bg-muted/40 pr-1 pl-0.5 text-xs text-muted-foreground"
          >
            <span className="grid size-5 place-items-center overflow-hidden rounded-full bg-muted">
              {src ? (
                <img src={src} alt="" className="size-full object-cover" />
              ) : (
                <HugeiconsIcon icon={Image01Icon} className="size-3" />
              )}
            </span>
            {a.type === 'image'
              ? t('agent.composer.imageChip', { id: a.imageId })
              : t('agent.composer.uploadChip')}
            <RemoveButton onClick={() => onRemove(i)} />
          </span>
        )
      })}
    </div>
  )
}
