// Fake OpenAI-compatible LLM server for the Studio Agent smoke (no network,
// no real model). Streams scripted replies: text, reasoning (reasoning_content
// and <think> tags), tool calls with arguments split across chunks, usage.
//
//   node scripts/smoke/fake-llm.mjs --port 8299 [--log <file.jsonl>]
//
// Endpoints:
//   GET  /v1/models                → {data:[{id:'fake-model'},{id:'fake-model-pro'}]}
//   POST /v1/chat/completions      → streaming (SSE) or non-streaming JSON
//   POST /__control                → {failNext?: 'auth'|'context'|'network',
//                                     delayMs?: number, rejectEffort?: boolean,
//                                     vars?: object}
//                                     (failNext: the next streaming request;
//                                     delayMs: every response; rejectEffort:
//                                     while on, any request carrying
//                                     reasoning_effort gets a 400 naming it)
//   GET  /__state                  → {requests, control}
//   GET  /__requests?since=N       → {requests, bodies} (chat bodies after the
//                                     Nth request, last 200 kept in memory)
//
// Scenarios also include `sql-tag` (a query using prompt_has_tag) and the
// phase-2 write scenarios `w-*` (update/delete/plan/style/quick/reserve),
// whose tool arguments come from `vars` (ids read from the DB by the smoke,
// merged by `POST /__control {vars}`), and the generic `call` scenario: one
// call of `vars.tool` with `vars.args`, then the text "done".
// Scenario: the first `[[s:<name>]]` marker of the turn — the LAST user message
// that contains a marker — picks the script; the step = number of assistant
// messages after that user message (one per tool round). Without a marker the
// `text` scenario runs. Non-streaming requests (titles / compaction summaries)
// answer `Fake title` / `Fake summary`; a request offering a `ping` tool gets a
// ping tool call (connection test).
//
// Every request body is appended as one JSON line to the log (default: OS temp
// folder, keep it OUT of the repo — vite reloads on repo file changes).
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : def
}
const PORT = Number(arg('port', '8299'))
const LOG = arg('log', path.join(os.tmpdir(), 'fake-llm.jsonl'))

const control = { failNext: null, delayMs: 0, rejectEffort: false, vars: {} }
/** One tool call whose arguments are built from `control.vars`. */
const call = (name, build) => () => [
  [name, JSON.stringify(build(control.vars))],
]
let requests = 0
/** [n, body] of recent chat requests (for the smoke to inspect). */
const recent = []

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Each scenario = array of responses (one per tool round); a response = steps. */
const SCENARIOS = {
  text: [[{ t: 'Hello from the **fake** LLM. Nothing to do here.' }]],
  think: [
    [
      { r: 'The user wants a short answer. ' },
      { r: 'I will reply briefly.' },
      { t: '<think>double-checking</think>Here is the answer.' },
    ],
  ],
  tools: [
    [{ tc: [['get_current_screen', '{}']] }],
    [
      {
        tc: (req) => [
          ['get_project', JSON.stringify({ projectId: screenProject(req) })],
        ],
      },
    ],
    [{ t: 'I read the screen and the project. Done.' }],
  ],
  'bad-json': [
    [{ tc: [['get_project', '{"projectId":']] }],
    [{ t: 'The first call had broken arguments; recovered.' }],
  ],
  images: [
    [{ tc: [['view_images', '{"latest":2}']] }],
    [{ t: 'I looked at the two newest images.' }],
  ],
  'sql-settings': [
    [{ tc: [['query', '{"sql":"select key, value from settings"}']] }],
    [{ t: 'The settings table is not readable.' }],
  ],
  sql: [
    [
      {
        tc: [
          [
            'query',
            '{"sql":"select id, name from projects order by id limit 3"}',
          ],
        ],
      },
    ],
    [{ t: 'Listed the first projects.' }],
  ],
  'sql-tag': [
    [
      {
        tc: [
          [
            'query',
            JSON.stringify({
              sql: "select count(*) as n from generated_images where prompt_has_tag(metadata, '1girl') = 1",
            }),
          ],
        ],
      },
    ],
    [{ t: 'Counted the 1girl images.' }],
  ],
  slow: [
    Array.from({ length: 10 }, (_, i) => ({
      t: `slow part ${i + 1}. `,
      delay: 500,
    })),
  ],
  long: [[{ t: 'A long conversation so far.', usage: 0.85 * 128000 }]],

  // ── phase 2: writes (args from control.vars) ──
  'w-prompt': [
    [
      {
        tc: call('update_project', (v) => ({
          projectId: v.pid,
          generalPrompt: v.prompt,
        })),
      },
    ],
    [{ t: 'Updated the project prompt.' }],
  ],
  'w-delete': [
    [{ tc: call('delete_scene', (v) => ({ sceneIds: [v.delScene] })) }],
    [{ t: 'Handled the scene deletion.' }],
  ],
  'w-two': [
    [
      {
        tc: () => [
          [
            'delete_character',
            JSON.stringify({ characterId: control.vars.delChar }),
          ],
          [
            'update_character',
            JSON.stringify({
              characterId: control.vars.updChar,
              charPrompt: control.vars.charPrompt,
            }),
          ],
        ],
      },
    ],
    [{ t: 'Deleted one character and updated the other.' }],
  ],
  'w-plan': [
    [
      {
        tc: call('propose_plan', () => ({
          summary: 'Add **Back** and **Side** views to the Blazer.',
          steps: [
            {
              kind: 'library',
              target: 'Outfit item "Blazer"',
              description: 'Add a Back fragment and a Side fragment.',
            },
          ],
        })),
      },
    ],
    [
      {
        tc: call('add_fragments', () => ({
          owner: { itemName: 'Blazer' },
          fragments: [
            { text: 'blazer, from behind', conditions: { View: ['Back'] } },
            { text: 'blazer, side view', conditions: { View: ['Side'] } },
          ],
        })),
      },
    ],
    [{ t: 'Added the two fragments.' }],
  ],
  'w-bad-kind': [
    [
      {
        tc: call('propose_plan', () => ({
          summary: 'Library only.',
          steps: [
            {
              kind: 'library',
              target: 'Outfit item "Blazer"',
              description: 'Tidy the fragments.',
            },
          ],
        })),
      },
    ],
    [
      {
        tc: call('update_project', (v) => ({
          projectId: v.pid,
          generalPrompt: 'not in the plan',
        })),
      },
    ],
    [{ t: 'That change was outside the plan.' }],
  ],
  'w-style': [
    [{ tc: call('get_project', (v) => ({ projectId: v.pid })) }],
    [
      {
        tc: call('create_style', (v) => ({
          name: v.styleName,
          engine: v.styleEngine ?? 'nai',
          prompt: v.stylePrompt,
          negative: v.styleNegative,
          params: v.styleParams,
        })),
      },
    ],
    [
      {
        tc: () => [
          [
            'set_project_style',
            JSON.stringify({
              projectId: control.vars.pid,
              mode: 'single',
              styles: [control.vars.styleName],
            }),
          ],
          [
            'update_project',
            JSON.stringify({
              projectId: control.vars.pid,
              generalPrompt: control.vars.promptNoStyle,
            }),
          ],
        ],
      },
    ],
    [{ t: 'Saved the style and switched the project to it.' }],
  ],
  'w-quick': [
    [
      {
        tc: () => [
          [
            'quick_update',
            JSON.stringify({ generalPrompt: control.vars.quickPrompt }),
          ],
          [
            'quick_add_character',
            JSON.stringify({
              name: control.vars.quickChar,
              prompt: 'quick agent character',
            }),
          ],
        ],
      },
    ],
    [{ t: 'Updated Quick Generate.' }],
  ],
  'w-reserve': [
    [
      {
        tc: call('set_reserve_counts', (v) => ({
          projectId: v.pid,
          counts: { [String(v.reserveScene)]: 3 },
          defaultCount: 2,
        })),
      },
    ],
    [{ t: 'Set the reserve counts.' }],
  ],
  // Generic: one call of `vars.tool` with `vars.args`, then "done"
  call: [
    [
      {
        tc: () => [
          [String(control.vars.tool), JSON.stringify(control.vars.args ?? {})],
        ],
      },
    ],
    [{ t: 'done' }],
  ],
}

function textOf(m) {
  if (typeof m?.content === 'string') return m.content
  if (Array.isArray(m?.content))
    return m.content.map((p) => (p.type === 'text' ? p.text : '')).join(' ')
  return ''
}

/** projectId from the last get_current_screen tool result (fallback 1). */
function screenProject(req) {
  for (let i = req.messages.length - 1; i >= 0; i--) {
    const m = req.messages[i]
    if (m.role !== 'tool') continue
    try {
      const j = JSON.parse(textOf(m))
      if (j && Number.isInteger(j.projectId)) return j.projectId
    } catch {
      /* not JSON */
    }
  }
  return 1
}

function pickScenario(req) {
  const msgs = req.messages ?? []
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role !== 'user') continue
    const m = /\[\[s:([\w-]+)\]\]/.exec(textOf(msgs[i]))
    if (!m) continue
    const round = msgs.slice(i + 1).filter((x) => x.role === 'assistant').length
    return { name: m[1], round }
  }
  return { name: 'text', round: 0 }
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function streamReply(req, res) {
  const { name, round } = pickScenario(req)
  const script = SCENARIOS[name] ?? SCENARIOS.text
  const steps = script[Math.min(round, script.length - 1)]
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  let closed = false
  res.on('close', () => {
    closed = true
  })
  const send = (d) => {
    if (!closed) res.write(`data: ${JSON.stringify(d)}\n\n`)
  }
  const chunk = (delta, finish = null) =>
    send({
      id: 'fake',
      object: 'chat.completion.chunk',
      model: req.model,
      choices: [{ index: 0, delta, finish_reason: finish }],
    })
  let usage = null
  let calls = false
  chunk({ role: 'assistant' })
  for (const st of steps) {
    if (closed) return
    if (st.delay) await sleep(st.delay)
    if (st.r) {
      for (const part of st.r.match(/.{1,6}/gs))
        chunk({ reasoning_content: part })
    }
    if (st.t) {
      for (const part of st.t.match(/.{1,5}/gs)) {
        chunk({ content: part })
        await sleep(15)
      }
    }
    if (st.tc) {
      calls = true
      const list = typeof st.tc === 'function' ? st.tc(req) : st.tc
      list.forEach(([fn, args], i) => {
        const cut = Math.min(5, args.length)
        chunk({
          tool_calls: [
            {
              index: i,
              id: `call_${requests}_${i}`,
              type: 'function',
              function: { name: fn, arguments: args.slice(0, cut) },
            },
          ],
        })
        chunk({
          tool_calls: [{ index: i, function: { arguments: args.slice(cut) } }],
        })
      })
    }
    if (st.usage) usage = Math.round(st.usage)
  }
  chunk({}, calls ? 'tool_calls' : 'stop')
  if (req.stream_options?.include_usage) {
    const chars = JSON.stringify(req.messages).length
    send({
      id: 'fake',
      object: 'chat.completion.chunk',
      choices: [],
      usage: {
        prompt_tokens: usage ?? Math.ceil(chars / 4),
        completion_tokens: 40,
        total_tokens: (usage ?? Math.ceil(chars / 4)) + 40,
      },
    })
  }
  if (!closed) res.end('data: [DONE]\n\n')
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  let body = ''
  for await (const c of req) body += c

  if (url.pathname === '/__control' && req.method === 'POST') {
    const patch = JSON.parse(body || '{}')
    if (patch.vars) patch.vars = { ...control.vars, ...patch.vars }
    Object.assign(control, patch)
    return json(res, 200, control)
  }
  if (url.pathname === '/__state') return json(res, 200, { requests, control })
  if (url.pathname === '/__requests') {
    const since = Number(url.searchParams.get('since') ?? 0)
    return json(res, 200, {
      requests,
      bodies: recent.filter(([n]) => n > since).map(([, b]) => b),
    })
  }
  if (url.pathname.endsWith('/models') && req.method === 'GET') {
    return json(res, 200, {
      object: 'list',
      data: [
        { id: 'fake-model', object: 'model' },
        { id: 'fake-model-pro', object: 'model' },
      ],
    })
  }
  if (!url.pathname.endsWith('/chat/completions') || req.method !== 'POST') {
    return json(res, 404, { error: { message: 'not found' } })
  }

  requests++
  let j
  try {
    j = JSON.parse(body || '{}')
  } catch {
    return json(res, 400, { error: { message: 'bad json' } })
  }
  recent.push([requests, j])
  if (recent.length > 200) recent.shift()
  try {
    fs.appendFileSync(LOG, JSON.stringify(j) + '\n')
  } catch {
    /* log is best-effort */
  }
  if (control.delayMs) await sleep(control.delayMs)
  if (control.rejectEffort && 'reasoning_effort' in j) {
    return json(res, 400, {
      error: {
        message:
          'Unrecognized request argument supplied: reasoning_effort (fake)',
      },
    })
  }

  if (!j.stream) {
    const offersPing = (j.tools ?? []).some((t) => t.function?.name === 'ping')
    if (offersPing) {
      return json(res, 200, {
        choices: [
          {
            index: 0,
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'ping_1',
                  type: 'function',
                  function: { name: 'ping', arguments: '{}' },
                },
              ],
            },
          },
        ],
      })
    }
    const first = textOf((j.messages ?? [])[0])
    const content = /^Write a short title/.test(first)
      ? 'Fake title'
      : 'Fake summary'
    return json(res, 200, {
      choices: [
        {
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content },
        },
      ],
      usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
    })
  }

  const fail = control.failNext
  if (fail) {
    control.failNext = null
    if (fail === 'auth')
      return json(res, 401, { error: { message: 'Invalid API key (fake)' } })
    if (fail === 'context')
      return json(res, 400, {
        error: {
          message:
            "This model's maximum context length is 128000 tokens (fake)",
        },
      })
    if (fail === 'network') {
      req.socket.destroy()
      return
    }
  }
  await streamReply(j, res)
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`fake-llm listening on http://127.0.0.1:${PORT}/v1 (log: ${LOG})`)
})
