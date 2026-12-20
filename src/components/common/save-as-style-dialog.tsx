import { Suspense, lazy, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { BundleDraftSource } from '@/lib/save-as-bundle'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { ExpandedEditorDialog } from '@/components/prompt-editor/expanded-editor-dialog'
import { PromptEditorHeader } from '@/components/prompt-editor/prompt-editor-header'
import { TagGalleryDialog } from '@/components/tag-gallery/tag-gallery-dialog'
import { appendTag } from '@/components/tag-gallery/use-tag-gallery'
import { createBundleFromImage } from '@/server/functions/bundles'
import { createStyleFromImage } from '@/server/functions/styles'
import { STYLES_KEY, useStyles } from '@/components/styles/use-styles'
import { useBundleNames } from '@/lib/use-bundles'
import { useTranslation } from '@/lib/i18n'
import { EngineBadge } from '@/components/styles/engine-badge'
import { formatStrength } from '@/components/loras/use-loras'
import { loraDisplayName } from '@/lib/loras'
import {
  availableStyleSettings,
  isDuplicateBundleName,
  pickStyleParams,
} from '@/lib/save-as-bundle'

const PromptEditor = lazy(() =>
  import('@/components/prompt-editor/prompt-editor').then((m) => ({
    default: m.PromptEditor,
  })),
)

function LazyPromptEditor(props: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  minHeight?: string
}) {
  return (
    <Suspense
      fallback={
        <Textarea
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          placeholder={props.placeholder}
          className="font-mono text-base min-h-[120px]"
        />
      }
    >
      <PromptEditor {...props} />
    </Suspense>
  )
}

/** Where the style's image comes from */
export type StyleImageSource =
  /** A gallery image: becomes the thumbnail + linked image */
  | { type: 'gallery'; imageId: number }
  /** An uploaded file (not in the DB): resolves to base64 for the preview */
  | { type: 'upload'; getBase64: () => Promise<string> }

function valueText(
  key: ReturnType<typeof availableStyleSettings>[number],
  p: BundleDraftSource['params'],
): string {
  switch (key) {
    case 'size':
      return `${p.width ?? '—'} × ${p.height ?? '—'}`
    case 'steps':
      return String(p.steps)
    case 'scale':
      return String(p.scale)
    case 'cfgRescale':
      return String(p.cfgRescale)
    case 'sampler':
      // only the image engine's names are in the draft
      return [p.sampler ?? p.comfySampler, p.scheduler ?? p.comfyScheduler]
        .filter(Boolean)
        .join(' · ')
  }
}

/**
 * "Save as style": a style (prompt + negative + settings + LoRAs) from an
 * image; a switch saves a text bundle (prompt only) instead.
 */
export function SaveAsStyleDialog({
  open,
  onOpenChange,
  source,
  image,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  source: BundleDraftSource
  image: StyleImageSource
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <SaveAsStyleBody
          source={source}
          image={image}
          onClose={() => onOpenChange(false)}
        />
      )}
    </Dialog>
  )
}

function SaveAsStyleBody({
  source,
  image,
  onClose,
}: {
  source: BundleDraftSource
  image: StyleImageSource
  onClose: () => void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const bundleNames = useBundleNames()
  const { data: styleList } = useStyles()
  const available = useMemo(
    () => availableStyleSettings(source.params),
    [source.params],
  )

  const [asText, setAsText] = useState(false)
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState(source.prompt)
  const [negative, setNegative] = useState(source.negative)
  const [checked, setChecked] = useState(() => new Set(available))
  const sourceLoras = source.loras ?? []
  const [loraChecked, setLoraChecked] = useState(
    () => new Set(sourceLoras.map((l) => l.name)),
  )
  const [serverDuplicate, setServerDuplicate] = useState(false)
  const [touched, setTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [contentEl, setContentEl] = useState<HTMLElement | null>(null)
  const [expand, setExpand] = useState<'prompt' | 'negative' | null>(null)
  const [tagTarget, setTagTarget] = useState<'prompt' | 'negative' | null>(null)

  const trimmed = name.trim()
  const duplicate =
    serverDuplicate ||
    isDuplicateBundleName(
      trimmed,
      asText
        ? bundleNames.map((b) => b.name)
        : (styleList ?? []).map((s) => s.name),
    )
  const nameError = duplicate
    ? asText
      ? t('styles.save.nameDuplicateBundle')
      : t('styles.save.nameDuplicate')
    : touched && !trimmed
      ? t('styles.save.nameRequired')
      : null
  const isStyle = !asText

  async function handleSave() {
    setTouched(true)
    if (!trimmed || duplicate) return
    setSaving(true)
    try {
      const imagePart =
        image.type === 'gallery'
          ? { imageId: image.imageId }
          : { imageData: await image.getBase64() }
      if (asText) {
        const result = await createBundleFromImage({
          data: { kind: 'text', name: trimmed, content: prompt, ...imagePart },
        })
        void queryClient.invalidateQueries({ queryKey: ['bundleNames'] })
        toast.success(t('styles.save.createdBundle', { name: result.name }), {
          action: {
            label: t('styles.save.openBundle'),
            onClick: () =>
              navigate({
                to: '/bundles',
                search: { bundle: result.name, imageDetail: undefined },
              }),
          },
        })
      } else {
        const result = await createStyleFromImage({
          data: {
            name: trimmed,
            engine: source.engine,
            prompt,
            negative,
            params: pickStyleParams(source.params, [...checked]),
            ...(sourceLoras.length > 0 && {
              loras: sourceLoras.filter((l) => loraChecked.has(l.name)),
            }),
            ...imagePart,
          },
        })
        void queryClient.invalidateQueries({ queryKey: STYLES_KEY })
        toast.success(t('styles.save.created', { name: result.name }), {
          action: {
            label: t('styles.save.openStyle'),
            onClick: () =>
              navigate({
                to: '/styles',
                search: { style: result.id, imageDetail: undefined },
              }),
          },
        })
      }
      onClose()
    } catch (error) {
      if (
        error instanceof Error &&
        /DUPLICATE_(BUNDLE|STYLE)_NAME/.test(error.message)
      ) {
        setServerDuplicate(true)
      } else {
        toast.error(t('styles.save.failed'))
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <DialogContent
        ref={setContentEl}
        data-save-as-style="dialog"
        className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-xl"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          contentEl
            ?.querySelector<HTMLInputElement>('[data-save-name]')
            ?.focus()
        }}
      >
        <DialogHeader className="px-4 pt-4 pb-3 pr-10">
          <DialogTitle>
            {asText ? t('styles.save.titleText') : t('styles.save.title')}
          </DialogTitle>
          <DialogDescription>
            {asText ? t('styles.save.descText') : t('styles.save.desc')}
            {image.type === 'gallery' && ` ${t('styles.save.imageHint')}`}
          </DialogDescription>
          {!asText && (
            <p
              className="flex items-center gap-1.5 text-xs text-muted-foreground"
              data-save-style-engine={source.engine}
            >
              <EngineBadge engine={source.engine} />
              {t('styles.save.engine', {
                engine: source.engine === 'comfyui' ? 'ComfyUI' : 'NovelAI',
              })}
            </p>
          )}
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
          <div className="space-y-1.5">
            <label
              htmlFor="save-bundle-name"
              className="text-sm uppercase tracking-wider text-muted-foreground"
            >
              {t('styles.save.name')}
            </label>
            <Input
              id="save-bundle-name"
              data-save-name
              value={name}
              placeholder={
                asText
                  ? t('styles.save.namePlaceholderText')
                  : t('styles.save.namePlaceholder')
              }
              aria-invalid={!!nameError}
              onChange={(e) => {
                setName(e.target.value)
                setServerDuplicate(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSave()
              }}
            />
            {nameError && (
              <p
                className="text-xs text-destructive"
                data-save-name-error
                role="alert"
              >
                {nameError}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <PromptEditorHeader
              label={t('styles.save.prompt')}
              uppercase
              onExpand={() => setExpand('prompt')}
              onOpenTagGallery={() => setTagTarget('prompt')}
            />
            <LazyPromptEditor
              value={prompt}
              onChange={setPrompt}
              placeholder={t('styles.detail.promptPlaceholder')}
              minHeight="140px"
            />
          </div>

          {isStyle && (
            <>
              <div className="space-y-1.5" data-save-negative>
                <PromptEditorHeader
                  label={t('styles.save.negative')}
                  uppercase
                  onExpand={() => setExpand('negative')}
                  onOpenTagGallery={() => setTagTarget('negative')}
                />
                <LazyPromptEditor
                  value={negative}
                  onChange={setNegative}
                  placeholder={t('styles.detail.negativePlaceholder')}
                  minHeight="90px"
                />
              </div>

              <div className="space-y-1" data-save-settings>
                <span className="text-sm uppercase tracking-wider text-muted-foreground">
                  {t('styles.save.settings')}
                </span>
                {available.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t('styles.save.settingsNone')}
                  </p>
                ) : (
                  <div>
                    {available.map((key) => (
                      <label
                        key={key}
                        className="flex cursor-pointer items-baseline gap-2.5 py-1"
                      >
                        <Checkbox
                          checked={checked.has(key)}
                          onCheckedChange={(v) =>
                            setChecked((cur) => {
                              const next = new Set(cur)
                              if (v === true) next.add(key)
                              else next.delete(key)
                              return next
                            })
                          }
                          className="shrink-0 self-center"
                          data-save-setting={key}
                        />
                        <span className="text-sm">
                          {t(`metadataImport.${key}` as any)}
                        </span>
                        <span className="min-w-0 break-all font-mono text-xs text-muted-foreground">
                          {valueText(key, source.params)}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {sourceLoras.length > 0 && (
                <div className="space-y-1" data-save-loras>
                  <span className="text-sm uppercase tracking-wider text-muted-foreground">
                    {t('loras.saveBundle.title')}
                  </span>
                  <p className="text-xs text-muted-foreground">
                    {t('loras.saveBundle.hint')}
                  </p>
                  {sourceLoras.map((l) => (
                    <label
                      key={l.name}
                      className="flex cursor-pointer items-baseline gap-2.5 py-1"
                    >
                      <Checkbox
                        checked={loraChecked.has(l.name)}
                        onCheckedChange={(v) =>
                          setLoraChecked((cur) => {
                            const next = new Set(cur)
                            if (v === true) next.add(l.name)
                            else next.delete(l.name)
                            return next
                          })
                        }
                        className="shrink-0 self-center"
                        data-save-lora={l.name}
                      />
                      <span className="min-w-0 truncate text-sm" title={l.name}>
                        {loraDisplayName(l.name)}
                      </span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">
                        {formatStrength(l.strength)}
                      </span>
                      {l.triggers.length > 0 && (
                        <span className="min-w-0 truncate text-xs text-muted-foreground">
                          {l.triggers.join(', ')}
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        <label
          className="flex cursor-pointer items-center gap-2.5 border-t px-4 py-2.5"
          data-save-as-text
        >
          <Switch
            checked={asText}
            onCheckedChange={(v) => {
              setAsText(v)
              setServerDuplicate(false)
            }}
            aria-label={t('styles.save.asText')}
          />
          <span className="min-w-0">
            <span className="block text-sm">{t('styles.save.asText')}</span>
            <span className="block text-xs text-muted-foreground">
              {t('styles.save.asTextHint')}
            </span>
          </span>
        </label>

        <DialogFooter className="border-t px-4 py-3">
          <Button variant="outline" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button
            data-save-submit
            onClick={() => void handleSave()}
            disabled={saving || duplicate}
          >
            {t('common.save')}
          </Button>
        </DialogFooter>

        <TagGalleryDialog
          open={tagTarget !== null}
          onOpenChange={(o) => {
            if (!o) setTagTarget(null)
          }}
          container={contentEl}
          onInsertTag={(tag) => {
            if (tagTarget === 'negative') setNegative((v) => appendTag(v, tag))
            else setPrompt((v) => appendTag(v, tag))
          }}
        />
      </DialogContent>
      <ExpandedEditorDialog
        open={expand !== null}
        onOpenChange={(o) => {
          if (!o) setExpand(null)
        }}
        title={
          expand === 'negative'
            ? t('styles.save.negative')
            : t('styles.save.prompt')
        }
        value={expand === 'negative' ? negative : prompt}
        onChange={expand === 'negative' ? setNegative : setPrompt}
      />
    </>
  )
}
