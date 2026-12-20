import { describe, expect, it } from 'vitest'
import { SLASH_COMMANDS, filterSlash, parseSlash } from '../slash'

describe('parseSlash', () => {
  it('parses a known command with an argument', () => {
    expect(parseSlash('/compact keep the scene list')).toEqual({
      cmd: 'compact',
      arg: 'keep the scene list',
    })
  })

  it('parses a command without an argument', () => {
    expect(parseSlash('/new')).toEqual({ cmd: 'new', arg: '' })
    expect(parseSlash('/rename  My  session ')).toEqual({
      cmd: 'rename',
      arg: 'My  session',
    })
  })

  it('returns null for unknown commands and non-leading slashes', () => {
    expect(parseSlash('/foo')).toBeNull()
    expect(parseSlash('hi /new')).toBeNull()
    expect(parseSlash('/newer')).toBeNull()
    expect(parseSlash('')).toBeNull()
  })
})

describe('filterSlash', () => {
  it('filters by prefix', () => {
    expect(filterSlash('/c').map((c) => c.name)).toEqual(['compact', 'clear'])
    expect(filterSlash('/').map((c) => c.name)).toEqual(
      SLASH_COMMANDS.map((c) => c.name),
    )
    expect(filterSlash('/zz')).toEqual([])
  })

  it('returns nothing once an argument is being typed', () => {
    expect(filterSlash('/compact x')).toEqual([])
  })
})

describe('phase 2 commands', () => {
  it('parses /mode and /undo', () => {
    expect(parseSlash('/mode auto')).toEqual({ cmd: 'mode', arg: 'auto' })
    expect(parseSlash('/undo')).toEqual({ cmd: 'undo', arg: '' })
    expect(SLASH_COMMANDS.find((c) => c.name === 'mode')?.argHint).toBe(
      'plan|confirm-all|confirm-risky|auto',
    )
  })
})
