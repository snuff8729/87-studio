import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { fingerprintGraph } from '../comfy-fingerprint'

const vectors = JSON.parse(
  fs.readFileSync(
    path.resolve('comfy-nodes/ComfyUI-87studio/web/fingerprint.vectors.json'),
    'utf8',
  ),
) as Array<{ name: string; workflow: unknown; fingerprint: string }>

describe('fingerprintGraph (shared with the ComfyUI extension)', () => {
  it('has vectors', () => {
    expect(vectors.length).toBeGreaterThan(0)
  })
  for (const v of vectors) {
    it(`vector: ${v.name}`, () => {
      expect(fingerprintGraph(v.workflow)).toBe(v.fingerprint)
    })
  }
  it('matches a file saved by the extension', () => {
    const file = JSON.parse(
      fs.readFileSync(
        path.resolve('src/lib/__tests__/fixtures/comfy/fixture-87.json'),
        'utf8',
      ),
    )
    expect(fingerprintGraph(file)).toBe(file.extra.studio87.fingerprint)
  })
})
