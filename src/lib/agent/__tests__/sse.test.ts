import { describe, expect, it } from 'vitest'
import {
  accumulateToolCalls,
  classifyLlmError,
  createSseParser,
  createThinkSplitter,
} from '../sse'

describe('createSseParser', () => {
  it('handles a payload split mid-line', () => {
    const p = createSseParser()
    expect(p.push('data: {"a"')).toEqual([])
    expect(p.push(':1}\n')).toEqual([])
    expect(p.push('\n')).toEqual(['{"a":1}'])
  })

  it('returns two events from one chunk and ignores comments/event lines', () => {
    const p = createSseParser()
    expect(
      p.push(': keepalive\n\nevent: x\ndata: one\n\ndata: two\r\n\r\n'),
    ).toEqual(['one', 'two'])
  })

  it('stops at [DONE]', () => {
    const p = createSseParser()
    expect(p.push('data: a\n\ndata: [DONE]\n\ndata: b\n\n')).toEqual([
      'a',
      '[DONE]',
    ])
    expect(p.push('data: c\n\n')).toEqual([])
  })
})

describe('createThinkSplitter', () => {
  it('routes <think> content to reasoning across chunk splits', () => {
    const s = createThinkSplitter()
    let text = ''
    let reasoning = ''
    for (const c of ['<thi', 'nk>abc</th', 'ink>hello']) {
      const r = s.push(c)
      text += r.text
      reasoning += r.reasoning
    }
    const f = s.flush()
    text += f.text
    reasoning += f.reasoning
    expect(reasoning).toBe('abc')
    expect(text).toBe('hello')
  })

  it('passes plain text through and flushes a dangling partial tag', () => {
    const s = createThinkSplitter()
    expect(s.push('a < b')).toEqual({ text: 'a < b', reasoning: '' })
    expect(s.push(' <th')).toEqual({ text: ' ', reasoning: '' })
    expect(s.flush()).toEqual({ text: '<th', reasoning: '' })
  })
})

describe('accumulateToolCalls', () => {
  it('merges argument fragments by index', () => {
    const acc = new Map<number, { id: string; name: string; args: string }>()
    accumulateToolCalls(acc, [
      {
        index: 0,
        id: 'c1',
        function: { name: 'get_project', arguments: '{"pro' },
      },
    ])
    accumulateToolCalls(acc, [
      { index: 0, function: { arguments: 'jectId":' } },
      { index: 1, id: 'c2', function: { name: 'query', arguments: '' } },
    ])
    accumulateToolCalls(acc, [
      { index: 0, function: { arguments: '3}' } },
      { index: 1, function: { arguments: '{}' } },
    ])
    expect([...acc.values()]).toEqual([
      { id: 'c1', name: 'get_project', args: '{"projectId":3}' },
      { id: 'c2', name: 'query', args: '{}' },
    ])
  })
})

describe('classifyLlmError', () => {
  it('classifies each branch', () => {
    expect(classifyLlmError(null, '')).toBe('network')
    expect(classifyLlmError(401, 'bad key')).toBe('auth')
    expect(classifyLlmError(403, '')).toBe('auth')
    expect(classifyLlmError(404, 'model not found')).toBe('not-found')
    expect(
      classifyLlmError(
        400,
        "This model's maximum context length is 8192 tokens",
      ),
    ).toBe('context')
    expect(classifyLlmError(413, 'prompt is too long')).toBe('context')
    expect(classifyLlmError(400, 'model does not support tools')).toBe(
      'no-tools',
    )
    expect(classifyLlmError(500, 'boom')).toBe('other')
  })

  it('recognizes context overflow wordings of common servers', () => {
    for (const body of [
      'the input exceeds the context window',
      'Requested tokens (9000) exceed context window of 8192',
      'prompt is too long: 210000 tokens > 200000 maximum',
      'too many tokens in the request',
      "This model's maximum context length is 128000 tokens",
      'input length exceeds the context length',
      'maximum number of tokens reached',
    ]) {
      expect(classifyLlmError(400, body), body).toBe('context')
    }
  })

  it('does not treat Go context errors as overflow', () => {
    expect(classifyLlmError(500, 'context deadline exceeded')).toBe('other')
    expect(classifyLlmError(500, 'rpc error: context canceled')).toBe('other')
    expect(classifyLlmError(400, 'context cancelled by client')).toBe('other')
    expect(classifyLlmError(400, 'invalid context parameter')).toBe('other')
  })
})
