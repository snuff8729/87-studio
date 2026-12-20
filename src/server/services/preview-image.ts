import sharp from 'sharp'
import { mkdirSync, writeFileSync } from '../data-fs'

const PREVIEW_LONG_SIDE = 512

/**
 * Store an uploaded image (base64) as a 512px webp preview
 * `<dir>/<id>.webp`; returns the logical path. Throws on failure.
 */
export async function writePreviewImage(
  dir: string,
  id: number,
  base64: string,
): Promise<string> {
  const buffer = await sharp(Buffer.from(base64, 'base64'))
    .resize({
      width: PREVIEW_LONG_SIDE,
      height: PREVIEW_LONG_SIDE,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: 85 })
    .toBuffer()
  mkdirSync(dir, { recursive: true })
  const logical = `${dir}/${id}.webp`
  writeFileSync(logical, buffer)
  return logical
}
