import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon } from '@hugeicons/core-free-icons'
import { issueLines, notReadyLines, useRegisteredWorkflows } from './use-comfy'
import type { InputPin } from '@/lib/comfy-types'
import type { TranslationKeys } from '@/lib/i18n/types'
import { positionCanvas } from '@/lib/character-positions'
import { useTranslation } from '@/lib/i18n'

type T = (
  key: TranslationKeys,
  params?: Record<string, string | number>,
) => string

export function isComfyEngine(params: Record<string, unknown>): boolean {
  return params.engine === 'comfyui'
}

/**
 * Position canvas for the Chars tab: ComfyUI gets positions through the
 * character list, so the NAI V3 rule (no positions) doesn't apply.
 */
export function editorPositions(params: Record<string, unknown>) {
  const { model, width, height } = params as {
    model?: string
    width?: number
    height?: number
  }
  return isComfyEngine(params)
    ? positionCanvas({ width, height })
    : positionCanvas({ model, width, height })
}

/** The registered workflow the params point at (undefined while loading / none). */
export function useSelectedWorkflow(params: Record<string, unknown>) {
  const comfy = isComfyEngine(params)
  const q = useRegisteredWorkflows(comfy)
  const id =
    typeof params.comfyWorkflowId === 'number' ? params.comfyWorkflowId : null
  const workflow = id != null ? q.data?.find((w) => w.id === id) : undefined
  return { comfy, id, workflow, workflows: q.data, loading: q.isLoading }
}

/**
 * Why Generate is disabled (spec §2.4, rule 11): engine ComfyUI and no
 * workflow, or a workflow that isn't OK. Offline with file checks passing
 * is reported as status 'ok' (+ offline) by the server, so it's allowed.
 * null = not blocked (also while the list loads; the server re-checks).
 */
export function useComfyGenerateBlock(
  params: Record<string, unknown>,
): string | null {
  const { t } = useTranslation()
  const { comfy, id, workflow, workflows } = useSelectedWorkflow(params)
  if (!comfy) return null
  if (id == null) return t('comfy.blocked.noWorkflow')
  if (!workflows) return null
  if (!workflow) return t('comfy.blocked.unregistered')
  if (workflow.status !== 'ok') {
    const first = issueLines(workflow.issues, t, 1)[0]
    return t('comfy.blocked.notReady', {
      reason: first ?? t('comfy.issue.unknown'),
    })
  }
  return null
}

/** Pins of the selected workflow that are not wired (null = unknown / NAI). */
export function unusedPinsOf(
  connected: ReadonlyArray<InputPin> | undefined,
): ((pin: InputPin) => boolean) | null {
  if (!connected) return null
  const set = new Set(connected)
  return (pin) => !set.has(pin)
}

/**
 * Toast for `COMFY_WORKFLOW_NOT_READY:<issues>` thrown when queueing or
 * retrying. Returns false for other errors (caller shows its own toast).
 */
export function toastComfyNotReady(err: unknown, t: T): boolean {
  const lines = notReadyLines(err, t)
  if (!lines) return false
  toast.error(t('comfy.notReady'), {
    description: (
      <ul data-comfy-not-ready>
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    ),
  })
  return true
}

/** "최신 워크플로로 다시 시도했어요" when a retry/resume refreshed the copy. */
export function toastIfRefreshed(result: unknown, t: T) {
  if (
    result &&
    typeof result === 'object' &&
    (result as { refreshed?: unknown }).refreshed === true
  )
    toast.info(t('comfy.refreshed'))
}

/** Refs tab body with ComfyUI (spec §2.4): references are NovelAI-only. */
export function RefsDisabledNote() {
  const { t } = useTranslation()
  return (
    <p
      data-testid="refs-disabled-note"
      className="rounded-md border border-dashed px-3 py-6 text-center text-xs text-muted-foreground"
    >
      {t('comfy.refsDisabledNote')}
    </p>
  )
}

/** One line above the Generate button saying why it is disabled (rule 11). */
export function GenerateBlockedReason({ reason }: { reason: string | null }) {
  if (!reason) return null
  return (
    <p
      data-testid="generate-blocked-reason"
      className="flex items-start gap-1.5 text-xs text-amber-400"
    >
      <HugeiconsIcon icon={Alert02Icon} className="mt-px size-3.5 shrink-0" />
      <span className="min-w-0">{reason}</span>
    </p>
  )
}
