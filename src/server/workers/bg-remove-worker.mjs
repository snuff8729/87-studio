// Child process hosting the ISNet Anime ONNX background removal model
// (forked by src/server/services/bg-remove.ts). Killing this process frees
// all ONNX Runtime memory cleanly. Plain .mjs on purpose: run by node
// directly in dev and production builds alike.
//
// IPC (advanced serialization):
//   main -> worker: { type: 'init', modelPath }
//                   { type: 'remove', id, imagePath }
//   worker -> main: { type: 'ready', provider }
//                   { type: 'result', id, data: Uint8Array }
//                   { type: 'error', id?, code?, message }
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'

const INPUT_SIZE = 1024
const require = createRequire(import.meta.url)

let ort = null
let session = null
let modelPath = null
let activeProvider = 'cpu'

const send = (m) => process.send?.(m)

process.on('disconnect', () => process.exit(0))

async function loadOrt() {
  if (ort) return ort
  try {
    ort = await import('onnxruntime-node')
    return ort
  } catch {
    // Fallback for strict pnpm layouts where onnxruntime-node is nested under
    // @huggingface/transformers.
    const tfPath = require.resolve('@huggingface/transformers')
    const ortPath = require.resolve('onnxruntime-node', {
      paths: [dirname(tfPath)],
    })
    ort = await import(pathToFileURL(ortPath).href)
    return ort
  }
}

function preferredGpuProvider() {
  if (process.platform === 'win32') return 'dml'
  if (process.platform === 'darwin') return 'coreml'
  if (process.platform === 'linux') return 'cuda'
  return null
}

async function createSession(path, forceCpu = false) {
  const runtime = await loadOrt()
  const gpu = forceCpu ? null : preferredGpuProvider()
  if (gpu) {
    try {
      const s = await runtime.InferenceSession.create(path, {
        executionProviders: [gpu],
      })
      return { session: s, provider: gpu }
    } catch {
      // Fall back to CPU below
    }
  }
  const s = await runtime.InferenceSession.create(path, {
    executionProviders: ['cpu'],
  })
  return { session: s, provider: 'cpu' }
}

/** Bilinear resize of a 2D float32 mask [sw x sh] -> [dw x dh], clamped [0, 1]. */
function resizeMaskBilinear(src, sw, sh, dw, dh) {
  const dst = new Float32Array(dw * dh)
  if (sw === dw && sh === dh) {
    for (let i = 0; i < src.length; i++) {
      const v = src[i]
      dst[i] = Number.isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : 1
    }
    return dst
  }
  const scaleX = sw / dw
  const scaleY = sh / dh
  for (let y = 0; y < dh; y++) {
    const fy = (y + 0.5) * scaleY - 0.5
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(fy)))
    const y1 = Math.max(0, Math.min(sh - 1, y0 + 1))
    const wy = Math.max(0, Math.min(1, fy - y0))
    const row0 = y0 * sw
    const row1 = y1 * sw
    const outRow = y * dw
    for (let x = 0; x < dw; x++) {
      const fx = (x + 0.5) * scaleX - 0.5
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(fx)))
      const x1 = Math.max(0, Math.min(sw - 1, x0 + 1))
      const wx = Math.max(0, Math.min(1, fx - x0))
      const v00 = src[row0 + x0]
      const v10 = src[row0 + x1]
      const v01 = src[row1 + x0]
      const v11 = src[row1 + x1]
      const top = v00 + (v10 - v00) * wx
      const bot = v01 + (v11 - v01) * wx
      const val = top + (bot - top) * wy
      dst[outRow + x] = Number.isFinite(val)
        ? val < 0
          ? 0
          : val > 1
            ? 1
            : val
        : 1
    }
  }
  return dst
}

async function runRemoveBackground(imagePath) {
  const runtime = await loadOrt()
  if (!session) throw new Error('Model session not initialized')

  // Decode original RGBA
  const { data: origRgba, info } = await sharp(imagePath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const width0 = info.width
  const height0 = info.height
  if (width0 <= 0 || height0 <= 0) {
    throw new Error(`Invalid image dimensions: ${width0}x${height0}`)
  }

  // Letterbox into 1024x1024 black square preserving aspect ratio
  let width
  let height
  if (height0 > width0) {
    height = INPUT_SIZE
    width = Math.max(1, Math.floor((INPUT_SIZE * width0) / height0))
  } else {
    width = INPUT_SIZE
    height = Math.max(1, Math.floor((INPUT_SIZE * height0) / width0))
  }
  const top = Math.floor((INPUT_SIZE - height) / 2)
  const left = Math.floor((INPUT_SIZE - width) / 2)

  const resizedRgb = await sharp(imagePath)
    .removeAlpha()
    .resize(width, height, { fit: 'fill', kernel: 'mitchell' })
    .raw()
    .toBuffer()

  const planeSize = INPUT_SIZE * INPUT_SIZE
  const tensorData = new Float32Array(3 * planeSize)
  const rOff = 0
  const gOff = planeSize
  const bOff = planeSize * 2

  for (let y = 0; y < height; y++) {
    const srcRow = y * width * 3
    const dstRow = (top + y) * INPUT_SIZE + left
    for (let x = 0; x < width; x++) {
      const sp = srcRow + x * 3
      const dp = dstRow + x
      tensorData[rOff + dp] = resizedRgb[sp] / 255
      tensorData[gOff + dp] = resizedRgb[sp + 1] / 255
      tensorData[bOff + dp] = resizedRgb[sp + 2] / 255
    }
  }

  const inputName = session.inputNames[0]
  const outputName = session.outputNames[0]
  const feeds = {
    [inputName]: new runtime.Tensor('float32', tensorData, [
      1,
      3,
      INPUT_SIZE,
      INPUT_SIZE,
    ]),
  }

  let outputs
  try {
    outputs = await session.run(feeds)
  } catch (err) {
    if (activeProvider === 'cpu') throw err
    // GPU inference failed — rebuild session on CPU and retry
    const fallback = await createSession(modelPath, true)
    session = fallback.session
    activeProvider = fallback.provider
    outputs = await session.run(feeds)
  }

  const rawOut = outputs[outputName]
  const outData = rawOut.data
  const dims = rawOut.dims
  const maskH = dims[2] ?? INPUT_SIZE
  const maskW = dims[3] ?? INPUT_SIZE
  if (maskH < top + height || maskW < left + width) {
    throw new Error(`Unexpected ONNX output shape: ${dims.join('x')}`)
  }

  // Crop letterbox area from output[0, 0]
  const cropped = new Float32Array(width * height)
  for (let y = 0; y < height; y++) {
    const srcRow = (top + y) * maskW + left
    const dstRow = y * width
    for (let x = 0; x < width; x++) {
      const v = outData[srcRow + x]
      cropped[dstRow + x] = Number.isFinite(v)
        ? v < 0
          ? 0
          : v > 1
            ? 1
            : v
        : 1
    }
  }

  const mask = resizeMaskBilinear(cropped, width, height, width0, height0)

  // Apply new alpha = existingAlpha * foregroundProb
  const outRgba = new Uint8Array(origRgba.length)
  let maxAlpha = 0
  for (let i = 0; i < width0 * height0; i++) {
    const p = i * 4
    outRgba[p] = origRgba[p]
    outRgba[p + 1] = origRgba[p + 1]
    outRgba[p + 2] = origRgba[p + 2]
    const a = Math.round(origRgba[p + 3] * mask[i])
    outRgba[p + 3] = a
    if (a > maxAlpha) maxAlpha = a
  }

  if (maxAlpha <= 10) {
    const err = new Error('Background removal produced an empty transparent image')
    err.code = 'EMPTY_FOREGROUND'
    throw err
  }

  const png = await sharp(outRgba, {
    raw: { width: width0, height: height0, channels: 4 },
  })
    .png({ compressionLevel: 6 })
    .toBuffer()

  return new Uint8Array(png.buffer, png.byteOffset, png.byteLength)
}

process.on('message', async (msg) => {
  try {
    if (msg.type === 'init') {
      modelPath = msg.modelPath
      const created = await createSession(modelPath, false)
      session = created.session
      activeProvider = created.provider
      send({ type: 'ready', provider: activeProvider })
    } else if (msg.type === 'remove') {
      const data = await runRemoveBackground(msg.imagePath)
      send({ type: 'result', id: msg.id, data })
    }
  } catch (e) {
    send({
      type: 'error',
      id: msg.id,
      code: e?.code,
      message: e instanceof Error ? e.message : String(e),
    })
  }
})
