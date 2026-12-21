import { extname, normalize, resolve, sep } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { defineHandler } from 'nitro/h3'
import { dataPath } from '../data-dir'
import { renderProcessedImageById } from '../services/postprocess'

const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.zip': 'application/zip',
  '.bin': 'application/octet-stream',
}

export default defineHandler(async (event) => {
  if (event.req.method !== 'GET' && event.req.method !== 'HEAD') return

  const pathname = event.url.pathname

  // Dynamic non-destructive postprocessed image (outline on transparent source)
  if (pathname.startsWith('/api/processed-images/')) {
    const idStr = pathname.slice('/api/processed-images/'.length)
    const imageId = Number(idStr)
    if (!Number.isInteger(imageId) || imageId <= 0) {
      return new Response('Bad Request', { status: 400 })
    }
    const sizeParam = event.url.searchParams.get('size')
    const size = sizeParam === 'thumb' ? 'thumb' : 'full'
    const rendered = await renderProcessedImageById(imageId, size)
    if (!rendered) return new Response('Not found', { status: 404 })

    const ifNoneMatch = event.req.headers.get('if-none-match')
    if (ifNoneMatch && ifNoneMatch === rendered.etag) {
      return new Response(null, {
        status: 304,
        headers: { ETag: rendered.etag },
      })
    }

    const versioned = event.url.searchParams.has('v')
    const headers: Record<string, string> = {
      'Content-Type': 'image/png',
      ETag: rendered.etag,
      'Cache-Control': versioned
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    }
    return new Response(
      event.req.method === 'HEAD' ? null : (rendered.buffer as BodyInit),
      { headers },
    )
  }

  let basePath: string | null = null
  let relativePath: string | null = null

  if (pathname.startsWith('/api/images/')) {
    basePath = resolve(dataPath('./data/images'))
    relativePath = pathname.slice('/api/images/'.length)
  } else if (pathname.startsWith('/api/thumbnails/')) {
    basePath = resolve(dataPath('./data/thumbnails'))
    relativePath = pathname.slice('/api/thumbnails/'.length)
  } else if (pathname.startsWith('/api/cutouts/')) {
    basePath = resolve(dataPath('./data/cutouts'))
    relativePath = pathname.slice('/api/cutouts/'.length)
  } else if (pathname.startsWith('/api/cutout-thumbnails/')) {
    basePath = resolve(dataPath('./data/cutout-thumbnails'))
    relativePath = pathname.slice('/api/cutout-thumbnails/'.length)
  } else if (pathname.startsWith('/api/tag-images/')) {
    basePath = resolve(dataPath('./data/tag-images'))
    relativePath = pathname.slice('/api/tag-images/'.length)
  } else if (pathname.startsWith('/api/bundle-previews/')) {
    basePath = resolve(dataPath('./data/bundle-previews'))
    relativePath = pathname.slice('/api/bundle-previews/'.length)
  } else if (pathname.startsWith('/api/style-previews/')) {
    basePath = resolve(dataPath('./data/style-previews'))
    relativePath = pathname.slice('/api/style-previews/'.length)
  } else if (pathname.startsWith('/api/agent-attachments/')) {
    basePath = resolve(dataPath('./data/agent-attachments'))
    relativePath = pathname.slice('/api/agent-attachments/'.length)
  } else if (pathname.startsWith('/api/lora-thumbs/')) {
    basePath = resolve(dataPath('./data/lora-thumbs'))
    relativePath = pathname.slice('/api/lora-thumbs/'.length)
  } else if (pathname.startsWith('/api/references/')) {
    basePath = resolve(dataPath('./data/references'))
    relativePath = pathname.slice('/api/references/'.length)
  } else if (pathname.startsWith('/api/downloads/')) {
    basePath = resolve(dataPath('./data/downloads'))
    relativePath = pathname.slice('/api/downloads/'.length)
  }

  if (!basePath || !relativePath) return

  const filePath = resolve(
    basePath,
    normalize(decodeURIComponent(relativePath)),
  )

  if (filePath !== basePath && !filePath.startsWith(basePath + sep)) {
    return new Response('Forbidden', { status: 403 })
  }

  if (!existsSync(filePath)) {
    return new Response('Not found', { status: 404 })
  }

  const data = readFileSync(filePath)
  const isZip = filePath.endsWith('.zip')

  const headers: Record<string, string> = {
    'Content-Type':
      CONTENT_TYPES[extname(filePath).toLowerCase()] ??
      'application/octet-stream',
  }

  if (isZip) {
    const filename = relativePath.split('/').pop() ?? 'download.zip'
    headers['Content-Disposition'] = `attachment; filename="${filename}"`
  } else {
    headers['Cache-Control'] = 'public, max-age=31536000, immutable'
  }

  return new Response(data, { headers })
})
