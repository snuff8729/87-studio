/**
 * Pure helpers for the OpenAI-compatible streaming client: SSE line parsing,
 * `<think>` splitting, tool-call delta accumulation and error classification.
 */

export type LlmErrorKind =
  | 'network'
  | 'auth'
  | 'not-found'
  | 'context'
  | 'no-tools'
  | 'other'

export class LlmError extends Error {
  kind: LlmErrorKind
  status: number | null
  constructor(kind: LlmErrorKind, status: number | null, message: string) {
    super(message)
    this.name = 'LlmError'
    this.kind = kind
    this.status = status
  }
}

/** Splits a text/event-stream into `data:` payloads (`'[DONE]'` ends it). */
export function createSseParser(): { push: (chunk: string) => Array<string> } {
  let buf = ''
  let data: Array<string> = []
  let done = false
  return {
    push(chunk: string) {
      const out: Array<string> = []
      if (done) return out
      buf += chunk
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        let line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        if (line === '') {
          if (data.length) {
            const payload = data.join('\n')
            data = []
            out.push(payload)
            if (payload.trim() === '[DONE]') {
              done = true
              buf = ''
              return out
            }
          }
          continue
        }
        if (line.startsWith(':')) continue
        if (line.startsWith('data:')) {
          let v = line.slice(5)
          if (v.startsWith(' ')) v = v.slice(1)
          data.push(v)
        }
        // event:, id:, retry: are ignored
      }
      return out
    },
  }
}

const OPEN = '<think>'
const CLOSE = '</think>'

/** Length of the longest suffix of `s` that is a proper prefix of `tag`. */
function partialTagSuffix(s: string, tag: string): number {
  const max = Math.min(s.length, tag.length - 1)
  for (let n = max; n > 0; n--) {
    if (tag.startsWith(s.slice(s.length - n))) return n
  }
  return 0
}

/** Routes text inside `<think>…</think>` to reasoning (tags may be split across chunks). */
export function createThinkSplitter(): {
  push: (text: string) => { text: string; reasoning: string }
  flush: () => { text: string; reasoning: string }
} {
  let buf = ''
  let inThink = false
  return {
    push(chunk: string) {
      buf += chunk
      let text = ''
      let reasoning = ''
      for (;;) {
        const tag = inThink ? CLOSE : OPEN
        const at = buf.indexOf(tag)
        if (at >= 0) {
          if (inThink) reasoning += buf.slice(0, at)
          else text += buf.slice(0, at)
          buf = buf.slice(at + tag.length)
          inThink = !inThink
          continue
        }
        const keep = partialTagSuffix(buf, tag)
        const emit = buf.slice(0, buf.length - keep)
        if (inThink) reasoning += emit
        else text += emit
        buf = buf.slice(buf.length - keep)
        break
      }
      return { text, reasoning }
    },
    flush() {
      const rest = buf
      buf = ''
      return inThink
        ? { text: '', reasoning: rest }
        : { text: rest, reasoning: '' }
    },
  }
}

export interface ToolCallDelta {
  index?: number
  id?: string
  type?: string
  function?: { name?: string; arguments?: string }
}

export type ToolCallAcc = Map<
  number,
  { id: string; name: string; args: string }
>

/** Merges streamed `delta.tool_calls` fragments by index. */
export function accumulateToolCalls(
  acc: ToolCallAcc,
  deltas: Array<ToolCallDelta>,
): void {
  for (const d of deltas) {
    let index = d.index
    if (typeof index !== 'number') {
      // Some servers omit index: a new id starts a new call.
      index = d.id || acc.size === 0 ? acc.size : acc.size - 1
    }
    let cur = acc.get(index)
    if (!cur) {
      cur = { id: '', name: '', args: '' }
      acc.set(index, cur)
    }
    if (d.id && !cur.id) cur.id = d.id
    if (d.function?.name && !cur.name) cur.name = d.function.name
    if (typeof d.function?.arguments === 'string') {
      cur.args += d.function.arguments
    }
  }
}

const CONTEXT_RE =
  /context[ _-]?length|context[ _-]?window|maximum context|too many tokens|maximum[^.\n]{0,40}tokens|prompt is too long|exceeds?[^.\n]{0,40}context|context[^.\n]{0,20}exceed/i
const NOT_CONTEXT_RE = /context deadline|context cancel+ed/i

/** "Prompt too long for the model" — not Go's "context deadline exceeded" / "context canceled". */
export function isContextOverflow(body: string): boolean {
  return CONTEXT_RE.test(body) && !NOT_CONTEXT_RE.test(body)
}

export function classifyLlmError(
  status: number | null,
  body: string,
): LlmErrorKind {
  if (status === null) return 'network'
  if (status === 401 || status === 403) return 'auth'
  if (status === 404) return 'not-found'
  if (isContextOverflow(body)) return 'context'
  if (status === 400 && /tool|function/i.test(body)) return 'no-tools'
  return 'other'
}
