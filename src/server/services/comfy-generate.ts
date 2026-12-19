/**
 * One ComfyUI run for the generation queue (spec §2.6, §4.3): copy the
 * job's workflow snapshot, set the 87 input values, queue it, wait for the
 * history and download the 87 output images.
 */
import {
  COMFY_MESSAGES,
  ComfyError,
  fetchView,
  historyImages,
  queuePrompt,
  waitForHistory,
} from './comfy-client'
import { createLogger } from './logger'
import type { ComfySentPrompts } from '@/lib/comfy-run'
import type { ComfySnapshot, Studio87Values } from '@/lib/comfy-types'
import { buildRunPrompt, sentPromptsOf } from '@/lib/comfy-run'

const log = createLogger('comfy.generate')

/** LLM / 2-pass workflows can be slow */
export const COMFY_RUN_TIMEOUT_MS = 30 * 60 * 1000

export async function generateComfyImages(
  snap: ComfySnapshot,
  values: Studio87Values,
  runIndex: number,
  isCancelled: () => boolean,
): Promise<{
  images: Array<Uint8Array>
  promptId: string
  controlValues: Record<string, number>
  sentPrompts: ComfySentPrompts
}> {
  const { prompt, controlValues } = buildRunPrompt(
    snap,
    values,
    runIndex,
    Math.random,
  )
  const { promptId } = await queuePrompt(prompt, snap.workflow)
  log.info('queued', 'ComfyUI prompt queued', {
    workflowId: snap.workflowId,
    promptId,
    runIndex,
  })
  const entry = await waitForHistory(
    promptId,
    COMFY_RUN_TIMEOUT_MS,
    isCancelled,
  )
  const refs = historyImages(entry, snap.outputNodeIds)
  if (refs.length === 0)
    throw new ComfyError('noImages', COMFY_MESSAGES.noImages)
  const images: Array<Uint8Array> = []
  for (const ref of refs) images.push(await fetchView(ref))
  return {
    images,
    promptId,
    controlValues,
    sentPrompts: sentPromptsOf(values),
  }
}
