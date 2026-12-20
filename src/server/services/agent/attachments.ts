/** Composer image uploads → `data/agent-attachments/<sessionId>/<uuid>.png`. */
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { mkdirSync, writeFileSync } from '../../data-fs'
import { AGENT_ATTACHMENT_DIR } from './store'

const MAX_SIDE = 2048
const MAX_BYTES = 25 * 1024 * 1024
const MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])

export async function saveAgentAttachment(
  sessionId: number,
  dataBase64: string,
  mime: string,
): Promise<{ path: string; width: number; height: number }> {
  if (!MIMES.has(mime)) throw new Error(`Unsupported image type: ${mime}`)
  const input = Buffer.from(dataBase64.replace(/^data:[^,]*,/, ''), 'base64')
  if (input.length === 0) throw new Error('Empty image')
  if (input.length > MAX_BYTES) throw new Error('Image is too large')
  const { data, info } = await sharp(input)
    .rotate()
    .resize(MAX_SIDE, MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer({ resolveWithObject: true })
  const dir = `${AGENT_ATTACHMENT_DIR}/${sessionId}`
  mkdirSync(dir, { recursive: true })
  const path = `${dir}/${randomUUID()}.png`
  writeFileSync(path, data)
  return { path, width: info.width, height: info.height }
}

/** Logical attachment path → URL served by `/api/agent-attachments/`. */
export function attachmentUrl(path: string): string {
  return `/api/agent-attachments/${path.replace(`${AGENT_ATTACHMENT_DIR}/`, '')}`
}
