import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { LoraListEditor } from './lora-list-editor'
import { useDraftSave } from './use-lora-draft'
import type { LoraEntry } from '@/lib/loras'
import { useTranslation } from '@/lib/i18n'

/**
 * Chars tab "Character LoRAs": a character linked to a library character
 * shows the library LoRAs read-only (+ "Edit in library"); a plain character
 * edits its own rows.
 */
export function CharacterLorasField({
  linked,
  value,
  onChange,
  engine,
}: {
  /** Linked library character (its LoRAs are used) */
  linked?: { id: number; loras: Array<LoraEntry>; projectId?: number | null }
  value: Array<LoraEntry>
  onChange: (next: Array<LoraEntry>) => void
  engine?: 'nai' | 'comfyui'
}) {
  const { t } = useTranslation()
  if (linked) {
    return (
      <LoraListEditor
        value={linked.loras}
        section="character"
        engine={engine}
        label={t('loras.characterTitle')}
        hint={
          <p className="text-xs text-muted-foreground">
            {t('loras.libraryLinked')}
          </p>
        }
        headerEnd={
          <Link
            to="/characters"
            search={{
              tab: 'characters',
              id: linked.id,
              projectId: linked.projectId ?? undefined,
              imageDetail: undefined,
            }}
            className="flex shrink-0 items-center gap-0.5 text-xs text-primary underline-offset-4 hover:underline"
            data-lora-edit-in-library
          >
            {t('loras.editInLibrary')}
            <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
          </Link>
        }
      />
    )
  }
  return (
    <LoraListEditor
      value={value}
      onChange={onChange}
      section="character"
      engine={engine}
      label={t('loras.characterTitle')}
    />
  )
}

/** Workspace slot: debounced save of `characters.loras` (pending-saves). */
export function WorkspaceCharacterLoras({
  stored,
  save,
  linked,
  engine,
}: {
  stored: Array<LoraEntry>
  save: (loras: Array<LoraEntry>) => Promise<unknown>
  linked?: { id: number; loras: Array<LoraEntry>; projectId?: number | null }
  engine?: 'nai' | 'comfyui'
}) {
  const { t } = useTranslation()
  const [value, setValue] = useDraftSave(stored, async (v) => {
    try {
      await save(v)
    } catch {
      toast.error(t('loras.saveFailed'))
    }
  })
  return (
    <CharacterLorasField
      linked={linked}
      value={value}
      onChange={setValue}
      engine={engine}
    />
  )
}
