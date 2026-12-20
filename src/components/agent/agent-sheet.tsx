/** Mobile (<768px) agent: bottom sheet at 90vh, no move/resize (spec §4.1). */
import { HugeiconsIcon } from '@hugeicons/react'
import { AiChat02Icon, Cancel01Icon } from '@hugeicons/core-free-icons'
import { useAgent } from './agent-provider'
import { AgentBody, AgentTitleControls } from './agent-body'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet'
import { useTranslation } from '@/lib/i18n'

export function AgentSheet() {
  const { t } = useTranslation()
  const { open, close } = useAgent()
  return (
    <Sheet
      open={open}
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className="gap-0 p-0 data-[side=bottom]:h-[90vh]"
        data-agent-root
        data-agent-sheet
      >
        <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
          <HugeiconsIcon
            icon={AiChat02Icon}
            className="size-4 shrink-0 text-muted-foreground"
          />
          <SheetTitle className="shrink-0 text-sm font-medium">
            {t('agent.title')}
          </SheetTitle>
          <SheetDescription className="sr-only">
            {t('agent.title')}
          </SheetDescription>
          <AgentTitleControls compact />
          <button
            type="button"
            onClick={close}
            aria-label={t('agent.close')}
            data-agent-close
            className="rounded p-1.5 text-muted-foreground hover:text-foreground"
          >
            <HugeiconsIcon icon={Cancel01Icon} className="size-4" />
          </button>
        </div>
        <AgentBody wide={false} />
      </SheetContent>
    </Sheet>
  )
}
