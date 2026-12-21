import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  checkWorkflow,
  connectedPins,
  describeIssues,
  findInputNode,
  hasWarnings,
  outputNodeIds,
} from '../comfy-workflow-check'
import type { ObjectInfo } from '../comfy-types'

const FIX = 'src/lib/__tests__/fixtures/comfy'
const load = (name: string) =>
  JSON.parse(fs.readFileSync(path.resolve(FIX, name), 'utf8'))
const objectInfo = load('object_info.json') as ObjectInfo
/** Real file saved by the 87 extension on the 8189 test instance */
const saved = () => load('fixture-87.json')

describe('checkWorkflow — user workflows without 87 nodes', () => {
  it('Moss Anime → no87 (noInput)', () => {
    const r = checkWorkflow(load('Moss Anime.json'), objectInfo)
    expect(r.status).toBe('no87')
    expect(r.issues.map((i) => i.code)).toContain('noInput')
    expect(r.extra).toBeUndefined()
  })
  it('DeepSeek 22step → no87', () => {
    const r = checkWorkflow(
      load('DeepSeek + MOSS bibi v6 SLG 22step.json'),
      objectInfo,
    )
    expect(r.status).toBe('no87')
  })
  it('garbage input does not throw', () => {
    expect(checkWorkflow(null, objectInfo).status).toBe('no87')
    expect(checkWorkflow('x', null).status).toBe('no87')
    expect(
      checkWorkflow({ nodes: 'x', extra: { studio87: 5 } }, objectInfo).status,
    ).toBe('no87')
  })
})

describe('checkWorkflow — saved with 87 nodes', () => {
  it('ok + connected pins + uncontrolled seeds', () => {
    const r = checkWorkflow(saved(), objectInfo)
    expect(r.status).toBe('ok')
    expect(r.offline).toBe(false)
    expect(r.issues).toEqual([])
    expect(r.connectedPins).toEqual([
      'negative',
      'combined_prompt',
      'seed',
      'width',
      'height',
      'steps',
      'cfg',
      'sampler',
      'scheduler',
    ])
    // KSampler #8 seed = randomize, not fed by the 87 seed pin
    expect(r.uncontrolledSeeds).toBe(1)
    expect(r.extra?.id).toBe(saved().extra.studio87.id)
  })
  it('a control whose seed is linked to the 87 pin is not counted', () => {
    const f = saved()
    f.extra.studio87.controls.push({
      nodeId: '7',
      input: 'seed',
      mode: 'randomize',
      min: 0,
      max: 10,
    })
    f.extra.studio87.controls.push({
      nodeId: '8',
      input: 'steps',
      mode: 'increment',
      min: 1,
      max: 100,
    })
    expect(checkWorkflow(f, objectInfo).uncontrolledSeeds).toBe(1)
  })
  it('two input nodes → no87 / multipleInputs', () => {
    const f = saved()
    f.extra.studio87.api['50'] = { ...f.extra.studio87.api['1'] }
    const r = checkWorkflow(f, objectInfo)
    expect(r.status).toBe('no87')
    expect(r.issues.map((i) => i.code)).toContain('multipleInputs')
  })
  it('no output node → no87 / noOutput', () => {
    const f = saved()
    delete f.extra.studio87.api['10']
    const r = checkWorkflow(f, objectInfo)
    expect(r.status).toBe('no87')
    expect(r.issues.map((i) => i.code)).toEqual(['noOutput'])
  })
  it('no extra.studio87 (saved before the nodes were installed) → needsSave / notSaved', () => {
    const f = saved()
    delete f.extra.studio87
    const r = checkWorkflow(f, objectInfo)
    expect(r.status).toBe('needsSave')
    expect(r.issues.map((i) => i.code)).toEqual(['notSaved'])
    expect(r.extra).toBeUndefined()
  })
  it('graph edited without the extension (fingerprint mismatch) → needsSave / staleSave', () => {
    const f = saved()
    const lora = f.nodes.find((n: { type: string }) => n.type === 'LoraLoader')
    lora.widgets_values[1] = 0.5
    const r = checkWorkflow(f, objectInfo)
    expect(r.status).toBe('needsSave')
    expect(r.issues.map((i) => i.code)).toEqual(['staleSave'])
  })
  it('node class missing from object_info → missingNodes with id/type', () => {
    const f = saved()
    f.extra.studio87.api['99'] = { class_type: 'FancyNode', inputs: {} }
    f.extra.studio87.api['3'].inputs.lora_name = 'foo.safetensors'
    const r = checkWorkflow(f, objectInfo)
    expect(r.status).toBe('missingNodes')
    expect(r.issues).toContainEqual({
      code: 'missingNode',
      nodeId: '99',
      nodeType: 'FancyNode',
    })
    // lower-priority issues are still listed
    expect(r.issues.map((i) => i.code)).toContain('badValue')
  })
  it('combo value not in the list → ok + badValue warning with input/value', () => {
    const f = saved()
    f.extra.studio87.api['3'].inputs.lora_name = 'foo.safetensors'
    const r = checkWorkflow(f, objectInfo)
    // a warning: ComfyUI decides at run time (VALIDATE_INPUTS nodes skip the list)
    expect(r.status).toBe('ok')
    expect(hasWarnings(r)).toBe(true)
    expect(r.extra).toBeDefined()
    expect(r.issues).toEqual([
      {
        code: 'badValue',
        nodeId: '3',
        nodeType: 'LoraLoader',
        input: 'lora_name',
        value: 'foo.safetensors',
      },
    ])
  })
  it('inputs linked from the 87 input node are not value-checked', () => {
    const f = saved()
    // KSampler #7 sampler_name is a link → never a badValue even if the widget would be odd
    expect(Array.isArray(f.extra.studio87.api['7'].inputs.sampler_name)).toBe(
      true,
    )
    f.extra.studio87.api['1'].inputs.sampler = 'not-a-sampler'
    const r = checkWorkflow(f, objectInfo)
    expect(r.status).toBe('ok')
    expect(hasWarnings(r)).toBe(false)
  })
  it('new-style COMBO specs are checked too', () => {
    const oi = structuredClone(objectInfo)
    oi.LoraLoader.input.required!.lora_name = [
      'COMBO',
      { options: ['a.safetensors'] },
    ]
    const r = checkWorkflow(saved(), oi)
    expect(r.status).toBe('ok')
    expect(r.issues.map((i) => i.code)).toEqual(['badValue'])
  })
  it('offline (objectInfo null) + file ok → ok, offline', () => {
    const f = saved()
    f.extra.studio87.api['99'] = { class_type: 'FancyNode', inputs: {} }
    const r = checkWorkflow(f, null)
    expect(r).toMatchObject({ status: 'ok', offline: true, issues: [] })
  })
  it('offline still reports file problems', () => {
    const f = saved()
    delete f.extra.studio87
    expect(checkWorkflow(f, null)).toMatchObject({
      status: 'needsSave',
      offline: true,
    })
  })
})

describe('api helpers', () => {
  const api = () => saved().extra.studio87.api
  it('findInputNode / outputNodeIds', () => {
    expect(findInputNode(api())).toBe('1')
    expect(outputNodeIds(api())).toEqual(['10'])
    const two = api()
    two['50'] = two['1']
    expect(findInputNode(two)).toBeNull()
    expect(findInputNode({})).toBeNull()
  })
  it('connectedPins', () => {
    expect(connectedPins(api(), '1')).toContain('combined_prompt')
    expect(connectedPins(api(), '1')).not.toContain('prompt')
    expect(connectedPins(api(), '10')).toEqual([])
  })
})

describe('describeIssues', () => {
  it('Korean lines per spec §2.3', () => {
    expect(
      describeIssues([
        { code: 'noInput' },
        { code: 'noOutput' },
        { code: 'missingNode', nodeId: '12', nodeType: 'Foo' },
        {
          code: 'badValue',
          nodeId: '7',
          nodeType: 'LoraLoader',
          input: 'lora_name',
          value: 'foo.safetensors',
        },
        { code: 'missingFile' },
      ]),
    ).toEqual([
      '87 입력 노드 없음',
      '87 출력 노드 없음',
      'ComfyUI에 없는 노드: Foo (노드 #12)',
      '없는 값: LoraLoader #7 lora_name = foo.safetensors',
      '파일 없음',
    ])
  })

  it('save issues collapse to one line; multiple inputs', () => {
    expect(
      describeIssues([
        { code: 'notSaved' },
        { code: 'staleSave' },
        { code: 'multipleInputs' },
      ]),
    ).toEqual(['ComfyUI에서 열어 저장해 주세요', '87 입력 노드가 2개 이상'])
  })

  it('at most 5 lines + "외 N개"', () => {
    const issues = Array.from({ length: 8 }, (_, i) => ({
      code: 'missingNode' as const,
      nodeId: String(i),
      nodeType: `N${i}`,
    }))
    const lines = describeIssues(issues)
    expect(lines).toHaveLength(6)
    expect(lines[5]).toBe('외 3개')
  })
})

describe('checkWorkflow — hasLoraNode', () => {
  it('false without a 87 LoRA node', () => {
    expect(checkWorkflow(saved(), objectInfo).hasLoraNode).toBe(false)
    expect(checkWorkflow(load('Moss Anime.json'), objectInfo).hasLoraNode).toBe(false)
  })
  it('true with a 87 LoRA node in the runnable copy; status unaffected', () => {
    const f = saved()
    f.extra.studio87.api['99'] = {
      class_type: 'Studio87Lora',
      inputs: { model: ['4', 0], loras: '' },
    }
    const r = checkWorkflow(f, objectInfo)
    expect(r.hasLoraNode).toBe(true)
    expect(r.status).toBe('ok')
    expect(r.issues).toEqual([])
    expect(checkWorkflow(f, null).hasLoraNode).toBe(true)
  })
})

describe('checkWorkflow — hasRefNode', () => {
  it('false without a 87 Reference node', () => {
    const r = checkWorkflow(saved(), objectInfo)
    expect(r.hasRefNode).toBe(false)
    expect(r.refBackendHint).toBe('unknown')
  })
  it('detects Studio87Reference with backend hint and default adapter; status unaffected', () => {
    const f = saved()
    f.extra.studio87.api['98'] = {
      class_type: 'Studio87Reference',
      inputs: {
        model: ['4', 0],
        vae: ['4', 2],
        clip: ['4', 1],
        adapter: 'snapref_v3.safetensors',
        references: '',
      },
    }
    const r = checkWorkflow(f, objectInfo)
    expect(r.hasRefNode).toBe(true)
    expect(r.refBackendHint).toBe('anima')
    expect(r.refDefaultAdapter).toBe('snapref_v3.safetensors')
    expect(r.status).toBe('ok')
    expect(r.issues).toEqual([])
  })
})
