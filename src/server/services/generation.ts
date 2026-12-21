import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm'
import {
  generatedImages,
  generationBatches,
  generationJobs,
  imageBundles,
  imageLoras,
  imageStyles,
  promptBundles,
  settings,
  styles,
} from '../db/schema'
import { db } from '../db'
import { generateImage } from './nai'
import { NAI_MOCK } from './nai-mock'
import { generateThumbnail, saveImage } from './image'
import { detectImageHasAlpha, getPostprocessConfig } from './postprocess'
import { isBgRemoveModelInstalled, removeBackgroundForImage } from './bg-remove'
import {
  getEnabledReferences,
  prepareComfySnapRefData,
  preparePreciseData,
  prepareVibeData,
} from './reference'
import { createLogger } from './logger'
import { recordImageAxisValues, recordImageLibraryLinks } from './parts'
import { generateComfyImages } from './comfy-generate'
import {
  COMFY_MESSAGES,
  ComfyError,
  clearUploadedRefCache,
  getComfyUrl,
  getSnapRefStatus,
} from './comfy-client'
import {
  describeNotReady,
  isComfyParams,
  refreshComfySnapshot,
} from './comfy-snapshot'
import type { ReferenceData } from './nai'
import type { ResolvedPrompts } from './prompt'
import type { ResolvedPositions } from '@/lib/character-positions'
import type { StyleFollowKey, StyleInfo } from '@/lib/style-bundles'
import type { WildcardPick } from '@/lib/wildcard'
import type {
  ComfySnapshot,
  Studio87ReferencePayload,
  Studio87Values,
} from '@/lib/comfy-types'
import type { StoredSnapRefMeta } from '@/lib/comfy-refs'
import type { AppliedLora } from '@/lib/loras'
import type { StyleSnapshot } from '@/lib/styles'
import {
  inspectApiRefNode,
  resolveEffectiveBackend,
  sanitizeComfyRefsSnapshot,
} from '@/lib/comfy-refs'
import {
  prependStylePrompt,
  resolveStyleForImage,
  snapshotForEngine,
  snapshotToStyleInfo,
} from '@/lib/styles'
import {
  apiHasLoraNode,
  buildCharacterList,
  buildComfyImageMeta,
  comfyNumericValues,
  recordedSeed,
} from '@/lib/comfy-run'
import { refreshedPendingParams } from '@/lib/comfy-sync'
import {
  applyLorasToImage,
  buildA1111Parameters,
  styleMarker,
} from '@/lib/loras'
import { addPngTextChunks } from '@/lib/png-text'
import {
  AI_POSITION,
  resolveCharacterPositions,
} from '@/lib/character-positions'
import {
  applyWildcardPicks,
  pickWildcards,
  toStoredPicks,
} from '@/lib/wildcard'
import {
  appendStyleNegative,
  applyStyleToParams,
  jitterDelay,
  normalizeStyleFollow,
} from '@/lib/style-bundles'
import {
  DEFAULT_NAI_MODEL,
  getModelProfile,
  pickRandomResolution,
  resolveReferenceMode,
} from '@/lib/nai-models'

const log = createLogger('generation')

// ─── Queue state (in-memory, non-persistent) ─────────────────────────────

let processing = false
// True once an image was generated in this queue run: the next request waits
// the (jittered) generation delay first. Reset when the queue goes idle.
let delayBeforeNext = false
let recovered = false

// Unified queue stop state: 'error' | 'paused' | null
// Persisted to settings table so it survives server restart
let queueStopped: 'error' | 'paused' | null = null
let stoppedJobId: number | null = null

function persistQueueStopped() {
  const value = queueStopped
    ? JSON.stringify({ state: queueStopped, jobId: stoppedJobId })
    : ''
  const existing = db
    .select()
    .from(settings)
    .where(eq(settings.key, 'queue_stopped'))
    .get()
  if (existing) {
    db.update(settings)
      .set({ value, updatedAt: new Date().toISOString() })
      .where(eq(settings.key, 'queue_stopped'))
      .run()
  } else {
    db.insert(settings).values({ key: 'queue_stopped', value }).run()
  }
}

function restoreQueueStopped() {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, 'queue_stopped'))
    .get()
  if (row?.value) {
    try {
      const parsed = JSON.parse(row.value)
      queueStopped = parsed.state ?? null
      stoppedJobId = parsed.jobId ?? null
    } catch {
      queueStopped = null
      stoppedJobId = null
    }
  }
}

// Session-level timing (persists across jobs within a single processQueue run)
interface SessionTiming {
  startedAt: number
  completedImages: number
  totalGenerationMs: number
}
let sessionTiming: SessionTiming | null = null

// ─── DB-driven queue helpers ──────────────────────────────────────────────

function getNextJob(): { jobId: number; batchId: number } | null {
  const row = db
    .select({
      jobId: generationJobs.id,
      batchId: generationBatches.id,
    })
    .from(generationJobs)
    .innerJoin(
      generationBatches,
      eq(generationJobs.batchId, generationBatches.id),
    )
    .where(
      and(
        eq(generationJobs.status, 'pending'),
        inArray(generationBatches.status, ['pending', 'running']),
      ),
    )
    .orderBy(asc(generationBatches.queueOrder), asc(generationJobs.queueOrder))
    .limit(1)
    .get()
  return row ? { jobId: row.jobId, batchId: row.batchId } : null
}

/** Positions for one image; undefined for models without character prompts support */
function resolveImagePositions(
  prompts: ResolvedPrompts,
  parameters: { model?: string },
): ResolvedPositions | undefined {
  if (prompts.characterPrompts.length === 0) return undefined
  if (getModelProfile(parameters.model ?? DEFAULT_NAI_MODEL) === 'v3')
    return undefined
  return resolveCharacterPositions(
    prompts.characterPrompts.map((c) => c.position ?? AI_POSITION),
  )
}

/** Get next max queue_order for batches */
export function getNextBatchOrder(): number {
  const row = db
    .select({
      maxOrder: sql<number>`COALESCE(MAX(${generationBatches.queueOrder}), -1)`,
    })
    .from(generationBatches)
    .where(inArray(generationBatches.status, ['pending', 'running']))
    .get()
  return (row?.maxOrder ?? -1) + 1
}

function updateBatchStatusFromJobs(batchId: number) {
  const stats = db
    .select({
      total: sql<number>`COUNT(*)`,
      completed: sql<number>`SUM(CASE WHEN ${generationJobs.status} = 'completed' THEN 1 ELSE 0 END)`,
      failed: sql<number>`SUM(CASE WHEN ${generationJobs.status} = 'failed' THEN 1 ELSE 0 END)`,
      cancelled: sql<number>`SUM(CASE WHEN ${generationJobs.status} = 'cancelled' THEN 1 ELSE 0 END)`,
      pending: sql<number>`SUM(CASE WHEN ${generationJobs.status} = 'pending' THEN 1 ELSE 0 END)`,
      running: sql<number>`SUM(CASE WHEN ${generationJobs.status} = 'running' THEN 1 ELSE 0 END)`,
    })
    .from(generationJobs)
    .where(eq(generationJobs.batchId, batchId))
    .get()

  if (!stats) return

  let newStatus: string
  if (stats.cancelled === stats.total) {
    newStatus = 'cancelled'
  } else if (
    stats.completed + stats.cancelled === stats.total &&
    stats.cancelled > 0 &&
    stats.completed > 0
  ) {
    // Mix of completed and cancelled — mark as cancelled (partial cancel)
    newStatus = 'cancelled'
  } else if (stats.completed === stats.total) {
    newStatus = 'completed'
  } else if (stats.failed > 0 && stats.pending === 0 && stats.running === 0) {
    newStatus = 'failed'
  } else if (stats.running > 0 || (stats.completed > 0 && stats.pending > 0)) {
    newStatus = 'running'
  } else {
    newStatus = 'pending'
  }

  db.update(generationBatches)
    .set({ status: newStatus })
    .where(eq(generationBatches.id, batchId))
    .run()
}

// ─── Recovery ─────────────────────────────────────────────────────────────

export function recoverJobs() {
  if (recovered) return
  recovered = true

  // Restore pause/error state from DB
  restoreQueueStopped()

  // Reset running jobs → pending
  const runningJobs = db
    .select({ id: generationJobs.id })
    .from(generationJobs)
    .where(eq(generationJobs.status, 'running'))
    .all()

  for (const job of runningJobs) {
    db.update(generationJobs)
      .set({ status: 'pending', updatedAt: new Date().toISOString() })
      .where(eq(generationJobs.id, job.id))
      .run()
  }

  // Reset running batches → recalculate from job statuses
  const runningBatches = db
    .select({ id: generationBatches.id })
    .from(generationBatches)
    .where(eq(generationBatches.status, 'running'))
    .all()

  for (const batch of runningBatches) {
    updateBatchStatusFromJobs(batch.id)
  }

  // Check if there are pending jobs to process
  const hasPending = getNextJob()

  if (runningJobs.length > 0 || runningBatches.length > 0) {
    log.info('queue.recover', 'Recovering jobs after restart', {
      resetRunningJobs: runningJobs.length,
      resetRunningBatches: runningBatches.length,
    })
  }

  if (hasPending && !processing && !queueStopped) processQueue()
}

// ─── Enqueue ──────────────────────────────────────────────────────────────

/** Trigger queue processing after a batch has been inserted (batch+jobs already in DB) */
export function enqueueBatch(_batchId: number) {
  log.debug('queue.enqueueBatch', 'Batch enqueued, triggering processing', {
    batchId: _batchId,
  })
  if (!processing && !queueStopped) processQueue()
}

// ─── Cancel ───────────────────────────────────────────────────────────────

export function cancelPendingJobs(jobIds: Array<number>) {
  log.warn('queue.cancelPending', 'Cancelling pending jobs', { jobIds })
  for (const id of jobIds) {
    if (stoppedJobId === id) {
      stoppedJobId = null
    }
    db.update(generationJobs)
      .set({ status: 'cancelled', updatedAt: new Date().toISOString() })
      .where(eq(generationJobs.id, id))
      .run()

    // Update parent batch status
    const job = db
      .select({ batchId: generationJobs.batchId })
      .from(generationJobs)
      .where(eq(generationJobs.id, id))
      .get()
    if (job?.batchId) updateBatchStatusFromJobs(job.batchId)
  }

  queueStopped = null
  persistQueueStopped()
}

export function cancelBatch(batchId: number) {
  log.warn('queue.cancelBatch', 'Cancelling batch', { batchId })

  // Cancel all pending jobs in this batch
  db.update(generationJobs)
    .set({ status: 'cancelled', updatedAt: new Date().toISOString() })
    .where(
      and(
        eq(generationJobs.batchId, batchId),
        inArray(generationJobs.status, ['pending']),
      ),
    )
    .run()

  // Mark running jobs as cancelled (processJob will check on next image)
  db.update(generationJobs)
    .set({ status: 'cancelled', updatedAt: new Date().toISOString() })
    .where(
      and(
        eq(generationJobs.batchId, batchId),
        eq(generationJobs.status, 'running'),
      ),
    )
    .run()

  // Update batch status
  updateBatchStatusFromJobs(batchId)

  // Clear error state if the stopped job was in this batch
  if (stoppedJobId != null) {
    const stoppedJob = db
      .select({ batchId: generationJobs.batchId })
      .from(generationJobs)
      .where(eq(generationJobs.id, stoppedJobId))
      .get()
    if (stoppedJob?.batchId === batchId) {
      queueStopped = null
      stoppedJobId = null
      persistQueueStopped()
    }
  }
}

// ─── Reorder ──────────────────────────────────────────────────────────────

export function reorderBatches(batchIds: Array<number>) {
  log.info('queue.reorderBatches', 'Reordering batches', { batchIds })
  for (let i = 0; i < batchIds.length; i++) {
    db.update(generationBatches)
      .set({ queueOrder: i })
      .where(eq(generationBatches.id, batchIds[i]))
      .run()
  }
  // Reset 'running' batches that have no actually-running job back to 'pending'
  // so UI correctly shows only the batch with an active API call as running
  for (const id of batchIds) {
    const batch = db
      .select({ status: generationBatches.status })
      .from(generationBatches)
      .where(eq(generationBatches.id, id))
      .get()
    if (batch?.status === 'running') {
      const hasRunningJob = db
        .select({ id: generationJobs.id })
        .from(generationJobs)
        .where(
          and(
            eq(generationJobs.batchId, id),
            eq(generationJobs.status, 'running'),
          ),
        )
        .limit(1)
        .get()
      if (!hasRunningJob) {
        db.update(generationBatches)
          .set({ status: 'pending' })
          .where(eq(generationBatches.id, id))
          .run()
      }
    }
  }
}

export function reorderJobsInBatch(batchId: number, jobIds: Array<number>) {
  log.info('queue.reorderJobs', 'Reordering jobs in batch', { batchId, jobIds })
  for (let i = 0; i < jobIds.length; i++) {
    db.update(generationJobs)
      .set({ queueOrder: i })
      .where(
        and(
          eq(generationJobs.id, jobIds[i]),
          eq(generationJobs.batchId, batchId),
        ),
      )
      .run()
  }
}

// ─── Queue status ─────────────────────────────────────────────────────────

export function getQueueStatus() {
  recoverJobs()

  // Count pending jobs in active batches
  const pendingCount = db
    .select({ count: sql<number>`COUNT(*)` })
    .from(generationJobs)
    .innerJoin(
      generationBatches,
      eq(generationJobs.batchId, generationBatches.id),
    )
    .where(
      and(
        inArray(generationJobs.status, ['pending', 'running']),
        inArray(generationBatches.status, ['pending', 'running']),
      ),
    )
    .get()

  return {
    processing,
    queueLength: pendingCount?.count ?? 0,
    queueStopped,
    stoppedJobId,
  }
}

export function getGlobalQueueStats() {
  // Include ALL jobs in active batches (not just pending/running) so totals stay stable
  const stats = db
    .select({
      totalRemaining: sql<number>`SUM(CASE WHEN ${generationJobs.status} IN ('pending', 'running') THEN ${generationJobs.totalCount} - ${generationJobs.completedCount} ELSE 0 END)`,
      totalImages: sql<number>`SUM(${generationJobs.totalCount})`,
      completedImages: sql<number>`SUM(${generationJobs.completedCount})`,
    })
    .from(generationJobs)
    .innerJoin(
      generationBatches,
      eq(generationJobs.batchId, generationBatches.id),
    )
    .where(inArray(generationBatches.status, ['pending', 'running']))
    .get()

  const avgMs =
    sessionTiming && sessionTiming.completedImages > 0
      ? Math.round(
          sessionTiming.totalGenerationMs / sessionTiming.completedImages,
        )
      : null

  const remaining = stats?.totalRemaining ?? 0
  const etaMs = avgMs != null && remaining > 0 ? remaining * avgMs : null

  return {
    totalPendingImages: remaining,
    totalImages: stats?.totalImages ?? 0,
    completedImages: stats?.completedImages ?? 0,
    avgImageDurationMs: avgMs,
    etaMs,
    sessionTiming: sessionTiming
      ? {
          startedAt: sessionTiming.startedAt,
          completedImages: sessionTiming.completedImages,
          avgImageDurationMs: avgMs,
        }
      : null,
  }
}

export function pauseQueue() {
  log.info('queue.pause', 'Queue pause requested')
  queueStopped = 'paused'
  persistQueueStopped()
}

/**
 * Resume the queue. For an error-stopped ComfyUI job the workflow snapshot is
 * first refreshed from the latest saved file (spec §2.6 Retry); when the
 * workflow is not ready the queue stays stopped and the job's error message
 * is replaced with the new reason.
 */
export async function resumeQueue(): Promise<{
  resumed: boolean
  refreshed: boolean
  error?: string
}> {
  log.info('queue.resume', 'Queue resume requested', {
    previousState: queueStopped,
    stoppedJobId,
  })
  let refreshed = false
  let replaced: { old?: ComfySnapshot; snapshot?: ComfySnapshot } = {}
  if (queueStopped === 'error' && stoppedJobId != null) {
    const jobId = stoppedJobId
    const stopped = db
      .select({ resolvedParameters: generationJobs.resolvedParameters })
      .from(generationJobs)
      .where(eq(generationJobs.id, jobId))
      .get()
    let resolvedParameters = stopped?.resolvedParameters
    if (resolvedParameters && isComfyJson(resolvedParameters)) {
      try {
        const r = await refreshComfySnapshot(resolvedParameters)
        resolvedParameters = r.json
        refreshed = r.changed
        replaced = r
      } catch (error) {
        const message = describeNotReady(
          error instanceof Error ? error.message : String(error),
        )
        log.warn('queue.resume.comfyNotReady', 'Workflow not ready on retry', {
          jobId,
          error: message,
        })
        db.update(generationJobs)
          .set({ errorMessage: message, updatedAt: new Date().toISOString() })
          .where(eq(generationJobs.id, jobId))
          .run()
        return { resumed: false, refreshed: false, error: message }
      }
      // the stop state may have changed while the workflow was checked
      if (queueStopped !== 'error' || stoppedJobId !== jobId)
        return { resumed: false, refreshed: false }
    }
    db.update(generationJobs)
      .set({
        status: 'pending',
        errorMessage: null,
        ...(refreshed && resolvedParameters && { resolvedParameters }),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(generationJobs.id, stoppedJobId))
      .run()
    // Update parent batch status
    const job = db
      .select({ batchId: generationJobs.batchId })
      .from(generationJobs)
      .where(eq(generationJobs.id, stoppedJobId))
      .get()
    if (job?.batchId) updateBatchStatusFromJobs(job.batchId)
    if (refreshed && replaced.old && replaced.snapshot)
      propagateComfySnapshot(replaced.old, replaced.snapshot)
  }
  queueStopped = null
  stoppedJobId = null
  persistQueueStopped()
  if (!processing) processQueue()
  return { resumed: true, refreshed }
}

/**
 * Retry/Resume refreshed a snapshot (spec §2.6): pending jobs queued from the
 * same save (same uid + same old api, e.g. the other scenes of one Generate)
 * get the new snapshot too, so they don't fail again with the fixed error.
 * Running/completed/cancelled/failed jobs are left alone. Returns the count.
 */
export function propagateComfySnapshot(
  old: ComfySnapshot,
  next: ComfySnapshot,
): number {
  const pending = db
    .select({
      id: generationJobs.id,
      resolvedParameters: generationJobs.resolvedParameters,
    })
    .from(generationJobs)
    .where(eq(generationJobs.status, 'pending'))
    .all()
  let count = 0
  const now = new Date().toISOString()
  for (const job of pending) {
    const json = refreshedPendingParams(job.resolvedParameters, old, next)
    if (json == null) continue
    db.update(generationJobs)
      .set({ resolvedParameters: json, updatedAt: now })
      .where(
        and(
          eq(generationJobs.id, job.id),
          eq(generationJobs.status, 'pending'),
        ),
      )
      .run()
    count++
  }
  if (count > 0)
    log.info('comfy.snapshotPropagated', 'Pending jobs moved to the new save', {
      uid: next.uid,
      count,
    })
  return count
}

function isComfyJson(json: string): boolean {
  try {
    return isComfyParams(JSON.parse(json))
  } catch {
    return false
  }
}

export function dismissError() {
  log.info('queue.dismissError', 'Dismissing error, skipping failed job', {
    stoppedJobId,
  })
  if (stoppedJobId != null) {
    const job = db
      .select({ batchId: generationJobs.batchId })
      .from(generationJobs)
      .where(eq(generationJobs.id, stoppedJobId))
      .get()
    if (job?.batchId) updateBatchStatusFromJobs(job.batchId)
  }
  queueStopped = null
  stoppedJobId = null
  persistQueueStopped()
  if (!processing && getNextJob()) processQueue()
}

// ─── Queue processing ─────────────────────────────────────────────────────

async function processQueue() {
  if (processing) return
  processing = true

  // Start or resume session timing
  const isResume = sessionTiming && sessionTiming.completedImages > 0
  if (!isResume) {
    sessionTiming = {
      startedAt: Date.now(),
      completedImages: 0,
      totalGenerationMs: 0,
    }
  }

  log.info('queue.start', 'Queue processing started')

  try {
    while (!queueStopped) {
      const next = getNextJob()
      if (!next) break

      // Mark batch as running
      db.update(generationBatches)
        .set({ status: 'running' })
        .where(
          and(
            eq(generationBatches.id, next.batchId),
            ne(generationBatches.status, 'running'),
          ),
        )
        .run()

      await processJob(next.jobId)

      // Update batch status after job completes
      updateBatchStatusFromJobs(next.batchId)
    }

    if (queueStopped) {
      log.info('queue.stopped', 'Queue stopped', { reason: queueStopped })
      // Recalculate running batches so UI shows correct state (e.g. paused)
      const runningBatches = db
        .select({ id: generationBatches.id })
        .from(generationBatches)
        .where(eq(generationBatches.status, 'running'))
        .all()
      for (const batch of runningBatches) {
        updateBatchStatusFromJobs(batch.id)
      }
    } else {
      log.info('queue.complete', 'Queue processing completed', {
        totalImages: sessionTiming?.completedImages ?? 0,
      })
    }
  } catch (error) {
    log.error(
      'queue.unexpectedError',
      'Unexpected error in queue processing',
      {},
      error,
    )
  } finally {
    processing = false
    delayBeforeNext = false
  }
}

async function processJob(jobId: number) {
  try {
    const job = db
      .select()
      .from(generationJobs)
      .where(eq(generationJobs.id, jobId))
      .get()
    if (!job || job.status === 'cancelled') return

    log.info('job.start', 'Starting generation job', {
      jobId,
      projectId: job.projectId,
      sceneId: job.projectSceneId,
      totalCount: job.totalCount ?? 1,
    })

    // ComfyUI jobs skip the API key, references and the NAI delay
    const isComfy = isComfyJson(job.resolvedParameters)

    // Get API key
    const apiKeyRow = db
      .select()
      .from(settings)
      .where(eq(settings.key, 'nai_api_key'))
      .get()
    const apiKey = apiKeyRow?.value || (NAI_MOCK ? 'mock' : '')
    if (!apiKey && !isComfy) {
      log.error('job.noApiKey', 'No API key configured', { jobId })
      db.update(generationJobs)
        .set({
          status: 'failed',
          errorMessage: 'API 키가 설정되지 않았습니다',
          updatedAt: new Date().toISOString(),
        })
        .where(eq(generationJobs.id, jobId))
        .run()
      queueStopped = 'error'
      stoppedJobId = jobId
      persistQueueStopped()
      return
    }

    // Get delay setting
    const delayRow = db
      .select()
      .from(settings)
      .where(eq(settings.key, 'generation_delay'))
      .get()
    const delay = delayRow ? Number(delayRow.value) : 500
    const jitterRow = db
      .select()
      .from(settings)
      .where(eq(settings.key, 'generation_delay_jitter'))
      .get()
    const jitter = jitterRow?.value === '1'

    // Mark as running
    db.update(generationJobs)
      .set({ status: 'running', updatedAt: new Date().toISOString() })
      .where(eq(generationJobs.id, jobId))
      .run()

    const jobPrompts: ResolvedPrompts = JSON.parse(job.resolvedPrompts)
    const resolvedParameters = JSON.parse(job.resolvedParameters)
    // LoRAs (and their keywords) only when the workflow has a 87 LoRA node;
    // without one the job runs like before LoRAs existed (markers removed)
    const applyLoras = isComfy && apiHasLoraNode(resolvedParameters.comfy?.api)
    if (isComfy && !applyLoras && jobHasLoras(jobPrompts)) {
      log.warn(
        'job.noLoraNode',
        'Workflow has no 87 LoRA node; LoRAs skipped',
        {
          jobId,
          workflow: resolvedParameters.comfy?.name,
        },
      )
    }

    // ComfyUI SnapRef: upload active reference images once per job (deduped by hash)
    let comfySnapRef: {
      payload: Studio87ReferencePayload
      meta: StoredSnapRefMeta
    } | null = null
    if (isComfy) {
      const refSnap = sanitizeComfyRefsSnapshot(resolvedParameters.comfyRefs)
      if (refSnap) {
        const refNodeInfo = inspectApiRefNode(resolvedParameters.comfy?.api)
        if (!refNodeInfo.hasRefNode) {
          log.warn(
            'job.noRefNode',
            'Workflow has no 87 Reference node; SnapRef references skipped',
            {
              jobId,
              workflow: resolvedParameters.comfy?.name,
            },
          )
        } else {
          const snapStatus =
            refNodeInfo.backendHint === 'unknown'
              ? await getSnapRefStatus()
              : null
          const backend = resolveEffectiveBackend({
            workflowHint: refNodeInfo.backendHint,
            adapterOverride: refSnap.adapter,
            status: snapStatus,
          })
          comfySnapRef = await prepareComfySnapRefData(
            refSnap,
            backend,
            refNodeInfo.defaultAdapter,
          )
        }
      }
    }
    const totalCount = job.totalCount ?? 1

    // Prepare reference data (once per job, reused for all images)
    const refProjectId = job.projectId ?? null
    const refModel: string = resolvedParameters.model ?? DEFAULT_NAI_MODEL
    const referenceMode = isComfy
      ? 'none'
      : resolveReferenceMode(
          resolvedParameters.referenceMode ?? 'none',
          refModel,
          {
            vibe: getEnabledReferences(refProjectId, 'vibe').length,
            precise: getEnabledReferences(refProjectId, 'precise').length,
          },
        )
    let referenceData: ReferenceData | undefined
    if (referenceMode === 'vibe') {
      const vibeResult = await prepareVibeData(refProjectId, apiKey, refModel)
      if (vibeResult) referenceData = vibeResult
    } else if (referenceMode === 'precise') {
      const preciseResult = await preparePreciseData(refProjectId)
      if (preciseResult) referenceData = preciseResult
    }

    const startIndex = job.completedCount ?? 0
    // Styles made for the other engine are skipped
    const jobStyleChoice = snapshotForEngine(
      jobPrompts.styleChoice,
      isComfy ? 'comfyui' : 'nai',
    )

    for (let i = startIndex; i < totalCount; i++) {
      // Delay before every request except the first after the queue was idle
      // (applies across jobs too; optionally jittered 0.5x - 1.5x)
      if (delayBeforeNext && delay > 0 && !isComfy) {
        const waitMs = jitterDelay(delay, jitter)
        log.debug('job.delay', 'Waiting between generations', {
          jobId,
          delayMs: waitMs,
        })
        await new Promise((resolve) => setTimeout(resolve, waitMs))
      }

      // Check if paused
      if (queueStopped === 'paused') {
        log.info('job.paused', 'Job paused mid-generation', {
          jobId,
          completedCount: i,
        })
        db.update(generationJobs)
          .set({ status: 'pending', updatedAt: new Date().toISOString() })
          .where(eq(generationJobs.id, jobId))
          .run()
        return
      }

      // Check if cancelled mid-job (job or batch level)
      const currentJob = db
        .select({
          status: generationJobs.status,
          batchId: generationJobs.batchId,
        })
        .from(generationJobs)
        .where(eq(generationJobs.id, jobId))
        .get()
      if (currentJob?.status === 'cancelled') {
        log.warn('job.cancelled', 'Job cancelled mid-generation', {
          jobId,
          completedCount: i,
        })
        return
      }
      // Check batch cancellation
      if (currentJob?.batchId) {
        const batch = db
          .select({ status: generationBatches.status })
          .from(generationBatches)
          .where(eq(generationBatches.id, currentJob.batchId))
          .get()
        if (batch?.status === 'cancelled') {
          log.warn('job.batchCancelled', 'Batch cancelled, stopping job', {
            jobId,
            batchId: currentJob.batchId,
          })
          db.update(generationJobs)
            .set({ status: 'cancelled', updatedAt: new Date().toISOString() })
            .where(eq(generationJobs.id, jobId))
            .run()
          return
        }
      }

      // Generate image via NAI API (with timing)
      const imageStart = Date.now()
      // Wildcard bundles and inline `||a|b||` choices are picked per image;
      // `i` is the image index within the job (restart-safe: the loop resumes
      // from completedCount). Only picks whose marker reaches the image are
      // recorded (`usedMarkers`).
      const allPicks = pickWildcards(jobPrompts.wildcards ?? [], i)
      const usedMarkers = new Set<number>()
      const pickedPrompts = applyWildcardPicks(
        jobPrompts,
        allPicks,
        usedMarkers,
      )
      // The image's style (picked from the style choice copy): its prompt goes
      // in front of the general prompt, its negative is appended and the
      // followed settings replace the project's
      const choiceStyle = resolveStyleForImage(jobStyleChoice, i, Math.random)
      const imageStyle = choiceStyle ? snapshotToStyleInfo(choiceStyle) : null
      // Style texts may hold inline-choice markers: render them after
      const styledPrompts = choiceStyle
        ? applyWildcardPicks(
            withChoiceStyle(pickedPrompts, choiceStyle),
            allPicks,
            usedMarkers,
          )
        : pickedPrompts
      const wildcardPicks = allPicks.filter((p) => usedMarkers.has(p.id))
      // LoRAs: ComfyUI gets keywords + the merged list; NAI only loses the
      // style markers; a workflow without a 87 LoRA node is treated like NAI
      const { prompts: resolvedPrompts, loras: appliedLoras } = applyImageLoras(
        styledPrompts,
        applyLoras,
      )
      const {
        styleFollow,
        loras: _projectLoras,
        style: _styleChoice,
        ...baseParameters
      } = resolvedParameters
      const styled = applyStyleToParams(
        baseParameters,
        imageStyle,
        normalizeStyleFollow(styleFollow),
        isComfy ? 'comfyui' : 'nai',
      )
      // Random resolution: pick per image; the actual size is what gets stored
      // (it wins over a style resolution, which is skipped when it is on)
      const imageParameters = styled.parameters.randomResolution
        ? { ...styled.parameters, ...pickRandomResolution() }
        : styled.parameters
      // Saved metadata keeps the actual width/height, not the random flag
      const { randomResolution: _random, ...savedParameters } = imageParameters
      if (isComfy) {
        const done = await runComfyImage({
          job,
          index: i,
          snap: resolvedParameters.comfy,
          prompts: resolvedPrompts,
          parameters: imageParameters,
          style: imageStyle,
          styleApplied: styled.applied,
          wildcardPicks,
          loras: appliedLoras,
          snapRefPayload: comfySnapRef?.payload,
          snapRefMeta: comfySnapRef?.meta,
          startedAt: imageStart,
        })
        // the next NAI request still waits the delay (it only protects NAI)
        delayBeforeNext = true
        // interrupted by cancel/pause: nothing saved, completedCount unchanged.
        // Redo this index; the checks at the loop top return (pending /
        // cancelled), or the run starts again if the state was cleared meanwhile.
        if (!done) i -= 1
        continue
      }
      // Character positions are resolved per image (random differs each time)
      const positions = resolveImagePositions(resolvedPrompts, imageParameters)
      const { imageData, seed } = await generateImage(
        apiKey,
        resolvedPrompts,
        imageParameters,
        referenceData,
        positions,
      )
      const imageDuration = Date.now() - imageStart

      log.info('job.progress', 'Image generated', {
        jobId,
        index: i + 1,
        seed,
        durationMs: imageDuration,
      })

      // Accumulate session timing
      if (sessionTiming) {
        sessionTiming.totalGenerationMs += imageDuration
        sessionTiming.completedImages += 1
      }

      // Save image and thumbnail
      const { filePath, thumbnailPath } = saveImage(
        job.projectId,
        jobId,
        seed,
        imageData,
      )
      await generateThumbnail(filePath, thumbnailPath)
      const hasAlpha = (await detectImageHasAlpha(filePath)) ? 1 : 0

      // Record in DB
      const insertedImage = db
        .insert(generatedImages)
        .values({
          jobId,
          projectId: job.projectId,
          projectSceneId: job.projectSceneId,
          sourceSceneId: job.sourceSceneId,
          filePath,
          thumbnailPath,
          hasAlpha,
          seed,
          metadata: JSON.stringify({
            prompts: resolvedPrompts,
            parameters: savedParameters,
            ...(wildcardPicks.length > 0 && {
              wildcards: toStoredPicks(wildcardPicks),
            }),
            ...(imageStyle && {
              style: styleMeta(imageStyle, styled.applied),
            }),
            ...(positions && { characterPositions: positions }),
            ...(referenceMode !== 'none' &&
              referenceData && {
                referenceMode,
                references:
                  referenceMode === 'vibe'
                    ? {
                        vibes: referenceData.vibes?.map((v) => ({
                          strength: v.strength,
                          informationExtracted: v.infoExtracted,
                        })),
                      }
                    : {
                        precise: referenceData.precise?.map((r) => ({
                          strength: r.strength,
                          fidelity: r.fidelity,
                          mode: r.mode,
                        })),
                      },
              }),
          }),
        })
        .returning()
        .get()

      // Link image to used bundles and its style
      linkImageBundles(insertedImage.id, resolvedPrompts.usedBundleIds ?? [])
      if (imageStyle) linkImageStyle(insertedImage.id, imageStyle.id)

      // Record the global axis values the image was generated with
      try {
        recordImageAxisValues(insertedImage.id, resolvedPrompts)
        recordImageLibraryLinks(insertedImage.id, resolvedPrompts)
      } catch (error) {
        log.warn('job.axisValues', 'Failed to record image axis values', {
          jobId,
          imageId: insertedImage.id,
          error: error instanceof Error ? error.message : String(error),
        })
      }

      // Optional auto background removal (non-fatal: original image is already saved)
      await maybeAutoRemoveBackground(job.projectId, insertedImage.id, hasAlpha)

      // Update progress
      db.update(generationJobs)
        .set({
          completedCount: i + 1,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(generationJobs.id, jobId))
        .run()

      // The next request (this job or the next one) waits the delay first
      delayBeforeNext = true
    }

    // Mark completed
    log.info('job.complete', 'Generation job completed', { jobId, totalCount })
    db.update(generationJobs)
      .set({ status: 'completed', updatedAt: new Date().toISOString() })
      .where(eq(generationJobs.id, jobId))
      .run()
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error)
    log.error('job.failed', 'Generation job failed', { jobId }, error)
    db.update(generationJobs)
      .set({
        status: 'failed',
        errorMessage: errorMsg,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(generationJobs.id, jobId))
      .run()
    queueStopped = 'error'
    stoppedJobId = jobId
    persistQueueStopped()
  }
}

// ─── ComfyUI run ──────────────────────────────────────────────────────────

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined
const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v ? v : undefined

/**
 * One ComfyUI run (one progress step) inside processJob's loop: build the
 * 87 input values from the per-image values, run the workflow and store
 * every returned image like a NAI image. Returns false when the run was
 * interrupted (cancel/pause): nothing saved, no progress.
 */
async function runComfyImage(args: {
  job: typeof generationJobs.$inferSelect
  index: number
  snap: ComfySnapshot | undefined
  prompts: ResolvedPrompts
  parameters: Record<string, unknown>
  style: StyleInfo | null
  styleApplied: Array<StyleFollowKey>
  wildcardPicks: Array<WildcardPick & { id: number }>
  loras: Array<AppliedLora>
  snapRefPayload?: Studio87ReferencePayload
  snapRefMeta?: StoredSnapRefMeta
  startedAt: number
}): Promise<boolean> {
  const { job, index: i, snap, prompts, parameters: p } = args
  const jobId = job.id
  if (!snap?.api) throw new Error('ComfyUI 워크플로 사본이 없어요')

  // A followed ComfyUI style's sampler/scheduler are already in `p`
  // (applyStyleToParams); unset = the workflow's own value
  const sampler = str(p.comfySampler)
  const scheduler = str(p.comfyScheduler)
  const applied = args.styleApplied

  // Positions go to the character list (no model check: ComfyUI has no V3 rule)
  const positions =
    prompts.characterPrompts.length > 0
      ? resolveCharacterPositions(
          prompts.characterPrompts.map((c) => c.position ?? AI_POSITION),
        )
      : undefined

  const values: Studio87Values = {
    prompt: prompts.generalPrompt,
    negative: prompts.negativePrompt,
    characters: buildCharacterList(prompts.characterPrompts, positions),
    seed: num(p.seed) ?? Math.floor(Math.random() * 2 ** 32),
    // unset → the defaults the Params form shows (what you see is sent)
    ...comfyNumericValues(p),
    sampler,
    scheduler,
    loras: args.loras.map((l) => ({ name: l.name, strength: l.strength })),
    references: args.snapRefPayload ?? null,
  }

  // Cancel (job/batch) or pause interrupts the ComfyUI run (spec §2.6, a
  // deviation from the NAI rule of waiting for the in-flight request)
  let result: Awaited<ReturnType<typeof generateComfyImages>>
  try {
    result = await generateComfyImages(snap, values, i, () =>
      shouldInterrupt(jobId),
    )
  } catch (error) {
    if (error instanceof ComfyError && error.kind === 'cancelled') {
      log.info('job.interrupted', 'ComfyUI run interrupted', {
        jobId,
        index: i + 1,
      })
      return false
    }
    if (
      error instanceof ComfyError &&
      error.message === COMFY_MESSAGES.snapRefImageMissing
    ) {
      clearUploadedRefCache(getComfyUrl())
    }
    throw error
  }
  const duration = Date.now() - args.startedAt
  // 87 seed pin not wired → the sampler's own seed is the one to record
  const { seed } = recordedSeed(
    snap.connectedPins,
    values.seed,
    result.controlValues,
  )
  log.info('job.progress', 'ComfyUI run finished', {
    jobId,
    index: i + 1,
    seed,
    promptId: result.promptId,
    images: result.images.length,
    durationMs: duration,
  })
  if (sessionTiming) {
    sessionTiming.totalGenerationMs += duration
    sessionTiming.completedImages += 1
  }

  const meta = buildComfyImageMeta({
    snap,
    promptId: result.promptId,
    values,
    sentPrompts: result.sentPrompts,
    controlValues: result.controlValues,
    prompts,
    positions,
    wildcards: toStoredPicks(args.wildcardPicks),
    style: args.style ? styleMeta(args.style, applied) : undefined,
    loras: args.loras,
    snapRef: args.snapRefMeta,
  })
  const metadata = JSON.stringify(meta)
  // Generation info inside the PNG too (A1111 `parameters` + `87studio`)
  const pngText = [
    {
      key: 'parameters',
      text: buildA1111Parameters({
        prompt: joinPrompts(
          result.sentPrompts.prompt,
          result.sentPrompts.characters.map((c) => c.prompt),
        ),
        negative: joinPrompts(
          result.sentPrompts.negative,
          result.sentPrompts.characters.map((c) => c.negative),
        ),
        steps: num(meta.parameters.steps),
        sampler: str(meta.parameters.sampler),
        scheduler: str(meta.parameters.scheduler),
        cfg: num(meta.parameters.scale),
        seed: num(meta.parameters.seed),
        width: values.width,
        height: values.height,
        loras: args.loras,
        workflowName: snap.name,
      }),
    },
    { key: '87studio', text: metadata },
  ]

  // Progress is per run: if saving fails part-way, the job fails with
  // completedCount unchanged and Retry/Resume re-runs the whole run, so the
  // images saved before the failure stay as (possible) duplicates.
  for (let n = 0; n < result.images.length; n++) {
    // index suffix: images of one run share seed and may share the ms
    let bytes = result.images[n]
    try {
      bytes = addPngTextChunks(bytes, pngText)
    } catch (error) {
      log.warn('job.pngText', 'Failed to add PNG text chunks', {
        jobId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    const { filePath, thumbnailPath } = saveImage(
      job.projectId,
      jobId,
      seed,
      bytes,
      n,
    )
    await generateThumbnail(filePath, thumbnailPath)
    const hasAlpha = (await detectImageHasAlpha(filePath)) ? 1 : 0
    const inserted = db
      .insert(generatedImages)
      .values({
        jobId,
        projectId: job.projectId,
        projectSceneId: job.projectSceneId,
        sourceSceneId: job.sourceSceneId,
        filePath,
        thumbnailPath,
        hasAlpha,
        seed,
        metadata,
      })
      .returning()
      .get()
    linkImageBundles(inserted.id, prompts.usedBundleIds ?? [])
    if (args.style) linkImageStyle(inserted.id, args.style.id)
    for (const l of args.loras) {
      db.insert(imageLoras)
        .values({
          imageId: inserted.id,
          loraName: l.name,
          strength: l.strength,
        })
        .onConflictDoNothing()
        .run()
    }
    try {
      recordImageAxisValues(inserted.id, prompts)
      recordImageLibraryLinks(inserted.id, prompts)
    } catch (error) {
      log.warn('job.axisValues', 'Failed to record image axis values', {
        jobId,
        imageId: inserted.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }

    // Optional auto background removal (skipped automatically when ComfyUI output already has alpha)
    await maybeAutoRemoveBackground(job.projectId, inserted.id, hasAlpha)
  }

  // one run = one progress step
  db.update(generationJobs)
    .set({ completedCount: i + 1, updatedAt: new Date().toISOString() })
    .where(eq(generationJobs.id, jobId))
    .run()
  return true
}

/** `a, b, c` without empty parts (A1111 text: characters joined in). */
function joinPrompts(base: string, chars: Array<string>): string {
  return [base, ...chars]
    .map((t) => t.trim())
    .filter((t) => t !== '')
    .join(', ')
}

/** The job has any LoRA rows (project, scene, characters, styles). */
function jobHasLoras(p: ResolvedPrompts): boolean {
  return (
    (p.loras?.project?.length ?? 0) > 0 ||
    (p.loras?.scene?.length ?? 0) > 0 ||
    p.characterPrompts.some((c) => (c.loras?.length ?? 0) > 0) ||
    (p.styleChoice?.styles ?? []).some((s) => s.loras.length > 0)
  )
}

/**
 * Put the picked style (style choice) into one image's prompts: its prompt in
 * front of the general prompt, its negative after the negative. A style with
 * LoRAs leaves a `@{sl:s<id>}` marker in front so `applyLorasToImage` puts
 * its keywords there and merges its LoRAs as `from: 'style'`.
 */
function withChoiceStyle(
  prompts: ResolvedPrompts,
  style: StyleSnapshot,
): ResolvedPrompts {
  const general = prependStylePrompt(prompts.generalPrompt, style.prompt)
  const key = `s${style.id}`
  const hasLoras = style.loras.length > 0
  return {
    ...prompts,
    generalPrompt: hasLoras ? styleMarker(key) + general : general,
    negativePrompt: appendStyleNegative(
      prompts.negativePrompt,
      snapshotToStyleInfo(style),
    ),
    ...(hasLoras && {
      styleLoras: {
        ...prompts.styleLoras,
        [key]: { bundle: style.name, loras: style.loras },
      },
    }),
  }
}

/** Image metadata `style`: `{id, name, applied}`. */
function styleMeta(style: StyleInfo, applied: Array<StyleFollowKey>) {
  return { id: style.id, name: style.name, applied }
}

/** Link an image to bundles that still exist (one may be deleted meanwhile). */
function linkImageBundles(imageId: number, bundleIds: Array<number>) {
  const ids = [...new Set(bundleIds)]
  if (ids.length === 0) return
  const existing = db
    .select({ id: promptBundles.id })
    .from(promptBundles)
    .where(inArray(promptBundles.id, ids))
    .all()
  for (const { id } of existing) {
    db.insert(imageBundles)
      .values({ imageId, bundleId: id })
      .onConflictDoNothing()
      .run()
  }
}

/** Link an image to its style (`image_styles`) when the style still exists. */
function linkImageStyle(imageId: number, id: number) {
  const exists = db
    .select({ id: styles.id })
    .from(styles)
    .where(eq(styles.id, id))
    .get()
  if (!exists) return
  db.insert(imageStyles)
    .values({ imageId, styleId: id })
    .onConflictDoNothing()
    .run()
}

/**
 * Per-image LoRAs (after the wildcard pick): keywords/markers applied to the
 * texts, LoRA config fields dropped from the prompts stored in metadata. NAI → no LoRAs and no keywords.
 */
function applyImageLoras(
  prompts: ResolvedPrompts,
  comfy: boolean,
): { prompts: ResolvedPrompts; loras: Array<AppliedLora> } {
  const applied = applyLorasToImage({
    general: prompts.generalPrompt,
    characters: prompts.characterPrompts.map((c) => ({
      name: c.name,
      prompt: c.prompt,
      loras: c.loras ?? [],
    })),
    project: prompts.loras?.project ?? [],
    projectOff: prompts.loras?.projectOff ?? [],
    scene: prompts.loras?.scene ?? [],
    styleLoras: prompts.styleLoras ?? {},
    comfy,
  })
  const { loras: _l, styleLoras: _s, styleChoice: _c, ...rest } = prompts
  return {
    prompts: {
      ...rest,
      generalPrompt: applied.general,
      characterPrompts: prompts.characterPrompts.map((c, k) => {
        const { loras: _cl, ...char } = c
        return { ...char, prompt: applied.characters[k] }
      }),
    },
    loras: applied.loras,
  }
}

/**
 * Run automatic ONNX background removal after saving an image when enabled for
 * the project (or quick generate). Native RGBA outputs (`hasAlpha === 1`) skip
 * ONNX; failures are logged and never fail the generation job.
 */
async function maybeAutoRemoveBackground(
  projectId: number | null,
  imageId: number,
  hasAlpha: number,
): Promise<void> {
  if (hasAlpha === 1) return
  const cfg = getPostprocessConfig(projectId)
  if (!cfg.autoRemoveBackground) return
  if (!isBgRemoveModelInstalled()) {
    log.warn(
      'job.autoBgRemove.noModel',
      'Auto background removal skipped because model is not installed',
      { projectId, imageId },
    )
    return
  }
  try {
    await removeBackgroundForImage(imageId)
  } catch (error) {
    log.warn('job.autoBgRemove.failed', 'Auto background removal failed', {
      projectId,
      imageId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** Polled (~1 s) while a ComfyUI run is in flight: paused, or job/batch cancelled. */
function shouldInterrupt(jobId: number): boolean {
  if (queueStopped === 'paused') return true
  const row = db
    .select({
      status: generationJobs.status,
      batchStatus: generationBatches.status,
    })
    .from(generationJobs)
    .leftJoin(
      generationBatches,
      eq(generationJobs.batchId, generationBatches.id),
    )
    .where(eq(generationJobs.id, jobId))
    .get()
  return row?.status === 'cancelled' || row?.batchStatus === 'cancelled'
}
