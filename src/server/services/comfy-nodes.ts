/**
 * The 87 Studio ComfyUI node pack: bundled copy (repo `comfy-nodes/`),
 * install state, and install (copy into `<comfy_dir>/custom_nodes/` — the
 * only place 87 Studio writes in the ComfyUI folder).
 */
import fs from 'node:fs'
import path from 'node:path'
import { getObjectInfo, invalidateObjectInfo } from './comfy-client'
import { NODES_FOLDER, parseNodesVersion } from './comfy-files'
import { comfyDir } from './comfy-workflows'
import { createLogger } from './logger'
import { INPUT_CLASS, STUDIO87_NODES_VERSION } from '@/lib/comfy-types'

const log = createLogger('comfy.nodes')

export function bundledNodesDir(): string {
  return path.resolve('comfy-nodes', NODES_FOLDER)
}

function installedDir(): string | null {
  const dir = comfyDir()
  return dir ? path.join(dir, 'custom_nodes', NODES_FOLDER) : null
}

export async function nodesStatus(): Promise<{
  installedVersion: number | null
  bundledVersion: number
  /** ComfyUI has the nodes loaded (`Studio87Input` in object_info) */
  loaded: boolean
}> {
  const dest = installedDir()
  let installedVersion: number | null = null
  if (dest) {
    try {
      installedVersion = parseNodesVersion(
        fs.readFileSync(path.join(dest, '__init__.py'), 'utf8'),
      )
    } catch {
      installedVersion = null
    }
  }
  const info = await getObjectInfo()
  return {
    installedVersion,
    bundledVersion: STUDIO87_NODES_VERSION,
    loaded: !!info?.[INPUT_CLASS],
  }
}

/**
 * Replace `custom_nodes/ComfyUI-87studio/` with the bundled node pack
 * (removed first so files dropped from the pack don't linger).
 */
export async function installNodes(): Promise<void> {
  const dest = installedDir()
  if (!dest) throw new Error('NO_COMFY_DIR')
  const src = bundledNodesDir()
  if (!fs.existsSync(path.join(src, '__init__.py')))
    throw new Error('NODES_NOT_BUNDLED')
  // only ever create our own folder inside an existing custom_nodes
  if (!fs.existsSync(path.dirname(dest))) throw new Error('NO_CUSTOM_NODES')
  // remove only our own folder (never anything else in custom_nodes)
  if (path.basename(dest) !== NODES_FOLDER) throw new Error('BAD_NODES_DIR')
  await fs.promises.rm(dest, { recursive: true, force: true })
  await fs.promises.cp(src, dest, {
    recursive: true,
    force: true,
    filter: (p) => path.basename(p) !== '__pycache__',
  })
  invalidateObjectInfo()
  log.info('installNodes', 'Node pack installed', {
    dest,
    version: STUDIO87_NODES_VERSION,
  })
}
