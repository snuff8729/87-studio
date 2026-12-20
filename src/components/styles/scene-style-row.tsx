import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, RotateLeft01Icon } from '@hugeicons/core-free-icons'
import { StyleChoicePicker } from './style-choice-picker'
import { useStyleSummary } from './use-styles'
import type { StyleChoice } from '@/lib/styles'
import type { StyleEngine } from '@/lib/style-bundles'
import { parseSceneStyle } from '@/lib/styles'
import { useDraftSave } from '@/components/loras/use-lora-draft'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { updateSceneStyle } from '@/server/functions/project-scenes'

/**
 * SceneView "그림체" line: `프로젝트 따름 · 수채화` or the scene's own choice
 * (badge "이 씬만"). [바꾸기 ▾] opens the shared picker + "back to project".
 * Saved debounced (pending-saves flush). Mount with `key={sceneId}`.
 */
export function SceneStyleRow({
  sceneId,
  storedStyle,
  projectStyle,
  engine,
  onSaved,
}: {
  sceneId: number
  /** `project_scenes.style` JSON (NULL = follow the project) */
  storedStyle: string | null | undefined
  projectStyle: StyleChoice
  /** Project engine: only its styles are offered */
  engine: StyleEngine
  /** After a save (route: invalidate) */
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const summary = useStyleSummary()
  const [open, setOpen] = useState(false)
  // bumped on 'back to project' so the picker's local mode resets
  const [resetKey, setResetKey] = useState(0)
  const server = useMemo(() => parseSceneStyle(storedStyle), [storedStyle])
  const [draft, setDraft] = useDraftSave<StyleChoice | null>(
    server,
    async (v) => {
      try {
        await updateSceneStyle({ data: { sceneId, style: v } })
        onSaved()
      } catch {
        toast.error(t('styleChoice.saveFailed'))
      }
    },
  )

  const own = draft !== null
  const effective = draft ?? projectStyle
  const text = summary(effective) || t('styleChoice.none')

  return (
    <section
      className="flex h-9 shrink-0 items-center gap-2 border-b px-3"
      data-scene-style={own ? 'scene' : 'follow'}
    >
      <span className="shrink-0 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        {t('styleChoice.title')}
      </span>
      <span
        className={cn(
          'min-w-0 flex-1 truncate text-sm',
          !own && 'text-muted-foreground',
        )}
        title={own ? text : t('styleChoice.followProject', { value: text })}
        data-scene-style-value
      >
        {own ? text : t('styleChoice.followProject', { value: text })}
      </span>
      {own && (
        <Badge
          variant="outline"
          className="shrink-0 border-primary/40 bg-primary/10"
          data-scene-style-own
        >
          {t('styleChoice.sceneOnly')}
        </Badge>
      )}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            className="shrink-0"
            data-scene-style-change
          >
            {t('styleChoice.change')}
            <HugeiconsIcon icon={ArrowDown01Icon} data-icon="inline-end" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-[min(20rem,calc(100vw-1rem))] space-y-3 p-3"
          data-block-shortcuts
          data-scene-style-popover
        >
          <div className="text-xs text-muted-foreground">
            {t('styleChoice.sceneHint')}
          </div>
          <StyleChoicePicker
            key={resetKey}
            value={effective}
            onChange={(next, { explicit }) => {
              // 하나 / 여러 개 with nothing picked yet: keep following
              if (!explicit && !own) return
              setDraft(next)
            }}
            engine={engine}
          />
          <Button
            variant="outline"
            size="xs"
            className="w-full"
            disabled={!own}
            onClick={() => {
              setDraft(null)
              setResetKey((k) => k + 1)
            }}
            data-scene-style-reset
          >
            <HugeiconsIcon icon={RotateLeft01Icon} data-icon="inline-start" />
            {t('styleChoice.backToProject')}
          </Button>
        </PopoverContent>
      </Popover>
    </section>
  )
}
