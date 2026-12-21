/**
 * Registered ComfyUI workflows (spec §2.3): known by uid
 * (`extra.studio87.id`), following renames/moves; checked on demand.
 * Never writes to the ComfyUI folder.
 */
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { db } from '../db'
import { comfyWorkflows } from '../db/schema'
import { getObjectInfo, readSetting } from './comfy-client'
import {
  WORKFLOWS_SUBDIR,
  listWorkflowTreeAt,
  readWorkflowFileAt,
  workflowDisplayName,
  workflowUid,
} from './comfy-files'
import { createLogger } from './logger'
import type { ComfySnapshot, WorkflowCheck } from '@/lib/comfy-types'
import {
  checkWorkflow,
  connectedPins,
  findInputNode,
  outputNodeIds,
} from '@/lib/comfy-workflow-check'
import { duplicateUids, resolveWorkflowFile } from '@/lib/comfy-sync'
import { pngWorkflow } from '@/lib/comfy-run'

export { normalizeComfyDir } from './comfy-files'

const log = createLogger('comfy.workflows')

export function comfyDir(): string | null {
  return readSetting('comfy_dir')?.trim() || null
}

export function workflowsRoot(): string | null {
  const dir = comfyDir()
  return dir ? path.join(dir, WORKFLOWS_SUBDIR) : null
}

export function readWorkflowFile(relPath: string): unknown {
  const root = workflowsRoot()
  return root ? readWorkflowFileAt(root, relPath) : null
}

export interface WorkflowTreeItem {
  path: string
  name: string
  mtimeMs: number
  uid: string | null
  has87: boolean
  /** registered workflow this file is (the resolved file for its uid) */
  registeredId: number | null
  /** same uid as another file and not the registered one ("복사본(번호표 중복)") */
  duplicate: boolean
}

export function listWorkflowTree(): Array<WorkflowTreeItem> {
  const root = workflowsRoot()
  if (!root) return []
  const entries = listWorkflowTreeAt(root)
  const rows = db.select().from(comfyWorkflows).all()
  const registeredAt = new Map<string, number>() // path → id
  for (const row of rows) {
    const hit = resolveWorkflowFile(entries, row.uid, row.path)
    if (hit) registeredAt.set(hit.path, row.id)
  }
  const dups = duplicateUids(entries)
  return entries.map((e) => {
    const registeredId = registeredAt.get(e.path) ?? null
    return {
      ...e,
      registeredId,
      duplicate: !!e.uid && dups.has(e.uid) && registeredId === null,
    }
  })
}

export type RegisteredCheck = WorkflowCheck & {
  id: number
  name: string
  path: string
  snapshot?: ComfySnapshot
}

const missing = (
  row: { id: number; name: string; path: string },
  offline: boolean,
): RegisteredCheck => ({
  id: row.id,
  name: row.name,
  path: row.path,
  status: 'missingFile',
  offline,
  issues: [{ code: 'missingFile' }],
  uncontrolledSeeds: 0,
  connectedPins: [],
  hasLoraNode: false,
  hasRefNode: false,
  refBackendHint: 'unknown',
})

/**
 * Find the registered workflow's file (last path → scan by uid), update
 * the stored path/name when it moved, and check it. `snapshot` is set when
 * the status is ok (offline ok included).
 */
export async function checkRegistered(id: number): Promise<RegisteredCheck> {
  const row = db
    .select()
    .from(comfyWorkflows)
    .where(eq(comfyWorkflows.id, id))
    .get()
  if (!row) throw new Error('WORKFLOW_NOT_FOUND')
  const root = workflowsRoot()
  const objectInfo = await getObjectInfo()
  const offline = objectInfo === null
  if (!root) return missing(row, offline)

  // fast path: the last seen file still has the uid → no folder scan
  let relPath: string | null = null
  let file = readWorkflowFileAt(root, row.path)
  if (workflowUid(file) === row.uid) relPath = row.path
  else {
    const hit = resolveWorkflowFile(listWorkflowTreeAt(root), row.uid, row.path)
    if (hit) {
      relPath = hit.path
      file = readWorkflowFileAt(root, hit.path)
    }
  }
  if (!relPath) return missing(row, offline)

  const name = workflowDisplayName(relPath)
  if (relPath !== row.path || name !== row.name) {
    db.update(comfyWorkflows)
      .set({ path: relPath, name, updatedAt: new Date().toISOString() })
      .where(eq(comfyWorkflows.id, id))
      .run()
    log.info('checkRegistered', 'Workflow moved/renamed', {
      id,
      from: row.path,
      to: relPath,
    })
  }

  const { extra, ...check } = checkWorkflow(file, objectInfo)
  const result: RegisteredCheck = { ...check, id, name, path: relPath }
  if (check.status === 'ok' && extra) {
    const inputNodeId = findInputNode(extra.api)
    if (inputNodeId) {
      result.snapshot = {
        workflowId: id,
        uid: row.uid,
        name,
        path: relPath,
        api: extra.api,
        inputNodeId,
        outputNodeIds: outputNodeIds(extra.api),
        connectedPins: connectedPins(extra.api, inputNodeId),
        controls: extra.controls,
        workflow: pngWorkflow(file),
      }
    }
  }
  return result
}

export type RegisterResult = WorkflowCheck & {
  path: string
  name: string
  /** registered (or already registered) workflow id; null when not registered */
  id: number | null
  /**
   * Why it was not registered: `noFile` (unreadable), `noId` (no
   * extra.studio87 — save it in ComfyUI first), `duplicate` (its id is
   * already registered for another file — open it in ComfyUI and save to
   * get a new id), `needsForce` (problems; call again with force)
   */
  blocked?: 'noFile' | 'noId' | 'duplicate' | 'needsForce'
}

export async function registerWorkflow(
  relPath: string,
  force = false,
): Promise<RegisterResult> {
  const root = workflowsRoot()
  if (!root) throw new Error('NO_COMFY_DIR')
  const p = relPath.replace(/\\/g, '/')
  const name = workflowDisplayName(p)
  const file = readWorkflowFileAt(root, p)
  const objectInfo = await getObjectInfo()
  const { extra: _extra, ...check } = checkWorkflow(file, objectInfo)
  const base = { ...check, path: p, name }
  if (file === null) return { ...base, id: null, blocked: 'noFile' }

  // uid even when the saved copy is stale (fixed by saving in ComfyUI later)
  const uid = workflowUid(file)
  if (!uid) return { ...base, id: null, blocked: 'noId' }

  const existing = db
    .select()
    .from(comfyWorkflows)
    .where(eq(comfyWorkflows.uid, uid))
    .get()
  if (existing) {
    const hit = resolveWorkflowFile(
      listWorkflowTreeAt(root),
      uid,
      existing.path,
    )
    if (hit && hit.path !== p)
      return { ...base, id: null, blocked: 'duplicate' }
    // same file (or its original is gone): refresh path/name
    db.update(comfyWorkflows)
      .set({ path: p, name, updatedAt: new Date().toISOString() })
      .where(eq(comfyWorkflows.id, existing.id))
      .run()
    return { ...base, id: existing.id }
  }

  if (check.status !== 'ok' && !force)
    return { ...base, id: null, blocked: 'needsForce' }

  const row = db
    .insert(comfyWorkflows)
    .values({ uid, path: p, name })
    .returning({ id: comfyWorkflows.id })
    .get()
  log.info('registerWorkflow', 'Workflow registered', {
    id: row.id,
    path: p,
    status: check.status,
  })
  return { ...base, id: row.id }
}

/** Only forgets the registration; the ComfyUI file stays. */
export function unregisterWorkflow(id: number): void {
  db.delete(comfyWorkflows).where(eq(comfyWorkflows.id, id)).run()
  log.info('unregisterWorkflow', 'Workflow unregistered', { id })
}

export function listRegisteredRows() {
  return db.select().from(comfyWorkflows).orderBy(comfyWorkflows.name).all()
}
