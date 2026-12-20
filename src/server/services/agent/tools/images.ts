/**
 * Images for the LLM: long side 768px JPEG q80 data URLs (LRU 32).
 * Image bytes are never stored in the session — rebuilt from ids / paths.
 */
import sharp from 'sharp'
import { eq } from 'drizzle-orm'
import { db } from '../../../db'
import { generatedImages } from '../../../db/schema'
import { readFileSync } from '../../../data-fs'
import { AGENT_ATTACHMENT_DIR } from '../store'

export type ImageRef = { imageId: number } | { uploadPath: string }

export const LLM_IMAGE_SIDE = 768
const CACHE_MAX = 32
const cache = new Map<string, string>()

export function imageRefKey(ref: ImageRef): string {
  return 'imageId' in ref ? `img:${ref.imageId}` : `up:${ref.uploadPath}`
}

function sourcePath(ref: ImageRef): string {
  if ('imageId' in ref) {
    const row = db
      .select({ filePath: generatedImages.filePath })
      .from(generatedImages)
      .where(eq(generatedImages.id, ref.imageId))
      .get()
    if (!row) throw new Error(`image #${ref.imageId} not found`)
    return row.filePath
  }
  const p = ref.uploadPath.replaceAll('\\', '/')
  if (!p.startsWith(`${AGENT_ATTACHMENT_DIR}/`) || p.includes('..')) {
    throw new Error('invalid attachment path')
  }
  return p
}

export async function loadImageDataUrl(ref: ImageRef): Promise<string> {
  const key = imageRefKey(ref)
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  const buf = readFileSync(sourcePath(ref))
  const out = await sharp(buf)
    .resize(LLM_IMAGE_SIDE, LLM_IMAGE_SIDE, {
      fit: 'inside',
      withoutEnlargement: true,
    })
    .jpeg({ quality: 80 })
    .toBuffer()
  const url = `data:image/jpeg;base64,${out.toString('base64')}`
  cache.set(key, url)
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
  return url
}
