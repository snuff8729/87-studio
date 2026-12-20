/**
 * The ONE place that decides how a tool call looks as a timeline row
 * (Paseo pattern, spec §4.3): icon · label · muted one-line summary · ↗ link.
 * Pure; words come from i18n in the component (`labelKey`, summary part keys).
 */
import { groupCounts } from './timeline'
import { screenLabel } from './screen'
import type { RowVerb } from './timeline'
import type {
  AgentItem,
  AgentItemStatus,
  JsonValue,
  PlanStatus,
  ScreenContext,
  ToolPayload,
  WriteVerb,
} from './types'

export type RowIcon =
  | 'eye'
  | 'search'
  | 'image'
  | 'paperclip'
  | 'brain'
  | 'wrench'
  | 'pencil'
  | 'plus'
  | 'trash'
  | 'list'

/** i18n key under `agent.row.label.*` */
export type RowLabelKey =
  | 'read'
  | 'query'
  | 'images'
  | 'screen'
  | 'tags'
  | 'tool'
  | 'update'
  | 'create'
  | 'delete'
  | 'plan'

/** i18n key under `agent.row.part.*` (each takes `{{v}}`) */
export type PartKey =
  | 'project'
  | 'scene'
  | 'character'
  | 'rows'
  | 'rowsMore'
  | 'images'
  | 'items'
  | 'favorites'
  | 'none'
  | 'steps'

/** Literal text (names, ids, SQL) or a translated piece. */
export type SummaryPart = string | { k: PartKey; v?: string | number }

export interface RowDisplay {
  icon: RowIcon
  verb: RowVerb
  labelKey: RowLabelKey
  /** Humanized tool name for unknown tools (`labelKey: 'tool'`) */
  toolName?: string
  parts: Array<SummaryPart>
  /** App route (`/workspace/3?scene=12`) or `?imageDetail=<id>` on the current route */
  href?: string
  /** Unique target key for group counts */
  target: string
  error?: string
  /**
   * Muted status badge: approval states of a write call, or the plan status
   * (i18n `agent.row.status.*` / `agent.plan.status.*`).
   */
  badge?: RowBadge
}

export type RowBadge =
  | { k: 'status'; v: 'awaiting' | 'waiting' | 'rejected' | 'canceled' }
  | { k: 'plan'; v: PlanStatus }

type Obj = { [k: string]: JsonValue }

function obj(v: JsonValue | undefined): Obj {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
}

function num(v: JsonValue | undefined): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) ? n : undefined
}

function str(v: JsonValue | undefined): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

/** The persisted LLM-facing result, parsed when it is JSON. */
function parsedResult(p: ToolPayload): JsonValue | undefined {
  if (!p.result) return undefined
  try {
    return JSON.parse(p.result) as JsonValue
  } catch {
    return undefined
  }
}

export function humanizeToolName(name: string): string {
  const s = name.replace(/[_-]+/g, ' ').trim()
  return s ? s[0].toUpperCase() + s.slice(1) : name
}

/** Collapse whitespace and cut long SQL for the one-line summary. */
export function sqlOneLine(sql: string, max = 80): string {
  const s = sql.replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

const READ_TOOLS = new Set([
  'list_projects',
  'get_project',
  'get_scene',
  'get_character',
  'list_library',
  'get_library_character',
  'get_outfit_item',
  'get_bundle',
  'get_style',
  'preview_prompts',
  'preview_quick',
])

function rowsPart(n: number, truncated: boolean): SummaryPart {
  return truncated ? { k: 'rowsMore', v: n } : { k: 'rows', v: n }
}

function uiRowCount(p: ToolPayload): number | undefined {
  if (p.ui?.type === 'table') return p.ui.rows.length
  const r = parsedResult(p)
  if (Array.isArray(r)) return r.length
  return undefined
}

const WRITE_ICON: Record<WriteVerb, RowIcon> = {
  update: 'pencil',
  create: 'plus',
  delete: 'trash',
}

function statusBadge(
  p: ToolPayload,
  status: AgentItemStatus,
): RowBadge | undefined {
  if (status === 'awaiting') return { k: 'status', v: 'awaiting' }
  if (status === 'waiting') return { k: 'status', v: 'waiting' }
  if (p.rejected) return { k: 'status', v: 'rejected' }
  if (status === 'canceled') return { k: 'status', v: 'canceled' }
  return undefined
}

export function buildRowDisplay(
  p: ToolPayload,
  status: AgentItemStatus,
): RowDisplay {
  const args = obj(p.args)
  const res = parsedResult(p)
  const resObj = obj(res)
  const name = str(resObj.name)
  const error = status === 'error' || p.error ? (p.error ?? '') : undefined
  const base = { error }

  if (p.plan) {
    const summary = p.plan.summary.replace(/\s+/g, ' ').trim()
    return {
      ...base,
      icon: 'list',
      verb: 'plan',
      labelKey: 'plan',
      parts: [
        summary.length > 80 ? summary.slice(0, 79) + '…' : summary,
        { k: 'steps', v: p.plan.steps.length },
      ],
      target: `plan:${p.callId}`,
      badge:
        p.plan.status === 'approved' && status !== 'running'
          ? undefined
          : { k: 'plan', v: p.plan.status },
    }
  }

  const display = p.display ?? p.approval?.preview.display
  if (display) {
    return {
      ...base,
      icon: WRITE_ICON[display.verb],
      verb: display.verb,
      labelKey: display.verb,
      parts: [display.target, display.summary].filter(Boolean),
      href: display.verb === 'delete' ? undefined : display.href,
      target: `${display.verb}:${display.target}`,
      badge: statusBadge(p, status),
    }
  }

  if (p.name === 'get_current_screen') {
    const screen =
      p.ui?.type === 'screen'
        ? p.ui.screen
        : resObj.route
          ? (resObj as unknown as ScreenContext)
          : null
    return {
      ...base,
      icon: 'paperclip',
      verb: 'screen',
      labelKey: 'screen',
      parts: screen
        ? [screenLabel({ ...screen, title: screen.title ?? '' })]
        : status === 'running'
          ? []
          : [{ k: 'none' }],
      target: 'screen',
    }
  }

  if (p.name === 'query') {
    const sql = str(args.sql) ?? ''
    const parts: Array<SummaryPart> = [sqlOneLine(sql)]
    if (p.ui?.type === 'table') {
      parts.push(rowsPart(p.ui.rows.length, p.ui.truncated))
    }
    return {
      ...base,
      icon: 'search',
      verb: 'query',
      labelKey: 'query',
      parts,
      target: `sql:${sql.replace(/\s+/g, ' ').trim().toLowerCase()}`,
    }
  }

  if (p.name === 'search_tags') {
    const q = str(args.query) ?? ''
    const parts: Array<SummaryPart> = [`"${q}"`]
    const n = uiRowCount(p)
    if (n !== undefined) parts.push({ k: 'rows', v: n })
    return {
      ...base,
      icon: 'search',
      verb: 'search',
      labelKey: 'tags',
      parts,
      target: `tags:${q.toLowerCase()}`,
    }
  }

  if (p.name === 'view_images') {
    const parts: Array<SummaryPart> = []
    const projectId = num(args.projectId)
    const sceneId = num(args.sceneId)
    if (projectId !== undefined) parts.push({ k: 'project', v: projectId })
    if (sceneId !== undefined) parts.push({ k: 'scene', v: sceneId })
    if (args.favorites === true) parts.push({ k: 'favorites' })
    const shown = p.ui?.type === 'images' ? p.ui.images : null
    if (shown) parts.push({ k: 'images', v: shown.length })
    else if (Array.isArray(args.ids))
      parts.push({ k: 'images', v: args.ids.length })
    else if (num(args.latest) !== undefined)
      parts.push({ k: 'images', v: num(args.latest) as number })
    const ids = shown
      ? shown.map((i) => i.id)
      : Array.isArray(args.ids)
        ? args.ids.map((x) => Number(x))
        : []
    return {
      ...base,
      icon: 'image',
      verb: 'image',
      labelKey: 'images',
      parts,
      href: ids.length === 1 ? `?imageDetail=${ids[0]}` : undefined,
      target: ids.length ? `images:${ids.join(',')}` : `images:${p.callId}`,
    }
  }

  if (READ_TOOLS.has(p.name)) {
    const parts: Array<SummaryPart> = []
    let href: string | undefined
    let target = p.name
    switch (p.name) {
      case 'list_projects': {
        const n = uiRowCount(p)
        if (n !== undefined) parts.push({ k: 'items', v: n })
        break
      }
      case 'get_project': {
        const id = num(args.projectId)
        parts.push(name ?? { k: 'project', v: id ?? '?' })
        if (id !== undefined) href = `/workspace/${id}`
        target = `project:${id}`
        break
      }
      case 'get_scene': {
        const id = num(args.sceneId)
        parts.push(name ?? { k: 'scene', v: id ?? '?' })
        const pid = num(resObj.projectId)
        if (id !== undefined && pid !== undefined)
          href = `/workspace/${pid}?scene=${id}`
        target = `scene:${id}`
        break
      }
      case 'get_character': {
        const id = num(args.characterId)
        parts.push(name ?? { k: 'character', v: id ?? '?' })
        target = `character:${id}`
        break
      }
      case 'list_library': {
        const kind = str(args.kind) ?? ''
        parts.push(kind)
        const n = uiRowCount(p)
        if (n !== undefined) parts.push({ k: 'items', v: n })
        target = `library:${kind}`
        break
      }
      case 'get_library_character':
      case 'get_outfit_item': {
        const id = num(args.id)
        parts.push(name ?? `#${id ?? '?'}`)
        const tab = p.name === 'get_outfit_item' ? 'outfits' : 'characters'
        if (id !== undefined) href = `/characters?tab=${tab}&id=${id}`
        target = `${tab}:${id}`
        break
      }
      case 'get_bundle': {
        const b = str(args.name) ?? name ?? ''
        parts.push(b)
        if (b) href = `/bundles?bundle=${encodeURIComponent(b)}`
        target = `bundle:${b}`
        break
      }
      case 'get_style': {
        const id = num(args.id) ?? num(resObj.id)
        const label = name ?? str(args.name)
        if (label || id !== undefined) parts.push(label ?? `#${id}`)
        else {
          const n = uiRowCount(p)
          if (n !== undefined) parts.push({ k: 'items', v: n })
        }
        if (id !== undefined) href = `/styles?style=${id}`
        target = `style:${id ?? label ?? 'list'}`
        break
      }
      case 'preview_prompts': {
        const pid = num(args.projectId)
        const sid = num(args.sceneId)
        if (pid !== undefined) parts.push({ k: 'project', v: pid })
        if (sid !== undefined) parts.push({ k: 'scene', v: sid })
        if (pid !== undefined)
          href = `/workspace/${pid}${sid !== undefined ? `?scene=${sid}` : ''}`
        target = `preview:${pid}:${sid}`
        break
      }
      case 'preview_quick':
        href = '/generate'
        break
    }
    return {
      ...base,
      icon: 'eye',
      verb: 'read',
      labelKey: 'read',
      parts,
      href,
      target,
    }
  }

  return {
    ...base,
    icon: 'wrench',
    verb: 'read',
    labelKey: 'tool',
    toolName: humanizeToolName(p.name),
    parts: [],
    target: `tool:${p.name}:${p.argsRaw}`,
  }
}

/**
 * Counts for a group sentence ("Read 4, queried 2, viewed 6 images"):
 * unique targets per verb in first-appearance order, reasoning ignored;
 * the image verb counts unique images instead of calls.
 */
export function groupSentenceCounts(
  items: Array<AgentItem>,
): Array<{ verb: RowVerb; count: number }> {
  const counts = groupCounts(items, (i) => {
    if (i.kind !== 'tool') return null
    const d = buildRowDisplay(i.payload, i.status)
    return { verb: d.verb, target: d.target }
  })
  return counts.map((c) => {
    if (c.verb !== 'image') return c
    const ids = new Set<number>()
    for (const i of items) {
      if (i.kind !== 'tool' || i.payload.name !== 'view_images') continue
      if (i.payload.ui?.type === 'images')
        for (const im of i.payload.ui.images) ids.add(im.id)
    }
    return ids.size > 0 ? { verb: c.verb, count: ids.size } : c
  })
}
