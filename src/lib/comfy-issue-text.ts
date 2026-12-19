/**
 * Human-readable ComfyUI workflow issue lines (spec §2.3 wording), i18n-aware
 * twin of `describeIssues` in comfy-workflow-check.ts. Pure: takes `t`.
 */
import type { WorkflowIssue } from './comfy-types'
import type { TranslationKeys } from './i18n/types'

export type T = (
  key: TranslationKeys,
  params?: Record<string, string | number>,
) => string

export function issueLine(i: WorkflowIssue, t: T): string {
  switch (i.code) {
    case 'noInput':
      return t('comfy.issue.noInput')
    case 'multipleInputs':
      return t('comfy.issue.multipleInputs')
    case 'noOutput':
      return t('comfy.issue.noOutput')
    case 'notSaved':
    case 'staleSave':
      return t('comfy.issue.needsSave')
    case 'missingNode':
      return t('comfy.issue.missingNode', {
        type: i.nodeType ?? '?',
        id: i.nodeId ?? '?',
      })
    case 'badValue':
      return t('comfy.issue.badValue', {
        type: i.nodeType ?? '?',
        id: i.nodeId ?? '?',
        input: i.input ?? '?',
        value: i.value ?? '',
      })
    case 'missingFile':
      return t('comfy.issue.missingFile')
    default:
      return String((i as { code?: unknown }).code ?? '?')
  }
}

/**
 * Human-readable issue lines (spec §2.3 wording): duplicates removed,
 * at most `max` lines + "외 N개". i18n twin of `describeIssues`.
 */
export function issueLines(
  issues: ReadonlyArray<WorkflowIssue>,
  t: T,
  max = 5,
): Array<string> {
  const lines = [...new Set(issues.map((i) => issueLine(i, t)))]
  if (lines.length <= max) return lines
  return [
    ...lines.slice(0, max),
    t('comfy.issue.more', { count: lines.length - max }),
  ]
}

const NOT_READY = 'COMFY_WORKFLOW_NOT_READY:'

/**
 * Lines for a `COMFY_WORKFLOW_NOT_READY:<issues JSON>` error thrown by
 * createGenerationJob / createQuickGenerationJob / retryJob / retryBatch.
 * null = some other error.
 */
export function notReadyLines(err: unknown, t: T): Array<string> | null {
  const message = err instanceof Error ? err.message : String(err ?? '')
  const at = message.indexOf(NOT_READY)
  if (at < 0) return null
  let issues: Array<WorkflowIssue> = []
  try {
    const parsed: unknown = JSON.parse(message.slice(at + NOT_READY.length))
    if (Array.isArray(parsed)) issues = parsed as Array<WorkflowIssue>
  } catch {
    issues = []
  }
  const lines = issueLines(issues, t)
  return lines.length ? lines : [t('comfy.issue.unknown')]
}
