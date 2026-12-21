import { createServerFn } from '@tanstack/react-start'
import { desc, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { generatedImages } from '../db/schema'
import {
  getAllPostprocessConfigs,
  getPostprocessConfig,
  getQuickPostprocessConfig,
  renderOutlinePreview,
  setQuickPostprocessConfig,
} from '../services/postprocess'
import {
  bulkRemoveBackground,
  bulkRestoreBackground,
  isBgRemoveModelInstalled,
  removeBackgroundForImage,
  restoreBackgroundForImage,
} from '../services/bg-remove'
import type { AssetPostprocessConfig, OutlineConfig } from '@/lib/postprocess'

export const getQuickPostprocess = createServerFn({ method: 'GET' }).handler(
  async () => getQuickPostprocessConfig(),
)

export const saveQuickPostprocess = createServerFn({ method: 'POST' })
  .inputValidator((data: AssetPostprocessConfig) => data)
  .handler(async ({ data }) => setQuickPostprocessConfig(data))

export const getPostprocessConfigs = createServerFn({ method: 'GET' }).handler(
  async () => getAllPostprocessConfigs(),
)

export const getProjectPostprocess = createServerFn({ method: 'GET' })
  .inputValidator((projectId: number | null) => projectId)
  .handler(async ({ data: projectId }) => getPostprocessConfig(projectId))

export const getBgRemoveStatus = createServerFn({ method: 'GET' }).handler(
  async () => ({
    installed: isBgRemoveModelInstalled(),
  }),
)

/** Recent images (preferring transparent ones) for the postprocess preview picker. */
export const listPreviewCandidates = createServerFn({ method: 'GET' })
  .inputValidator((data: { projectId: number | null }) => data)
  .handler(async ({ data }) => {
    const scope =
      data.projectId != null
        ? eq(generatedImages.projectId, data.projectId)
        : isNull(generatedImages.projectId)

    const rows = db
      .select({
        id: generatedImages.id,
        filePath: generatedImages.filePath,
        thumbnailPath: generatedImages.thumbnailPath,
        hasAlpha: generatedImages.hasAlpha,
        cutoutPath: generatedImages.cutoutPath,
        cutoutThumbnailPath: generatedImages.cutoutThumbnailPath,
      })
      .from(generatedImages)
      .where(scope)
      .orderBy(desc(generatedImages.createdAt), desc(generatedImages.id))
      .limit(24)
      .all()

    // Put transparent images first so the dialog picks one automatically
    const transparent = rows.filter((r) => r.cutoutPath || r.hasAlpha === 1)
    const opaque = rows.filter((r) => !r.cutoutPath && r.hasAlpha !== 1)
    return {
      candidates: [...transparent, ...opaque].slice(0, 12),
      hasTransparent: transparent.length > 0,
    }
  })

export const previewOutline = createServerFn({ method: 'POST' })
  .inputValidator(
    (data: { imageId?: number | null; outline: OutlineConfig }) => data,
  )
  .handler(async ({ data }) => renderOutlinePreview(data))

export const removeImageBackground = createServerFn({ method: 'POST' })
  .inputValidator((data: { imageId: number }) => data)
  .handler(async ({ data }) => removeBackgroundForImage(data.imageId))

export const restoreImageBackground = createServerFn({ method: 'POST' })
  .inputValidator((data: { imageId: number }) => data)
  .handler(async ({ data }) => restoreBackgroundForImage(data.imageId))

export const bulkRemoveImageBackground = createServerFn({ method: 'POST' })
  .inputValidator((data: { imageIds: Array<number>; force?: boolean }) => data)
  .handler(async ({ data }) =>
    bulkRemoveBackground(data.imageIds, { force: data.force }),
  )

export const bulkRestoreImageBackground = createServerFn({ method: 'POST' })
  .inputValidator((data: { imageIds: Array<number> }) => data)
  .handler(async ({ data }) => bulkRestoreBackground(data.imageIds))
