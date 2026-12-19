import { useQuery } from '@tanstack/react-query'
import type { WorkflowIssue } from '@/lib/comfy-types'
import type { TranslationKeys } from '@/lib/i18n/types'
import {
  getComfySamplers,
  getComfyStatus,
  listRegisteredComfyWorkflows,
} from '@/server/functions/comfy'

export const COMFY_STATUS_KEY = ['comfy-status']
export const COMFY_WORKFLOWS_KEY = ['comfy-workflows']
export const COMFY_SAMPLERS_KEY = ['comfy-samplers']

/** Settings › ComfyUI: folder, address, connection, nodes, registered workflows. Re-checked on every mount. */
export function useComfyStatus() {
  return useQuery({
    queryKey: COMFY_STATUS_KEY,
    queryFn: () => getComfyStatus(),
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  })
}

/** Registered workflows with fresh status + connected pins (Params workflow Select). */
export function useRegisteredWorkflows(enabled = true) {
  return useQuery({
    queryKey: COMFY_WORKFLOWS_KEY,
    queryFn: () => listRegisteredComfyWorkflows(),
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    enabled,
  })
}

/** ComfyUI KSampler sampler/scheduler lists (offline: last good lists, or null). */
export function useComfySamplers(enabled = true) {
  return useQuery({
    queryKey: COMFY_SAMPLERS_KEY,
    queryFn: () => getComfySamplers(),
    staleTime: 60_000,
    enabled,
  })
}

type T = (
  key: TranslationKeys,
  params?: Record<string, string | number>,
) => string

function issueLine(i: WorkflowIssue, t: T): string {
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
