/**
 * Insert UTF-8 text chunks (iTXt, uncompressed) into a PNG — generation info
 * for ComfyUI images (`parameters`, `87studio`). Pure; no image decoding.
 */

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10]

let crcTable: Uint32Array | null = null
function table(): Uint32Array {
  if (crcTable) return crcTable
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  crcTable = t
  return t
}

export function crc32(bytes: Uint8Array): number {
  const t = table()
  let c = 0xffffffff
  for (const b of bytes) c = t[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

/** iTXt: keyword \0 compFlag(0) compMethod(0) lang \0 translated \0 text */
function itxt(key: string, text: string): Uint8Array {
  const enc = new TextEncoder()
  const k = enc.encode(key)
  const t = enc.encode(text)
  const data = new Uint8Array(k.length + 5 + t.length)
  data.set(k, 0)
  // bytes after the keyword are already 0: \0, flag 0, method 0, '' \0, '' \0
  data.set(t, k.length + 5)
  return chunk('iTXt', data)
}

/**
 * Copy of `png` with an iTXt chunk per entry inserted before IEND. Not a PNG
 * (signature mismatch) or no IEND found → the original bytes.
 */
export function addPngTextChunks(
  png: Uint8Array,
  entries: Array<{ key: string; text: string }>,
): Uint8Array {
  if (png.length < 8 || PNG_SIG.some((b, i) => png[i] !== b)) return png
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  let offset = 8
  let iend = -1
  while (offset + 8 <= png.length) {
    const len = view.getUint32(offset)
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8))
    if (type === 'IEND') {
      iend = offset
      break
    }
    offset += 12 + len
  }
  if (iend < 0) return png
  const chunks = entries.map((e) => itxt(e.key, e.text))
  const extra = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(png.length + extra)
  out.set(png.subarray(0, iend), 0)
  let pos = iend
  for (const c of chunks) {
    out.set(c, pos)
    pos += c.length
  }
  out.set(png.subarray(iend), pos)
  return out
}
