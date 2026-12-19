import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon } from '@hugeicons/core-free-icons'
import { LoraListEditor, LoraRow } from './lora-list-editor'
import { useDraftSave } from './use-lora-draft'
import type { LoraEntry } from '@/lib/loras'
import { parseLoraOff, parseLoras } from '@/lib/loras'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { updateSceneLoras } from '@/server/functions/project-scenes'

function useSectionOpen(projectId: number) {
  const storageKey = `87studio-scene-loras-open:${projectId}`
  const [open, setOpenState] = useState(false)
  useEffect(() => {
    try {
      setOpenState(localStorage.getItem(storageKey) === '1')
    } catch {
      setOpenState(false)
    }
  }, [storageKey])
  const setOpen = useCallback(
    (value: boolean) => {
      setOpenState(value)
      try {
        localStorage.setItem(storageKey, value ? '1' : '0')
      } catch {
        // ignore
      }
    },
    [storageKey],
  )
  return [open, setOpen] as const
}

type SceneLoraDraft = { loras: Array<LoraEntry>; loraOff: Array<string> }

/**
 * SceneView "LoRAs": the project LoRAs (dimmed, "off in this scene" per row)
 * above the scene's own LoRAs. Saved debounced (pending-saves flush).
 * Mount with `key={sceneId}`.
 */
export function SceneLorasSection({
  projectId,
  sceneId,
  projectLoras,
  storedLoras,
  storedOff,
  engine,
  onSaved,
}: {
  projectId: number
  sceneId: number
  projectLoras: Array<LoraEntry>
  /** `project_scenes.loras` JSON */
  storedLoras: string | null | undefined
  /** `project_scenes.lora_off` JSON */
  storedOff: string | null | undefined
  engine: 'nai' | 'comfyui'
  /** After a save (route: invalidate) */
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useSectionOpen(projectId)
  const server = useMemo<SceneLoraDraft>(
    () => ({
      loras: parseLoras(storedLoras),
      loraOff: parseLoraOff(storedOff),
    }),
    [storedLoras, storedOff],
  )
  const [draft, setDraft] = useDraftSave(server, async (v) => {
    try {
      await updateSceneLoras({
        data: { sceneId, loras: v.loras, loraOff: v.loraOff },
      })
      onSaved()
    } catch {
      toast.error(t('loras.saveFailed'))
    }
  })

  const off = new Set(draft.loraOff)
  const applied =
    projectLoras.filter((l) => !off.has(l.name)).length + draft.loras.length
  const nai = engine === 'nai'

  function toggleOff(name: string) {
    const next = off.has(name)
      ? draft.loraOff.filter((n) => n !== name)
      : [...draft.loraOff, name]
    setDraft({ ...draft, loraOff: next })
  }

  return (
    <section
      className={cn(
        'flex shrink-0 flex-col border-b',
        open && 'md:max-h-[min(40%,26rem)]',
      )}
      data-scene-loras
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex h-9 shrink-0 items-center gap-1.5 px-3 text-xs font-medium uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
      >
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          className={cn('size-4 transition-transform', !open && '-rotate-90')}
        />
        {t('loras.title')}
        {applied > 0 && (
          <span className="tabular-nums text-muted-foreground/60">
            {applied}
          </span>
        )}
      </button>
      {open && (
        <div className="min-h-0 space-y-4 overflow-y-auto px-3 pb-4 sm:px-4">
          {nai && (
            <p className="text-xs text-muted-foreground" data-lora-nai-note>
              {t('loras.naiOnly')}
            </p>
          )}
          {projectLoras.length > 0 && (
            <div className="space-y-2" data-lora-section="scene-project">
              <div className="text-sm uppercase tracking-wider text-muted-foreground">
                {t('loras.fromProject')}
              </div>
              <div className={cn('space-y-1.5', nai && 'opacity-60')}>
                {projectLoras.map((entry) => {
                  const isOff = off.has(entry.name)
                  return (
                    <LoraRow
                      key={entry.name}
                      entry={entry}
                      dimmed={isOff}
                      trailing={
                        <button
                          type="button"
                          aria-pressed={isOff}
                          onClick={() => toggleOff(entry.name)}
                          data-lora-off={entry.name}
                          className={cn(
                            'h-7 shrink-0 rounded-md border px-2 text-xs transition-colors',
                            isOff
                              ? 'border-primary/40 bg-primary/15 text-foreground'
                              : 'border-border text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {t('loras.offInScene')}
                        </button>
                      }
                    />
                  )
                })}
              </div>
            </div>
          )}
          <LoraListEditor
            value={draft.loras}
            onChange={(loras) => setDraft({ ...draft, loras })}
            section="scene"
            engine={engine}
            hideNaiNote
            label={
              projectLoras.length > 0 ? t('loras.sceneOwn') : t('loras.sceneTitle')
            }
          />
        </div>
      )}
    </section>
  )
}
