import { describe, expect, it } from 'vitest'
import {
  loraMetaSummary,
  parseSafetensorsHeader,
  triggersFromSafetensorsMeta,
} from '../lora-meta'

function header(json: string, lenOverride?: number): Uint8Array {
  const body = new TextEncoder().encode(json)
  const out = new Uint8Array(8 + body.length)
  new DataView(out.buffer).setUint32(0, lenOverride ?? body.length, true)
  out.set(body, 8)
  return out
}

describe('parseSafetensorsHeader', () => {
  it('returns string values of __metadata__', () => {
    const buf = header(
      JSON.stringify({ __metadata__: { a: 'x', n: 3 }, 'w.weight': { dtype: 'F16' } }),
    )
    expect(parseSafetensorsHeader(buf)).toEqual({ a: 'x' })
  })
  it('no __metadata__ → {}', () => {
    expect(parseSafetensorsHeader(header('{"w":{}}'))).toEqual({})
  })
  it('length beyond the buffer / limit or bad JSON → null', () => {
    expect(parseSafetensorsHeader(header('{}', 999))).toBeNull()
    expect(parseSafetensorsHeader(header('{}', 64 * 1024 * 1024 + 1))).toBeNull()
    expect(parseSafetensorsHeader(header('{oops'))).toBeNull()
    expect(parseSafetensorsHeader(new Uint8Array(4))).toBeNull()
  })
})

describe('triggersFromSafetensorsMeta', () => {
  it('trigger_phrase → on by default', () => {
    expect(triggersFromSafetensorsMeta({ 'modelspec.trigger_phrase': 'bibi25d' })).toEqual([
      { text: 'bibi25d', defaultOn: true, source: 'meta' },
    ])
    expect(
      triggersFromSafetensorsMeta({ 'modelspec.trigger_phrase': ' a, b ,, a' }).map((t) => t.text),
    ).toEqual(['a', 'b'])
  })
  it('ss_tag_frequency → by count, off by default', () => {
    expect(
      triggersFromSafetensorsMeta({
        ss_tag_frequency: '{"1_crosscore_style":{"crosscore_style":1,"1girl":5}}',
      }),
    ).toEqual([
      { text: '1girl', defaultOn: false, source: 'tags' },
      { text: 'crosscore_style', defaultOn: false, source: 'tags' },
    ])
  })
  it('sums datasets, top 20', () => {
    const a: Record<string, number> = {}
    for (let i = 0; i < 30; i++) a[`t${i}`] = i
    const r = triggersFromSafetensorsMeta({
      ss_tag_frequency: JSON.stringify({ x: a, y: { t0: 100 } }),
    })
    expect(r).toHaveLength(20)
    expect(r[0].text).toBe('t0')
    expect(r[1].text).toBe('t29')
  })
  it('nothing / bad JSON → []', () => {
    expect(triggersFromSafetensorsMeta({})).toEqual([])
    expect(triggersFromSafetensorsMeta({ ss_tag_frequency: '{' })).toEqual([])
  })
})

describe('loraMetaSummary', () => {
  it('base model + thumbnail', () => {
    expect(
      loraMetaSummary({
        ss_base_model_version: 'sdxl_base_v1-0',
        'modelspec.architecture': 'x',
        'modelspec.thumbnail': 'data:image/png;base64,AAA',
      }),
    ).toEqual({ baseModel: 'sdxl_base_v1-0', thumbnail: 'data:image/png;base64,AAA' })
    expect(loraMetaSummary({ 'modelspec.architecture': 'arch' })).toEqual({ baseModel: 'arch' })
  })
})
