import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JsonValue } from '@/lib/agent/types'

await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  process.env.STUDIO_DATA_DIR = mkdtempSync(join(tmpdir(), 'agent-undo-'))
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

const store = await import('../store')
const changes = await import('../changes')
const { registerUndoAdapter } = await import('../undo/registry')
const { undoChange, undoSession } = await import('../undo/engine')

/** Fake data: id → {name, text}; `inUseIds` blocks create-undo. */
const data = new Map<string, { [k: string]: JsonValue }>()
const inUseIds = new Set<string>()
let nextId = 100
const calls: Array<string> = []

registerUndoAdapter('scene', {
  snapshot: (id) => Promise.resolve(data.get(id) ?? null),
  restore: (id, before) => {
    calls.push(`restore ${id}`)
    data.set(id, { ...(data.get(id) ?? {}), ...(before as object) })
    return Promise.resolve()
  },
  remove: (id) => {
    calls.push(`remove ${id}`)
    data.delete(id)
    return Promise.resolve()
  },
  recreate: (before) => {
    const id = String(nextId++)
    calls.push(`recreate ${id}`)
    data.set(id, before as { [k: string]: JsonValue })
    return Promise.resolve(id)
  },
  inUse: (id) => Promise.resolve(inUseIds.has(id) ? 'has images' : null),
})

function setup() {
  const s = store.createSession()
  const item = store.appendItem(s.id, 'tool', {
    callId: 'c',
    name: 'fake',
    args: {},
    argsRaw: '{}',
  })
  return { s, item }
}

beforeEach(() => {
  data.clear()
  inUseIds.clear()
  calls.length = 0
})

describe('undo engine', () => {
  it('undoChange restores once; the second call is a no-op', async () => {
    const { s, item } = setup()
    data.set('1', { name: 'A', text: 'new' })
    const [row] = changes.recordChanges(s.id, item.id, [
      {
        targetType: 'scene',
        targetId: '1',
        targetLabel: 'Scene A · text',
        op: 'update',
        before: { text: 'old' },
        after: { text: 'new' },
        undoable: true,
      },
    ])
    expect(await undoChange(row.id)).toMatchObject({ result: 'undone' })
    expect(data.get('1')).toEqual({ name: 'A', text: 'old' })
    expect(changes.getChange(row.id)?.undoneAt).not.toBeNull()
    expect(await undoChange(row.id)).toMatchObject({ result: 'already' })
    expect(calls).toEqual(['restore 1'])
    const notices = store.listItems(s.id).filter((i) => i.kind === 'notice')
    expect(notices).toHaveLength(1)
    expect(notices[0].payload).toMatchObject({
      code: 'undo',
      text: 'Scene A · text.',
    })
  })

  it('skips a value edited since (no clobber)', async () => {
    const { s, item } = setup()
    data.set('1', { text: 'user edit' })
    const [row] = changes.recordChanges(s.id, item.id, [
      {
        targetType: 'scene',
        targetId: '1',
        targetLabel: 'Scene A',
        op: 'update',
        before: { text: 'old' },
        after: { text: 'agent' },
        undoable: true,
      },
    ])
    expect(await undoChange(row.id)).toMatchObject({ result: 'skip-changed' })
    expect(data.get('1')).toEqual({ text: 'user edit' })
    expect(changes.getChange(row.id)?.undoneAt).toBeNull()
  })

  it('session undo goes newest first; recreate re-points older rows', async () => {
    const { s, item } = setup()
    // create (seq1) → update (seq2) → delete (seq3) of the same scene "5"
    const rows = changes.recordChanges(s.id, item.id, [
      {
        targetType: 'scene',
        targetId: '5',
        targetLabel: 'Scene X',
        op: 'create',
        before: null,
        after: { name: 'X', text: 'a' },
        undoable: true,
      },
      {
        targetType: 'scene',
        targetId: '5',
        targetLabel: 'Scene X · text',
        op: 'update',
        before: { text: 'a' },
        after: { text: 'b' },
        undoable: true,
      },
      {
        targetType: 'scene',
        targetId: '5',
        targetLabel: 'Scene X',
        op: 'delete',
        before: { name: 'X', text: 'b' },
        after: null,
        undoable: true,
      },
    ])
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3])
    const out = await undoSession(s.id)
    expect(out.map((o) => o.result)).toEqual(['undone', 'undone', 'undone'])
    expect(out.map((o) => o.changeId)).toEqual(rows.map((r) => r.id).reverse())
    expect(calls).toEqual(['recreate 100', 'restore 100', 'remove 100'])
    expect(data.size).toBe(0)
    expect(changes.getChange(rows[0].id)?.targetId).toBe('100')
    // One notice for the whole session undo
    expect(
      store.listItems(s.id).filter((i) => i.kind === 'notice'),
    ).toHaveLength(1)
    // Nothing left: a second session undo does nothing
    expect(await undoSession(s.id)).toEqual([])
  })

  it('a create in use is skipped; not-undoable rows are reported', async () => {
    const { s, item } = setup()
    data.set('7', { name: 'Y' })
    inUseIds.add('7')
    changes.recordChanges(s.id, item.id, [
      {
        targetType: 'scene',
        targetId: '7',
        targetLabel: 'Scene Y',
        op: 'create',
        before: null,
        after: { name: 'Y' },
        undoable: true,
      },
      {
        targetType: 'scene',
        targetId: '8',
        targetLabel: 'Scene Z',
        op: 'delete',
        before: { name: 'Z' },
        after: null,
        undoable: false,
      },
    ])
    const out = await undoSession(s.id)
    expect(out.map((o) => o.result)).toEqual([
      'skip-not-undoable',
      'skip-in-use',
    ])
    expect(out[1].reason).toBe('has images')
    expect(data.has('7')).toBe(true)
  })
})
