import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  apiHasLoraNode,
  buildCharacterList,
  buildComfyImageMeta,
  buildRunPrompt,
  comfyNumericValues,
  pngWorkflow,
  recordedSeed,
  sentPromptsOf,
} from '../comfy-run'
import { INPUT_PINS } from '../comfy-types'
import type { ComfySnapshot, Studio87Values } from '../comfy-types'

const saved = JSON.parse(
  fs.readFileSync(
    path.resolve('src/lib/__tests__/fixtures/comfy/fixture-87.json'),
    'utf8',
  ),
)

function snap(): ComfySnapshot {
  const s = structuredClone(saved.extra.studio87)
  return {
    workflowId: 1,
    uid: s.id,
    name: 'fixture-87',
    path: s.path,
    api: s.api,
    inputNodeId: '1',
    outputNodeIds: ['10'],
    connectedPins: ['seed'],
    controls: s.controls,
  }
}

const values = (over: Partial<Studio87Values> = {}): Studio87Values => ({
  prompt: '1.2::red hair::, hatsune miku (cosplay)',
  negative: '{bad}',
  characters: [
    {
      name: 'Alice',
      prompt: '{girl}',
      negative: '[ugly]',
      position: { x: 0.3, y: 0.5 },
    },
  ],
  seed: 1234,
  width: 1024,
  height: 1536,
  ...over,
})

/** deterministic rng: returns the given values in order */
const seq = (...xs: Array<number>) => {
  let i = 0
  return () => xs[i++ % xs.length]
}

describe('buildRunPrompt', () => {
  it('sets the 87 input node values (snake_case, JSON characters, NAI→SD)', () => {
    const { prompt } = buildRunPrompt(
      snap(),
      values({
        steps: 22,
        cfg: 4.5,
        cfgRescale: 0.2,
        sampler: 'euler_ancestral',
        scheduler: 'karras',
      }),
      0,
      seq(0.5),
    )
    const inp = prompt['1'].inputs
    expect(inp.prompt).toBe('(red hair:1.2), hatsune miku \\(cosplay\\)')
    expect(inp.negative).toBe('(bad:1.05)')
    expect(JSON.parse(inp.characters as string)).toEqual([
      {
        name: 'Alice',
        prompt: '(girl:1.05)',
        negative: '(ugly:0.952)',
        position: { x: 0.3, y: 0.5 },
      },
    ])
    expect(inp).toMatchObject({
      seed: 1234,
      width: 1024,
      height: 1536,
      steps: 22,
      cfg: 4.5,
      cfg_rescale: 0.2,
      sampler: 'euler_ancestral',
      scheduler: 'karras',
    })
    expect(inp.cfgRescale).toBeUndefined()
  })
  it('keeps widget (test) values for undefined keys', () => {
    const { prompt } = buildRunPrompt(snap(), values(), 0, seq(0.5))
    const orig = saved.extra.studio87.api['1'].inputs
    const inp = prompt['1'].inputs
    for (const k of ['steps', 'cfg', 'cfg_rescale', 'sampler', 'scheduler'])
      expect(inp[k]).toEqual(orig[k])
  })
  it('randomize gives a new seed per run (two calls differ)', () => {
    const a = buildRunPrompt(snap(), values(), 0, seq(0.1))
    const b = buildRunPrompt(snap(), values(), 1, seq(0.7))
    const sa = a.prompt['8'].inputs.seed as number
    const sb = b.prompt['8'].inputs.seed as number
    expect(Number.isInteger(sa) && Number.isInteger(sb)).toBe(true)
    expect(sa).not.toBe(sb)
    expect(a.controlValues['8.seed']).toBe(sa)
    expect(sa).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER)
  })
  it('randomize uses min + floor(random * (max - min + 1))', () => {
    const s = snap()
    s.controls = [
      { nodeId: '8', input: 'seed', mode: 'randomize', min: 10, max: 19 },
    ]
    expect(
      buildRunPrompt(s, values(), 0, seq(0.55)).prompt['8'].inputs.seed,
    ).toBe(15)
    expect(
      buildRunPrompt(s, values(), 0, seq(0.999)).prompt['8'].inputs.seed,
    ).toBe(19)
  })
  it('increment / decrement by runIndex, clamped; fixed untouched', () => {
    const s = snap()
    s.api['8'].inputs.steps = 20
    s.api['8'].inputs.denoise = 7
    s.controls = [
      { nodeId: '8', input: 'steps', mode: 'increment', min: 1, max: 22 },
      { nodeId: '8', input: 'seed', mode: 'decrement', min: 0, max: 100 },
      { nodeId: '8', input: 'denoise', mode: 'fixed', min: 0, max: 1 },
    ]
    s.api['8'].inputs.seed = 5
    const r3 = buildRunPrompt(s, values(), 3, seq(0.5))
    expect(r3.prompt['8'].inputs.steps).toBe(22) // 20 + 3 → clamped to 22
    expect(r3.prompt['8'].inputs.seed).toBe(2)
    expect(r3.prompt['8'].inputs.denoise).toBe(7)
    const r1 = buildRunPrompt(s, values(), 1, seq(0.5))
    expect(r1.prompt['8'].inputs.steps).toBe(21)
    expect(
      buildRunPrompt(s, values(), 9, seq(0.5)).prompt['8'].inputs.seed,
    ).toBe(0)
  })
  it('leaves linked inputs alone', () => {
    const s = snap()
    s.controls = [
      { nodeId: '7', input: 'seed', mode: 'randomize', min: 0, max: 100 },
    ]
    const r = buildRunPrompt(s, values(), 0, seq(0.5))
    expect(r.prompt['7'].inputs.seed).toEqual(['1', 5])
    expect(r.controlValues).toEqual({})
  })
  it('does not mutate the snapshot', () => {
    const s = snap()
    const before = JSON.stringify(s)
    buildRunPrompt(s, values(), 2, seq(0.3))
    expect(JSON.stringify(s)).toBe(before)
  })
})

describe('buildCharacterList', () => {
  const chars = [
    { characterId: 1, name: 'A', prompt: 'a', negative: 'na' },
    { characterId: 2, name: 'B', prompt: 'b', negative: '' },
  ]
  it('no positions / useCoords false → all null', () => {
    expect(buildCharacterList(chars, undefined).map((c) => c.position)).toEqual(
      [null, null],
    )
    expect(
      buildCharacterList(chars, {
        useCoords: false,
        centers: [
          { x: 0.5, y: 0.5 },
          { x: 0.5, y: 0.5 },
        ],
      }).map((c) => c.position),
    ).toEqual([null, null])
  })
  it('useCoords true → centers by index', () => {
    expect(
      buildCharacterList(chars, {
        useCoords: true,
        centers: [
          { x: 0.3, y: 0.5 },
          { x: 0.7, y: 0.5 },
        ],
      }),
    ).toEqual([
      { name: 'A', prompt: 'a', negative: 'na', position: { x: 0.3, y: 0.5 } },
      { name: 'B', prompt: 'b', negative: '', position: { x: 0.7, y: 0.5 } },
    ])
  })
})

describe('sentPromptsOf', () => {
  it('converts prompt, negative and character prompts to SD syntax', () => {
    const sent = sentPromptsOf(values())
    expect(sent.prompt).toBe('(red hair:1.2), hatsune miku \\(cosplay\\)')
    expect(sent.negative).toBe('(bad:1.05)')
    expect(sent.characters[0]).toEqual({
      name: 'Alice',
      prompt: '(girl:1.05)',
      negative: '(ugly:0.952)',
      position: { x: 0.3, y: 0.5 },
    })
  })

  it('matches what buildRunPrompt puts into the input node', () => {
    const v = values()
    const { prompt } = buildRunPrompt(snap(), v, 0, () => 0.5)
    const sent = sentPromptsOf(v)
    expect(prompt['1'].inputs.prompt).toBe(sent.prompt)
    expect(prompt['1'].inputs.negative).toBe(sent.negative)
    expect(JSON.parse(prompt['1'].inputs.characters as string)).toEqual(
      sent.characters,
    )
  })
})

describe('buildComfyImageMeta', () => {
  const prompts = {
    generalPrompt: '1.2::red hair::, hatsune miku (cosplay)',
    negativePrompt: '{bad}',
    characterPrompts: [
      { characterId: 1, name: 'Alice', prompt: '{girl}', negative: '[ugly]' },
    ],
  }
  const base = () => {
    const v = values({
      steps: 22,
      cfg: 5,
      cfgRescale: 0,
      sampler: 'euler_ancestral',
      scheduler: 'karras',
    })
    return {
      // every 87 pin wired: all values were used
      snap: { ...snap(), connectedPins: [...INPUT_PINS] },
      promptId: 'p-1',
      values: v,
      sentPrompts: sentPromptsOf(v),
      controlValues: { '8.seed': 42 },
      prompts,
    }
  }

  it('records engine, workflow, prompt id, sent prompts and control values', () => {
    const meta = buildComfyImageMeta(base())
    expect(meta.engine).toBe('comfyui')
    expect(meta.comfy).toEqual({
      workflowId: 1,
      workflowName: 'fixture-87',
      workflowPath: snap().path,
      promptId: 'p-1',
      sentPrompts: sentPromptsOf(base().values),
      controlValues: { '8.seed': 42 },
    })
  })

  it('keeps prompts in 87 Studio (NAI) syntax; sentPrompts are converted', () => {
    const meta = buildComfyImageMeta(base())
    expect(meta.prompts.generalPrompt).toBe(
      '1.2::red hair::, hatsune miku (cosplay)',
    )
    expect(meta.prompts.characterPrompts[0].prompt).toBe('{girl}')
    expect(meta.comfy.sentPrompts.prompt).toBe(
      '(red hair:1.2), hatsune miku \\(cosplay\\)',
    )
  })

  it('parameters = values actually sent (ComfyUI sampler names), no randomResolution', () => {
    const meta = buildComfyImageMeta(base())
    expect(meta.parameters).toEqual({
      width: 1024,
      height: 1536,
      steps: 22,
      scale: 5,
      cfgRescale: 0,
      sampler: 'euler_ancestral',
      scheduler: 'karras',
      seed: 1234,
    })
    expect('randomResolution' in meta.parameters).toBe(false)
    expect('model' in meta.parameters).toBe(false)
  })

  it('omits unset parameters and optional sections', () => {
    const meta = buildComfyImageMeta({ ...base(), values: values() })
    expect(meta.parameters).toEqual({ width: 1024, height: 1536, seed: 1234 })
    expect('characterPositions' in meta).toBe(false)
    expect('wildcards' in meta).toBe(false)
    expect('style' in meta).toBe(false)
  })

  it('includes positions, wildcards and style when given', () => {
    const positions = { useCoords: true, centers: [{ x: 0.3, y: 0.5 }] }
    const wildcards = [
      { bundle: 'hair', mode: 'random' as const, option: 'red', index: 0 },
    ]
    const style = { id: 3, name: 'Soft', applied: ['steps' as const] }
    const meta = buildComfyImageMeta({
      ...base(),
      positions,
      wildcards,
      style,
    })
    expect(meta.characterPositions).toEqual(positions)
    expect(meta.wildcards).toEqual(wildcards)
    expect(meta.style).toEqual(style)
  })
})

describe('recordedSeed / unwired pins', () => {
  it('87 seed pin wired (or unknown) → the 87 seed', () => {
    expect(recordedSeed(['seed'], 7, { '8.seed': 42 })).toEqual({
      seed: 7,
      used: true,
    })
    expect(recordedSeed(undefined, 7, {})).toEqual({ seed: 7, used: true })
  })
  it('seed pin unwired → first controlled seed/noise_seed value', () => {
    expect(
      recordedSeed(['prompt'], 7, {
        '5.steps': 3,
        '9:2.noise_seed': 99,
        '8.seed': 42,
      }),
    ).toEqual({ seed: 99, used: true })
  })
  it('seed pin unwired and no controlled seed → 87 seed, not used', () => {
    expect(recordedSeed(['prompt'], 7, { '5.steps': 3 })).toEqual({
      seed: 7,
      used: false,
    })
  })
  it('meta: unwired pins are left out of parameters; seed from the sampler', () => {
    const v = values({
      steps: 22,
      cfg: 5,
      cfgRescale: 0,
      sampler: 'euler',
      scheduler: 'karras',
    })
    const meta = buildComfyImageMeta({
      snap: { ...snap(), connectedPins: ['prompt', 'width', 'steps'] },
      promptId: 'p',
      values: v,
      sentPrompts: sentPromptsOf(v),
      controlValues: { '8.seed': 42 },
      prompts: { generalPrompt: '', negativePrompt: '', characterPrompts: [] },
    })
    expect(meta.parameters).toEqual({ width: 1024, steps: 22, seed: 42 })
  })
  it('meta: no seed used anywhere → parameters without seed', () => {
    const v = values()
    const meta = buildComfyImageMeta({
      snap: { ...snap(), connectedPins: [] },
      promptId: 'p',
      values: v,
      sentPrompts: sentPromptsOf(v),
      controlValues: {},
      prompts: { generalPrompt: '', negativePrompt: '', characterPrompts: [] },
    })
    expect(meta.parameters).toEqual({})
  })
})

describe('pngWorkflow', () => {
  it('drops extra.studio87, keeps the rest of the graph (copy)', () => {
    const file = structuredClone(saved)
    const w = pngWorkflow(file)!
    expect((w.extra as Record<string, unknown>).studio87).toBeUndefined()
    expect((w.extra as Record<string, unknown>).ds).toEqual(file.extra.ds)
    expect(w.nodes).toEqual(file.nodes)
    expect(file.extra.studio87).toBeDefined()
  })
  it('non-objects → undefined', () => {
    expect(pngWorkflow(null)).toBeUndefined()
    expect(pngWorkflow([1])).toBeUndefined()
  })
})

describe('comfyNumericValues', () => {
  it('unset values fall back to the Params form defaults', () => {
    expect(comfyNumericValues({})).toEqual({
      width: 832,
      height: 1216,
      steps: 28,
      cfg: 5,
      cfgRescale: 0,
    })
  })

  it('uses set values (scale → cfg), ignores non-numbers', () => {
    expect(
      comfyNumericValues({
        width: 1024,
        height: 1024,
        steps: 22,
        scale: 6.5,
        cfgRescale: 0.2,
      }),
    ).toEqual({
      width: 1024,
      height: 1024,
      steps: 22,
      cfg: 6.5,
      cfgRescale: 0.2,
    })
    expect(comfyNumericValues({ steps: '30' }).steps).toBe(28)
    expect(comfyNumericValues({ scale: Number.NaN }).cfg).toBe(5)
  })
})

describe('buildRunPrompt — 87 LoRA nodes', () => {
  const withLoras = (): ComfySnapshot => {
    const s = snap()
    s.api['90'] = { class_type: 'Studio87Lora', inputs: { model: ['4', 0], loras: 'test' } }
    s.api['91'] = { class_type: 'Studio87Lora', inputs: { model: ['90', 0], loras: '' } }
    s.api['92'] = { class_type: 'Studio87Lora', inputs: { model: ['91', 0], loras: ['50', 0] } }
    return s
  }
  it('every LoRA node gets the same JSON list; links untouched', () => {
    const list = [
      { name: 'Moss\\MAnime\\Moss-画风-Blender3D渲染(nai5其八）V2.safetensors', strength: 0.8 },
      { name: 'speed.safetensors', strength: 1 },
    ]
    const { prompt } = buildRunPrompt(withLoras(), values({ loras: list }), 0, seq(0.5))
    expect(prompt['90'].inputs.loras).toBe(JSON.stringify(list))
    expect(prompt['91'].inputs.loras).toBe(JSON.stringify(list))
    expect(prompt['92'].inputs.loras).toEqual(['50', 0])
  })
  it('no loras → "[]"', () => {
    const { prompt } = buildRunPrompt(withLoras(), values(), 0, seq(0.5))
    expect(prompt['90'].inputs.loras).toBe('[]')
    expect(prompt['91'].inputs.loras).toBe('[]')
  })
  it('apiHasLoraNode', () => {
    expect(apiHasLoraNode(withLoras().api)).toBe(true)
    expect(apiHasLoraNode(snap().api)).toBe(false)
    expect(apiHasLoraNode(undefined)).toBe(false)
  })
})

describe('buildComfyImageMeta — loras', () => {
  const base = {
    snap: { workflowId: 1, name: 'w', path: 'w.json' },
    promptId: 'p',
    values: values(),
    sentPrompts: { prompt: '', negative: '', characters: [] },
    controlValues: {},
    prompts: { generalPrompt: '', negativePrompt: '', characterPrompts: [] },
  }
  it('records applied loras; none → no field', () => {
    const loras = [{ name: 'a.safetensors', strength: 0.5, triggers: ['x'], from: 'scene' as const }]
    expect(buildComfyImageMeta({ ...base, loras }).loras).toEqual(loras)
    expect('loras' in buildComfyImageMeta({ ...base, loras: [] })).toBe(false)
    expect('loras' in buildComfyImageMeta(base)).toBe(false)
  })
  it('records snapRef metadata when present', () => {
    const snapRef = {
      backend: 'anima' as const,
      adapter: 'snapref_v3.safetensors',
      mode: 'character' as const,
      fidelity: 0.9,
      items: [{ mode: 'character' as const, strength: 1.0 }],
    }
    const meta = buildComfyImageMeta({ ...base, snapRef })
    expect(meta.referenceMode).toBe('snapref')
    expect(meta.references).toEqual({ snapref: snapRef })
    expect('referenceMode' in buildComfyImageMeta(base)).toBe(false)
  })
})

describe('buildRunPrompt — Studio87Reference', () => {
  const withRef = () => {
    const s = snap()
    s.api['95'] = {
      class_type: 'Studio87Reference',
      inputs: { model: ['4', 0], vae: ['4', 2], adapter: 'auto', references: 'test' },
    }
    s.api['96'] = {
      class_type: 'Studio87Reference',
      inputs: { model: ['95', 0], vae: ['4', 2], adapter: 'auto', references: ['50', 0] },
    }
    return s
  }
  it('injects SnapRef payload JSON and clears to "" when disabled; links untouched', () => {
    const payload = {
      enabled: true,
      backend: 'anima' as const,
      fidelity: 1,
      strength: 1,
      twoCharacters: false,
      background: 'auto' as const,
      items: [
        {
          filename: '87studio_refs/ref_abc.png',
          imageType: 'temp' as const,
          mode: 'character&style' as const,
          strength: 1,
        },
      ],
    }
    const on = buildRunPrompt(withRef(), values({ references: payload }), 0, seq(0.5))
    expect(on.prompt['95'].inputs.references).toBe(JSON.stringify(payload))
    expect(on.prompt['96'].inputs.references).toEqual(['50', 0])

    const off = buildRunPrompt(withRef(), values(), 0, seq(0.5))
    expect(off.prompt['95'].inputs.references).toBe('')
    expect(off.prompt['96'].inputs.references).toEqual(['50', 0])
  })
})
