/**
 * ComfyUI folder access without DB (testable): folder normalization,
 * workflow tree listing, file reading. Read-only on the ComfyUI folder.
 */
import fs from 'node:fs'
import path from 'node:path'
import { INPUT_CLASS } from '@/lib/comfy-types'

/** `<comfy_dir>/user/default/workflows` */
export const WORKFLOWS_SUBDIR = path.join('user', 'default', 'workflows')
export const NODES_FOLDER = 'ComfyUI-87studio'

export interface WorkflowTreeEntry {
  /** relative to the workflows folder, `/` separators */
  path: string
  /** file name without `.json` */
  name: string
  mtimeMs: number
  /** `extra.studio87.id` */
  uid: string | null
  /** graph contains an 87 input node */
  has87: boolean
}

const isFile = (p: string) => {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

/**
 * The ComfyUI folder (has main.py) for the given folder or its parent
 * (portable / Easy-Install layout with a `ComfyUI/` subfolder); else null.
 */
export function normalizeComfyDir(input: string): string | null {
  const raw = input.trim()
  if (!raw) return null
  const dir = path.resolve(raw)
  if (isFile(path.join(dir, 'main.py'))) return dir
  const inner = path.join(dir, 'ComfyUI')
  if (isFile(path.join(inner, 'main.py'))) return inner
  return null
}

/** `Moss Anime.json` → `Moss Anime`, `a/b.json` → `a / b` */
export function workflowDisplayName(relPath: string): string {
  return relPath
    .replace(/\.json$/i, '')
    .split('/')
    .join(' / ')
}

/** Absolute path of `rel` inside `root`, or null when it escapes the root. */
export function resolveInside(root: string, rel: string): string | null {
  const abs = path.resolve(root, rel)
  const r = path.relative(root, abs)
  if (!r || r.startsWith('..') || path.isAbsolute(r)) return null
  return abs
}

export function readWorkflowFileAt(root: string, rel: string): unknown {
  const abs = resolveInside(root, rel)
  if (!abs) return null
  try {
    return JSON.parse(fs.readFileSync(abs, 'utf8'))
  } catch {
    return null
  }
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function workflowUid(file: unknown): string | null {
  if (!isObj(file) || !isObj(file.extra)) return null
  const s = file.extra.studio87
  return isObj(s) && typeof s.id === 'string' && s.id ? s.id : null
}

export function graphHas87Input(file: unknown): boolean {
  const walk = (g: unknown): boolean => {
    if (!isObj(g)) return false
    if (
      Array.isArray(g.nodes) &&
      g.nodes.some((n) => isObj(n) && n.type === INPUT_CLASS)
    )
      return true
    const subs = isObj(g.definitions) ? g.definitions.subgraphs : undefined
    return Array.isArray(subs) && subs.some(walk)
  }
  return walk(file)
}

/** All `.json` workflows under `root` (hidden folders such as `.studio87/` skipped). */
export function listWorkflowTreeAt(root: string): Array<WorkflowTreeEntry> {
  const out: Array<WorkflowTreeEntry> = []
  const walk = (dir: string, rel: string) => {
    let items: Array<fs.Dirent>
    try {
      items = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const it of items) {
      if (it.name.startsWith('.')) continue
      const abs = path.join(dir, it.name)
      const r = rel ? `${rel}/${it.name}` : it.name
      if (it.isDirectory()) walk(abs, r)
      else if (it.isFile() && it.name.toLowerCase().endsWith('.json')) {
        let mtimeMs = 0
        let file: unknown = null
        try {
          mtimeMs = fs.statSync(abs).mtimeMs
          file = JSON.parse(fs.readFileSync(abs, 'utf8'))
        } catch {
          file = null
        }
        out.push({
          path: r,
          name: it.name.replace(/\.json$/i, ''),
          mtimeMs,
          uid: workflowUid(file),
          has87: graphHas87Input(file),
        })
      }
    }
  }
  walk(root, '')
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

/** `__version__ = "1"` in the node pack's `__init__.py` → 1 */
export function parseNodesVersion(initPy: string): number | null {
  const m = /__version__\s*=\s*["'](\d+)["']/.exec(initPy)
  return m ? Number(m[1]) : null
}
