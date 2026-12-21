// Fake ComfyUI server for the ComfyUI engine smoke (scripts/smoke/comfy.mjs).
// No GPU, no Python: it answers the endpoints 87 Studio uses and records every
// /prompt body so the smoke can check what was sent.
//
// Usage:
//   node scripts/smoke/fake-comfy.mjs --port 8199 [--fail-validation] [--fail-exec]
//        [--log <file>] [--history-delay <ms>] [--images <n>]
//
// Endpoints
//   GET  /system_stats        { system: { comfyui_version: '0.47.0-fake' } }
//   GET  /object_info         fixture (87 nodes, KSampler, LoraLoader, EmptyImage, …)
//   POST /prompt              records the body (jsonl), validates COMBO values
//                             against /object_info (node_errors like ComfyUI);
//                             fail-validation → node_errors always
//   GET  /history/:id         {} until history-delay ms passed, then success with
//                             `studio87_images` on every Studio87Output node
//                             (fail-exec → status error + execution_error)
//   GET  /view                64×64 PNG (sharp gradient, colour from the filename)
//   GET  /queue               { queue_running: [[n, id, …]], queue_pending: [] }
//                             = prompts whose history isn't ready yet
//   POST /interrupt, /queue   recorded (type 'interrupt' / 'queue')
//   POST /__control           merge state: { down, failValidation, failExec,
//                             historyDelayMs, images, clearLog }; one-shot
//                             actions on every prompt still in flight:
//                             interruptExternal (stopped from ComfyUI's UI →
//                             history execution_interrupted), vanish (deleted
//                             from ComfyUI's queue → no history, not in /queue)
//   GET  /__state             state + counters
// While `down` is set every non-control request gets its socket destroyed
// (the client sees a connection error, like a stopped ComfyUI).
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const sharp = require('sharp')

const here = path.dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const arg = (name, def) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')
    ? argv[i + 1]
    : def
}
const PORT = Number(arg('--port', '8199'))
if (PORT === 8188) {
  console.error('fake-comfy: refusing port 8188 (the real ComfyUI)')
  process.exit(2)
}
const LOG = path.resolve(
  arg('--log', path.join(os.tmpdir(), 'fake-comfy-requests.jsonl')),
)
const OBJECT_INFO = JSON.parse(
  fs.readFileSync(
    path.join(here, '../../src/lib/__tests__/fixtures/comfy/object_info.json'),
    'utf8',
  ),
)

const state = {
  down: false,
  failValidation: argv.includes('--fail-validation'),
  failExec: argv.includes('--fail-exec'),
  historyDelayMs: Number(arg('--history-delay', '0')),
  images: Number(arg('--images', '1')),
}
const counters = { prompts: 0, interrupts: 0, views: 0 }
/** prompt_id → { at, outputs: string[], images, failExec, interrupted } */
const prompts = new Map()
let nextId = 1
fs.writeFileSync(LOG, '')

function record(entry) {
  fs.appendFileSync(LOG, JSON.stringify({ at: Date.now(), ...entry }) + '\n')
}

function send(res, status, body) {
  const data = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(data)
}

async function readBody(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    return {}
  }
}

function comboList(spec) {
  if (!Array.isArray(spec)) return null
  if (Array.isArray(spec[0])) return spec[0]
  if (spec[0] === 'COMBO' && Array.isArray(spec[1]?.options))
    return spec[1].options
  return null
}

/** ComfyUI-like validation: unknown class, value not in a COMBO list. */
function validate(prompt) {
  const errors = {}
  for (const [id, node] of Object.entries(prompt ?? {})) {
    const info = OBJECT_INFO[node.class_type]
    if (!info) {
      errors[id] = {
        class_type: node.class_type,
        errors: [
          {
            type: 'missing_node_type',
            message: `Node '${node.class_type}' not found`,
            details: '',
          },
        ],
      }
      continue
    }
    const specs = { ...info.input?.required, ...info.input?.optional }
    for (const [name, value] of Object.entries(node.inputs ?? {})) {
      if (Array.isArray(value)) continue // link
      const list = comboList(specs[name])
      if (list && !list.includes(value)) {
        ;(errors[id] ??= { class_type: node.class_type, errors: [] }).errors.push(
          {
            type: 'value_not_in_list',
            message: 'Value not in list',
            details: `${name}: '${value}' not in list`,
            extra_info: { input_name: name, received_value: value },
          },
        )
      }
    }
  }
  return errors
}

async function png(name) {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  const a = { r: h & 255, g: (h >> 8) & 255, b: (h >> 16) & 255 }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="rgb(${a.r},${a.g},${a.b})"/>
      <stop offset="1" stop-color="rgb(${255 - a.r},${255 - a.g},${255 - a.b})"/>
    </linearGradient></defs><rect width="64" height="64" fill="url(#g)"/></svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`)
  const p = url.pathname.replace(/^\/api(?=\/)/, '')
  try {
    if (p === '/__control' && req.method === 'POST') {
      const body = await readBody(req)
      if (body.clearLog) fs.writeFileSync(LOG, '')
      for (const pr of prompts.values()) {
        if (Date.now() - pr.at >= pr.delay || pr.interrupted || pr.vanished)
          continue // finished or already stopped
        if (body.interruptExternal) pr.interrupted = true
        else if (body.vanish) pr.vanished = true
      }
      if (body.interruptExternal || body.vanish)
        record({ type: 'control', body })
      for (const k of [
        'down',
        'failValidation',
        'failExec',
        'historyDelayMs',
        'images',
      ])
        if (k in body) state[k] = body[k]
      return send(res, 200, { ...state, ...counters })
    }
    if (p === '/__state') return send(res, 200, { ...state, ...counters, log: LOG, pid: process.pid })

    if (state.down) {
      req.socket.destroy()
      return
    }

    if (p === '/system_stats')
      return send(res, 200, {
        system: { os: 'nt', comfyui_version: '0.47.0-fake', python_version: '-' },
        devices: [],
      })
    if (p === '/object_info') return send(res, 200, OBJECT_INFO)

    if (p === '/snapref/adapters')
      return send(res, 200, {
        adapters: {
          'snapref_v3.safetensors': {
            modes: ['cs', 'char', 'style', 'duo'],
            style: true,
            duo: true,
          },
        },
        two_characters: ['cs', 'char', 'mix'],
      })

    if (p === '/snapref_moss/status')
      return send(res, 200, {
        matting: { ready: true },
        max_references: 4,
        adapters: ['snapref_moss_v1_pre1.safetensors'],
        adapter_folder: 'models/snapref_moss',
      })

    if (p === '/upload/image' && req.method === 'POST') {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const raw = Buffer.concat(chunks).toString('latin1')
      const fnMatch = /filename="([^"]+)"/.exec(raw)
      const subMatch = /name="subfolder"\r\n\r\n([^\r\n]+)/.exec(raw)
      const typeMatch = /name="type"\r\n\r\n([^\r\n]+)/.exec(raw)
      const name = fnMatch?.[1] ?? 'uploaded.png'
      const subfolder = subMatch?.[1] ?? ''
      const type = typeMatch?.[1] ?? 'temp'
      record({ type: 'upload', name, subfolder, imageType: type })
      return send(res, 200, { name, subfolder, type })
    }

    if (p === '/prompt' && req.method === 'POST') {
      const body = await readBody(req)
      counters.prompts++
      const prompt = body.prompt ?? {}
      let nodeErrors = validate(prompt)
      if (state.failValidation && Object.keys(nodeErrors).length === 0) {
        nodeErrors = {
          3: {
            class_type: 'LoraLoader',
            errors: [
              {
                type: 'value_not_in_list',
                message: 'Value not in list',
                details: '',
                extra_info: {
                  input_name: 'lora_name',
                  received_value: 'fake-missing.safetensors',
                },
              },
            ],
          },
        }
      }
      if (Object.keys(nodeErrors).length > 0) {
        record({ type: 'prompt', rejected: true, body })
        return send(res, 400, {
          error: {
            type: 'prompt_outputs_failed_validation',
            message: 'Prompt outputs failed validation',
            details: '',
          },
          node_errors: nodeErrors,
        })
      }
      const id = `fake-${nextId++}`
      prompts.set(id, {
        at: Date.now(),
        delay: state.historyDelayMs,
        images: state.images,
        failExec: state.failExec,
        outputs: Object.entries(prompt)
          .filter(([, n]) => n.class_type === 'Studio87Output')
          .map(([nid]) => nid),
        interrupted: false,
      })
      record({ type: 'prompt', promptId: id, body })
      return send(res, 200, { prompt_id: id, number: nextId, node_errors: {} })
    }

    const hm = p.match(/^\/history\/(.+)$/)
    if (hm && req.method === 'GET') {
      const id = decodeURIComponent(hm[1])
      const pr = prompts.get(id)
      if (!pr || pr.vanished) return send(res, 200, {})
      if (pr.interrupted)
        return send(res, 200, {
          [id]: {
            status: {
              status_str: 'error',
              completed: false,
              messages: [['execution_interrupted', { prompt_id: id }]],
            },
            outputs: {},
          },
        })
      if (Date.now() - pr.at < pr.delay) return send(res, 200, {})
      if (pr.failExec)
        return send(res, 200, {
          [id]: {
            status: {
              status_str: 'error',
              completed: false,
              messages: [
                [
                  'execution_error',
                  {
                    prompt_id: id,
                    node_id: '8',
                    node_type: 'KSampler',
                    exception_message: 'Fake execution failure',
                  },
                ],
              ],
            },
            outputs: {},
          },
        })
      const outputs = {}
      for (const nid of pr.outputs) {
        const list = []
        for (let n = 0; n < pr.images; n++)
          list.push({
            filename: `87studio_${id}_${nid}_${n}_.png`,
            subfolder: '',
            type: 'temp',
          })
        outputs[nid] = { studio87_images: list, images: list }
      }
      return send(res, 200, {
        [id]: {
          status: { status_str: 'success', completed: true, messages: [] },
          outputs,
        },
      })
    }

    if (p === '/view') {
      counters.views++
      const buf = await png(url.searchParams.get('filename') ?? 'x')
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(buf)
    }

    if (p === '/queue' && req.method === 'GET') {
      const running = []
      let n = 0
      for (const [id, pr] of prompts) {
        n++
        if (pr.vanished || pr.interrupted) continue
        if (Date.now() - pr.at >= pr.delay) continue // history ready = done
        running.push([n, id, {}, {}, pr.outputs])
      }
      return send(res, 200, { queue_running: running, queue_pending: [] })
    }

    if ((p === '/interrupt' || p === '/queue') && req.method === 'POST') {
      const body = await readBody(req)
      if (p === '/interrupt') {
        counters.interrupts++
        const pr = body.prompt_id ? prompts.get(body.prompt_id) : null
        if (pr) pr.interrupted = true
      }
      record({ type: p.slice(1), body })
      return send(res, 200, {})
    }

    send(res, 404, { error: `fake-comfy: ${req.method} ${p} not handled` })
  } catch (e) {
    send(res, 500, { error: String(e) })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake-comfy listening on http://127.0.0.1:${PORT} (log ${LOG})`)
})
