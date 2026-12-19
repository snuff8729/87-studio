import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  listWorkflowTreeAt,
  normalizeComfyDir,
  parseNodesVersion,
  readWorkflowFileAt,
  workflowDisplayName,
} from '../comfy-files'
import { STUDIO87_NODES_VERSION } from '@/lib/comfy-types'

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), '87comfy-test-'))
})
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

const write = (rel: string, content: string) => {
  const p = path.join(tmp, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
  return p
}

const wf87 = (id: string) =>
  JSON.stringify({
    nodes: [
      { id: 1, type: 'Studio87Input', mode: 0 },
      { id: 2, type: 'Studio87Output', mode: 0 },
    ],
    links: [],
    extra: {
      studio87: {
        id,
        path: 'x.json',
        api: {},
        fingerprint: '0',
        version: 1,
        controls: [],
      },
    },
  })
const wfPlain = JSON.stringify({
  nodes: [{ id: 1, type: 'KSampler' }],
  links: [],
  extra: {},
})

describe('normalizeComfyDir', () => {
  it('accepts the ComfyUI folder or its parent (portable layout)', () => {
    write('outer/ComfyUI/main.py', '')
    const inner = path.join(tmp, 'outer', 'ComfyUI')
    expect(normalizeComfyDir(path.join(tmp, 'outer'))).toBe(inner)
    expect(normalizeComfyDir(inner)).toBe(inner)
    expect(normalizeComfyDir(`  ${inner}  `)).toBe(inner)
  })
  it('null when main.py is not found', () => {
    write('other/readme.txt', '')
    expect(normalizeComfyDir(path.join(tmp, 'other'))).toBeNull()
    expect(normalizeComfyDir(path.join(tmp, 'missing'))).toBeNull()
    expect(normalizeComfyDir('')).toBeNull()
  })
})

describe('listWorkflowTreeAt', () => {
  it('lists .json workflows recursively, skips .studio87 and hidden folders', () => {
    write('a.json', wf87('u1'))
    write('sub/b.json', wfPlain)
    write('.studio87/x.json', wf87('u2'))
    write('.hidden/y.json', wf87('u3'))
    write('notes.txt', 'x')
    write('broken.json', '{nope')
    const list = listWorkflowTreeAt(tmp)
    const byPath = Object.fromEntries(list.map((e) => [e.path, e]))
    expect(Object.keys(byPath).sort()).toEqual([
      'a.json',
      'broken.json',
      'sub/b.json',
    ])
    expect(byPath['a.json']).toMatchObject({
      name: 'a',
      uid: 'u1',
      has87: true,
    })
    expect(byPath['sub/b.json']).toMatchObject({
      name: 'b',
      uid: null,
      has87: false,
    })
    expect(byPath['broken.json']).toMatchObject({ uid: null, has87: false })
    expect(typeof byPath['a.json'].mtimeMs).toBe('number')
  })
  it('missing root → empty list', () => {
    expect(listWorkflowTreeAt(path.join(tmp, 'nope'))).toEqual([])
  })
})

describe('readWorkflowFileAt', () => {
  it('reads JSON inside the root only', () => {
    write('wf/a.json', wfPlain)
    const root = path.join(tmp, 'wf')
    expect(readWorkflowFileAt(root, 'a.json')).toEqual(JSON.parse(wfPlain))
    write('secret.json', '{}')
    expect(readWorkflowFileAt(root, '../secret.json')).toBeNull()
    expect(readWorkflowFileAt(root, 'missing.json')).toBeNull()
  })
})

describe('helpers', () => {
  it('workflowDisplayName', () => {
    expect(workflowDisplayName('Moss Anime.json')).toBe('Moss Anime')
    expect(workflowDisplayName('im-gen/DeepSeek 22step.json')).toBe(
      'im-gen / DeepSeek 22step',
    )
  })
  it('bundled node pack version equals STUDIO87_NODES_VERSION', () => {
    const init = fs.readFileSync(
      path.resolve('comfy-nodes/ComfyUI-87studio/__init__.py'),
      'utf8',
    )
    expect(parseNodesVersion(init)).toBe(STUDIO87_NODES_VERSION)
    expect(parseNodesVersion("__version__ = '3'")).toBe(3)
    expect(parseNodesVersion('nothing')).toBeNull()
  })
})
