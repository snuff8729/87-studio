import { describe, expect, it, vi } from 'vitest'

await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  process.env.STUDIO_DATA_DIR = mkdtempSync(join(tmpdir(), 'agent-wparts-'))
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

const { db } = await import('../../../db')
const schema = await import('../../../db/schema')
const { asc, eq } = await import('drizzle-orm')
const h = await import('./write-harness')
const libraryWrites = await import('../../writes/library')

let n = 0
const uniq = (s: string) => `${s}${++n}`

function axis(name: string) {
  const a = db
    .select()
    .from(schema.libraryAxes)
    .all()
    .find(
      (x) =>
        x.name === name && x.ownerCharacterId == null && x.ownerItemId == null,
    )
  if (!a) throw new Error(`no axis ${name}`)
  const values = db
    .select()
    .from(schema.libraryAxisValues)
    .where(eq(schema.libraryAxisValues.axisId, a.id))
    .all()
  const v = (vn: string) => values.find((x) => x.name === vn)!.id
  return { id: a.id, v }
}

const frags = (itemId: number) =>
  db
    .select()
    .from(schema.fragments)
    .where(eq(schema.fragments.itemId, itemId))
    .orderBy(asc(schema.fragments.sortOrder), asc(schema.fragments.id))
    .all()

async function makeItem() {
  const item = await libraryWrites.createOutfitItem({ name: uniq('Blazer') })
  await libraryWrites.createFragment({ itemId: item.id, text: 'blazer front' })
  await libraryWrites.createFragment({ itemId: item.id, text: 'buttons' })
  return item
}

describe('character parts write tools', () => {
  it('add_fragments stores condition ids from names; undo removes them', async () => {
    const item = await makeItem()
    const view = axis('View')
    const { rows, llm } = await h.apply('add_fragments', {
      owner: { itemName: item.name },
      fragments: [
        { text: 'blazer back', conditions: { view: ['Back', 'side'] } },
        { text: 'lapel', conditions: {} },
      ],
    })
    expect(llm.ok).toBe(true)
    const list = frags(item.id)
    expect(list.map((f) => f.text)).toEqual([
      'blazer front',
      'buttons',
      'blazer back',
      'lapel',
    ])
    expect(JSON.parse(list[2].conditions!)).toEqual({
      [view.id]: [view.v('Back'), view.v('Side')],
    })
    expect(JSON.parse(list[3].conditions!)).toEqual({})
    expect(rows).toHaveLength(2)

    const outcomes = await h.undoAll(rows)
    expect(outcomes.map((o) => o.result)).toEqual(['undone', 'undone'])
    expect(frags(item.id).map((f) => f.text)).toEqual([
      'blazer front',
      'buttons',
    ])
  })

  it('unknown axis / value errors list the valid names', async () => {
    const item = await makeItem()
    await expect(
      h.preview('add_fragments', {
        owner: { itemId: item.id },
        fragments: [{ text: 'x', conditions: { Pose: ['Sit'] } }],
      }),
    ).rejects.toThrow(/Unknown axis "Pose". Valid axes: .*"View"/)
    await expect(
      h.preview('add_fragments', {
        owner: { itemId: item.id },
        fragments: [{ text: 'x', conditions: { View: ['Top'] } }],
      }),
    ).rejects.toThrow(/Valid values: "Front", "Side", "Back"/)
  })

  it('update_fragment undo is skipped after a manual edit', async () => {
    const item = await makeItem()
    const f = frags(item.id)[0]
    const { rows } = await h.apply('update_fragment', {
      fragmentId: f.id,
      text: 'agent text',
      conditions: { View: ['Front'] },
    })
    expect(frags(item.id)[0].text).toBe('agent text')
    await libraryWrites.updateFragment({ id: f.id, text: 'user text' })
    const [o] = await h.undoAll(rows)
    expect(o.result).toBe('skip-changed')
    expect(frags(item.id)[0].text).toBe('user text')
  })

  it('update_fragment undo restores text and conditions', async () => {
    const item = await makeItem()
    const f = frags(item.id)[0]
    const { rows } = await h.apply('update_fragment', {
      fragmentId: f.id,
      conditions: { View: ['Front'] },
    })
    await h.undoAll(rows)
    expect(JSON.parse(frags(item.id)[0].conditions!)).toEqual({})
  })

  it('delete_fragment undo restores text, conditions and order', async () => {
    const item = await makeItem()
    const view = axis('View')
    await libraryWrites.createFragment({
      itemId: item.id,
      text: 'hem',
      conditions: { [view.id]: [view.v('Back')] },
    })
    const target = frags(item.id)[1]
    const p = await h.preview('delete_fragment', { fragmentId: target.id })
    expect(p.display.verb).toBe('delete')
    const { rows } = await h.apply('delete_fragment', { fragmentId: target.id })
    expect(frags(item.id).map((f) => f.text)).toEqual(['blazer front', 'hem'])
    const [o] = await h.undoAll(rows)
    expect(o.result).toBe('undone')
    const after = frags(item.id)
    expect(after.map((f) => f.text)).toEqual(['blazer front', 'buttons', 'hem'])
    expect(JSON.parse(after[2].conditions!)).toEqual({
      [view.id]: [view.v('Back')],
    })
  })

  it('create / update library character and outfit item, with undo', async () => {
    const name = uniq('Rina')
    const c = await h.apply('create_library_character', { name })
    const id = Number(c.llm.libraryCharacterId)
    await expect(
      h.preview('create_library_character', { name: name.toUpperCase() }),
    ).rejects.toThrow(/already exists/)
    const u = await h.apply('update_library_character', {
      name,
      newName: `${name}-2`,
      description: 'desc',
    })
    expect(
      db
        .select()
        .from(schema.libraryCharacters)
        .where(eq(schema.libraryCharacters.id, id))
        .get()?.name,
    ).toBe(`${name}-2`)
    await h.undoAll(u.rows)
    const row = db
      .select()
      .from(schema.libraryCharacters)
      .where(eq(schema.libraryCharacters.id, id))
      .get()
    expect(row?.name).toBe(name)
    expect(row?.description).toBeNull()

    // fragments block the create undo until they are gone
    const fr = await h.apply('add_fragments', {
      owner: { characterId: id },
      fragments: [{ text: 'red hair' }],
    })
    expect((await h.undoAll(c.rows))[0].result).toBe('skip-in-use')
    await h.undoAll(fr.rows)
    const again = await h.apply('create_library_character', { name: uniq('X') })
    expect((await h.undoAll(again.rows))[0].result).toBe('undone')

    const created = await h.apply('create_outfit_item', {
      name: uniq('Skirt'),
      areas: ['bottom'],
      conditions: { Framing: ['Full body'] },
    })
    const itemId = Number(created.llm.outfitItemId)
    const fr2 = db
      .select()
      .from(schema.outfitItems)
      .where(eq(schema.outfitItems.id, itemId))
      .get()!
    expect(JSON.parse(fr2.areaIds!)).toHaveLength(1)
    const upd = await h.apply('update_outfit_item', {
      id: itemId,
      conditions: {},
    })
    await h.undoAll(upd.rows)
    expect(
      Object.keys(
        JSON.parse(
          db
            .select()
            .from(schema.outfitItems)
            .where(eq(schema.outfitItems.id, itemId))
            .get()!.conditions!,
        ),
      ),
    ).toHaveLength(1)
    expect((await h.undoAll(created.rows))[0].result).toBe('undone')
  })

  it('add_axis_value adds a value; undo blocked once a condition uses it', async () => {
    const item = await makeItem()
    const name = uniq('Three-quarter')
    const r = await h.apply('add_axis_value', { axis: 'view', value: name })
    const valueId = Number(r.llm.valueId)
    await expect(
      h.preview('add_axis_value', { axis: 'View', value: name }),
    ).rejects.toThrow(/already has a value/)
    const f = frags(item.id)[0]
    const view = axis('View')
    await libraryWrites.updateFragment({
      id: f.id,
      conditions: { [view.id]: [valueId] },
    })
    expect((await h.undoAll(r.rows))[0].result).toBe('skip-in-use')
    await libraryWrites.updateFragment({ id: f.id, conditions: {} })
    const r2 = await h.apply('add_axis_value', {
      axis: 'View',
      value: uniq('Q'),
    })
    expect((await h.undoAll(r2.rows))[0].result).toBe('undone')
  })
})
