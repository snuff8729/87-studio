import { describe, expect, it } from 'vitest'
import {
  applyBulkSceneLoras,
  applyLorasToImage,
  buildA1111Parameters,
  collectStyleMarkers,
  loraDisplayName,
  loraFolder,
  mergeLoras,
  parseLoraOff,
  parseLoras,
  parseStrengthDraft,
  prependTriggers,
  sanitizeLoras,
  stripPickMarkers,
  stripStyleMarkers,
  stripWildcardOptionMarkers,
} from '../loras'
import type { LoraEntry } from '../loras'

const L = (name: string, strength = 1, triggers: Array<string> = []): LoraEntry => ({
  name,
  strength,
  triggers,
})
const none = { project: [], projectOff: [], characters: [], scene: [], styles: [] }

describe('sanitizeLoras / parseLoras', () => {
  it('clamps, rounds, defaults, dedupes', () => {
    expect(
      sanitizeLoras([
        { name: 'a', strength: 3, triggers: [' x ', 'x', '', 5, 'y'] },
        { name: 'b', strength: -2.567 },
        { name: 'c', strength: 'no' },
        { name: 'a', strength: 0.1 },
        { name: '' },
        null,
        'z',
        { name: 'd', strength: 0.123456 },
      ]),
    ).toEqual([
      { name: 'a', strength: 2, triggers: ['x', 'y'] },
      { name: 'b', strength: -2, triggers: [] },
      { name: 'c', strength: 1, triggers: [] },
      { name: 'd', strength: 0.12, triggers: [] },
    ])
    expect(sanitizeLoras({})).toEqual([])
    expect(parseLoras('[{"name":"a"}]')).toEqual([L('a')])
    expect(parseLoras('{oops')).toEqual([])
    expect(parseLoras(null)).toEqual([])
  })
})

describe('names', () => {
  it('display name and folder', () => {
    expect(loraDisplayName('Moss\\bibi\\bibi_v6.safetensors')).toBe('bibi_v6')
    expect(loraDisplayName('speed.safetensors')).toBe('speed')
    expect(loraDisplayName('a/b/c.v2.pt')).toBe('c.v2')
    expect(loraFolder('Moss\\MAnime\\x.safetensors')).toBe('Moss / MAnime')
    expect(loraFolder('x.safetensors')).toBe('')
  })
})

describe('style markers', () => {
  it('collects in order, unique', () => {
    expect(collectStyleMarkers(['a @{sl:3}x, @{sl:1}y', '@{sl:3}z, @{sl:7}'])).toEqual(['3', '1', '7'])
  })
  it('strips with comma cleanup', () => {
    expect(stripStyleMarkers('a, @{sl:1}, b')).toBe('a, b')
    expect(stripStyleMarkers('@{sl:1}')).toBe('')
    expect(stripStyleMarkers('a, @{sl:1}b')).toBe('a, b')
    expect(stripStyleMarkers('@{sl:1}, b')).toBe('b')
    expect(stripStyleMarkers('a, @{sl:1}')).toBe('a')
    expect(stripStyleMarkers('no markers, , here')).toBe('no markers, , here')
  })
  it('strips markers from stored wildcard picks and options', () => {
    expect(
      stripPickMarkers([
        { bundle: 'w', mode: 'random', option: '@{sl:2}soft, pastel', index: 1 },
      ]),
    ).toEqual([{ bundle: 'w', mode: 'random', option: 'soft, pastel', index: 1 }])
    expect(
      stripWildcardOptionMarkers([
        { id: 1, options: ['a', '@{sl:2}b, c', 'x, @{sl:3}'] },
      ]),
    ).toEqual([{ id: 1, options: ['a', 'b, c', 'x'] }])
    expect(stripWildcardOptionMarkers(undefined)).toBeUndefined()
  })
})

describe('prependTriggers', () => {
  it('skips keywords already in the text (case-insensitive) and repeats', () => {
    expect(prependTriggers('1girl, smile', ['T1', '1GIRL', 't1', ' '])).toBe('T1, 1girl, smile')
    expect(prependTriggers('', ['a', 'b'])).toBe('a, b')
    expect(prependTriggers('x', [])).toBe('x')
  })
})

describe('mergeLoras', () => {
  it('scene turns a project LoRA off and overrides another', () => {
    const r = mergeLoras({
      ...none,
      project: [L('A', 1), L('B', 1)],
      projectOff: ['B'],
      scene: [L('A', 0.5)],
    })
    expect(r).toEqual([{ name: 'A', strength: 0.5, triggers: [], from: 'scene' }])
  })
  it('character beats style; style beats project; first position kept', () => {
    const r = mergeLoras({
      ...none,
      project: [L('D', 1, ['d1'])],
      characters: [{ name: 'Alice', loras: [L('C', 0.7)] }],
      styles: [{ bundle: 'wc', loras: [L('C', 0.3, ['c1']), L('D', 0.4, ['d2'])] }],
    })
    expect(r).toEqual([
      { name: 'D', strength: 0.4, triggers: ['d1', 'd2'], from: 'style', bundle: 'wc' },
      { name: 'C', strength: 0.7, triggers: ['c1'], from: 'character', character: 'Alice' },
    ])
  })
  it('same rank: the first one wins', () => {
    const r = mergeLoras({
      ...none,
      characters: [
        { name: 'A', loras: [L('X', 0.2)] },
        { name: 'B', loras: [L('X', 0.9)] },
      ],
    })
    expect(r).toEqual([{ name: 'X', strength: 0.2, triggers: [], from: 'character', character: 'A' }])
  })
})

describe('applyLorasToImage', () => {
  const styleLoras = {
    5: { bundle: 'watercolor', loras: [L('Moss\\a.safetensors', 0.8, ['wc_style'])] },
  }
  const base = {
    general: '@{sl:5}soft light, 1girl',
    characters: [],
    project: [L('speed.safetensors', 1)],
    projectOff: [],
    scene: [L('pose.safetensors', 0.6, ['pose_x'])],
    styleLoras,
  }
  it('ComfyUI: keywords in place, LoRAs merged', () => {
    const r = applyLorasToImage({ ...base, comfy: true })
    expect(r.general).toBe('pose_x, wc_style, soft light, 1girl')
    expect(r.loras.map((l) => l.name)).toEqual([
      'speed.safetensors',
      'pose.safetensors',
      'Moss\\a.safetensors',
    ])
    expect(r.loras[2]).toMatchObject({ from: 'style', bundle: 'watercolor', strength: 0.8 })
  })
  it('style marker (s<id>): project, scene, style keywords, then the style prompt', () => {
    const r = applyLorasToImage({
      ...base,
      project: [L('speed.safetensors', 1, ['fast'])],
      general: '@{sl:s3}watercolor, 1girl',
      styleLoras: { s3: { bundle: '수채화', loras: [L('wc.safetensors', 0.5, ['wc_kw'])] } },
      comfy: true,
    })
    expect(r.general).toBe('fast, pose_x, wc_kw, watercolor, 1girl')
    expect(r.loras.find((l) => l.name === 'wc.safetensors')).toMatchObject({ from: 'style', bundle: '수채화' })
  })
  it('NAI: markers removed only', () => {
    const r = applyLorasToImage({ ...base, comfy: false })
    expect(r).toEqual({ general: 'soft light, 1girl', characters: [], loras: [] })
  })
  it('markers in character prompts are collected; character keywords go first', () => {
    const r = applyLorasToImage({
      ...base,
      general: 'scenery',
      characters: [
        { name: 'Alice', prompt: 'girl, @{sl:5}red hair', loras: [L('alice.safetensors', 0.7, ['alice_v1'])] },
      ],
      comfy: true,
    })
    expect(r.general).toBe('pose_x, scenery')
    expect(r.characters).toEqual(['alice_v1, girl, wc_style, red hair'])
    expect(r.loras.map((l) => l.name)).toEqual([
      'speed.safetensors',
      'alice.safetensors',
      'pose.safetensors',
      'Moss\\a.safetensors',
    ])
  })
  it('duplicate keyword appears once', () => {
    const r = applyLorasToImage({
      ...base,
      general: '1girl, smile',
      scene: [L('p.safetensors', 1, ['1girl', 'extra'])],
      comfy: true,
    })
    expect(r.general).toBe('extra, 1girl, smile')
  })
  it('style keyword already in text is not repeated; unknown marker dropped', () => {
    const r = applyLorasToImage({
      ...base,
      general: 'wc_style, @{sl:5}soft, @{sl:9}, end',
      scene: [],
      project: [],
      comfy: true,
    })
    expect(r.general).toBe('wc_style, soft, end')
    expect(r.loras.map((l) => l.name)).toEqual(['Moss\\a.safetensors'])
  })
  it('project LoRA turned off in the scene: no keywords either', () => {
    const r = applyLorasToImage({
      ...base,
      general: 'x',
      project: [L('p.safetensors', 1, ['pk'])],
      projectOff: ['p.safetensors'],
      scene: [],
      comfy: true,
    })
    expect(r.general).toBe('x')
    expect(r.loras).toEqual([])
  })
})

describe('buildA1111Parameters', () => {
  it('formats prompt, lora tags and params (unicode names intact)', () => {
    const s = buildA1111Parameters({
      prompt: 'girl',
      negative: 'bad',
      steps: 20,
      sampler: 'euler',
      scheduler: 'karras',
      cfg: 5,
      seed: 42,
      width: 832,
      height: 1216,
      loras: [
        {
          name: 'Moss\\MAnime\\Moss-画风-Blender3D渲染(nai5其八）V2.safetensors',
          strength: 0.8,
          triggers: [],
          from: 'style',
        },
        { name: 'speed.safetensors', strength: 1, triggers: [], from: 'project' },
      ],
      workflowName: 'Moss Anime',
    })
    expect(s).toBe(
      'girl <lora:Moss-画风-Blender3D渲染(nai5其八）V2:0.8> <lora:speed:1>\n' +
        'Negative prompt: bad\n' +
        'Steps: 20, Sampler: euler, Schedule type: karras, CFG scale: 5, Seed: 42, Size: 832x1216, Workflow: Moss Anime',
    )
  })
  it('omits missing items', () => {
    expect(
      buildA1111Parameters({ prompt: 'p', negative: '', width: 1, height: 2, loras: [] }),
    ).toBe('p\nNegative prompt: \nSize: 1x2')
  })
})

describe('applyBulkSceneLoras / parseLoraOff', () => {
  it('adds, replaces in place, removes, toggles project LoRAs', () => {
    const r = applyBulkSceneLoras(
      { loras: [L('a', 0.5), L('b', 1)], loraOff: ['p1'] },
      {
        add: [L('b', 0.3, ['t']), L('c', 0.7)],
        remove: ['a'],
        projectOff: [
          { name: 'p1', off: false },
          { name: 'p2', off: true },
          { name: 'p2', off: true },
        ],
      },
    )
    expect(r).toEqual({ loras: [L('b', 0.3, ['t']), L('c', 0.7)], loraOff: ['p2'] })
  })
  it('parseLoraOff', () => {
    expect(parseLoraOff('["a","a",1,""]')).toEqual(['a'])
    expect(parseLoraOff('{')).toEqual([])
    expect(parseLoraOff(null)).toEqual([])
  })
})

describe('parseStrengthDraft', () => {
  it('parses partial decimals while typing', () => {
    expect(parseStrengthDraft('0.')).toBe(0)
    expect(parseStrengthDraft('0.4')).toBe(0.4)
    expect(parseStrengthDraft('0.46')).toBe(0.46)
    expect(parseStrengthDraft('.5')).toBe(0.5)
    expect(parseStrengthDraft('-0.')).toBe(0)
    expect(parseStrengthDraft('-1.25')).toBe(-1.25)
  })
  it('returns null for text that is not a number yet', () => {
    expect(parseStrengthDraft('')).toBeNull()
    expect(parseStrengthDraft('-')).toBeNull()
    expect(parseStrengthDraft('.')).toBeNull()
    expect(parseStrengthDraft('-.')).toBeNull()
    expect(parseStrengthDraft('1e2')).toBeNull()
    expect(parseStrengthDraft('abc')).toBeNull()
  })
  it('clamps to the strength range and rounds to 2 decimals', () => {
    expect(parseStrengthDraft('3')).toBe(2)
    expect(parseStrengthDraft('-5')).toBe(-2)
    expect(parseStrengthDraft('0.456')).toBe(0.46)
  })
})
