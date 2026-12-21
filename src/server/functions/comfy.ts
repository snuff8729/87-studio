import fs from 'node:fs'
import path from 'node:path'
import { createServerFn } from '@tanstack/react-start'
import {
  getComfySamplerLists,
  getComfyUrl,
  getSnapRefStatus,
  invalidateObjectInfo,
  systemStats,
  writeSetting,
} from '../services/comfy-client'
import { installNodes, nodesStatus } from '../services/comfy-nodes'
import {
  checkRegistered,
  comfyDir,
  listRegisteredRows,
  listWorkflowTree,
  normalizeComfyDir,
  registerWorkflow,
  unregisterWorkflow,
} from '../services/comfy-workflows'
import { createLogger } from '../services/logger'

const log = createLogger('fn.comfy')

export type {
  WorkflowTreeItem,
  RegisterResult,
} from '../services/comfy-workflows'

async function registeredSummaries() {
  const rows = listRegisteredRows()
  const out = []
  for (const row of rows) {
    const c = await checkRegistered(row.id)
    out.push({
      id: c.id,
      name: c.name,
      path: c.path,
      status: c.status,
      offline: c.offline,
      issues: c.issues,
      uncontrolledSeeds: c.uncontrolledSeeds,
      connectedPins: c.connectedPins,
      hasLoraNode: c.hasLoraNode,
      hasRefNode: c.hasRefNode,
      refBackendHint: c.refBackendHint,
      refDefaultAdapter: c.refDefaultAdapter,
    })
  }
  return out
}

/** Settings › ComfyUI: folder, address, connection, node pack, SnapRef status, registered workflows. */
export const getComfyStatus = createServerFn({ method: 'GET' }).handler(
  async () => {
    const stats = await systemStats()
    if (stats) invalidateObjectInfo() // reachable now: don't serve a cached "offline"
    const [nodes, workflows, snapRef] = await Promise.all([
      nodesStatus(),
      registeredSummaries(),
      stats ? getSnapRefStatus() : Promise.resolve(null),
    ])
    return {
      dir: comfyDir(),
      url: getComfyUrl(),
      connected: !!stats,
      version: stats?.version ?? null,
      nodes,
      snapRef,
      workflows: workflows.map(
        ({
          connectedPins: _pins,
          hasLoraNode: _lora,
          hasRefNode: _ref,
          refBackendHint: _hint,
          refDefaultAdapter: _adapter,
          ...w
        }) => w,
      ),
    }
  },
)

/**
 * Save folder/address. `dir` is normalized to the real ComfyUI folder
 * (throws NOT_COMFY_DIR); empty string clears it. `url` empty = default.
 */
export const setComfyConfig = createServerFn({ method: 'POST' })
  .inputValidator((data: { dir?: string; url?: string }) => data)
  .handler(({ data }) => {
    if (data.dir !== undefined) {
      if (!data.dir.trim()) writeSetting('comfy_dir', null)
      else {
        const dir = normalizeComfyDir(data.dir)
        if (!dir) throw new Error('NOT_COMFY_DIR')
        writeSetting('comfy_dir', dir)
      }
    }
    if (data.url !== undefined) {
      const url = data.url.trim().replace(/\/+$/, '')
      if (!url) writeSetting('comfy_url', null)
      else {
        let ok = false
        try {
          ok = ['http:', 'https:'].includes(new URL(url).protocol)
        } catch {
          ok = false
        }
        if (!ok) throw new Error('BAD_URL')
        writeSetting('comfy_url', url)
      }
    }
    invalidateObjectInfo()
    log.info('setComfyConfig', 'ComfyUI config updated', {
      dir: comfyDir(),
      url: getComfyUrl(),
    })
    return { dir: comfyDir(), url: getComfyUrl() }
  })

/**
 * Server-side folder browser for "찾아보기". No path: drive list on
 * Windows (`A:\`…`Z:\` that exist), `/` elsewhere. `dirs` are absolute paths.
 */
export const browseServerFolders = createServerFn({ method: 'POST' })
  .inputValidator((data: { path?: string }) => data)
  .handler(({ data }) => {
    const target = data.path?.trim()
    if (!target && process.platform === 'win32') {
      const drives: Array<string> = []
      for (let c = 65; c <= 90; c++) {
        const d = `${String.fromCharCode(c)}:\\`
        if (fs.existsSync(d)) drives.push(d)
      }
      return { path: '', parent: null as string | null, dirs: drives }
    }
    const abs = path.resolve(target || '/')
    let items: Array<fs.Dirent>
    try {
      items = fs.readdirSync(abs, { withFileTypes: true })
    } catch {
      throw new Error('CANNOT_READ')
    }
    const dirs = items
      .filter(
        (d) =>
          d.isDirectory() && !d.name.startsWith('.') && !d.name.startsWith('$'),
      )
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
      .map((n) => path.join(abs, n))
    const up = path.dirname(abs)
    // at a drive root the parent is the drive list ('') on Windows
    const parent = up !== abs ? up : process.platform === 'win32' ? '' : null
    return { path: abs, parent, dirs }
  })

export const listComfyWorkflowTree = createServerFn({ method: 'GET' }).handler(
  () => listWorkflowTree(),
)

export const registerComfyWorkflow = createServerFn({ method: 'POST' })
  .inputValidator((data: { path: string; force?: boolean }) => data)
  .handler(({ data }) => registerWorkflow(data.path, !!data.force))

export const unregisterComfyWorkflow = createServerFn({ method: 'POST' })
  .inputValidator((data: { id: number }) => data)
  .handler(({ data }) => {
    unregisterWorkflow(data.id)
    return { success: true }
  })

/** Registered workflows with fresh status (Params workflow Select, Settings list). */
export const listRegisteredComfyWorkflows = createServerFn({
  method: 'GET',
}).handler(() => registeredSummaries())

export const installComfyNodes = createServerFn({ method: 'POST' }).handler(
  async () => {
    await installNodes()
    return nodesStatus()
  },
)

/** KSampler sampler/scheduler lists (offline: last good lists, or null). */
export const getComfySamplers = createServerFn({ method: 'GET' }).handler(() =>
  getComfySamplerLists(),
)

/** SnapRef (Anima / Moss) install & adapter capabilities from ComfyUI (null when offline). */
export const getComfySnapRefStatus = createServerFn({ method: 'GET' }).handler(
  () => getSnapRefStatus(),
)
