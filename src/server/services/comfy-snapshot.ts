/**
 * Workflow snapshot for ComfyUI jobs (spec §2.6): taken at Generate time
 * (`resolved_parameters.comfy`) and refreshed on Retry so a workflow fixed
 * and re-saved in ComfyUI is used for the retried run.
 */
import { checkRegistered } from './comfy-workflows'
import type {
  ComfyRefsSnapshot,
  ComfySnapshot,
  WorkflowIssue,
} from '@/lib/comfy-types'
import { describeIssues } from '@/lib/comfy-workflow-check'

/** Error prefix the client parses (`COMFY_WORKFLOW_NOT_READY:<issues JSON>`). */
export const COMFY_NOT_READY = 'COMFY_WORKFLOW_NOT_READY'

function notReady(issues: Array<WorkflowIssue>): Error {
  return new Error(`${COMFY_NOT_READY}:${JSON.stringify(issues.slice(0, 5))}`)
}

export function isComfyParams(parameters: unknown): boolean {
  return (
    !!parameters &&
    typeof parameters === 'object' &&
    (parameters as Record<string, unknown>).engine === 'comfyui'
  )
}

/**
 * Re-check the registered workflow and return its snapshot. Not ready →
 * throws `COMFY_WORKFLOW_NOT_READY:[…issues]`. ComfyUI offline with the
 * file checks passing counts as ready (the run fails later with a
 * connection error → queue error banner + Retry).
 */
async function takeSnapshot(workflowId: unknown): Promise<ComfySnapshot> {
  if (typeof workflowId !== 'number') throw notReady([{ code: 'missingFile' }])
  let check: Awaited<ReturnType<typeof checkRegistered>>
  try {
    check = await checkRegistered(workflowId)
  } catch (error) {
    if (error instanceof Error && error.message === 'WORKFLOW_NOT_FOUND')
      throw notReady([{ code: 'missingFile' }])
    throw error
  }
  if (check.status !== 'ok' || !check.snapshot)
    throw notReady(check.issues.length ? check.issues : [{ code: 'noInput' }])
  return check.snapshot
}

/** Generate: attach the workflow snapshot (and optional SnapRef snapshot) to ComfyUI parameters (NAI: unchanged). */
export async function attachComfySnapshot(
  parameters: Record<string, unknown>,
  comfyRefs?: ComfyRefsSnapshot,
): Promise<Record<string, unknown>> {
  if (!isComfyParams(parameters)) return parameters
  const snapshot = await takeSnapshot(parameters.comfyWorkflowId)
  return {
    ...parameters,
    comfy: snapshot,
    ...(comfyRefs ? { comfyRefs } : {}),
  }
}

/**
 * Retry: replace a ComfyUI job's snapshot with the latest saved workflow.
 * Non-ComfyUI parameters are returned as they are (`changed: false`).
 */
export async function refreshComfySnapshot(
  resolvedParametersJson: string,
): Promise<{
  json: string
  changed: boolean
  /** when changed: the replaced and the new snapshot (for pending jobs) */
  old?: ComfySnapshot
  snapshot?: ComfySnapshot
}> {
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(resolvedParametersJson) as Record<string, unknown>
  } catch {
    return { json: resolvedParametersJson, changed: false }
  }
  if (!isComfyParams(parsed))
    return { json: resolvedParametersJson, changed: false }
  const old = parsed.comfy as Partial<ComfySnapshot> | undefined
  const snapshot = await takeSnapshot(old?.workflowId ?? parsed.comfyWorkflowId)
  const changed = JSON.stringify(old ?? null) !== JSON.stringify(snapshot)
  if (!changed) return { json: resolvedParametersJson, changed: false }
  return {
    json: JSON.stringify({ ...parsed, comfy: snapshot }),
    changed,
    ...(old?.uid && old.api && { old: old as ComfySnapshot }),
    snapshot,
  }
}

/**
 * Readable Korean reason for a `COMFY_WORKFLOW_NOT_READY:` error (queue
 * banner). Other messages are returned as they are.
 */
export function describeNotReady(message: string): string {
  const prefix = `${COMFY_NOT_READY}:`
  if (!message.startsWith(prefix)) return message
  let issues: Array<WorkflowIssue> = []
  try {
    const parsed: unknown = JSON.parse(message.slice(prefix.length))
    if (Array.isArray(parsed)) issues = parsed as Array<WorkflowIssue>
  } catch {
    // keep the empty list
  }
  const lines = describeIssues(issues)
  return lines.length
    ? `워크플로를 실행할 수 없어요: ${lines.join(', ')}`
    : '워크플로를 실행할 수 없어요'
}
