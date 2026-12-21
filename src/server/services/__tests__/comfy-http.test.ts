import http from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ComfyError,
  fetchViewAt,
  formatNodeErrors,
  historyImages,
  inQueueAt,
  loraMissingText,
  objectInfoAt,
  queuePromptAt,
  snapRefAdaptersAt,
  snapRefErrorText,
  snapRefMossStatusAt,
  systemStatsAt,
  uploadImageAt,
  waitForHistoryAt,
} from '../comfy-http'
import type { AddressInfo } from 'node:net'

/** A closed local port = ComfyUI not running */
async function closedUrl(): Promise<string> {
  const s = http.createServer()
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  const port = (s.address() as AddressInfo).port
  await new Promise<void>((r) => s.close(() => r()))
  return `http://127.0.0.1:${port}`
}

let server: http.Server
let url: string
const posted: Array<{ path: string; body: unknown }> = []
let historyCalls = 0

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      const u = new URL(req.url ?? '/', 'http://x')
      if (req.method === 'POST' && u.pathname !== '/upload/image')
        posted.push({ path: u.pathname, body: raw ? JSON.parse(raw) : null })
      if (u.pathname === '/upload/image' && req.method === 'POST') {
        const fn = /filename="([^"]+)"/.exec(raw)?.[1] ?? 'img.png'
        const sub = /name="subfolder"\r\n\r\n([^\r\n]+)/.exec(raw)?.[1] ?? ''
        const typ = /name="type"\r\n\r\n([^\r\n]+)/.exec(raw)?.[1] ?? 'temp'
        return send(200, { name: fn, subfolder: sub, type: typ })
      }
      if (u.pathname === '/snapref/adapters')
        return send(200, {
          adapters: { 'snapref_v3.safetensors': { style: true, duo: true } },
        })
      if (u.pathname === '/snapref_moss/status')
        return send(200, {
          adapters: ['snapref_moss_v1_pre1.safetensors'],
          max_references: 4,
          matting: { ready: true },
        })
      if (u.pathname === '/system_stats')
        return send(200, { system: { comfyui_version: '0.47.0' } })
      if (u.pathname === '/object_info')
        return send(200, { KSampler: { input: { required: {} } } })
      if (u.pathname === '/prompt') {
        const body = JSON.parse(raw)
        if (body.prompt.bad) {
          return send(400, {
            error: {
              type: 'prompt_outputs_failed_validation',
              message: 'Prompt outputs failed validation',
            },
            node_errors: {
              '7': {
                class_type: 'LoraLoader',
                errors: [
                  {
                    type: 'value_not_in_list',
                    message: 'Value not in list',
                    details: "lora_name: 'x.safetensors' not in [...]",
                    extra_info: {
                      input_name: 'lora_name',
                      received_value: 'x.safetensors',
                    },
                  },
                ],
              },
            },
          })
        }
        return send(200, {
          prompt_id: body.prompt.fail
            ? 'p-fail'
            : body.prompt.slow
              ? 'p-slow'
              : 'p-ok',
          number: 1,
          node_errors: {},
        })
      }
      if (u.pathname.startsWith('/history/')) {
        historyCalls++
        const id = decodeURIComponent(u.pathname.slice('/history/'.length))
        if (id === 'p-ok' && historyCalls >= 2)
          return send(200, {
            'p-ok': {
              status: { status_str: 'success', completed: true, messages: [] },
              outputs: {
                '10': {
                  studio87_images: [
                    {
                      filename: '87studio_00001_.png',
                      subfolder: '',
                      type: 'temp',
                    },
                  ],
                  images: [
                    {
                      filename: '87studio_00001_.png',
                      subfolder: '',
                      type: 'temp',
                    },
                  ],
                },
                '11': {
                  images: [
                    { filename: 'other.png', subfolder: '', type: 'output' },
                  ],
                },
              },
            },
          })
        if (id === 'p-int')
          return send(200, {
            'p-int': {
              status: {
                status_str: 'error',
                completed: false,
                messages: [
                  ['execution_start', {}],
                  ['execution_interrupted', { node_id: '8' }],
                ],
              },
              outputs: {},
            },
          })
        if (id === 'p-fail')
          return send(200, {
            'p-fail': {
              status: {
                status_str: 'error',
                completed: false,
                messages: [
                  ['execution_start', {}],
                  [
                    'execution_error',
                    {
                      node_id: '12',
                      node_type: 'KSampler',
                      exception_message: 'CUDA out of memory\n',
                    },
                  ],
                ],
              },
              outputs: {},
            },
          })
        return send(200, {})
      }
      if (u.pathname === '/view') {
        res.writeHead(200, { 'content-type': 'image/png' })
        return res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      }
      if (u.pathname === '/queue' && req.method === 'GET')
        return send(200, {
          queue_running: [[1, 'p-slow', {}, {}, []]],
          queue_pending: [[2, 'p-waiting', {}, {}, []]],
        })
      if (u.pathname === '/interrupt' || u.pathname === '/queue')
        return send(200, {})
      send(404, {})
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()))
})

describe('ComfyUI offline', () => {
  it('status/object_info → null, queue → connect error with the address', async () => {
    const off = await closedUrl()
    expect(await systemStatsAt(off)).toBeNull()
    expect(await objectInfoAt(off)).toBeNull()
    const err = await queuePromptAt(off, {}).catch((e) => e)
    expect(err).toBeInstanceOf(ComfyError)
    expect(err.kind).toBe('connect')
    expect(err.message).toBe(`ComfyUI에 연결할 수 없어요 (${off})`)
  })
})

describe('ComfyUI online', () => {
  it('system stats and object_info', async () => {
    expect(await systemStatsAt(url)).toEqual({ version: '0.47.0' })
    expect(await objectInfoAt(url)).toHaveProperty('KSampler')
  })
  it('queue → prompt id, client_id sent', async () => {
    const r = await queuePromptAt(url, { '1': { class_type: 'X', inputs: {} } })
    expect(r).toEqual({ promptId: 'p-ok' })
    expect(posted.at(-1)).toMatchObject({
      path: '/prompt',
      body: { client_id: '87studio' },
    })
    expect(posted.at(-1)?.body).not.toHaveProperty('extra_data')
  })
  it('workflow → extra_data.extra_pnginfo.workflow (like ComfyUI Run)', async () => {
    const workflow = { nodes: [{ id: 1 }], extra: { ds: {} } }
    await queuePromptAt(url, { '1': { class_type: 'X', inputs: {} } }, workflow)
    expect(posted.at(-1)?.body).toMatchObject({
      extra_data: { extra_pnginfo: { workflow } },
    })
  })
  it('node_errors → readable validation error', async () => {
    const err = await queuePromptAt(url, {
      bad: { class_type: 'X', inputs: {} },
    }).catch((e) => e)
    expect(err.kind).toBe('validation')
    expect(err.message).toBe(
      "노드 #7 LoraLoader: lora_name 'x.safetensors' 없음",
    )
  })
  it('history: waits until done, reads only studio87_images', async () => {
    historyCalls = 0
    const entry = await waitForHistoryAt(url, 'p-ok', 10_000, undefined, 10)
    expect(historyCalls).toBeGreaterThanOrEqual(2)
    expect(historyImages(entry, ['10', '11'])).toEqual([
      { filename: '87studio_00001_.png', subfolder: '', type: 'temp' },
    ])
    const bytes = await fetchViewAt(url, historyImages(entry, ['10'])[0])
    expect(bytes[1]).toBe(0x50)
  })
  it('execution_error → node + message', async () => {
    const err = await waitForHistoryAt(
      url,
      'p-fail',
      10_000,
      undefined,
      10,
    ).catch((e) => e)
    expect(err.kind).toBe('execution')
    expect(err.message).toBe('노드 #12 KSampler: CUDA out of memory')
  })
  it('missing LoRA (87 LoRA node) → readable text', () => {
    expect(
      loraMissingText(
        'LoRA not found: Moss\\MAnime\\Moss-画风-Blender3D渲染(nai5其八）V2.safetensors',
      ),
    ).toBe("로라 'Moss-画风-Blender3D渲染(nai5其八）V2'를 ComfyUI에서 찾을 수 없어요")
    expect(loraMissingText('CUDA out of memory')).toBeNull()
  })
  it('SnapRef errors, diagnostics, and /upload/image', async () => {
    expect(snapRefErrorText('SnapRef node not installed: SnapRefSimple')).toBe(
      'ComfyUI에 SnapRef(Anima) 커스텀 노드가 설치되어 있지 않아요',
    )
    expect(
      snapRefErrorText('SnapRef Moss node not installed: SnapRefMossAdvanced'),
    ).toBe('ComfyUI에 SnapRef Moss 커스텀 노드가 설치되어 있지 않아요')
    expect(snapRefErrorText('SnapRef Anima requires CLIP')).toBe(
      'Anima SnapRef를 쓰려면 87 Studio Reference 노드에 CLIP을 연결해 주세요',
    )
    expect(snapRefErrorText('SnapRef adapter not found: models/loras')).toBe(
      'SnapRef 어댑터 파일을 ComfyUI에서 찾을 수 없어요',
    )
    expect(snapRefErrorText('other error')).toBeNull()

    expect(await snapRefAdaptersAt(url)).toEqual({
      adapters: { 'snapref_v3.safetensors': { style: true, duo: true } },
    })
    expect(await snapRefMossStatusAt(url)).toMatchObject({
      adapters: ['snapref_moss_v1_pre1.safetensors'],
      max_references: 4,
    })
    expect(
      await uploadImageAt(url, {
        bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
        filename: 'ref_123.png',
        subfolder: '87studio_refs',
        type: 'temp',
      }),
    ).toEqual({
      name: 'ref_123.png',
      subfolder: '87studio_refs',
      type: 'temp',
    })
  })
  it('timeout → interrupt + timeout error', async () => {
    posted.length = 0
    const err = await waitForHistoryAt(url, 'p-slow', 30, undefined, 10).catch(
      (e) => e,
    )
    expect(err.kind).toBe('timeout')
    expect(posted.map((p) => p.path)).toContain('/interrupt')
    expect(posted.find((p) => p.path === '/interrupt')?.body).toEqual({
      prompt_id: 'p-slow',
    })
  })
  it('interrupted from ComfyUI → readable failure (not cancel)', async () => {
    const err = await waitForHistoryAt(
      url,
      'p-int',
      10_000,
      undefined,
      10,
    ).catch((e) => e)
    expect(err.kind).toBe('execution')
    expect(err.message).toBe('ComfyUI에서 실행이 중단됐어요')
  })
  it('interrupted while our own cancel is set → cancelled', async () => {
    const err = await waitForHistoryAt(
      url,
      'p-int',
      10_000,
      () => true,
      10,
    ).catch((e) => e)
    expect(err.kind).toBe('cancelled')
  })
  it('removed from the ComfyUI queue (no history) → vanished failure', async () => {
    const err = await waitForHistoryAt(
      url,
      'p-gone',
      10_000,
      undefined,
      5,
      3,
    ).catch((e) => e)
    expect(err.kind).toBe('execution')
    expect(err.message).toBe(
      'ComfyUI 대기열에서 이 작업이 사라졌어요 (ComfyUI에서 지운 것 같아요)',
    )
  })
  it('still queued (running/pending) → keeps waiting', async () => {
    for (const id of ['p-slow', 'p-waiting']) {
      const err = await waitForHistoryAt(url, id, 120, undefined, 5, 2).catch(
        (e) => e,
      )
      expect(err.kind).toBe('timeout')
    }
    expect(await inQueueAt(url, 'p-slow')).toBe(true)
    expect(await inQueueAt(url, 'p-gone')).toBe(false)
    expect(await inQueueAt(await closedUrl(), 'p-slow')).toBeNull()
  })
  it('cancel → interrupt + cancelled', async () => {
    const err = await waitForHistoryAt(
      url,
      'p-slow',
      10_000,
      () => true,
      10,
    ).catch((e) => e)
    expect(err.kind).toBe('cancelled')
  })
})

describe('formatNodeErrors', () => {
  it('first 3 + count; generic errors use message/details', () => {
    const ne = {
      '1': {
        class_type: 'A',
        errors: [{ type: 'x', message: 'Bad', details: 'd1' }],
      },
      '2': { class_type: 'B', errors: [{ type: 'x', message: 'M2' }] },
      '3': { class_type: 'C', errors: [{ type: 'x', message: 'M3' }] },
      '4': { class_type: 'D', errors: [{ type: 'x', message: 'M4' }] },
    }
    expect(formatNodeErrors(ne)).toBe(
      '노드 #1 A: Bad — d1; 노드 #2 B: M2; 노드 #3 C: M3 외 1개',
    )
    expect(formatNodeErrors({}, 'fallback')).toBe('fallback')
  })
})
