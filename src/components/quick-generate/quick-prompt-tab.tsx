import { useState } from 'react'
import { LazyPromptEditor } from './lazy-prompt-editor'
import type { ReactNode } from 'react'
import type { QuickGenerateState } from './types'
import type { FieldFocus } from '@/components/common/external-change-bar'
import { ExternalChangeBar } from '@/components/common/external-change-bar'
import { useTranslation } from '@/lib/i18n'
import { useBundleNames } from '@/lib/use-bundles'
import { ExpandedEditorDialog } from '@/components/prompt-editor/expanded-editor-dialog'
import { PromptEditorHeader } from '@/components/prompt-editor/prompt-editor-header'
import {
  appendTag,
  useTagGallery,
} from '@/components/tag-gallery/use-tag-gallery'

export function QuickPromptTab({
  state,
  setState: rawSetState,
  focus,
  externalChanges,
  onLoadExternal,
  onKeepExternal,
  headerSlot,
}: {
  state: QuickGenerateState
  setState: React.Dispatch<React.SetStateAction<QuickGenerateState>>
  /** Editor protection (agent changes): fields 'generalPrompt' | 'negativePrompt'. */
  focus?: FieldFocus
  externalChanges?: ReadonlySet<string>
  onLoadExternal?: (field: string) => void
  onKeepExternal?: (field: string) => void
  headerSlot?: ReactNode
}) {
  // every edit here is typing into a prompt field
  const setState: typeof rawSetState = (action) => {
    focus?.noteEdit('generalPrompt')
    focus?.noteEdit('negativePrompt')
    rawSetState(action)
  }
  const bar = (field: string) =>
    externalChanges?.has(field) && onLoadExternal ? (
      <ExternalChangeBar
        onLoad={() => onLoadExternal(field)}
        onKeep={onKeepExternal ? () => onKeepExternal(field) : undefined}
      />
    ) : null
  const { t } = useTranslation()
  const bundleNames = useBundleNames()
  const tagGallery = useTagGallery()
  const [expand, setExpand] = useState<'general' | 'negative' | null>(null)

  const expandValue =
    expand === 'general'
      ? state.generalPrompt
      : expand === 'negative'
        ? state.negativePrompt
        : ''

  const expandOnChange = (v: string) => {
    if (expand === 'general')
      setState((prev) => ({ ...prev, generalPrompt: v }))
    else if (expand === 'negative')
      setState((prev) => ({ ...prev, negativePrompt: v }))
  }

  return (
    <div className="space-y-3">
      {headerSlot}
      {/* General Prompt */}
      <div
        className="space-y-1.5"
        data-sync-field="generalPrompt"
        {...focus?.bind('generalPrompt')}
      >
        <PromptEditorHeader
          label={t('quickGenerate.prompt')}
          uppercase
          onExpand={() => setExpand('general')}
          onOpenTagGallery={() =>
            tagGallery.openFor((tag) =>
              setState((prev) => ({
                ...prev,
                generalPrompt: appendTag(prev.generalPrompt, tag),
              })),
            )
          }
        />
        <LazyPromptEditor
          value={state.generalPrompt}
          onChange={(v) => setState((prev) => ({ ...prev, generalPrompt: v }))}
          placeholder={t('quickGenerate.promptPlaceholder')}
          minHeight="200px"
          bundleNames={bundleNames}
        />
        {bar('generalPrompt')}
      </div>

      {/* Negative Prompt */}
      <div
        className="space-y-1.5"
        data-sync-field="negativePrompt"
        {...focus?.bind('negativePrompt')}
      >
        <PromptEditorHeader
          label={t('quickGenerate.negativePrompt')}
          uppercase
          onExpand={() => setExpand('negative')}
          onOpenTagGallery={() =>
            tagGallery.openFor((tag) =>
              setState((prev) => ({
                ...prev,
                negativePrompt: appendTag(prev.negativePrompt, tag),
              })),
            )
          }
        />
        <LazyPromptEditor
          value={state.negativePrompt}
          onChange={(v) => setState((prev) => ({ ...prev, negativePrompt: v }))}
          placeholder={t('quickGenerate.negativePlaceholder')}
          minHeight="120px"
          bundleNames={bundleNames}
        />
        {bar('negativePrompt')}
      </div>

      <div
        className="contents"
        {...(expand &&
          focus?.bind(
            expand === 'general' ? 'generalPrompt' : 'negativePrompt',
          ))}
      >
        <ExpandedEditorDialog
          open={expand !== null}
          onOpenChange={(open) => {
            if (!open) setExpand(null)
          }}
          title={
            expand === 'general'
              ? t('quickGenerate.prompt')
              : expand === 'negative'
                ? t('quickGenerate.negativePrompt')
                : ''
          }
          value={expandValue}
          onChange={expandOnChange}
          bundleNames={bundleNames}
        />
      </div>
      {tagGallery.dialog}
    </div>
  )
}
