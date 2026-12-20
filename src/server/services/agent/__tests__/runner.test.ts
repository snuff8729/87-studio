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
let completions: Array<string> = []

function fakeLlm() {
  runner.__setLlmForTests({
    streamChat: async function* ({ messages, signal }) {
      requests.push(messages)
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
  completions = []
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
