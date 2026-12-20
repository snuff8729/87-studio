import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LlmEvent } from '../llm-client'
import type { ChatMessage } from '@/lib/agent/openai-types'

await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  process.env.STUDIO_DATA_DIR = mkdtempSync(join(tmpdir(), 'agent-runner-'))
})

vi.mock('../../../db', async () => {
  const Database = (await import('better-sqlite3')).default
  const { drizzle } = await import('drizzle-orm/better-sqlite3')
  const { migrate } = await import('drizzle-orm/better-sqlite3/migrator')
  const schema = await import('../../../db/schema')
  const sqlite = new Database(':memory:')
  sqlite.pragma('foreign_keys = ON')
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: 'src/server/db/migrations' })
  return { db }
})

vi.mock('../tools/read-tools', () => ({
  READ_TOOLS: [
    {
      name: 'echo',
      grade: 'read',
      description: 'echo',
      parameters: { type: 'object', properties: {} },
      run: async (args: unknown) => ({
        llmText: JSON.stringify({ echo: args }),
        ui: { type: 'text', text: 'echo' },
      }),
    },
  ],
}))

const fx = vi.hoisted(() => ({
  applied: [] as Array<{ name: string; args: unknown }>,
  irreversible: false,
  summary: '',
  /** preview grades the call as a cost */
  cost: false,
}))

vi.mock('../tools/write-tools', () => {
  const mk = (
    name: string,
    grade: 'write' | 'delete',
    planKind: 'project' | 'scene' | 'library',
  ) => ({
    name,
    grade,
    planKind,
    description: name,
    parameters: { type: 'object', properties: {} },
    preview: async () => ({
      display: {
        verb: grade === 'delete' ? 'delete' : 'update',
        target: name,
        summary: fx.summary,
      },
      ui: { type: 'text', text: `preview ${name}` },
      irreversible: fx.irreversible,
      ...(fx.irreversible && { irreversibleReason: 'gone for good' }),
      ...(fx.cost && { grade: 'cost' }),
    }),
    apply: async (args: unknown) => {
      fx.applied.push({ name, args })
      return {
        llmText: `${name} ok`,
        ui: { type: 'text', text: `${name} done` },
        changes: [
          {
            targetType: 'project',
            targetId: '1',
            targetLabel: 'P',
            op: 'update',
            before: { a: 1 },
            after: { a: 2 },
            undoable: true,
          },
        ],
      }
    },
  })
  return {
    WRITE_TOOLS: [
      mk('fake_update', 'write', 'project'),
      mk('fake_delete', 'delete', 'scene'),
      mk('fake_library', 'write', 'library'),
    ],
  }
})

const { writeAgentSetting } = await import('../config')
const store = await import('../store')
const runner = await import('../runner')
const { LlmError } = await import('@/lib/agent/sse')

type Round =
  | Array<LlmEvent>
  | ((signal?: AbortSignal) => AsyncGenerator<LlmEvent>)
  | Error

let rounds: Array<Round> = []
let requests: Array<Array<ChatMessage>> = []
let toolLists: Array<Array<string>> = []
let completions: Array<string> = []

function fakeLlm() {
  runner.__setLlmForTests({
    streamChat: async function* ({ messages, signal, tools }) {
      requests.push(messages)
      toolLists.push(tools.map((t) => t.function.name))
      const r = rounds.shift() ?? [{ type: 'text', delta: 'default' }]
      if (r instanceof Error) throw r
      if (typeof r === 'function') {
        yield* r(signal)
        return
      }
      for (const ev of r) yield ev
      yield { type: 'done', finishReason: 'stop' }
    },
    // eslint-disable-next-line @typescript-eslint/require-await
    completeChat: async ({ messages }) => {
      const c = messages[0].content
      completions.push(typeof c === 'string' ? c : '')
      return typeof c === 'string' && c.startsWith('Summarize')
        ? 'Fake summary'
        : 'Fake title'
    },
  })
}

beforeAll(() => {
  writeAgentSetting('agent_base_url', 'http://fake/v1')
  writeAgentSetting('agent_model', 'fake-model')
})

beforeEach(() => {
  rounds = []
  requests = []
  toolLists = []
  completions = []
  fx.applied = []
  fx.irreversible = false
  fx.summary = ''
  fakeLlm()
})

const text = (t: string): Array<LlmEvent> => [{ type: 'text', delta: t }]

async function send(sessionId: number, t: string) {
  await runner.sendMessage(sessionId, { text: t, attachments: [] })
  await runner.whenIdle(sessionId)
}

describe('runner', () => {
  it('runs a text-only turn', async () => {
    const s = store.createSession()
    rounds = [
      [{ type: 'reasoning', delta: 'hmm' }, ...text('Hel'), ...text('lo')],
    ]
    await send(s.id, 'hi')
    const items = store.listItems(s.id)
    expect(items.map((i) => [i.kind, i.status])).toEqual([
      ['user', 'done'],
      ['reasoning', 'done'],
      ['assistant', 'done'],
    ])
    expect(items[2].payload).toEqual({ text: 'Hello' })
    expect(store.getSession(s.id)?.status).toBe('idle')
    await vi.waitFor(() =>
      expect(store.getSession(s.id)?.title).toBe('Fake title'),
    )
  })

  it('reports invalid tool JSON to the model and continues', async () => {
    const s = store.createSession()
    rounds = [
      [
        {
          type: 'tool_calls',
          calls: [{ id: 'c1', name: 'echo', argsRaw: '{bad' }],
        },
      ],
      [
        {
          type: 'tool_calls',
          calls: [
            { id: 'c2', name: 'nope', argsRaw: '{}' },
            { id: 'c3', name: 'echo', argsRaw: '{"a":1}' },
          ],
        },
      ],
      text('ok'),
    ]
    await send(s.id, 'go')
    const tools = store.listItems(s.id).filter((i) => i.kind === 'tool')
    expect(tools.map((t) => t.status)).toEqual(['error', 'error', 'done'])
    const second = requests[1]
    const toolMsg = second.find((m) => m.role === 'tool')
    expect(toolMsg && toolMsg.content).toContain('Invalid JSON')
    const third = requests[2]
    expect(JSON.stringify(third)).toContain('Unknown tool')
    expect(JSON.stringify(third)).toContain('{\\"echo\\":{\\"a\\":1}}')
    expect(store.getSession(s.id)?.status).toBe('idle')
  })

  it('turns an auth error into a notice', async () => {
    const s = store.createSession()
    rounds = [new LlmError('auth', 401, 'bad key')]
    await send(s.id, 'hi')
    const items = store.listItems(s.id)
    const n = items.find((i) => i.kind === 'notice')
    expect(n?.payload).toMatchObject({
      level: 'error',
      code: 'auth',
      retryUserSeq: 1,
    })
    expect(store.getSession(s.id)?.status).toBe('error')

    rounds = [text('recovered')]
    runner.retryTurn(s.id, 1)
    await runner.whenIdle(s.id)
    expect(store.getSession(s.id)?.status).toBe('idle')
    expect(store.listItems(s.id).at(-1)?.payload).toEqual({ text: 'recovered' })
  })

  it('compacts once and retries on a context error', async () => {
    const s = store.createSession()
    for (const t of ['one', 'two', 'three']) {
      rounds = [text(`re ${t}`)]
      await send(s.id, t)
    }
    completions = []
    const before = requests.length
    rounds = [
      new LlmError('context', 400, 'maximum context length'),
      text('fine'),
    ]
    await send(s.id, 'four')
    expect(requests.length - before).toBe(2)
    expect(completions.filter((c) => c.startsWith('Summarize'))).toHaveLength(1)
    const session = store.getSession(s.id)!
    expect(session.summary).toBe('Fake summary')
    expect(session.compactedThroughSeq).toBeGreaterThan(0)
    const divider = store.listItems(s.id).find((i) => i.kind === 'divider')
    expect(divider?.payload).toEqual({ kind: 'compact-auto' })
    const retry = requests.at(-1)!
    expect(retry[0].role).toBe('system')
    expect(retry[0].content).toContain('Fake summary')
    expect(retry[1].role).toBe('user')
    expect(JSON.stringify(retry)).not.toContain('"one"')
    expect(session.status).toBe('idle')
  })

  it('queues a message sent while running and sends it afterwards', async () => {
    const s = store.createSession()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    rounds = [
      async function* () {
        yield { type: 'text', delta: 'working' }
        await gate
        yield { type: 'done', finishReason: 'stop' }
      },
      text('second reply'),
    ]
    await runner.sendMessage(s.id, { text: 'first', attachments: [] })
    await vi.waitFor(() => expect(runner.isRunning(s.id)).toBe(true))
    await runner.sendMessage(s.id, { text: 'second', attachments: [] })
    expect(store.getSession(s.id)?.queued.map((q) => q.text)).toEqual([
      'second',
    ])
    release()
    await runner.whenIdle(s.id)
    const users = store.listItems(s.id).filter((i) => i.kind === 'user')
    expect(users.map((u) => (u.payload as { text: string }).text)).toEqual([
      'first',
      'second',
    ])
    expect(store.getSession(s.id)?.queued).toEqual([])
    expect(store.listItems(s.id).at(-1)?.payload).toEqual({
      text: 'second reply',
    })
  })

  it('stop cancels the running item and leaves the session idle', async () => {
    const s = store.createSession()
    rounds = [
      async function* (signal?: AbortSignal) {
        yield { type: 'text', delta: 'partial' }
        await new Promise((_, reject) =>
          signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          ),
        )
      },
    ]
    await runner.sendMessage(s.id, { text: 'go', attachments: [] })
    await vi.waitFor(() =>
      expect(store.listItems(s.id).some((i) => i.kind === 'assistant')).toBe(
        true,
      ),
    )
    runner.stopTurn(s.id)
    await runner.whenIdle(s.id)
    const a = store.listItems(s.id).find((i) => i.kind === 'assistant')
    expect(a?.status).toBe('canceled')
    expect(store.getSession(s.id)?.status).toBe('idle')
  })

  it('marks running sessions interrupted on recovery', () => {
    const s = store.createSession()
    store.appendItem(s.id, 'user', { text: 'x', attachments: [] })
    const a = store.appendItem(s.id, 'assistant', { text: 'half' }, 'running')
    store.updateSession(s.id, { status: 'running' })
    runner.recoverAgentSessions()
    expect(store.getSession(s.id)?.status).toBe('interrupted')
    const items = store.listItems(s.id)
    expect(items.find((i) => i.id === a.id)?.status).toBe('canceled')
    expect(items.some((i) => i.kind === 'divider')).toBe(true)
    expect(items.find((i) => i.kind === 'notice')?.payload).toMatchObject({
      code: 'interrupted',
      retryUserSeq: 1,
    })
  })

  it('deleting a running session drops its queue and starts nothing', async () => {
    const s = store.createSession()
    const gate = () =>
      async function* (signal?: AbortSignal) {
        yield { type: 'text', delta: 'working' } as LlmEvent
        await new Promise<void>((r) =>
          signal?.addEventListener('abort', () => r()),
        )
      }
    rounds = [gate(), text('should not run'), text('nor this')]
    await runner.sendMessage(s.id, { text: 'first', attachments: [] })
    await vi.waitFor(() => expect(runner.isRunning(s.id)).toBe(true))
    await runner.sendMessage(s.id, { text: 'q1', attachments: [] })
    await runner.sendMessage(s.id, { text: 'q2', attachments: [] })
    await runner.deleteAgentSessionNow(s.id)
    expect(store.getSession(s.id)).toBeNull()
    expect(runner.isRunning(s.id)).toBe(false)
    expect(requests).toHaveLength(1)
    await expect(
      runner.sendMessage(s.id, { text: 'late', attachments: [] }),
    ).rejects.toThrow()
  })

  it('refuses a stale retry once a newer message exists', async () => {
    const s = store.createSession()
    rounds = [new LlmError('auth', 401, 'bad key')]
    await send(s.id, 'one')
    expect(store.getSession(s.id)?.status).toBe('error')
    rounds = [text('two reply')]
    await send(s.id, 'two')
    const before = requests.length
    expect(runner.retryTurn(s.id, 1)).toBe(false)
    expect(requests.length).toBe(before)
    // The latest message can still be retried after its own error
    rounds = [new LlmError('auth', 401, 'bad key')]
    await send(s.id, 'three')
    const three = store
      .listItems(s.id)
      .filter((i) => i.kind === 'user')
      .at(-1)!
    rounds = [text('ok now')]
    expect(runner.retryTurn(s.id, three.seq)).toBe(true)
    await runner.whenIdle(s.id)
    expect(store.getSession(s.id)?.status).toBe('idle')
  })

  it('manual compaction runs like a turn and queues messages sent meanwhile', async () => {
    const s = store.createSession()
    for (const t of ['a', 'b', 'c']) {
      rounds = [text(`re ${t}`)]
      await send(s.id, t)
    }
    let release!: (v: string) => void
    runner.__setLlmForTests({
      streamChat: async function* ({ messages }) {
        requests.push(messages)
        yield { type: 'text', delta: 'after compaction' }
        yield { type: 'done', finishReason: 'stop' }
      },
      completeChat: ({ messages }) => {
        const c = messages[0].content
        if (typeof c === 'string' && c.startsWith('Summarize')) {
          return new Promise<string>((r) => (release = r))
        }
        return Promise.resolve('Fake title')
      },
    })
    const done = runner.compactSession(s.id)
    await vi.waitFor(() => expect(runner.isRunning(s.id)).toBe(true))
    expect(store.getSession(s.id)?.status).toBe('running')
    // A second /compact while busy is refused
    expect(await runner.compactSession(s.id)).toBe(false)
    await runner.sendMessage(s.id, { text: 'during', attachments: [] })
    expect(store.getSession(s.id)?.queued.map((q) => q.text)).toEqual([
      'during',
    ])
    const through = store.getSession(s.id)!.compactedThroughSeq
    release('Fake summary')
    expect(await done).toBe(true)
    await runner.whenIdle(s.id)
    const after = store.getSession(s.id)!
    expect(after.compactedThroughSeq).toBeGreaterThan(through)
    expect(after.queued).toEqual([])
    expect(
      store
        .listItems(s.id)
        .some((i) => i.kind === 'user' && i.payload.text === 'during'),
    ).toBe(true)
    expect(after.status).toBe('idle')
  })

  it('never deletes outside the attachments folder', () => {
    expect(() => store.sessionAttachmentDir(Number('..'))).toThrow()
    expect(() => store.sessionAttachmentDir(-1)).toThrow()
    expect(() => store.sessionAttachmentDir(1.5)).toThrow()
    expect(() => store.deleteSession('..' as unknown as number)).toThrow()
    expect(store.sessionAttachmentDir(7)).toMatch(/agent-attachments[\\/]7$/)
  })
})

// ─── phase 2: approvals, suspension, plan mode ─────────────────────────────

const calls = (
  ...list: Array<[string, string, Record<string, unknown>?]>
): Array<LlmEvent> => [
  {
    type: 'tool_calls',
    calls: list.map(([id, name, args]) => ({
      id,
      name,
      argsRaw: JSON.stringify(args ?? {}),
    })),
  },
]

function session(mode: 'plan' | 'confirm-all' | 'confirm-risky' | 'auto') {
  const s = store.createSession()
  store.updateSession(s.id, { mode })
  return s
}

const tools = (id: number) =>
  store.listItems(id).filter((i) => i.kind === 'tool')

function toolMsg(req: Array<ChatMessage>, callId: string): string {
  const m = req.find((x) => x.role === 'tool' && x.tool_call_id === callId)
  return m && typeof m.content === 'string' ? m.content : ''
}

describe('runner approvals', () => {
  it('a write call graded as a cost by its preview asks in confirm-risky', async () => {
    fx.cost = true
    try {
      const s = session('confirm-risky')
      rounds = [calls(['c1', 'fake_update']), text('after')]
      await send(s.id, 're-encode it')
      const [t1] = tools(s.id)
      expect(t1.status).toBe('awaiting')
      expect(t1.payload).toMatchObject({ grade: 'cost' })
      expect(fx.applied).toEqual([])
      expect(runner.rejectToolCall(s.id, t1.id)).toBe(true)
      await runner.whenIdle(s.id)
    } finally {
      fx.cost = false
    }
  })

  it('suspends on a delete in confirm-risky, applies once on approve and continues', async () => {
    const s = session('confirm-risky')
    rounds = [calls(['c1', 'fake_delete']), text('after delete')]
    await send(s.id, 'delete it')
    const [t1] = tools(s.id)
    expect(t1.status).toBe('awaiting')
    expect(t1.payload).toMatchObject({
      approval: { preview: { display: { verb: 'delete' } } },
    })
    expect(store.getSession(s.id)).toMatchObject({
      status: 'needs-input',
      pendingApprovals: 1,
    })
    expect(fx.applied).toEqual([])
    expect(requests).toHaveLength(1)

    expect(runner.approveToolCall(s.id, t1.id)).toBe(true)
    // A second click is a no-op
    expect(runner.approveToolCall(s.id, t1.id)).toBe(false)
    await runner.whenIdle(s.id)
    expect(fx.applied.map((a) => a.name)).toEqual(['fake_delete'])
    const done = tools(s.id)[0]
    expect(done.status).toBe('done')
    expect(done.payload).toMatchObject({ result: 'fake_delete ok' })
    expect((done.payload as { changes?: Array<number> }).changes).toHaveLength(
      1,
    )
    expect(requests).toHaveLength(2)
    expect(toolMsg(requests[1], 'c1')).toBe('fake_delete ok')
    expect(store.listItems(s.id).at(-1)?.payload).toEqual({
      text: 'after delete',
    })
    expect(store.getSession(s.id)).toMatchObject({
      status: 'idle',
      pendingApprovals: 0,
    })
    expect(runner.approveToolCall(s.id, t1.id)).toBe(false)
  })

  it('a write in confirm-risky applies without a card', async () => {
    const s = session('confirm-risky')
    rounds = [calls(['c1', 'fake_update', { v: 1 }]), text('ok')]
    await send(s.id, 'edit')
    expect(tools(s.id)[0].status).toBe('done')
    expect(fx.applied).toEqual([{ name: 'fake_update', args: { v: 1 } }])
    expect(store.getSession(s.id)?.status).toBe('idle')
  })

  it('a later call of the same step waits for the first one', async () => {
    const s = session('confirm-risky')
    rounds = [
      calls(['c1', 'fake_delete'], ['c2', 'fake_update']),
      text('both done'),
    ]
    await send(s.id, 'two')
    expect(tools(s.id).map((t) => t.status)).toEqual(['awaiting', 'waiting'])
    expect(fx.applied).toEqual([])
    runner.approveToolCall(s.id, tools(s.id)[0].id)
    await runner.whenIdle(s.id)
    expect(fx.applied.map((a) => a.name)).toEqual([
      'fake_delete',
      'fake_update',
    ])
    expect(tools(s.id).map((t) => t.status)).toEqual(['done', 'done'])
    // Both results are paired with the one assistant tool_calls message
    const req = requests[1]
    const assistant = req.find(
      (m) => m.role === 'assistant' && 'tool_calls' in m && m.tool_calls,
    ) as { tool_calls?: Array<{ id: string }> } | undefined
    expect(assistant?.tool_calls?.map((c) => c.id)).toEqual(['c1', 'c2'])
    expect(toolMsg(req, 'c2')).toBe('fake_update ok')
  })

  it('reject: the reason goes to the model and waiting calls are canceled', async () => {
    const s = session('confirm-risky')
    rounds = [
      calls(['c1', 'fake_delete'], ['c2', 'fake_update']),
      text('understood'),
    ]
    await send(s.id, 'two')
    expect(
      runner.rejectToolCall(s.id, tools(s.id)[0].id, 'keep that scene'),
    ).toBe(true)
    await runner.whenIdle(s.id)
    expect(fx.applied).toEqual([])
    expect(tools(s.id).map((t) => t.status)).toEqual(['canceled', 'canceled'])
    const req = requests[1]
    expect(toolMsg(req, 'c1')).toContain('Rejected by the user.')
    expect(toolMsg(req, 'c1')).toContain('keep that scene')
    expect(toolMsg(req, 'c2')).toContain('earlier call was rejected')
    expect(store.getSession(s.id)?.status).toBe('idle')
    expect(runner.rejectToolCall(s.id, tools(s.id)[0].id, 'again')).toBe(false)
  })

  it('a message sent while awaiting is the reject reason and starts no extra turn', async () => {
    const s = session('confirm-risky')
    rounds = [calls(['c1', 'fake_delete']), text('ok, not deleting')]
    await send(s.id, 'delete it')
    expect(tools(s.id)[0].status).toBe('awaiting')
    await send(s.id, 'no wait, keep it')
    expect(requests).toHaveLength(2)
    expect(toolMsg(requests[1], 'c1')).toContain('no wait, keep it')
    const users = store.listItems(s.id).filter((i) => i.kind === 'user')
    expect(users).toHaveLength(2)
    expect(tools(s.id)[0].status).toBe('canceled')
    expect(store.getSession(s.id)?.queued).toEqual([])
    expect(store.getSession(s.id)?.status).toBe('idle')
    expect(fx.applied).toEqual([])
  })

  it('a message queued during a run that then suspends answers the card (reason, queue order kept)', async () => {
    const s = session('confirm-risky')
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    rounds = [
      async function* () {
        await gate
        yield {
          type: 'tool_calls',
          calls: [{ id: 'c1', name: 'fake_delete', argsRaw: '{}' }],
        }
        yield { type: 'done', finishReason: 'tool_calls' }
      },
      text('kept it'),
      text('second handled'),
    ]
    await runner.sendMessage(s.id, { text: 'delete it', attachments: [] })
    await vi.waitFor(() => expect(runner.isRunning(s.id)).toBe(true))
    await runner.sendMessage(s.id, {
      text: 'actually keep it',
      attachments: [],
    })
    await runner.sendMessage(s.id, { text: 'then this', attachments: [] })
    release()
    await runner.whenIdle(s.id)
    expect(fx.applied).toEqual([])
    const t1 = tools(s.id)[0]
    expect(t1.status).toBe('canceled')
    expect(t1.payload).toMatchObject({
      rejected: { reason: 'actually keep it' },
    })
    expect(toolMsg(requests[1], 'c1')).toContain('Reason: actually keep it')
    const users = store
      .listItems(s.id)
      .filter((i) => i.kind === 'user')
      .map((u) => (u.payload as { text: string }).text)
    expect(users).toEqual(['delete it', 'actually keep it', 'then this'])
    expect(store.getSession(s.id)?.queued).toEqual([])
  })

  it('a message sent while suspended goes after messages already queued', async () => {
    const s = session('confirm-risky')
    rounds = [calls(['c1', 'fake_delete']), text('a'), text('b')]
    await send(s.id, 'delete it')
    // e.g. queued earlier and still waiting
    store.updateSession(s.id, {
      queued: [{ id: 'q1', text: 'older', attachments: [] }],
    })
    await send(s.id, 'newer')
    const users = store
      .listItems(s.id)
      .filter((i) => i.kind === 'user')
      .map((u) => (u.payload as { text: string }).text)
    expect(users).toEqual(['delete it', 'older', 'newer'])
    expect(tools(s.id)[0].payload).toMatchObject({
      rejected: { reason: 'older' },
    })
  })

  it('a restart keeps the card; approve afterwards works', async () => {
    const s = session('confirm-risky')
    rounds = [calls(['c1', 'fake_delete']), text('resumed')]
    await send(s.id, 'delete it')
    // A crash mid-way can leave the status at running
    store.updateSession(s.id, { status: 'running' })
    runner.__resetRecoveryForTests()
    runner.recoverAgentSessions()
    expect(store.getSession(s.id)?.status).toBe('needs-input')
    expect(store.listItems(s.id).some((i) => i.kind === 'notice')).toBe(false)
    expect(tools(s.id)[0].status).toBe('awaiting')
    expect(runner.approveToolCall(s.id, tools(s.id)[0].id)).toBe(true)
    await runner.whenIdle(s.id)
    expect(fx.applied).toHaveLength(1)
    expect(store.listItems(s.id).at(-1)?.payload).toEqual({ text: 'resumed' })
  })

  it('stop while suspended cancels the card and the waiting calls', async () => {
    const s = session('confirm-risky')
    rounds = [calls(['c1', 'fake_delete'], ['c2', 'fake_update'])]
    await send(s.id, 'two')
    runner.stopTurn(s.id)
    await runner.whenIdle(s.id)
    expect(tools(s.id).map((t) => t.status)).toEqual(['canceled', 'canceled'])
    expect(store.getSession(s.id)).toMatchObject({
      status: 'idle',
      pendingApprovals: 0,
    })
    expect(fx.applied).toEqual([])
    // History stays paired
    rounds = [text('fresh')]
    await send(s.id, 'next')
    expect(toolMsg(requests.at(-1)!, 'c1')).toBe('Canceled.')
  })

  it('irreversible changes ask even in auto', async () => {
    const s = session('auto')
    fx.irreversible = true
    rounds = [calls(['c1', 'fake_update'])]
    await send(s.id, 'go')
    expect(tools(s.id)[0].status).toBe('awaiting')
    expect(store.getSession(s.id)?.status).toBe('needs-input')
  })

  it('approve re-checks the preview: a change that became irreversible shows the card again', async () => {
    const s = session('confirm-risky')
    rounds = [calls(['c1', 'fake_delete'], ['c2', 'fake_update']), text('done')]
    await send(s.id, 'delete it')
    const [t1] = tools(s.id)
    // Meanwhile the scene got images
    fx.irreversible = true
    expect(runner.approveToolCall(s.id, t1.id)).toBe(true)
    await runner.whenIdle(s.id)
    expect(fx.applied).toEqual([])
    const again = tools(s.id)[0]
    expect(again.status).toBe('awaiting')
    expect(again.payload).toMatchObject({
      approval: { refreshed: 1, preview: { irreversible: true } },
    })
    expect(tools(s.id)[1].status).toBe('waiting')
    expect(store.getSession(s.id)?.status).toBe('needs-input')
    // Approving the card as now shown applies it
    expect(runner.approveToolCall(s.id, again.id)).toBe(true)
    await runner.whenIdle(s.id)
    // (the fake makes every call irreversible now, so the next one asks too)
    expect(tools(s.id)[1].status).toBe('awaiting')
    runner.approveToolCall(s.id, tools(s.id)[1].id)
    await runner.whenIdle(s.id)
    expect(fx.applied.map((a) => a.name)).toEqual([
      'fake_delete',
      'fake_update',
    ])
  })

  it('approve re-checks the preview: a changed target / diff shows the card again', async () => {
    const s = session('confirm-all')
    rounds = [calls(['c1', 'fake_update']), text('done')]
    await send(s.id, 'edit')
    fx.summary = 'now different'
    runner.approveToolCall(s.id, tools(s.id)[0].id)
    await runner.whenIdle(s.id)
    expect(fx.applied).toEqual([])
    expect(tools(s.id)[0]).toMatchObject({
      status: 'awaiting',
      payload: { display: { summary: 'now different' } },
    })
    // Unchanged since → applies
    runner.approveToolCall(s.id, tools(s.id)[0].id)
    await runner.whenIdle(s.id)
    expect(fx.applied).toHaveLength(1)
  })

  it('confirm-all asks for writes; auto does not', async () => {
    const a = session('confirm-all')
    rounds = [calls(['c1', 'fake_update'])]
    await send(a.id, 'go')
    expect(tools(a.id)[0].status).toBe('awaiting')
    const b = session('auto')
    rounds = [calls(['c1', 'fake_delete']), text('done')]
    await send(b.id, 'go')
    expect(tools(b.id)[0].status).toBe('done')
  })
})

describe('runner plan mode', () => {
  it('hides write tools, approves a plan and enforces its kinds', async () => {
    const s = session('plan')
    rounds = [
      calls([
        'p1',
        'propose_plan',
        {
          summary: 'Fix the project prompt',
          steps: [
            { kind: 'project', target: 'Project A', description: 'prompt' },
          ],
        },
      ]),
      calls(['c1', 'fake_update'], ['c2', 'fake_library']),
      text('all done'),
    ]
    await send(s.id, 'plan it')
    expect(toolLists[0]).toContain('propose_plan')
    expect(toolLists[0]).not.toContain('fake_update')
    const [plan] = tools(s.id)
    expect(plan.status).toBe('awaiting')
    expect(plan.payload).toMatchObject({
      plan: { status: 'pending', summary: 'Fix the project prompt' },
    })
    expect(store.getSession(s.id)?.status).toBe('needs-input')

    runner.approveToolCall(s.id, plan.id)
    await runner.whenIdle(s.id)
    expect(toolMsg(requests[1], 'p1')).toContain('Plan approved')
    expect(toolMsg(requests[1], 'p1')).toContain('project')
    expect(toolLists[1]).toContain('fake_update')
    const [, upd, lib] = tools(s.id)
    expect(upd.status).toBe('done')
    expect(lib.status).toBe('error')
    expect(lib.payload).toMatchObject({
      error: 'Not in the approved plan — propose a new plan.',
    })
    expect(fx.applied.map((a) => a.name)).toEqual(['fake_update'])
    expect(tools(s.id)[0].payload).toMatchObject({
      plan: { status: 'executed' },
    })
    expect(store.getSession(s.id)?.mode).toBe('plan')
  })

  it('refuses write tools in plan mode without a plan', async () => {
    const s = session('plan')
    rounds = [calls(['c1', 'fake_update']), text('ok')]
    await send(s.id, 'just do it')
    expect(tools(s.id)[0].status).toBe('error')
    expect(fx.applied).toEqual([])
  })

  it('a rejected plan keeps plan mode and reports the reason', async () => {
    const s = session('plan')
    rounds = [
      calls([
        'p1',
        'propose_plan',
        {
          summary: 's',
          steps: [{ kind: 'scene', target: 'x', description: 'y' }],
        },
      ]),
      text('ok'),
    ]
    await send(s.id, 'plan')
    runner.rejectToolCall(s.id, tools(s.id)[0].id, 'too much')
    await runner.whenIdle(s.id)
    expect(tools(s.id)[0].payload).toMatchObject({
      plan: { status: 'rejected' },
    })
    expect(toolMsg(requests[1], 'p1')).toContain('too much')
    expect(store.getSession(s.id)?.mode).toBe('plan')
  })

  it('a restart ends an approved plan (partial); a later turn cannot write with it', async () => {
    const s = session('plan')
    rounds = [
      calls([
        'p1',
        'propose_plan',
        {
          summary: 's',
          steps: [{ kind: 'project', target: 'P', description: 'd' }],
        },
      ]),
      // the plan run "crashes" mid-way: simulated by leaving it approved
      calls(['c1', 'fake_update']),
      text('ok'),
    ]
    await send(s.id, 'plan')
    runner.approveToolCall(s.id, tools(s.id)[0].id)
    await runner.whenIdle(s.id)
    // Put the plan back to approved as a crash would have left it
    const plan = tools(s.id)[0]
    store.updateItem(plan.id, {
      payload: {
        ...plan.payload,
        plan: { ...plan.payload.plan!, status: 'approved' },
      },
    })
    store.updateSession(s.id, { status: 'running' })
    runner.__resetRecoveryForTests()
    runner.recoverAgentSessions()
    expect(tools(s.id)[0].payload).toMatchObject({
      plan: { status: 'partial' },
    })

    // Even an approved plan of an older turn never unlocks writes
    store.updateItem(plan.id, {
      payload: {
        ...plan.payload,
        plan: { ...plan.payload.plan!, status: 'approved' },
      },
    })
    fx.applied = []
    rounds = [calls(['c9', 'fake_update']), text('no')]
    await send(s.id, 'now write again')
    expect(toolLists.at(-2)).not.toContain('fake_update')
    expect(tools(s.id).at(-1)?.status).toBe('error')
    expect(fx.applied).toEqual([])
  })

  it('propose_plan is refused outside plan mode', async () => {
    const s = session('confirm-risky')
    rounds = [
      calls(['p1', 'propose_plan', { summary: 's', steps: [] }]),
      text('ok'),
    ]
    await send(s.id, 'x')
    expect(toolLists[0]).not.toContain('propose_plan')
    expect(tools(s.id)[0].status).toBe('error')
  })
})
