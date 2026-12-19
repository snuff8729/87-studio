import { describe, expect, it } from 'vitest'
import { addPngTextChunks, crc32 } from '../png-text'
import { parseNAIMetadata } from '../nai-metadata'

// Minimal valid 1×1 RGBA PNG (IHDR, IDAT, IEND).
const PNG_1X1 = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
)

function chunks(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const out: Array<{ type: string; crcOk: boolean }> = []
  let o = 8
  while (o < png.length) {
    const len = view.getUint32(o)
    const type = String.fromCharCode(...png.subarray(o + 4, o + 8))
    const crc = view.getUint32(o + 8 + len)
    out.push({ type, crcOk: crc === crc32(png.subarray(o + 4, o + 8 + len)) })
    o += 12 + len
  }
  return out
}

describe('addPngTextChunks', () => {
  it('fixture CRCs validate with our crc32', () => {
    expect(chunks(PNG_1X1).every((c) => c.crcOk)).toBe(true)
  })

  it('inserts iTXt chunks before IEND, UTF-8 intact', async () => {
    const name = 'Moss\\MAnime\\Moss-画风-Blender3D渲染(nai5其八）V2.safetensors'
    const info = { prompts: { generalPrompt: '소녀, 1girl' }, loras: [{ name, strength: 0.8 }] }
    const out = addPngTextChunks(PNG_1X1, [
      { key: 'parameters', text: '소녀, 1girl <lora:x:0.8>\nNegative prompt: bad\nSteps: 20, Size: 1x1' },
      { key: '87studio', text: JSON.stringify(info) },
    ])
    const list = chunks(out)
    expect(list.map((c) => c.type)).toEqual(['IHDR', 'IDAT', 'iTXt', 'iTXt', 'IEND'])
    expect(list.every((c) => c.crcOk)).toBe(true)
    const meta = await parseNAIMetadata(out)
    expect(meta?.studio87).toEqual(info)
    // the 87studio prompts win over the A1111 text (no <lora:…>)
    expect(meta?.prompt).toBe('소녀, 1girl')
  })

  it('returns non-PNG input unchanged', () => {
    const junk = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(addPngTextChunks(junk, [{ key: 'a', text: 'b' }])).toBe(junk)
  })
})
