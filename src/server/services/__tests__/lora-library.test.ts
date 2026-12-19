import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  findPreviewFile,
  listLoraFiles,
  loraFilePath,
  readLoraMeta,
} from '../lora-files'
import { triggersFromSafetensorsMeta } from '@/lib/lora-meta'

/** Header-only safetensors file: 8-byte LE length + header JSON. */
function fakeSafetensors(file: string, meta: Record<string, string> | null) {
  const header = JSON.stringify({
    ...(meta && { __metadata__: meta }),
    'lora.weight': { dtype: 'F16', shape: [1], data_offsets: [0, 2] },
  })
  const body = Buffer.from(header, 'utf8')
  const len = Buffer.alloc(8)
  len.writeUInt32LE(body.length, 0)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, Buffer.concat([len, body, Buffer.alloc(2)]))
}

let root: string
const BIBI = path.join('Moss', 'bibi', 'bibi_v6.safetensors')
const HANZI = path.join('Moss', 'MAnime', 'Moss-画风-Blender3D渲染(nai5其八）V2.safetensors')

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'lora-lib-'))
  fakeSafetensors(path.join(root, BIBI), {
    'modelspec.trigger_phrase': 'bibi25d',
    ss_base_model_version: 'sdxl_base_v1-0',
  })
  fakeSafetensors(path.join(root, HANZI), null)
  fs.writeFileSync(path.join(root, HANZI.replace(/\.safetensors$/, '.preview.png')), 'png')
  fs.writeFileSync(path.join(root, 'notes.txt'), 'x')
  fs.writeFileSync(path.join(root, 'speed.pt'), 'x')
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

describe('LoRA folder scan', () => {
  it('lists LoRA files with ComfyUI-style relative names', () => {
    expect(listLoraFiles(root)).toEqual([BIBI, HANZI, 'speed.pt'].sort((a, b) => a.localeCompare(b)))
    expect(listLoraFiles(path.join(root, 'nope'))).toEqual([])
  })
  it('reads triggers from the header (with / without metadata)', () => {
    const bibi = readLoraMeta(loraFilePath(root, BIBI)!)
    expect(triggersFromSafetensorsMeta(bibi!)).toEqual([
      { text: 'bibi25d', defaultOn: true, source: 'meta' },
    ])
    const hanzi = readLoraMeta(loraFilePath(root, HANZI)!)
    expect(hanzi).toEqual({})
    expect(triggersFromSafetensorsMeta(hanzi!)).toEqual([])
    expect(readLoraMeta(path.join(root, 'speed.pt'))).toBeNull()
  })
  it('thumbnail candidate = preview file next to the LoRA', () => {
    expect(findPreviewFile(loraFilePath(root, HANZI)!)).toBe(
      path.join(root, HANZI.replace(/\.safetensors$/, '.preview.png')),
    )
    expect(findPreviewFile(loraFilePath(root, BIBI)!)).toBeNull()
  })
  it('names accept / or \\ and stay inside the folder', () => {
    expect(loraFilePath(root, 'Moss/bibi/bibi_v6.safetensors')).toBe(path.join(root, BIBI))
    expect(loraFilePath(root, '..\\outside.safetensors')).toBeNull()
    expect(loraFilePath(root, 'missing.safetensors')).toBeNull()
  })
})
