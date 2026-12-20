/**
 * Style writes shared by the server fns (functions/styles.ts) and the agent tools.
 */
import { eq, isNotNull } from 'drizzle-orm'
import { db } from '../../db'
import { projectScenes, projects, styles } from '../../db/schema'
import { existsSync, unlinkSync } from '../../data-fs'
import { createLogger } from '../logger'
import type { StyleEngine, StyleParams } from '@/lib/style-bundles'
import type { LoraEntry } from '@/lib/loras'
import {
  paramsForEngine,
  parseStyleParams,
  sanitizeStyleEngine,
  sanitizeStyleParams,
} from '@/lib/style-bundles'
import { parseLoras, sanitizeLoras } from '@/lib/loras'
import {
  parseSceneStyle,
  removeStyleId,
  sanitizeStyleChoice,
} from '@/lib/styles'

const log = createLogger('fn.styles')

export interface StyleRow {
  id: number
  name: string
  prompt: string
  negative: string
  params: StyleParams
  loras: Array<LoraEntry>
  /** The engine the style is made for (other engines skip it) */
  engine: StyleEngine
  thumbnailImageId: number | null
  previewPath: string | null
  updatedAt: string | null
}

export type StyleDbRow = typeof styles.$inferSelect

export function toRow(r: StyleDbRow): StyleRow {
  return {
    id: r.id,
    name: r.name,
    prompt: r.prompt,
    negative: r.negative,
    params: parseStyleParams(r.params),
    loras: parseLoras(r.loras),
    engine: sanitizeStyleEngine(r.engine),
    thumbnailImageId: r.thumbnailImageId,
    previewPath: r.previewPath,
    updatedAt: r.updatedAt,
  }
}

export function parseParameters(json: string | null): Record<string, unknown> {
  try {
    const v = JSON.parse(json || '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export function cleanName(name: string): string {
  const n = name.trim()
  if (!n) throw new Error('EMPTY_STYLE_NAME')
  return n
}

function assertFreeName(name: string, exceptId?: number) {
  const dup = db
    .select({ id: styles.id })
    .from(styles)
    .where(eq(styles.name, name))
    .get()
  if (dup && dup.id !== exceptId) throw new Error('DUPLICATE_STYLE_NAME')
}

/** Projects / scenes whose choice includes the style. */
export function styleUsage(id: number) {
  const projectIds = db
    .select({ id: projects.id, parameters: projects.parameters })
    .from(projects)
    .all()
    .filter((p) =>
      sanitizeStyleChoice(parseParameters(p.parameters).style).ids.includes(id),
    )
    .map((p) => p.id)
  const sceneIds = db
    .select({ id: projectScenes.id, style: projectScenes.style })
    .from(projectScenes)
    .where(isNotNull(projectScenes.style))
    .all()
    .filter((s) => parseSceneStyle(s.style)?.ids.includes(id))
    .map((s) => s.id)
  return { projectIds, sceneIds }
}

/**
 * Values stored for a style of `engine`: params keep only that engine's
 * sampler / scheduler; a NovelAI style has no LoRAs.
 */
export function styleValuesFor(
  engine: StyleEngine,
  params: unknown,
  loras: unknown,
): { params: string; loras: string } {
  return {
    params: JSON.stringify(
      paramsForEngine(sanitizeStyleParams(params), engine),
    ),
    loras: JSON.stringify(engine === 'nai' ? [] : sanitizeLoras(loras)),
  }
}

export async function createStyle(data: {
  name: string
  /** Required: 'nai' | 'comfyui' (anything else = NovelAI) */
  engine: StyleEngine
  prompt?: string
  negative?: string
  params?: StyleParams
  loras?: Array<LoraEntry>
}) {
  const name = cleanName(data.name)
  assertFreeName(name)
  const engine = sanitizeStyleEngine(data.engine)
  const r = db
    .insert(styles)
    .values({
      name,
      engine,
      prompt: data.prompt ?? '',
      negative: data.negative ?? '',
      ...styleValuesFor(engine, data.params ?? {}, data.loras ?? []),
    })
    .returning()
    .get()
  log.info('create', 'Style created', { styleId: r.id, name, engine })
  return toRow(r)
}

export async function updateStyle(data: {
  id: number
  name?: string
  prompt?: string
  negative?: string
  params?: StyleParams
  loras?: Array<LoraEntry>
  /**
   * Switch the engine: the other engine's sampler / scheduler are dropped and
   * (to NovelAI) the LoRAs cleared
   */
  engine?: StyleEngine
  /** null = back to automatic (uploaded preview / icon) */
  thumbnailImageId?: number | null
}) {
  const set: Partial<typeof styles.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  }
  // Params / LoRAs are always stored for the style's (new) engine
  if (
    data.engine !== undefined ||
    data.params !== undefined ||
    data.loras !== undefined
  ) {
    const cur = db.select().from(styles).where(eq(styles.id, data.id)).get()
    if (!cur) throw new Error('STYLE_NOT_FOUND')
    const engine = sanitizeStyleEngine(data.engine ?? cur.engine)
    const v = styleValuesFor(
      engine,
      data.params ?? parseStyleParams(cur.params),
      data.loras ?? parseLoras(cur.loras),
    )
    set.engine = engine
    if (data.engine !== undefined || data.params !== undefined)
      set.params = v.params
    if (data.engine !== undefined || data.loras !== undefined)
      set.loras = v.loras
  }
  if (data.name !== undefined) {
    set.name = cleanName(data.name)
    assertFreeName(set.name, data.id)
  }
  if (data.prompt !== undefined) set.prompt = data.prompt
  if (data.negative !== undefined) set.negative = data.negative
  if (data.thumbnailImageId !== undefined)
    set.thumbnailImageId = data.thumbnailImageId
  db.update(styles).set(set).where(eq(styles.id, data.id)).run()
  return { success: true }
}

/** Copy a style as `<name> (Copy)` (`(Copy 2)`, … when taken). */
export async function duplicateStyle(data: { id: number }) {
  const src = db.select().from(styles).where(eq(styles.id, data.id)).get()
  if (!src) throw new Error('STYLE_NOT_FOUND')
  const taken = new Set(
    db
      .select({ name: styles.name })
      .from(styles)
      .all()
      .map((r) => r.name),
  )
  let name = `${src.name} (Copy)`
  for (let n = 2; taken.has(name); n++) name = `${src.name} (Copy ${n})`
  const r = db
    .insert(styles)
    .values({
      name,
      prompt: src.prompt,
      negative: src.negative,
      params: src.params,
      loras: src.loras,
      engine: src.engine,
      sortOrder: src.sortOrder,
    })
    .returning()
    .get()
  log.info('duplicate', 'Style duplicated', { from: src.id, styleId: r.id })
  return toRow(r)
}

/**
 * Delete a style: it is removed from every project / scene choice (single →
 * none), its image links go (cascade) and its uploaded preview file too.
 * Queued jobs keep their copy and still generate with it.
 */
export async function deleteStyle(data: { id: number }) {
  const row = db.select().from(styles).where(eq(styles.id, data.id)).get()
  if (!row) return { success: true, projects: 0, scenes: 0 }
  const { projectIds, sceneIds } = styleUsage(data.id)
  const now = new Date().toISOString()
  db.transaction((tx) => {
    for (const pid of projectIds) {
      const p = tx
        .select({ parameters: projects.parameters })
        .from(projects)
        .where(eq(projects.id, pid))
        .get()
      const params = parseParameters(p?.parameters ?? '{}')
      const next = removeStyleId(sanitizeStyleChoice(params.style), data.id)
      tx.update(projects)
        .set({
          parameters: JSON.stringify({ ...params, style: next }),
          updatedAt: now,
        })
        .where(eq(projects.id, pid))
        .run()
    }
    for (const sid of sceneIds) {
      const s = tx
        .select({ style: projectScenes.style })
        .from(projectScenes)
        .where(eq(projectScenes.id, sid))
        .get()
      const cur = parseSceneStyle(s?.style)
      if (!cur) continue
      tx.update(projectScenes)
        .set({
          style: JSON.stringify(removeStyleId(cur, data.id)),
          updatedAt: now,
        })
        .where(eq(projectScenes.id, sid))
        .run()
    }
    tx.delete(styles).where(eq(styles.id, data.id)).run()
  })
  if (row.previewPath && existsSync(row.previewPath)) {
    try {
      unlinkSync(row.previewPath)
    } catch (error) {
      log.warn('delete', 'Failed to delete style preview', {
        styleId: data.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  log.info('delete', 'Style deleted', {
    styleId: data.id,
    projects: projectIds.length,
    scenes: sceneIds.length,
  })
  return {
    success: true,
    projects: projectIds.length,
    scenes: sceneIds.length,
  }
}
