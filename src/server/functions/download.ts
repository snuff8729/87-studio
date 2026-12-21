import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createServerFn } from '@tanstack/react-start'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { zipSync } from 'fflate'
import { dataPath } from '../data-dir'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from '../data-fs'
import { db } from '../db'
import { generatedImages, projectScenes, projects } from '../db/schema'
import { createLogger } from '../services/logger'
import {
  DEFAULT_FILENAME_TEMPLATE,
  resolveFilenameTemplate,
} from '../services/download'
import { axisConditions } from '../services/image-query'
import {
  getAllPostprocessConfigs,
  renderOutlineToPng,
} from '../services/postprocess'
import type { FilenameVars } from '../services/download'
import type { ImageFilters } from '../services/image-query'
import type { OutlineConfig } from '@/lib/postprocess'
import {
  configForProject,
  sanitizeOutlineConfig,
} from '@/lib/postprocess'

const log = createLogger('fn.download')

const DOWNLOADS_DIR = resolve(dataPath('./data/downloads'))
const AUTO_DELETE_MS = 5 * 60 * 1000 // 5 minutes

export const prepareDownload = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: {
      projectId?: number
      projectSceneIds?: Array<number>
      isFavorite?: boolean
      minRating?: number
      minWinRate?: number
      filenameTemplate?: string
      imageIds?: Array<number>
      tagIds?: Array<number>
      axes?: ImageFilters['axes']
      libraryCharacterId?: number
      outfitItemId?: number
      outfitPresetId?: number
      loraName?: string
      styleId?: number
      /** Postprocess options for export: use cutout when available, and apply outline */
      useCutout?: boolean
      applyOutline?: boolean
      outlineOverride?: OutlineConfig
    }) => data,
  )
  .handler(async ({ data }) => {
    const template = data.filenameTemplate || DEFAULT_FILENAME_TEMPLATE

    // Build query conditions
    const conditions = []
    if (data.imageIds && data.imageIds.length > 0) {
      conditions.push(inArray(generatedImages.id, data.imageIds))
    } else {
      if (data.projectId)
        conditions.push(eq(generatedImages.projectId, data.projectId))
      if (data.projectSceneIds && data.projectSceneIds.length > 0) {
        conditions.push(
          inArray(generatedImages.projectSceneId, data.projectSceneIds),
        )
      }
      if (data.isFavorite) conditions.push(eq(generatedImages.isFavorite, 1))
      if (data.minRating)
        conditions.push(sql`${generatedImages.rating} >= ${data.minRating}`)
      if (data.minWinRate) {
        conditions.push(
          sql`CASE WHEN (${generatedImages.tournamentWins} + ${generatedImages.tournamentLosses}) > 0
              THEN CAST(${generatedImages.tournamentWins} AS REAL) / (${generatedImages.tournamentWins} + ${generatedImages.tournamentLosses}) * 100
              ELSE 0 END >= ${data.minWinRate}`,
        )
      }
      conditions.push(...axisConditions(data.axes))
      if (data.libraryCharacterId) {
        conditions.push(
          sql`${generatedImages.id} IN (SELECT image_id FROM image_library_links WHERE kind = 'character' AND ref_id = ${data.libraryCharacterId})`,
        )
      }
      if (data.outfitItemId) {
        conditions.push(
          sql`${generatedImages.id} IN (SELECT image_id FROM image_library_links WHERE kind = 'item' AND ref_id = ${data.outfitItemId})`,
        )
      }
      if (data.outfitPresetId) {
        conditions.push(
          sql`${generatedImages.id} IN (SELECT image_id FROM image_library_links WHERE kind = 'preset' AND ref_id = ${data.outfitPresetId})`,
        )
      }
      if (data.loraName) {
        conditions.push(
          sql`${generatedImages.id} IN (SELECT image_id FROM image_loras WHERE lora_name = ${data.loraName})`,
        )
      }
      if (data.styleId) {
        conditions.push(
          sql`${generatedImages.id} IN (SELECT image_id FROM image_styles WHERE style_id = ${data.styleId})`,
        )
      }
      if (data.tagIds && data.tagIds.length > 0) {
        conditions.push(
          sql`${generatedImages.id} IN (SELECT image_id FROM image_tags WHERE tag_id IN (${sql.join(
            data.tagIds.map((id) => sql`${id}`),
            sql`, `,
          )}))`,
        )
      }
    }

    let query = db
      .select()
      .from(generatedImages)
      .orderBy(desc(generatedImages.createdAt))

    if (conditions.length > 0) {
      query = query.where(and(...conditions)) as typeof query
    }

    const images = query.all()

    if (images.length === 0) {
      return { downloadId: null, imageCount: 0, sizeBytes: 0 }
    }

    // Lookup project names
    const projectIds = [
      ...new Set(
        images
          .map((img) => img.projectId)
          .filter((id): id is number => id != null),
      ),
    ]
    const projectMap = new Map<number, string>()
    for (const pid of projectIds) {
      const proj = db
        .select({ name: projects.name })
        .from(projects)
        .where(eq(projects.id, pid))
        .get()
      if (proj) projectMap.set(pid, proj.name)
    }

    // Lookup scene names
    const sceneIds = [
      ...new Set(
        images
          .map((img) => img.projectSceneId)
          .filter((id): id is number => id != null),
      ),
    ]
    const sceneMap = new Map<number, string>()
    for (const sid of sceneIds) {
      const scene = db
        .select({ name: projectScenes.name })
        .from(projectScenes)
        .where(eq(projectScenes.id, sid))
        .get()
      if (scene) sceneMap.set(sid, scene.name)
    }

    // Build ZIP
    const files: Record<string, Uint8Array> = {}
    const usedNames = new Map<string, number>()
    const useCutout = data.useCutout !== false
    const configMap = getAllPostprocessConfigs()
    const explicitOutline = data.outlineOverride
      ? sanitizeOutlineConfig(data.outlineOverride)
      : null

    for (let i = 0; i < images.length; i++) {
      const img = images[i]
      const chosenPath =
        useCutout && img.cutoutPath ? img.cutoutPath : img.filePath
      const filePath = resolve(dataPath(chosenPath))
      const fallbackPath = resolve(dataPath(img.filePath))
      const effectivePath = existsSync(filePath)
        ? filePath
        : existsSync(fallbackPath)
          ? fallbackPath
          : null
      if (!effectivePath) {
        log.warn('prepareDownload', 'File not found, skipping', { filePath })
        continue
      }

      const totalMatches =
        (img.tournamentWins ?? 0) + (img.tournamentLosses ?? 0)
      const winRate =
        totalMatches > 0
          ? (((img.tournamentWins ?? 0) / totalMatches) * 100).toFixed(1)
          : '0.0'

      const vars: FilenameVars = {
        project_name:
          (img.projectId != null ? projectMap.get(img.projectId) : undefined) ??
          'unknown',
        scene_name:
          (img.projectSceneId != null
            ? sceneMap.get(img.projectSceneId)
            : undefined) ?? 'unknown',
        seed: img.seed,
        index: i + 1,
        date: img.createdAt
          ? (img.createdAt.split('T')[0] ?? img.createdAt.split(' ')[0])
          : '',
        rating: img.rating,
        id: img.id,
        wins: img.tournamentWins ?? 0,
        win_rate: winRate,
      }

      let baseName = resolveFilenameTemplate(template, vars)

      // Handle duplicate filenames
      const count = usedNames.get(baseName) ?? 0
      if (count > 0) {
        baseName = `${baseName}_${count}`
      }
      usedNames.set(baseName, count + 1)

      const imgConfig = configForProject(configMap, img.projectId)
      const outline =
        data.applyOutline === false
          ? null
          : explicitOutline
            ? { ...explicitOutline, enabled: true }
            : data.applyOutline === true
              ? { ...imgConfig.outline, enabled: true }
              : imgConfig.outline.enabled
                ? imgConfig.outline
                : null

      const hasTransparentSource =
        (useCutout && Boolean(img.cutoutPath)) || img.hasAlpha === 1

      if (outline && outline.enabled && hasTransparentSource) {
        const rendered = await renderOutlineToPng(effectivePath, outline, {
          size: 'full',
        })
        files[`${baseName}.png`] = rendered.buffer
      } else {
        const fileData = readFileSync(effectivePath)
        files[`${baseName}.png`] = new Uint8Array(fileData)
      }
    }

    if (Object.keys(files).length === 0) {
      return { downloadId: null, imageCount: 0, sizeBytes: 0 }
    }

    // Create ZIP (level 0 = store, no compression since PNGs are already compressed)
    const zipped = zipSync(files, { level: 0 })

    // Ensure downloads directory exists
    mkdirSync(DOWNLOADS_DIR, { recursive: true })

    const downloadId = randomUUID()
    const zipPath = resolve(DOWNLOADS_DIR, `${downloadId}.zip`)
    writeFileSync(zipPath, zipped)

    log.info('prepareDownload', 'ZIP created', {
      downloadId,
      imageCount: Object.keys(files).length,
      sizeBytes: zipped.byteLength,
    })

    // Auto-delete after 5 minutes
    setTimeout(() => {
      try {
        if (existsSync(zipPath)) {
          unlinkSync(zipPath)
          log.info('prepareDownload', 'Auto-deleted ZIP', { downloadId })
        }
      } catch {
        // ignore
      }
    }, AUTO_DELETE_MS)

    return {
      downloadId,
      imageCount: Object.keys(files).length,
      sizeBytes: zipped.byteLength,
    }
  })
