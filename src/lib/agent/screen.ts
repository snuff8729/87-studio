/** Current-screen context from the router location (pure). Spec §6.5. */
import type { ScreenContext } from './types'

function toId(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isInteger(n) && n > 0 ? n : undefined
}

function toStr(v: unknown): string | undefined {
  if (typeof v === 'string') return v || undefined
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return undefined
}

export type LocationScreen = Omit<
  ScreenContext,
  'title' | 'quick' | 'selectedImageIds'
>

export function screenFromLocation(
  pathname: string,
  search: Record<string, unknown>,
): LocationScreen {
  const s: LocationScreen = { route: pathname }
  const path = pathname.replace(/\/+$/, '') || '/'

  const ws = /^\/workspace\/(\d+)(?:\/|$)/.exec(path + '/')
  if (ws) {
    s.projectId = toId(ws[1])
    const scene = toId(search.scene)
    if (scene) s.sceneId = scene
    const tab = toStr(search.tab)
    if (tab) s.workspaceTab = tab
  } else if (path === '/characters') {
    const tab = toStr(search.tab)
    if (tab) s.libraryTab = tab
    const id = toId(search.id)
    if (id) {
      s.libraryId = id
      // Name the open detail so "this character / item / preset" resolves
      const kind = tab ?? 'characters'
      if (kind === 'characters') s.libraryCharacterId = id
      else if (kind === 'outfits') s.outfitItemId = id
      else if (kind === 'presets') s.presetId = id
    }
    const pid = toId(search.projectId)
    if (pid) s.projectId = pid
  } else if (path === '/bundles') {
    const b = toStr(search.bundle)
    if (b) s.bundle = b
  } else if (path === '/styles') {
    const id = toId(search.style)
    if (id) s.styleId = id
  } else if (path === '/gallery') {
    const filters: Record<string, string> = {}
    for (const [k, v] of Object.entries(search)) {
      if (k === 'imageDetail') continue
      const str = toStr(v)
      if (str !== undefined) filters[k] = str
    }
    if (Object.keys(filters).length) s.galleryFilters = filters
  } else {
    const g = /^\/gallery\/(\d+)$/.exec(path)
    if (g) s.imageId = toId(g[1])
  }

  const overlay = toId(search.imageDetail)
  if (overlay) s.imageId = overlay
  return s
}

const ROUTE_NAMES: Array<[RegExp, string]> = [
  [/^\/workspace\//, 'Workspace'],
  [/^\/gallery/, 'Gallery'],
  [/^\/characters/, 'Characters'],
  [/^\/bundles/, 'Bundles'],
  [/^\/styles/, 'Styles'],
  [/^\/generate/, 'Quick Generate'],
  [/^\/queue/, 'Queue'],
  [/^\/tags/, 'Tags'],
  [/^\/loras/, 'LoRAs'],
  [/^\/metadata/, 'Metadata'],
  [/^\/settings/, 'Settings'],
  [/^\/$/, 'Dashboard'],
]

/** Short label for a screen chip; the breadcrumb title wins when present. */
export function screenLabel(s: ScreenContext): string {
  if (s.title.trim()) return s.title.trim()
  const parts: Array<string> = []
  const name = ROUTE_NAMES.find(([re]) => re.test(s.route))?.[1]
  parts.push(name ?? s.route)
  if (s.projectId) parts.push(`Project ${s.projectId}`)
  if (s.sceneId) parts.push(`Scene ${s.sceneId}`)
  if (s.libraryTab) parts.push(s.libraryTab)
  if (s.libraryId) parts.push(`#${s.libraryId}`)
  if (s.bundle) parts.push(s.bundle)
  if (s.styleId) parts.push(`Style ${s.styleId}`)
  if (s.imageId) parts.push(`Image ${s.imageId}`)
  return parts.join(' · ')
}
