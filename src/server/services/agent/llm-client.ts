/**
 * OpenAI-compatible Chat Completions client (fetch + SSE, no SDK).
 * Works with OpenAI, Ollama, LM Studio, vLLM, llama.cpp, OpenRouter, …
 */
import type { AgentConfig } from './config'
import type { ChatMessage, OpenAiTool } from '@/lib/agent/openai-types'
import type { LlmErrorKind, ToolCallAcc, ToolCallDelta } from '@/lib/agent/sse'
import type { AgentEffort } from '@/lib/agent/options'
import { applyEffort, isEffortUnsupported } from '@/lib/agent/options'
import {
  LlmError,
  accumulateToolCalls,
  classifyLlmError,
  createSseParser,
  createThinkSplitter,
} from '@/lib/agent/sse'

export { LlmError }
export type { LlmErrorKind }

export type LlmEvent =
  | { type: 'text'; delta: string }
  | { type: 'reasoning'; delta: string }
  | {
      type: 'tool_calls'
      calls: Array<{ id: string; name: string; argsRaw: string }>
    }
  | { type: 'usage'; promptTokens: number; completionTokens: number }
  | { type: 'done'; finishReason: string | null }
  /** The server rejected `reasoning_effort`; this request was re-sent without it */
  | { type: 'effort-dropped' }

export type LlmConfig = Pick<AgentConfig, 'baseUrl' | 'apiKey' | 'model'>

export function baseUrlOf(config: Pick<AgentConfig, 'baseUrl'>): string {
  return config.baseUrl.trim().replace(/\/+$/, '')
}

function headers(config: LlmConfig): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  if (config.apiKey.trim()) h.Authorization = `Bearer ${config.apiKey.trim()}`
  return h
}

function isAbort(e: unknown): boolean {
  return (
    e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError')
  )
}

async function post(
  config: LlmConfig,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Response> {
  const url = `${baseUrlOf(config)}/chat/completions`
  try {
    return await fetch(url, {
      method: 'POST',
      headers: headers(config),
      body: JSON.stringify(body),
      signal,
    })
  } catch (e) {
    if (isAbort(e) && signal?.aborted && signal.reason?.name !== 'TimeoutError')
      throw e
    const msg = e instanceof Error ? e.message : String(e)
    throw new LlmError('network', null, `${baseUrlOf(config)}: ${msg}`)
  }
}

async function errorFrom(res: Response): Promise<LlmError> {
  let body = ''
  try {
    body = await res.text()
  } catch {
    // ignore
  }
  const message = extractErrorMessage(body) || `HTTP ${res.status}`
  return new LlmError(classifyLlmError(res.status, body), res.status, message)
}

function extractErrorMessage(body: string): string {
  try {
    const j = JSON.parse(body)
    const e = j?.error
    if (typeof e === 'string') return e
    if (e && typeof e.message === 'string') return e.message
    if (typeof j?.message === 'string') return j.message
    if (typeof j?.detail === 'string') return j.detail
  } catch {
    // not JSON
  }
  return body.slice(0, 500)
}

export async function* streamChat(opts: {
  config: LlmConfig
  messages: Array<ChatMessage>
  tools: Array<OpenAiTool>
  /** `reasoning_effort`; null/undefined = key omitted */
  effort?: AgentEffort | null
  signal?: AbortSignal
}): AsyncGenerator<LlmEvent> {
  const { config, messages, tools, signal } = opts
  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
  }
  if (tools.length) body.tools = tools
  applyEffort(body, opts.effort)

  let res = await post(config, body, signal)
  // 400 fallbacks, each at most once: no stream_options, no reasoning_effort
  while (!res.ok && res.status === 400) {
    const text = await res.text().catch(() => '')
    if ('stream_options' in body && /stream_options/i.test(text)) {
      delete body.stream_options
    } else if (
      'reasoning_effort' in body &&
      isEffortUnsupported(res.status, text)
    ) {
      delete body.reasoning_effort
      yield { type: 'effort-dropped' }
    } else {
      throw new LlmError(
        classifyLlmError(400, text),
        400,
        extractErrorMessage(text) || 'HTTP 400',
      )
    }
    res = await post(config, body, signal)
  }
  if (!res.ok) throw await errorFrom(res)
  if (!res.body) throw new LlmError('other', res.status, 'Empty response body')

  const parser = createSseParser()
  const think = createThinkSplitter()
  const acc: ToolCallAcc = new Map()
  const decoder = new TextDecoder()
  const reader = res.body.getReader()
  let finishReason: string | null = null
  let ended = false

  const handle = function* (payload: string): Generator<LlmEvent> {
    if (payload.trim() === '[DONE]') {
      ended = true
      return
    }
    let j: any
    try {
      j = JSON.parse(payload)
    } catch {
      return
    }
    if (j?.error) {
      const msg =
        typeof j.error === 'string' ? j.error : String(j.error.message ?? '')
      const code = typeof j.error.code === 'number' ? j.error.code : 500
      throw new LlmError(classifyLlmError(code, msg), code, msg)
    }
    const choice = Array.isArray(j?.choices) ? j.choices[0] : undefined
    const delta = choice?.delta ?? choice?.message
    if (delta) {
      const r = delta.reasoning_content ?? delta.reasoning
      if (typeof r === 'string' && r) yield { type: 'reasoning', delta: r }
      if (typeof delta.content === 'string' && delta.content) {
        const s = think.push(delta.content)
        if (s.reasoning) yield { type: 'reasoning', delta: s.reasoning }
        if (s.text) yield { type: 'text', delta: s.text }
      }
      if (Array.isArray(delta.tool_calls)) {
        accumulateToolCalls(acc, delta.tool_calls as Array<ToolCallDelta>)
      }
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason
    const u = j?.usage
    if (u && typeof u.prompt_tokens === 'number') {
      yield {
        type: 'usage',
        promptTokens: u.prompt_tokens,
        completionTokens:
          typeof u.completion_tokens === 'number' ? u.completion_tokens : 0,
      }
    }
  }

  try {
    while (!ended) {
      const { value, done } = await reader.read()
      if (done) break
      for (const p of parser.push(decoder.decode(value, { stream: true }))) {
        yield* handle(p)
        if (ended) break
      }
    }
    const tail = decoder.decode()
    if (tail && !ended) {
      for (const p of parser.push(tail + '\n\n')) yield* handle(p)
    }
  } catch (e) {
    if (e instanceof LlmError || isAbort(e)) throw e
    const msg = e instanceof Error ? e.message : String(e)
    throw new LlmError('network', null, msg)
  } finally {
    reader.cancel().catch(() => {})
  }

  const f = think.flush()
  if (f.reasoning) yield { type: 'reasoning', delta: f.reasoning }
  if (f.text) yield { type: 'text', delta: f.text }
  if (acc.size) {
    const calls = [...acc.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([i, c]) => ({
        id: c.id || `call_${i}_${Date.now().toString(36)}`,
        name: c.name,
        argsRaw: c.args,
      }))
    yield { type: 'tool_calls', calls }
  }
  yield { type: 'done', finishReason }
}

function stripThink(text: string): string {
  return text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim()
}

/** Non-streamed completion (titles, compaction summaries). */
export async function completeChat(opts: {
  config: LlmConfig
  messages: Array<ChatMessage>
  maxTokens?: number
  signal?: AbortSignal
}): Promise<string> {
  const body: Record<string, unknown> = {
    model: opts.config.model,
    messages: opts.messages,
    stream: false,
  }
  if (opts.maxTokens) body.max_tokens = opts.maxTokens
  const res = await post(
    opts.config,
    body,
    opts.signal ?? AbortSignal.timeout(180_000),
  )
  if (!res.ok) throw await errorFrom(res)
  const j: any = await res.json().catch(() => null)
  const content = j?.choices?.[0]?.message?.content
  return typeof content === 'string' ? stripThink(content) : ''
}

/** `GET {baseUrl}/models` ids; any failure → []. */
export async function listModels(config: LlmConfig): Promise<Array<string>> {
  try {
    const res = await fetch(`${baseUrlOf(config)}/models`, {
      headers: headers(config),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return []
    const j: any = await res.json()
    const data = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : []
    return data
      .map((m: any) => (typeof m === 'string' ? m : m?.id))
      .filter((id: unknown): id is string => typeof id === 'string' && !!id)
  } catch {
    return []
  }
}

const PING_TOOL: OpenAiTool = {
  type: 'function',
  function: {
    name: 'ping',
    description: 'Connectivity check. Call it when asked to.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
}

/** One request with a `ping` tool: reachable? does the model call tools? */
export async function testConnection(config: LlmConfig): Promise<{
  ok: boolean
  toolCalls: boolean
  error?: LlmErrorKind
  message?: string
}> {
  try {
    const res = await post(
      config,
      {
        model: config.model,
        messages: [{ role: 'user', content: 'Call the ping tool.' }],
        tools: [PING_TOOL],
        stream: false,
      },
      AbortSignal.timeout(60_000),
    )
    if (!res.ok) {
      const e = await errorFrom(res)
      if (e.kind === 'no-tools') return { ok: true, toolCalls: false }
      return { ok: false, toolCalls: false, error: e.kind, message: e.message }
    }
    const j: any = await res.json().catch(() => null)
    const msg = j?.choices?.[0]?.message
    const calls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : []
    let toolCalls = calls.length > 0
    // Some servers put a tool call as text (<tool_call>…) — not usable.
    if (!toolCalls && typeof msg?.function_call === 'object') toolCalls = true
    return { ok: true, toolCalls }
  } catch (e) {
    if (e instanceof LlmError) {
      return { ok: false, toolCalls: false, error: e.kind, message: e.message }
    }
    const message = e instanceof Error ? e.message : String(e)
    return { ok: false, toolCalls: false, error: 'network', message }
  }
}
