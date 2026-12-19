/**
 * LoRA files in the ComfyUI loras folder (`<comfy_dir>/models/loras`) — fs
 * only, read-only: folder scan, safetensors header metadata, preview file.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  parseSafetensorsHeader,
  safetensorsHeaderLength,
} from '@/lib/lora-meta'

/** Extensions ComfyUI lists as LoRAs (folder_paths supported_pt_extensions) */
export const LORA_EXTENSIONS = [
  '.safetensors',
  '.ckpt',
  '.pt',
  '.bin',
  '.pth',
  '.sft',
]

const PREVIEW_EXTS = ['.preview.png', '.png', '.jpg', '.jpeg', '.webp']

/** `<comfy_dir>/models/loras` */
export function lorasDirOf(comfyDir: string): string {
  return path.join(comfyDir, 'models', 'loras')
}

/**
 * LoRA files below `root`, as names relative to it joined with `path.sep`
 * (the strings ComfyUI's LoraLoader lists), sorted. Missing folder → [].
 */
export function listLoraFiles(root: string): Array<string> {
  const out: Array<string> = []
  const walk = (dir: string, rel: string, depth: number) => {
    if (depth > 20) return
    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const relName = rel ? `${rel}${path.sep}${e.name}` : e.name
      const full = path.join(dir, e.name)
      let isDir = e.isDirectory()
      let isFile = e.isFile()
      if (e.isSymbolicLink()) {
        try {
          const st = fs.statSync(full)
          isDir = st.isDirectory()
          isFile = st.isFile()
        } catch {
          continue
        }
      }
      if (isDir) walk(full, relName, depth + 1)
      else if (
        isFile &&
        LORA_EXTENSIONS.includes(path.extname(e.name).toLowerCase())
      )
        out.push(relName)
    }
  }
  walk(root, '', 0)
  return out.sort((a, b) => a.localeCompare(b))
}

/** Full path of a LoRA name inside `root` (null = outside / not a file). */
export function loraFilePath(root: string, name: string): string | null {
  const base = path.resolve(root)
  const full = path.resolve(base, name.split(/[\\/]/).join(path.sep))
  if (!full.startsWith(base + path.sep)) return null
  try {
    return fs.statSync(full).isFile() ? full : null
  } catch {
    return null
  }
}

/**
 * `__metadata__` of a safetensors file: reads only the 8-byte length and
 * the header (size limited). Other formats / errors → null.
 */
export function readLoraMeta(file: string): Record<string, string> | null {
  if (!file.toLowerCase().endsWith('.safetensors')) return null
  let fd: number | null = null
  try {
    fd = fs.openSync(file, 'r')
    const first = Buffer.alloc(8)
    if (fs.readSync(fd, first, 0, 8, 0) < 8) return null
    const len = safetensorsHeaderLength(first)
    if (len === null) return null
    const buf = Buffer.alloc(8 + len)
    first.copy(buf, 0)
    if (fs.readSync(fd, buf, 8, len, 8) < len) return null
    return parseSafetensorsHeader(buf)
  } catch {
    return null
  } finally {
    if (fd !== null) fs.closeSync(fd)
  }
}

/**
 * Preview image next to the LoRA: `<base>.preview.png`, `<base>.png`,
 * `.jpg`, `.jpeg`, `.webp` (first that exists), else null.
 */
export function findPreviewFile(file: string): string | null {
  const ext = path.extname(file)
  const base = file.slice(0, file.length - ext.length)
  for (const e of PREVIEW_EXTS) {
    const p = base + e
    try {
      if (fs.statSync(p).isFile()) return p
    } catch {
      /* next */
    }
  }
  return null
}
