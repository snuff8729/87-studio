import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComfySnapshot } from '@/lib/comfy-types'

// comfy-workflows opens the DB on import; replace it with a stub
const { checkRegistered } = vi.hoisted(() => ({ checkRegistered: vi.fn() }))
vi.mock('../comfy-workflows', () => ({
  checkRegistered,
}))

const { attachComfySnapshot, describeNotReady, refreshComfySnapshot } =
  await import('../comfy-snapshot')

const snap = (over: Partial<ComfySnapshot> = {}): ComfySnapshot => ({
  workflowId: 3,
  uid: 'u-1',
  name: 'Moss',
  path: 'Moss.json',
  api: { '1': { class_type: 'Studio87Input', inputs: { steps: 20 } } },
  inputNodeId: '1',
  outputNodeIds: ['9'],
  connectedPins: ['prompt'],
  controls: [],
  ...over,
})

const ok = (s: ComfySnapshot, offline = false) => ({
  id: s.workflowId,
  name: s.name,
  path: s.path,
  status: 'ok',
  offline,
  issues: [],
  uncontrolledSeeds: 0,
  connectedPins: s.connectedPins,
  snapshot: s,
})

// block body: a function returned from beforeEach runs as teardown
beforeEach(() => {
  checkRegistered.mockReset()
})

describe('attachComfySnapshot', () => {
  it('NAI / no engine: returned unchanged, no check', async () => {
    const p = { model: 'nai-diffusion-4-5-full', steps: 28 }
    expect(await attachComfySnapshot(p)).toBe(p)
    expect(await attachComfySnapshot({ engine: 'nai' })).toEqual({
      engine: 'nai',
    })
    expect(checkRegistered).not.toHaveBeenCalled()
  })

  it('ok → adds `comfy` snapshot', async () => {
    checkRegistered.mockResolvedValue(ok(snap()))
    const out = await attachComfySnapshot({
      engine: 'comfyui',
      comfyWorkflowId: 3,
      steps: 22,
    })
    expect(checkRegistered).toHaveBeenCalledWith(3)
    expect(out).toEqual({
      engine: 'comfyui',
      comfyWorkflowId: 3,
      steps: 22,
      comfy: snap(),
    })
  })

  it('offline but file checks pass → still attached', async () => {
    checkRegistered.mockResolvedValue(ok(snap(), true))
    const out = await attachComfySnapshot({
      engine: 'comfyui',
      comfyWorkflowId: 3,
    })
    expect(out.comfy).toEqual(snap())
  })

  it('not ready → COMFY_WORKFLOW_NOT_READY with up to 5 issues', async () => {
    checkRegistered.mockResolvedValue({
      ...ok(snap()),
      status: 'needsSave',
      snapshot: undefined,
      issues: Array.from({ length: 7 }, () => ({ code: 'staleSave' })),
    })
    const err = await attachComfySnapshot({
      engine: 'comfyui',
      comfyWorkflowId: 3,
    }).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    const [head, json] = (err as Error).message.split(/:(.*)/s)
    expect(head).toBe('COMFY_WORKFLOW_NOT_READY')
    expect(JSON.parse(json)).toHaveLength(5)
  })

  it('no workflow chosen / unknown id → not ready (missingFile)', async () => {
    await expect(attachComfySnapshot({ engine: 'comfyui' })).rejects.toThrow(
      'COMFY_WORKFLOW_NOT_READY:[{"code":"missingFile"}]',
    )
    checkRegistered.mockImplementation(() => {
      throw new Error('WORKFLOW_NOT_FOUND')
    })
    await expect(
      attachComfySnapshot({ engine: 'comfyui', comfyWorkflowId: 99 }),
    ).rejects.toThrow('COMFY_WORKFLOW_NOT_READY:[{"code":"missingFile"}]')
  })
})

describe('refreshComfySnapshot', () => {
  it('NAI job → same JSON, unchanged, no check', async () => {
    const json = JSON.stringify({ model: 'nai-diffusion-4-5-full' })
    expect(await refreshComfySnapshot(json)).toEqual({ json, changed: false })
    expect(checkRegistered).not.toHaveBeenCalled()
  })

  it('workflow fixed and re-saved → job gets the latest copy', async () => {
    const old = snap()
    const fixed = snap({
      api: { '1': { class_type: 'Studio87Input', inputs: { steps: 30 } } },
    })
    checkRegistered.mockResolvedValue(ok(fixed))
    const json = JSON.stringify({
      engine: 'comfyui',
      comfyWorkflowId: 3,
      comfy: old,
    })
    const r = await refreshComfySnapshot(json)
    expect(r.changed).toBe(true)
    expect(JSON.parse(r.json)).toEqual({
      engine: 'comfyui',
      comfyWorkflowId: 3,
      comfy: fixed,
    })
  })

  it('uses the snapshot workflow id', async () => {
    checkRegistered.mockResolvedValue(ok(snap({ workflowId: 7 })))
    await refreshComfySnapshot(
      JSON.stringify({
        engine: 'comfyui',
        comfyWorkflowId: 3,
        comfy: snap({ workflowId: 7 }),
      }),
    )
    expect(checkRegistered).toHaveBeenCalledWith(7)
  })

  it('same workflow → unchanged JSON', async () => {
    checkRegistered.mockResolvedValue(ok(snap()))
    const json = JSON.stringify({
      engine: 'comfyui',
      comfyWorkflowId: 3,
      comfy: snap(),
    })
    expect(await refreshComfySnapshot(json)).toEqual({ json, changed: false })
  })

  it('not ready on retry → throws', async () => {
    checkRegistered.mockResolvedValue({
      ...ok(snap()),
      status: 'missingNodes',
      snapshot: undefined,
      issues: [{ code: 'missingNode', nodeId: '4', nodeType: 'Foo' }],
    })
    await expect(
      refreshComfySnapshot(
        JSON.stringify({
          engine: 'comfyui',
          comfyWorkflowId: 3,
          comfy: snap(),
        }),
      ),
    ).rejects.toThrow(/^COMFY_WORKFLOW_NOT_READY:\[\{"code":"missingNode"/)
  })
})

describe('describeNotReady', () => {
  it('turns the error into a Korean reason line', () => {
    expect(
      describeNotReady(
        'COMFY_WORKFLOW_NOT_READY:' +
          JSON.stringify([
            { code: 'staleSave' },
            { code: 'missingNode', nodeId: '12', nodeType: 'Foo' },
          ]),
      ),
    ).toBe(
      '워크플로를 실행할 수 없어요: ComfyUI에서 열어 저장해 주세요, ComfyUI에 없는 노드: Foo (노드 #12)',
    )
  })

  it('other messages pass through; broken JSON → generic line', () => {
    expect(describeNotReady('boom')).toBe('boom')
    expect(describeNotReady('COMFY_WORKFLOW_NOT_READY:{x')).toBe(
      '워크플로를 실행할 수 없어요',
    )
  })
})
