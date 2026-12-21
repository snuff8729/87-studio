import { dirname, join } from 'node:path'
import sharp from 'sharp'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from '../data-fs'
import { dataPath } from '../data-dir'
import { createLogger } from './logger'

/** Normalize path separators to forward slashes (for consistent DB storage across OS) */
function normalizePath(p: string): string {
  return p.replaceAll('\\', '/')
}

const log = createLogger('image')
const IMAGES_DIR = './data/images'
const THUMBNAILS_DIR = './data/thumbnails'
const CUTOUTS_DIR = './data/cutouts'
const CUTOUT_THUMBNAILS_DIR = './data/cutout-thumbnails'

export function saveImage(
  projectId: number | null,
  jobId: number,
  seed: number,
  imageData: Uint8Array,
  /** ComfyUI: index within one run (several images share seed + ms) */
  suffix?: number,
): { filePath: string; thumbnailPath: string } {
  const timestamp = Date.now()
  const filename =
    suffix === undefined
      ? `${jobId}_${seed}_${timestamp}.png`
      : `${jobId}_${seed}_${timestamp}_${suffix}.png`

  const subdir = projectId != null ? String(projectId) : 'quick'
  const filePath = join(IMAGES_DIR, subdir, filename)
  const thumbnailPath = join(THUMBNAILS_DIR, subdir, filename)

  mkdirSync(dirname(filePath), { recursive: true })
  mkdirSync(dirname(thumbnailPath), { recursive: true })

  writeFileSync(filePath, imageData)

  log.info('save', 'Image saved', { filePath, sizeBytes: imageData.byteLength })

  return {
    filePath: normalizePath(filePath),
    thumbnailPath: normalizePath(thumbnailPath),
  }
}

/** Build deterministic derived cutout + thumbnail paths matching an image's filePath. */
export function cutoutPathsFor(filePath: string): {
  cutoutPath: string
  cutoutThumbnailPath: string
} {
  const normalized = normalizePath(filePath)
  const rel = normalized.replace(/^\.?\/?data\/images\//, '')
  const pngRel = rel.replace(/\.[^.\/]+$/, '') + '.png'
  return {
    cutoutPath: normalizePath(join(CUTOUTS_DIR, pngRel)),
    cutoutThumbnailPath: normalizePath(join(CUTOUT_THUMBNAILS_DIR, pngRel)),
  }
}

/** Save derived cutout PNG bytes and generate its thumbnail. */
export async function saveCutoutImage(
  sourceFilePath: string,
  cutoutData: Uint8Array,
): Promise<{ cutoutPath: string; cutoutThumbnailPath: string }> {
  const { cutoutPath, cutoutThumbnailPath } = cutoutPathsFor(sourceFilePath)
  mkdirSync(dirname(cutoutPath), { recursive: true })
  mkdirSync(dirname(cutoutThumbnailPath), { recursive: true })
  writeFileSync(cutoutPath, cutoutData)
  await generateThumbnail(cutoutPath, cutoutThumbnailPath)
  log.info('saveCutout', 'Cutout saved', {
    cutoutPath,
    sizeBytes: cutoutData.byteLength,
  })
  return { cutoutPath, cutoutThumbnailPath }
}

/** Delete only the derived cutout files for a list of images. */
export function deleteCutoutFiles(
  images: Array<{
    cutoutPath?: string | null
    cutoutThumbnailPath?: string | null
  }>,
): { deleted: number } {
  let deleted = 0
  const dirs = new Set<string>()
  for (const img of images) {
    if (img.cutoutPath) {
      if (safeUnlink(img.cutoutPath)) deleted++
      dirs.add(dirname(img.cutoutPath))
    }
    if (img.cutoutThumbnailPath) {
      safeUnlink(img.cutoutThumbnailPath)
      dirs.add(dirname(img.cutoutThumbnailPath))
    }
  }
  for (const dir of dirs) {
    try {
      if (existsSync(dir) && readdirSync(dir).length === 0) {
        rmSync(dir, { recursive: true })
      }
    } catch {
      /* ignore */
    }
  }
  return { deleted }
}

export async function generateThumbnail(
  sourcePath: string,
  thumbnailPath: string,
): Promise<void> {
  try {
    await sharp(dataPath(sourcePath))
      .resize({
        width: 300,
        height: 300,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .png()
      .toFile(dataPath(thumbnailPath))
    log.info('thumbnail', 'Thumbnail generated', { thumbnailPath })
  } catch (error) {
    log.error(
      'thumbnail.failed',
      'Thumbnail generation failed',
      { sourcePath, thumbnailPath },
      error,
    )
    throw error
  }
}

/** Delete a single file, logging errors but not throwing */
function safeUnlink(filePath: string): boolean {
  try {
    if (existsSync(filePath)) {
      unlinkSync(filePath)
      return true
    }
  } catch (error) {
    log.error('delete.failed', 'Failed to delete file', { filePath }, error)
  }
  return false
}

/** Delete image and thumbnail files for a list of images */
export function deleteImageFiles(
  images: Array<{
    filePath: string
    thumbnailPath: string | null
    cutoutPath?: string | null
    cutoutThumbnailPath?: string | null
  }>,
): { deleted: number; failed: number } {
  let deleted = 0
  let failed = 0

  for (const img of images) {
    if (safeUnlink(img.filePath)) deleted++
    else failed++

    if (img.thumbnailPath) {
      safeUnlink(img.thumbnailPath)
    }
    if (img.cutoutPath) {
      safeUnlink(img.cutoutPath)
    }
    if (img.cutoutThumbnailPath) {
      safeUnlink(img.cutoutThumbnailPath)
    }
  }

  if (images.length > 0) {
    log.info('deleteFiles', 'Image files deleted', {
      total: images.length,
      deleted,
      failed,
    })
  }

  // Clean up empty project directories
  const projectDirs = new Set<string>()
  for (const img of images) {
    projectDirs.add(dirname(img.filePath))
    if (img.thumbnailPath) projectDirs.add(dirname(img.thumbnailPath))
    if (img.cutoutPath) projectDirs.add(dirname(img.cutoutPath))
    if (img.cutoutThumbnailPath)
      projectDirs.add(dirname(img.cutoutThumbnailPath))
  }
  for (const dir of projectDirs) {
    try {
      if (existsSync(dir) && readdirSync(dir).length === 0) {
        rmSync(dir, { recursive: true })
      }
    } catch {
      /* ignore */
    }
  }

  return { deleted, failed }
}

/** Get all image/thumbnail/cutout file paths from the data directories */
export function getAllStoredFiles(): {
  images: Array<string>
  thumbnails: Array<string>
  cutouts: Array<string>
  cutoutThumbnails: Array<string>
} {
  const images: Array<string> = []
  const thumbnails: Array<string> = []
  const cutouts: Array<string> = []
  const cutoutThumbnails: Array<string> = []

  for (const [baseDir, list] of [
    [IMAGES_DIR, images],
    [THUMBNAILS_DIR, thumbnails],
    [CUTOUTS_DIR, cutouts],
    [CUTOUT_THUMBNAILS_DIR, cutoutThumbnails],
  ] as const) {
    if (!existsSync(baseDir)) continue
    for (const projectDir of readdirSync(baseDir)) {
      const projectPath = join(baseDir, projectDir)
      try {
        if (!statSync(projectPath).isDirectory()) continue
        for (const file of readdirSync(projectPath)) {
          list.push(normalizePath(join(baseDir, projectDir, file)))
        }
      } catch {
        /* ignore */
      }
    }
  }

  return { images, thumbnails, cutouts, cutoutThumbnails }
}

/** Get total size of files in bytes */
export function getFileSize(filePath: string): number {
  try {
    return statSync(filePath).size
  } catch {
    return 0
  }
}
