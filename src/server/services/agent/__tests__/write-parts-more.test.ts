import { describe, expect, it, vi } from 'vitest'

await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  process.env.STUDIO_DATA_DIR = mkdtempSync(join(tmpdir(), 'agent-wpm-'))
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

const fs = await import('node:fs')
const path = await import('node:path')
const os = await import('node:os')
const { db } = await import('../../../db')
const schema = await import('../../../db/schema')
const { asc, eq } = await import('drizzle-orm')
const h = await import('./write-harness')
const { __resetClientChannelForTests } = await import('../client-channel')
const libraryWrites = await import('../../writes/library')
const { findTool } = await import('../tools/registry')
const { isWriteTool } = await import('../tools/write-types')
/** A read tool by name. */
const readTool = (name: string) => {
  const t = findTool(name)
  if (!t || isWriteTool(t)) throw new Error(`no read tool ${name}`)
  return t
}

let n = 0
const uniq = (s: string) => `${s}${++n}`

// ─── fixtures ───────────────────────────────────────────────────────────────

/** A ComfyUI folder with LoRA files (header only) — no ComfyUI server. */
function loraFolder() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-wpm-comfy-'))
  const dir = path.join(root, 'models', 'loras')
  fs.mkdirSync(dir, { recursive: true })
  const write = (name: string, meta: Record<string, string>) => {
    const json = Buffer.from(JSON.stringify({ __metadata__: meta }))
    const len = Buffer.alloc(8)
    len.writeBigUInt64LE(BigInt(json.length))
    fs.writeFileSync(path.join(dir, name), Buffer.concat([len, json]))
  }
  write('bibi_v6.safetensors', { 'modelspec.trigger_phrase': 'bibi, pink hair' })
  write('flat.safetensors', {})
  for (const [key, value] of [
    ['comfy_dir', root],
    ['comfy_url', 'http://127.0.0.1:9'],
  ])
    db.insert(schema.settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
      .run()
}
loraFolder()

function project() {
  const p = db
    .insert(schema.projects)
    .values({ name: uniq('P'), parameters: '{}' })
    .returning()
    .get()
  const pack = db
    .insert(schema.projectScenePacks)
    .values({ projectId: p.id, name: 'Pack' })
    .returning()
    .get()
  const scene = (name: string, sortOrder: number) =>
    db
      .insert(schema.projectScenes)
      .values({ projectScenePackId: pack.id, name, sortOrder })
      .returning()
      .get().id
  const s1 = scene('One', 0)
  const s2 = scene('Two', 1)
  const c = db
    .insert(schema.characters)
    .values({ projectId: p.id, name: 'Rina', slotIndex: 0 })
    .returning()
    .get()
  return { projectId: p.id, s1, s2, characterId: c.id }
}

async function library() {
  const ch = await libraryWrites.createLibraryCharacter({ name: uniq('Lib') })
  await libraryWrites.createFragment({ characterId: ch.id, text: 'silver hair' })
  const item = await libraryWrites.createOutfitItem({
    name: uniq('Blazer'),
    variables: [{ name: 'color', default: 'navy' }],
  })
  await libraryWrites.createFragment({
    itemId: item.id,
    text: '@{var:color} blazer',
  })
  const zip = await libraryWrites.createAxis({
    name: 'Zipper',
    ownerItemId: item.id,
    values: ['Closed', 'Open'],
  })
  const skirt = await libraryWrites.createOutfitItem({ name: uniq('Skirt') })
  return { ch, item, zip, skirt }
}

const slot = (id: number) =>
  db.select().from(schema.characters).where(eq(schema.characters.id, id)).get()!
const override = (sceneId: number, characterId: number) =>
  db
    .select()
    .from(schema.characterSceneOverrides)
    .all()
    .find(
      (o) => o.projectSceneId === sceneId && o.characterId === characterId,
    )
const globalAxis = (name: string) => {
  const a = db
    .select()
    .from(schema.libraryAxes)
    .all()
    .find(
      (x) =>
        x.name === name && x.ownerCharacterId == null && x.ownerItemId == null,
    )!
  const values = db
    .select()
    .from(schema.libraryAxisValues)
    .where(eq(schema.libraryAxisValues.axisId, a.id))
    .orderBy(asc(schema.libraryAxisValues.sortOrder))
    .all()
  return { ...a, values }
}
const results = (o: Array<{ result: string }>) => o.map((x) => x.result)

// ─── project character parts ────────────────────────────────────────────────

describe('character slot parts', () => {
  it('update_character links, sets outfit vars / local axes / LoRAs; undo restores', async () => {
    const p = project()
    const lib = await library()
    const { rows } = await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: lib.ch.name,
      outfit: [{ item: lib.item.name, vars: { color: 'red' } }, lib.skirt.id],
      axes: { Zipper: 'Open' },
      loras: [{ name: 'bibi_v6', strength: 0.7 }],
    })
    const c = slot(p.characterId)
    expect(c.libraryCharacterId).toBe(lib.ch.id)
    expect(JSON.parse(c.outfitItemIds!)).toEqual([
      { id: lib.item.id, vars: { color: 'red' } },
      { id: lib.skirt.id },
    ])
    expect(JSON.parse(c.axisValues!)).toEqual({
      [lib.zip.id]: lib.zip.values[1].id,
    })
    // default-on keyword of the LoRA comes along
    expect(JSON.parse(c.loras)).toEqual([
      { name: 'bibi_v6.safetensors', strength: 0.7, triggers: ['bibi', 'pink hair'] },
    ])
    // re-sending the outfit without vars keeps the stored value
    await h.apply('update_character', {
      characterId: p.characterId,
      outfit: [lib.skirt.name, lib.item.name],
    })
    expect(JSON.parse(slot(p.characterId).outfitItemIds!)).toEqual([
      { id: lib.skirt.id },
      { id: lib.item.id, vars: { color: 'red' } },
    ])
    expect(results(await h.undoAll(rows))).toEqual(['skip-changed'])
  })

  it('undo of a slot change; a later manual edit is not overwritten', async () => {
    const p = project()
    const lib = await library()
    const { rows } = await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: lib.ch.id,
      outfit: [lib.item.id],
    })
    expect(results(await h.undoAll(rows))).toEqual(['undone'])
    const c = slot(p.characterId)
    expect(c.libraryCharacterId).toBeNull()
    expect(JSON.parse(c.outfitItemIds!)).toEqual([])
  })

  it('unknown LoRA (list known) and foreign keywords are refused', async () => {
    const p = project()
    await expect(
      h.preview('update_character', {
        characterId: p.characterId,
        loras: ['nope'],
      }),
    ).rejects.toThrow(/Unknown LoRA "nope"/)
    await expect(
      h.preview('update_character', {
        characterId: p.characterId,
        loras: [{ name: 'flat', keywords: ['bibi'] }],
      }),
    ).rejects.toThrow(/no keyword "bibi"/)
  })

  it('unlinking with an empty outfit clears scene outfits; undo puts them back', async () => {
    const p = project()
    const lib = await library()
    await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: lib.ch.id,
    })
    await h.apply('set_character_scene_parts', {
      sceneIds: [p.s1],
      characterId: p.characterId,
      outfit: [lib.skirt.name],
    })
    const { rows } = await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: null,
    })
    expect(override(p.s1, p.characterId)?.outfitItemIds).toBeNull()
    expect(rows).toHaveLength(2)
    expect(results(await h.undoAll(rows))).toEqual(['undone', 'undone'])
    expect(slot(p.characterId).libraryCharacterId).toBe(lib.ch.id)
    expect(JSON.parse(override(p.s1, p.characterId)!.outfitItemIds!)).toEqual([
      { id: lib.skirt.id },
    ])
  })

  it('undo of a link keeps scene outfits the user set afterwards', async () => {
    const p = project()
    const lib = await library()
    const { rows } = await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: lib.ch.id,
    })
    // the user sets a scene outfit after the agent linked the slot
    db.insert(schema.characterSceneOverrides)
      .values({
        projectSceneId: p.s1,
        characterId: p.characterId,
        outfitItemIds: JSON.stringify([{ id: lib.skirt.id }]),
      })
      .run()
    expect(results(await h.undoAll(rows))).toEqual(['undone'])
    expect(slot(p.characterId).libraryCharacterId).toBeNull()
    expect(JSON.parse(override(p.s1, p.characterId)!.outfitItemIds!)).toEqual([
      { id: lib.skirt.id },
    ])
  })

  it('set_character_scene_parts: several scenes, global + local axes, reset, undo', async () => {
    const p = project()
    const lib = await library()
    await h.apply('update_character', {
      characterId: p.characterId,
      outfit: [lib.item.id],
    })
    const view = globalAxis('View')
    const { rows } = await h.apply('set_character_scene_parts', {
      sceneIds: [p.s1, p.s2],
      characterId: p.characterId,
      outfit: [{ item: lib.item.id, vars: { color: 'black' } }],
      axes: { View: 'Back', [`Zipper (${lib.item.name})`]: 'Open' },
    })
    for (const s of [p.s1, p.s2]) {
      const o = override(s, p.characterId)!
      expect(JSON.parse(o.outfitItemIds!)).toEqual([
        { id: lib.item.id, vars: { color: 'black' } },
      ])
      expect(JSON.parse(o.axisValues!)).toEqual({
        [view.id]: view.values.find((v) => v.name === 'Back')!.id,
        [lib.zip.id]: lib.zip.values[1].id,
      })
    }
    const reset = await h.apply('set_character_scene_parts', {
      sceneIds: [p.s2],
      characterId: p.characterId,
      reset: true,
    })
    const o2 = override(p.s2, p.characterId)!
    expect(o2.outfitItemIds).toBeNull()
    expect(JSON.parse(o2.axisValues!)).toEqual({})
    expect(results(await h.undoAll(reset.rows))).toEqual(['undone'])
    expect(JSON.parse(override(p.s2, p.characterId)!.axisValues!)).toHaveProperty(
      String(view.id),
    )
    expect(results(await h.undoAll(rows))).toEqual(['undone', 'undone'])
    expect(override(p.s1, p.characterId)!.outfitItemIds).toBeNull()
    expect(JSON.parse(override(p.s1, p.characterId)!.axisValues!)).toEqual({})
  })

  it('set_character_presence takes several scenes', async () => {
    const p = project()
    const { rows } = await h.apply('set_character_presence', {
      sceneIds: [p.s1, p.s2],
      characterId: p.characterId,
      presence: 'off',
    })
    expect(override(p.s1, p.characterId)!.presence).toBe('off')
    expect(override(p.s2, p.characterId)!.presence).toBe('off')
    expect(results(await h.undoAll(rows))).toEqual(['undone', 'undone'])
    expect(override(p.s2, p.characterId)!.presence).toBeNull()
  })

  it('detach_character copies + relinks; undo all relinks and removes the copies', async () => {
    const p = project()
    const lib = await library()
    await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: lib.ch.id,
      outfit: [{ item: lib.item.id, vars: { color: 'red' } }],
      axes: { Zipper: 'Open' },
    })
    const { rows, llm } = await h.apply('detach_character', {
      characterId: p.characterId,
    })
    const c = slot(p.characterId)
    expect(c.libraryCharacterId).not.toBe(lib.ch.id)
    const copyItem = (llm.itemIdMap as Record<string, number>)[String(lib.item.id)]
    expect(JSON.parse(c.outfitItemIds!)).toEqual([
      { id: copyItem, vars: { color: 'red' } },
    ])
    // the copy is reachable by name within the project (global wins only for globals)
    const copyRow = db
      .select()
      .from(schema.libraryCharacters)
      .where(eq(schema.libraryCharacters.id, c.libraryCharacterId!))
      .get()!
    expect(copyRow.projectId).toBe(p.projectId)
    const out = await h.undoAll(rows)
    expect(out.every((o) => o.result === 'undone')).toBe(true)
    const back = slot(p.characterId)
    expect(back.libraryCharacterId).toBe(lib.ch.id)
    expect(JSON.parse(back.outfitItemIds!)).toEqual([
      { id: lib.item.id, vars: { color: 'red' } },
    ])
    expect(JSON.parse(back.axisValues!)).toEqual({
      [lib.zip.id]: lib.zip.values[1].id,
    })
    expect(
      db
        .select()
        .from(schema.libraryCharacters)
        .where(eq(schema.libraryCharacters.id, copyRow.id))
        .get(),
    ).toBeUndefined()
  })
})

// ─── LoRAs ──────────────────────────────────────────────────────────────────

describe('LoRA tools', () => {
  it('update_project_parameters refuses loras; set_project_loras + undo', async () => {
    const p = project()
    await expect(
      h.preview('update_project_parameters', {
        projectId: p.projectId,
        set: { loras: [] },
      }),
    ).rejects.toThrow(/Unknown parameter "loras"/)
    const { rows } = await h.apply('set_project_loras', {
      projectId: p.projectId,
      loras: ['flat'],
    })
    const params = () =>
      JSON.parse(
        db
          .select()
          .from(schema.projects)
          .where(eq(schema.projects.id, p.projectId))
          .get()!.parameters!,
      ) as Record<string, unknown>
    expect(params().loras).toEqual([
      { name: 'flat.safetensors', strength: 1, triggers: [] },
    ])
    expect(results(await h.undoAll(rows))).toEqual(['undone'])
    expect(params().loras).toBeUndefined()
  })

  it('set_scene_loras: add, project off, undo', async () => {
    const p = project()
    await h.apply('set_project_loras', {
      projectId: p.projectId,
      loras: ['flat'],
    })
    const { rows } = await h.apply('set_scene_loras', {
      sceneIds: [p.s1],
      add: [{ name: 'bibi_v6.safetensors', strength: 0.5, keywords: ['bibi'] }],
      projectOff: ['flat'],
    })
    const s = () =>
      db
        .select()
        .from(schema.projectScenes)
        .where(eq(schema.projectScenes.id, p.s1))
        .get()!
    expect(JSON.parse(s().loras)).toEqual([
      { name: 'bibi_v6.safetensors', strength: 0.5, triggers: ['bibi'] },
    ])
    expect(JSON.parse(s().loraOff)).toEqual(['flat.safetensors'])
    expect(results(await h.undoAll(rows))).toEqual(['undone'])
    expect(JSON.parse(s().loras)).toEqual([])
    expect(JSON.parse(s().loraOff)).toEqual([])
  })

  it('update_lora edits keywords / default strength; undo restores', async () => {
    const { rows } = await h.apply('update_lora', {
      name: 'bibi_v6',
      add: ['twin tails'],
      on: ['twin tails'],
      off: ['pink hair'],
      defaultStrength: 0.8,
    })
    const row = () =>
      db
        .select()
        .from(schema.loras)
        .where(eq(schema.loras.name, 'bibi_v6.safetensors'))
        .get()!
    expect(
      JSON.parse(row().triggers).map(
        (t: { text: string; defaultOn: boolean }) => [t.text, t.defaultOn],
      ),
    ).toEqual([
      ['bibi', true],
      ['pink hair', false],
      ['twin tails', true],
    ])
    expect(row().defaultStrength).toBe(0.8)
    expect(results(await h.undoAll(rows))).toEqual(['undone'])
    expect(row().defaultStrength).toBe(1)
    expect(JSON.parse(row().triggers)).toHaveLength(2)
  })
})

// ─── library: items, characters, variables, fragments ──────────────────────

describe('parts library tools', () => {
  it('renameVariables rewrites tokens + stored values; undo renames back', async () => {
    const p = project()
    const lib = await library()
    await h.apply('update_character', {
      characterId: p.characterId,
      outfit: [{ item: lib.item.id, vars: { color: 'red' } }],
    })
    const preset = await libraryWrites.createPreset({
      name: uniq('Uniform'),
      itemIds: [{ id: lib.item.id, vars: { color: 'grey' } }],
    })
    const { rows } = await h.apply('update_outfit_item', {
      id: lib.item.id,
      renameVariables: { color: 'colour' },
      variables: [{ name: 'colour' }, { name: 'size', default: 'M' }],
    })
    const frag = () =>
      db
        .select()
        .from(schema.fragments)
        .where(eq(schema.fragments.itemId, lib.item.id))
        .get()!.text
    expect(frag()).toBe('@{var:colour} blazer')
    expect(JSON.parse(slot(p.characterId).outfitItemIds!)).toEqual([
      { id: lib.item.id, vars: { colour: 'red' } },
    ])
    const presetRow = () =>
      db
        .select()
        .from(schema.outfitPresets)
        .where(eq(schema.outfitPresets.id, preset.id))
        .get()!
    expect(JSON.parse(presetRow().itemIds!)).toEqual([
      { id: lib.item.id, vars: { colour: 'grey' } },
    ])
    expect(results(await h.undoAll(rows))).toEqual(['undone'])
    expect(frag()).toBe('@{var:color} blazer')
    expect(JSON.parse(presetRow().itemIds!)).toEqual([
      { id: lib.item.id, vars: { color: 'grey' } },
    ])
    const item = db
      .select()
      .from(schema.outfitItems)
      .where(eq(schema.outfitItems.id, lib.item.id))
      .get()!
    expect(JSON.parse(item.variables!)).toEqual([
      { name: 'color', default: 'navy' },
    ])
  })

  it('cover rules by area name; undo is skipped after a manual edit', async () => {
    const lib = await library()
    const { rows } = await h.apply('update_outfit_item', {
      id: lib.item.id,
      coverRules: [{ conditions: { View: ['Front'] }, covers: ['Top'] }],
    })
    const item = () =>
      db
        .select()
        .from(schema.outfitItems)
        .where(eq(schema.outfitItems.id, lib.item.id))
        .get()!
    expect(JSON.parse(item().coverRules!)).toHaveLength(1)
    await libraryWrites.updateOutfitItem({ id: lib.item.id, coverRules: [] })
    expect(results(await h.undoAll(rows))).toEqual(['skip-changed'])
  })

  it('fragments: insert at index, move; undo restores the order', async () => {
    const lib = await library()
    await libraryWrites.createFragment({ itemId: lib.item.id, text: 'b' })
    const texts = () =>
      db
        .select()
        .from(schema.fragments)
        .where(eq(schema.fragments.itemId, lib.item.id))
        .orderBy(asc(schema.fragments.sortOrder), asc(schema.fragments.id))
        .all()
        .map((f) => f.text)
    const add = await h.apply('add_fragments', {
      owner: { itemId: lib.item.id },
      fragments: [{ text: 'first' }],
      index: 0,
    })
    expect(texts()).toEqual(['first', '@{var:color} blazer', 'b'])
    const bId = db
      .select()
      .from(schema.fragments)
      .all()
      .find((f) => f.itemId === lib.item.id && f.text === 'b')!.id
    const mv = await h.apply('update_fragment', { fragmentId: bId, index: 0 })
    expect(texts()).toEqual(['b', 'first', '@{var:color} blazer'])
    expect(results(await h.undoAll(mv.rows))).toEqual(['undone'])
    expect(texts()).toEqual(['first', '@{var:color} blazer', 'b'])
    await h.undoAll(add.rows)
    expect(texts()).toEqual(['@{var:color} blazer', 'b'])
  })

  it('delete_library_character: undo recreates fragments + local axes and relinks slots', async () => {
    const p = project()
    const lib = await library()
    const pose = await libraryWrites.createAxis({
      name: 'Pose',
      ownerCharacterId: lib.ch.id,
      values: ['Stand', 'Sit'],
    })
    await libraryWrites.createFragment({
      characterId: lib.ch.id,
      text: 'sitting',
      conditions: { [pose.id]: [pose.values[1].id] },
    })
    await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: lib.ch.id,
      axes: { Pose: 'Sit' },
    })
    const pre = await h.preview('delete_library_character', { id: lib.ch.id })
    expect(pre.irreversible).toBe(false)
    const { rows } = await h.apply('delete_library_character', { id: lib.ch.id })
    expect(slot(p.characterId).libraryCharacterId).toBeNull()
    expect(results(await h.undoAll(rows))).toEqual(['undone'])
    const c = slot(p.characterId)
    expect(c.libraryCharacterId).not.toBeNull()
    const recreated = c.libraryCharacterId!
    const newAxis = db
      .select()
      .from(schema.libraryAxes)
      .all()
      .find((a) => a.ownerCharacterId === recreated)!
    const sit = db
      .select()
      .from(schema.libraryAxisValues)
      .all()
      .find((v) => v.axisId === newAxis.id && v.name === 'Sit')!
    expect(JSON.parse(c.axisValues!)).toEqual({ [newAxis.id]: sit.id })
    const fr = db
      .select()
      .from(schema.fragments)
      .where(eq(schema.fragments.characterId, recreated))
      .orderBy(asc(schema.fragments.sortOrder))
      .all()
    expect(fr.map((f) => f.text)).toEqual(['silver hair', 'sitting'])
    expect(JSON.parse(fr[1].conditions!)).toEqual({ [newAxis.id]: [sit.id] })
  })

  it('Undo all after create → local axis → fragments → delete leaves nothing behind', async () => {
    const name = uniq('Temp')
    const c = await h.apply('create_library_character', { name })
    const id = c.llm.libraryCharacterId as number
    const ax = await h.apply('create_axis', {
      name: 'Mood',
      values: ['Calm', 'Angry'],
      owner: { characterId: id },
    })
    const fr = await h.apply('add_fragments', {
      owner: { characterId: id },
      fragments: [
        { text: 'smile', conditions: { Mood: ['Calm'] } },
        { text: 'scowl' },
      ],
    })
    const capeName = uniq('Cape')
    const it2 = await h.apply('create_outfit_item', { name: capeName })
    const itemId = it2.llm.outfitItemId as number
    const fr2 = await h.apply('add_fragments', {
      owner: { itemId },
      fragments: [{ text: 'red cape' }],
    })
    const del = await h.apply('delete_library_character', { id })
    const del2 = await h.apply('delete_outfit_item', { id: itemId })
    const rows = [
      ...c.rows,
      ...ax.rows,
      ...fr.rows,
      ...it2.rows,
      ...fr2.rows,
      ...del.rows,
      ...del2.rows,
    ]
    const out = await h.undoAll(rows)
    expect(results(out).every((r) => r === 'undone')).toBe(true)
    const all = (t: typeof schema.libraryCharacters | typeof schema.outfitItems) =>
      db.select().from(t).all()
    expect(all(schema.libraryCharacters).some((x) => x.name === name)).toBe(false)
    expect(all(schema.outfitItems).some((x) => x.name === capeName)).toBe(false)
    expect(
      db
        .select()
        .from(schema.fragments)
        .all()
        .some((f) => ['smile', 'scowl', 'red cape'].includes(f.text ?? '')),
    ).toBe(false)
    expect(
      db.select().from(schema.libraryAxes).all().some((a) => a.name === 'Mood'),
    ).toBe(false)
  })

  it('library deletes refresh every project that uses the row', async () => {
    const lib = await library()
    const p1 = project()
    const p2 = project()
    const p3 = project()
    for (const p of [p1, p2])
      db.update(schema.characters)
        .set({ libraryCharacterId: lib.ch.id })
        .where(eq(schema.characters.id, p.characterId))
        .run()
    db.insert(schema.characterSceneOverrides)
      .values({
        projectSceneId: p3.s1,
        characterId: p3.characterId,
        outfitItemIds: JSON.stringify([{ id: lib.skirt.id }]),
      })
      .run()
    const projectsOf = (b: Array<{ type: string; id?: string }> | undefined) =>
      (b ?? [])
        .filter((t) => t.type === 'project')
        .map((t) => Number(t.id))
        .sort((x, y) => x - y)
    const a = await h.apply('delete_library_character', { id: lib.ch.id })
    expect(projectsOf(a.out.broadcast)).toEqual([p1.projectId, p2.projectId])
    const b = await h.apply('delete_outfit_item', { id: lib.skirt.id })
    expect(projectsOf(b.out.broadcast)).toEqual([p3.projectId])
  })

  it('delete with linked images is irreversible', async () => {
    const lib = await library()
    const p = project()
    const job = db
      .insert(schema.generationJobs)
      .values({
        projectId: p.projectId,
        projectSceneId: p.s1,
        resolvedPrompts: '{}',
        resolvedParameters: '{}',
      })
      .returning()
      .get()
    const img = db
      .insert(schema.generatedImages)
      .values({
        jobId: job.id,
        projectId: p.projectId,
        projectSceneId: p.s1,
        filePath: 'data/images/x.png',
      })
      .returning()
      .get()
    db.insert(schema.imageLibraryLinks)
      .values({ imageId: img.id, kind: 'item', refId: lib.item.id })
      .run()
    const pre = await h.preview('delete_outfit_item', { id: lib.item.id })
    expect(pre.irreversible).toBe(true)
  })

  it('delete_outfit_item: undo puts the item back into outfits and presets', async () => {
    const p = project()
    const lib = await library()
    await h.apply('update_character', {
      characterId: p.characterId,
      outfit: [{ item: lib.item.id, vars: { color: 'red' } }],
    })
    const preset = await libraryWrites.createPreset({
      name: uniq('Set'),
      itemIds: [{ id: lib.item.id }, { id: lib.skirt.id }],
    })
    const { rows } = await h.apply('delete_outfit_item', { id: lib.item.id })
    expect(results(await h.undoAll(rows))).toEqual(['undone'])
    const outfit = JSON.parse(slot(p.characterId).outfitItemIds!) as Array<{
      id: number
      vars?: Record<string, string>
    }>
    expect(outfit).toHaveLength(1)
    expect(outfit[0].id).not.toBe(lib.item.id)
    expect(outfit[0].vars).toEqual({ color: 'red' })
    const pr = JSON.parse(
      db
        .select()
        .from(schema.outfitPresets)
        .where(eq(schema.outfitPresets.id, preset.id))
        .get()!.itemIds!,
    ) as Array<{ id: number }>
    expect(pr.map((e) => e.id)).toEqual([outfit[0].id, lib.skirt.id])
  })

  it('duplicate_outfit_item: undo removes the copy unless it was edited', async () => {
    const lib = await library()
    const a = await h.apply('duplicate_outfit_item', { id: lib.item.id })
    const copyId = a.llm.outfitItemId as number
    expect(
      db
        .select()
        .from(schema.fragments)
        .where(eq(schema.fragments.itemId, copyId))
        .all(),
    ).toHaveLength(1)
    await libraryWrites.createFragment({ itemId: copyId, text: 'extra' })
    expect(results(await h.undoAll(a.rows))).toEqual(['skip-in-use'])
    const b = await h.apply('duplicate_outfit_item', { id: lib.item.id })
    expect(results(await h.undoAll(b.rows))).toEqual(['undone'])
  })

  it('duplicate / detach copies: undo is skipped after a same-count edit (text, conditions, local axes)', async () => {
    const lib = await library()
    // fragment text edited (count unchanged)
    const a = await h.apply('duplicate_library_character', { id: lib.ch.id })
    const copyChar = a.llm.libraryCharacterId as number
    const f = db
      .select()
      .from(schema.fragments)
      .where(eq(schema.fragments.characterId, copyChar))
      .get()!
    await libraryWrites.updateFragment({ id: f.id, text: 'gold hair' })
    expect(results(await h.undoAll(a.rows))).toEqual(['skip-in-use'])
    // local axis value added (fragments untouched)
    const b = await h.apply('duplicate_outfit_item', { id: lib.item.id })
    const copyItem = b.llm.outfitItemId as number
    const zip = db
      .select()
      .from(schema.libraryAxes)
      .where(eq(schema.libraryAxes.ownerItemId, copyItem))
      .get()!
    await libraryWrites.createAxisValue({ axisId: zip.id, name: 'Half' })
    expect(results(await h.undoAll(b.rows))).toEqual(['skip-in-use'])
    // fragment condition edited on a detach copy
    const p = project()
    await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: lib.ch.id,
      outfit: [lib.item.id],
    })
    const d = await h.apply('detach_character', { characterId: p.characterId })
    const itemCopy = (d.llm.itemIdMap as Record<string, number>)[
      String(lib.item.id)
    ]
    const itemFrag = db
      .select()
      .from(schema.fragments)
      .where(eq(schema.fragments.itemId, itemCopy))
      .get()!
    const view = globalAxis('View')
    await libraryWrites.updateFragment({
      id: itemFrag.id,
      conditions: { [view.id]: [view.values[0].id] },
    })
    const out = await h.undoAll(d.rows)
    expect(
      db
        .select()
        .from(schema.outfitItems)
        .where(eq(schema.outfitItems.id, itemCopy))
        .get(),
    ).toBeDefined()
    expect(results(out)).toContain('skip-in-use')
  })
})

// ─── presets, axes, areas ───────────────────────────────────────────────────

describe('presets, axes and areas', () => {
  it('preset create / update keeps vars / delete + undo recreate', async () => {
    const lib = await library()
    const name = uniq('Uniform')
    await h.apply('create_preset', {
      name,
      items: [{ item: lib.item.name, vars: { color: 'red' } }],
    })
    const row = () =>
      db
        .select()
        .from(schema.outfitPresets)
        .all()
        .find((x) => x.name === name)
    await h.apply('update_preset', {
      name,
      items: [lib.skirt.id, lib.item.id],
    })
    expect(JSON.parse(row()!.itemIds!)).toEqual([
      { id: lib.skirt.id },
      { id: lib.item.id, vars: { color: 'red' } },
    ])
    const del = await h.apply('delete_preset', { name })
    expect(row()).toBeUndefined()
    expect(results(await h.undoAll(del.rows))).toEqual(['undone'])
    expect(JSON.parse(row()!.itemIds!)).toHaveLength(2)
  })

  it('create_axis / update_axis (rename, reorder = new default) / delete + undo', async () => {
    h.fakeTab()
    const name = uniq('Mood')
    const c = await h.apply('create_axis', {
      name,
      values: ['Calm', 'Angry'],
    })
    const axisId = c.llm.axisId as number
    const values = () =>
      db
        .select()
        .from(schema.libraryAxisValues)
        .where(eq(schema.libraryAxisValues.axisId, axisId))
        .orderBy(asc(schema.libraryAxisValues.sortOrder))
        .all()
        .map((v) => v.name)
    const u = await h.apply('update_axis', {
      axis: axisId,
      renameValues: { Angry: 'Mad' },
      values: ['Mad', 'Calm'],
    })
    expect(values()).toEqual(['Mad', 'Calm'])
    expect(results(await h.undoAll(u.rows))).toEqual(['undone'])
    expect(values()).toEqual(['Calm', 'Angry'])
    const pre = await h.preview('delete_axis', { axis: name })
    expect(pre.irreversible).toBe(false)
    const d = await h.apply('delete_axis', { axis: name })
    expect(results(await h.undoAll(d.rows))).toEqual(['undone'])
    const back = db
      .select()
      .from(schema.libraryAxes)
      .all()
      .find((a) => a.name === name)!
    expect(
      db
        .select()
        .from(schema.libraryAxisValues)
        .where(eq(schema.libraryAxisValues.axisId, back.id))
        .orderBy(asc(schema.libraryAxisValues.sortOrder))
        .all()
        .map((v) => v.name),
    ).toEqual(['Calm', 'Angry'])
  })

  it('deleting an axis / value used in a condition is irreversible; an unused value comes back', async () => {
    h.fakeTab()
    const lib = await library()
    await libraryWrites.createFragment({
      itemId: lib.item.id,
      text: 'open',
      conditions: { [lib.zip.id]: [lib.zip.values[1].id] },
    })
    const pre = await h.preview('delete_axis', {
      axis: `Zipper (${lib.item.name})`,
    })
    expect(pre.irreversible).toBe(true)
    const pv = await h.preview('delete_axis_value', {
      axis: 'Zipper',
      owner: { itemId: lib.item.id },
      value: 'Open',
    })
    expect(pv.irreversible).toBe(true)
    const d = await h.apply('delete_axis_value', {
      axis: `Zipper (${lib.item.name})`,
      value: 'Closed',
    })
    expect(results(await h.undoAll(d.rows))).toEqual(['undone'])
    expect(
      db
        .select()
        .from(schema.libraryAxisValues)
        .where(eq(schema.libraryAxisValues.axisId, lib.zip.id))
        .orderBy(asc(schema.libraryAxisValues.sortOrder))
        .all()
        .map((v) => v.name),
    ).toEqual(['Closed', 'Open'])
  })

  it('create_axis / create_area undo still removes them after a sibling reorder', async () => {
    const axName = uniq('Light')
    const c = await h.apply('create_axis', { name: axName, values: ['Day'] })
    const axisId = c.llm.axisId as number
    const globals = db
      .select()
      .from(schema.libraryAxes)
      .all()
      .filter((a) => a.ownerCharacterId == null && a.ownerItemId == null)
      .map((a) => a.id)
    await libraryWrites.reorderAxes({
      ids: [axisId, ...globals.filter((x) => x !== axisId)],
    })
    const areaName = uniq('Belt')
    const ar = await h.apply('create_area', { name: areaName })
    const areaId = db
      .select()
      .from(schema.libraryAreas)
      .all()
      .find((a) => a.name === areaName)!.id
    const areas = db.select().from(schema.libraryAreas).all().map((a) => a.id)
    await libraryWrites.reorderAreas({
      ids: [areaId, ...areas.filter((x) => x !== areaId)],
    })
    expect(results(await h.undoAll([...c.rows, ...ar.rows]))).toEqual([
      'undone',
      'undone',
    ])
  })

  it('areas: create under a parent, move, delete + undo; a used area is irreversible', async () => {
    const name = uniq('Collar')
    await h.apply('create_area', { name, parent: 'Top' })
    const row = () =>
      db
        .select()
        .from(schema.libraryAreas)
        .all()
        .find((a) => a.name === name)
    const top = db
      .select()
      .from(schema.libraryAreas)
      .all()
      .find((a) => a.name === 'Top')!
    expect(row()!.parentId).toBe(top.id)
    const u = await h.apply('update_area', { area: name, parent: null })
    expect(row()!.parentId).toBeNull()
    expect(results(await h.undoAll(u.rows))).toEqual(['undone'])
    expect(row()!.parentId).toBe(top.id)
    const d = await h.apply('delete_area', { area: name })
    expect(results(await h.undoAll(d.rows))).toEqual(['undone'])
    expect(row()!.parentId).toBe(top.id)
    expect((await h.preview('delete_area', { area: 'Top' })).irreversible).toBe(
      true,
    )
  })
})

// ─── Quick Generate refs to the library (browser state) ────────────────────

describe('Quick refs to the library', () => {
  it('deleting an axis value Quick has chosen is irreversible; with no tab to ask too', async () => {
    const ax = await libraryWrites.createAxis({
      name: uniq('Q'),
      values: ['A', 'B', 'C'],
    })
    h.fakeTab({ globalAxisValues: { [ax.id]: ax.values[1].id } })
    const used = await h.preview('delete_axis_value', {
      axis: ax.id,
      value: 'B',
    })
    expect(used.irreversible).toBe(true)
    expect(used.irreversibleReason).toMatch(/Quick Generate has it set/)
    expect(
      (await h.preview('delete_axis', { axis: ax.id })).irreversibleReason,
    ).toMatch(/Quick Generate has it set/)
    const free = await h.preview('delete_axis_value', { axis: ax.id, value: 'C' })
    expect(free.irreversible).toBe(false)
    __resetClientChannelForTests()
    const unknown = await h.preview('delete_axis_value', {
      axis: ax.id,
      value: 'C',
    })
    expect(unknown.irreversible).toBe(true)
    expect(unknown.irreversibleReason).toMatch(/no app tab/)
  })

  it('undo of a library character / outfit item delete relinks Quick characters', async () => {
    const lib = await library()
    const pose = await libraryWrites.createAxis({
      name: 'Pose',
      ownerCharacterId: lib.ch.id,
      values: ['Stand', 'Sit'],
    })
    const tab = h.fakeTab({
      characters: [
        {
          id: 'c0',
          name: 'Rina',
          prompt: '',
          negative: '',
          libraryCharacterId: lib.ch.id,
          outfit: [{ id: lib.item.id, vars: { color: 'red' } }],
          axisValues: {
            [pose.id]: pose.values[1].id,
            [lib.zip.id]: lib.zip.values[1].id,
          },
        },
      ],
    })
    const a = await h.apply('delete_library_character', { id: lib.ch.id })
    const b = await h.apply('delete_outfit_item', { id: lib.item.id })
    expect(results(await h.undoAll([...a.rows, ...b.rows]))).toEqual([
      'undone',
      'undone',
    ])
    const ch = db
      .select()
      .from(schema.libraryCharacters)
      .all()
      .find((x) => x.name === lib.ch.name)!
    const item = db
      .select()
      .from(schema.outfitItems)
      .all()
      .find((x) => x.name === lib.item.name)!
    const newPose = db
      .select()
      .from(schema.libraryAxes)
      .where(eq(schema.libraryAxes.ownerCharacterId, ch.id))
      .get()!
    const newZip = db
      .select()
      .from(schema.libraryAxes)
      .where(eq(schema.libraryAxes.ownerItemId, item.id))
      .get()!
    const sit = db
      .select()
      .from(schema.libraryAxisValues)
      .where(eq(schema.libraryAxisValues.axisId, newPose.id))
      .all()
      .find((v) => v.name === 'Sit')!
    const open = db
      .select()
      .from(schema.libraryAxisValues)
      .where(eq(schema.libraryAxisValues.axisId, newZip.id))
      .all()
      .find((v) => v.name === 'Open')!
    expect(ch.id).not.toBe(lib.ch.id)
    expect(tab.quick.characters[0]).toMatchObject({
      libraryCharacterId: ch.id,
      outfit: [{ id: item.id, vars: { color: 'red' } }],
      axisValues: { [newPose.id]: sit.id, [newZip.id]: open.id },
    })
  })
})

// ─── Quick Generate characters ──────────────────────────────────────────────

describe('Quick characters', () => {
  it('outfit edits keep vars; axes / LoRAs; duplicate and move + undo', async () => {
    const lib = await library()
    const tab = h.fakeTab({
      characters: [
        {
          id: 'c0',
          name: 'Rina',
          prompt: '',
          negative: '',
          outfit: [{ id: lib.item.id, vars: { color: 'red' } }],
        },
      ],
    })
    await h.apply('quick_update_character', {
      index: 0,
      outfit: [lib.skirt.name, lib.item.name],
      axes: { Zipper: 'Open' },
      loras: ['bibi_v6'],
    })
    expect(tab.quick.characters[0]).toMatchObject({
      outfit: [{ id: lib.skirt.id }, { id: lib.item.id, vars: { color: 'red' } }],
      axisValues: { [lib.zip.id]: lib.zip.values[1].id },
      loras: [
        { name: 'bibi_v6.safetensors', strength: 1, triggers: ['bibi', 'pink hair'] },
      ],
    })
    const dup = await h.apply('quick_duplicate_character', { name: 'Rina' })
    expect(tab.quick.characters.map((c) => c.name)).toEqual([
      'Rina',
      'Rina copy',
    ])
    const mv = await h.apply('quick_move_character', { index: 1, to: 0 })
    expect(tab.quick.characters.map((c) => c.name)).toEqual([
      'Rina copy',
      'Rina',
    ])
    expect(results(await h.undoAll([...dup.rows, ...mv.rows]))).toEqual([
      'undone',
      'undone',
    ])
    expect(tab.quick.characters.map((c) => c.name)).toEqual(['Rina'])
  })

  it('quick_add_character takes position, outfit and axes', async () => {
    const lib = await library()
    const tab = h.fakeTab()
    await h.apply('quick_add_character', {
      name: 'Mio',
      position: { mode: 'fixed', x: 0.3, y: 0.5 },
      outfit: [{ item: lib.item.id, vars: { color: 'white' } }],
      axes: { Zipper: 'Closed' },
    })
    expect(tab.quick.characters[0]).toMatchObject({
      name: 'Mio',
      position: { mode: 'fixed', x: 0.3, y: 0.5 },
      outfit: [{ id: lib.item.id, vars: { color: 'white' } }],
      axisValues: { [lib.zip.id]: lib.zip.values[0].id },
    })
  })
})

// ─── reads ──────────────────────────────────────────────────────────────────

describe('reads', () => {
  it('local axes with the same name stay apart (labels) and list value ids', async () => {
    const p = project()
    const a = await library()
    const b = await library()
    await h.apply('update_character', {
      characterId: p.characterId,
      outfit: [a.item.id, b.item.id],
      axes: {
        [`Zipper (${a.item.name})`]: 'Open',
        [`Zipper (${b.item.name})`]: 'Closed',
      },
    })
    const ctx = h.ctxFor()
    const out = await readTool('get_character').run(
      { characterId: p.characterId },
      ctx,
    )
    const data = JSON.parse(out.llmText) as { axisValues: Record<string, string> }
    expect(data.axisValues).toEqual({
      [`Zipper (${a.item.name})`]: 'Open',
      [`Zipper (${b.item.name})`]: 'Closed',
    })
    const axes = await readTool('list_library').run({ kind: 'axes' }, ctx)
    expect(axes.llmText).toContain(`"label":"Zipper (${a.item.name})"`)
    const areas = await readTool('list_library').run({ kind: 'areas' }, ctx)
    expect(areas.llmText).toContain('"parent":"Top"')
    const loras = await readTool('list_loras').run({ query: 'bibi' }, ctx)
    expect(loras.llmText).toContain('bibi_v6.safetensors')
  })
})

const { enrichScreen } = await import('../screen-names')

describe('hair', () => {
  async function hairItem(name = uniq('Bob')) {
    const { llm } = await h.apply('create_outfit_item', { name, kind: 'hair' })
    const id = llm.outfitItemId as number
    await libraryWrites.createFragment({ itemId: id, text: `${name} hair` })
    return { id, name }
  }
  const item = (id: number) =>
    db
      .select()
      .from(schema.outfitItems)
      .where(eq(schema.outfitItems.id, id))
      .get()
  const libChar = (id: number) =>
    db
      .select()
      .from(schema.libraryCharacters)
      .where(eq(schema.libraryCharacters.id, id))
      .get()!

  it('create_outfit_item kind hair: Hair area, no cover rules, listed apart', async () => {
    const bob = await hairItem()
    const row = item(bob.id)!
    expect(row.kind).toBe('hair')
    const hairArea = db
      .select()
      .from(schema.libraryAreas)
      .all()
      .find((a) => a.name === 'Hair')!
    expect(JSON.parse(row.areaIds!)).toEqual([hairArea.id])
    await expect(
      h.apply('update_outfit_item', {
        id: bob.id,
        coverRules: [{ covers: ['Top'] }],
      }),
    ).rejects.toThrow(/hair item/)
    const ctx = h.ctxFor()
    const hairList = await readTool('list_library').run({ kind: 'hair' }, ctx)
    expect(hairList.llmText).toContain(bob.name)
    const outfits = await readTool('list_library').run({ kind: 'outfits' }, ctx)
    expect(outfits.llmText).not.toContain(bob.name)
    const got = await readTool('get_outfit_item').run({ id: bob.id }, ctx)
    expect(JSON.parse(got.llmText).kind).toBe('hair')
  })

  it('outfits: one hair moves first, two are refused', async () => {
    const p = project()
    const lib = await library()
    const bob = await hairItem()
    const tails = await hairItem(uniq('Twintails'))
    await expect(
      h.apply('update_character', {
        characterId: p.characterId,
        outfit: [bob.id, lib.item.id, tails.id],
      }),
    ).rejects.toThrow(/Only one hair item per outfit/)
    await h.apply('update_character', {
      characterId: p.characterId,
      outfit: [lib.item.id, bob.id],
    })
    expect(
      (JSON.parse(slot(p.characterId).outfitItemIds!) as Array<{ id: number }>)
        .map((e) => e.id),
    ).toEqual([bob.id, lib.item.id])
    await expect(
      h.apply('create_preset', { name: uniq('Set'), items: [bob.id, tails.id] }),
    ).rejects.toThrow(/Only one hair item per outfit/)
  })

  it('library default hair: set, refuse an outfit item, undo', async () => {
    const lib = await library()
    const bob = await hairItem()
    await expect(
      h.apply('update_library_character', {
        id: lib.ch.id,
        defaultHair: lib.item.id,
      }),
    ).rejects.toThrow(/not a hair item/)
    const { rows } = await h.apply('update_library_character', {
      id: lib.ch.id,
      defaultHair: bob.name,
    })
    expect(JSON.parse(libChar(lib.ch.id).defaultHair!)).toEqual({ id: bob.id })
    const got = await readTool('get_library_character').run(
      { id: lib.ch.id },
      h.ctxFor(),
    )
    expect(JSON.parse(got.llmText).defaultHair.item).toBe(bob.name)
    expect(results(await h.undoAll(rows))).toEqual(['undone'])
    expect(libChar(lib.ch.id).defaultHair).toBeNull()

    const created = await h.apply('create_library_character', {
      name: uniq('WithHair'),
      defaultHair: { item: bob.id },
    })
    const id = created.llm.libraryCharacterId as number
    expect(JSON.parse(libChar(id).defaultHair!)).toEqual({ id: bob.id })
    expect(results(await h.undoAll(created.rows))).toEqual(['undone'])
  })

  it('scene hair: entry / none / default, resolved hair in reads, undo', async () => {
    const p = project()
    const lib = await library()
    const bob = await hairItem()
    const tails = await hairItem(uniq('Twintails'))
    await libraryWrites.updateLibraryCharacter({
      id: lib.ch.id,
      defaultHair: { id: bob.id },
    })
    await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: lib.ch.id,
    })
    const ctx = h.ctxFor()
    const sceneRead = async () =>
      JSON.parse(
        (await readTool('get_scene').run({ sceneId: p.s1 }, ctx)).llmText,
      ).characters[0] as { hair: unknown; resolvedHair: unknown }
    expect((await sceneRead()).resolvedHair).toEqual({
      name: bob.name,
      source: 'character',
    })
    const a = await h.apply('set_character_scene_parts', {
      sceneIds: [p.s1],
      characterId: p.characterId,
      hair: tails.name,
    })
    expect(JSON.parse(override(p.s1, p.characterId)!.hair!)).toEqual({
      id: tails.id,
    })
    expect((await sceneRead()).resolvedHair).toEqual({
      name: tails.name,
      source: 'scene',
    })
    const preview = JSON.parse(
      (
        await readTool('preview_prompts').run(
          { projectId: p.projectId, sceneId: p.s1 },
          ctx,
        )
      ).llmText,
    ) as { characters: Array<{ hair?: unknown; prompt: string }> }
    expect(preview.characters[0].hair).toEqual({
      name: tails.name,
      source: 'scene',
    })
    expect(preview.characters[0].prompt).toContain(`${tails.name} hair`)
    const screen = enrichScreen({
      route: '/workspace',
      title: '',
      projectId: p.projectId,
      sceneId: p.s1,
    })
    expect(screen.hair).toEqual([
      { character: 'Rina', name: tails.name, source: 'scene' },
    ])
    const b = await h.apply('set_character_scene_parts', {
      sceneIds: [p.s1],
      characterId: p.characterId,
      hair: 'none',
    })
    expect(JSON.parse(override(p.s1, p.characterId)!.hair!)).toBe('none')
    expect((await sceneRead()).resolvedHair).toEqual({
      name: null,
      source: 'none',
    })
    const c = await h.apply('set_character_scene_parts', {
      sceneIds: [p.s1],
      characterId: p.characterId,
      hair: 'default',
    })
    expect(override(p.s1, p.characterId)!.hair).toBeNull()
    expect(results(await h.undoAll([...a.rows, ...b.rows, ...c.rows]))).toEqual([
      'undone',
      'undone',
      'undone',
    ])
    expect(override(p.s1, p.characterId)!.hair).toBeNull()
    await expect(
      h.apply('set_character_scene_parts', {
        sceneIds: [p.s1],
        characterId: p.characterId,
        hair: lib.item.id,
      }),
    ).rejects.toThrow(/not a hair item/)
  })

  it('delete of a hair item: undo restores default / scene hair on the new id', async () => {
    const p = project()
    const lib = await library()
    const bob = await hairItem()
    await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: lib.ch.id,
    })
    const setDefault = await h.apply('update_library_character', {
      id: lib.ch.id,
      defaultHair: { item: bob.id },
    })
    const setScene = await h.apply('set_character_scene_parts', {
      sceneIds: [p.s1],
      characterId: p.characterId,
      hair: bob.id,
    })
    const del = await h.apply('delete_outfit_item', { id: bob.id })
    expect(libChar(lib.ch.id).defaultHair).toBeNull()
    expect(override(p.s1, p.characterId)!.hair).toBeNull()
    expect(results(await h.undoAll(del.rows))).toEqual(['undone'])
    const newId = JSON.parse(libChar(lib.ch.id).defaultHair!).id as number
    expect(newId).not.toBe(bob.id)
    expect(item(newId)!.kind).toBe('hair')
    expect(JSON.parse(override(p.s1, p.characterId)!.hair!)).toEqual({
      id: newId,
    })
    // The earlier hair edits follow the recreated item
    expect(results(await h.undoAll(setScene.rows))).toEqual(['undone'])
    expect(override(p.s1, p.characterId)!.hair).toBeNull()
    expect(results(await h.undoAll(setDefault.rows))).toEqual(['undone'])
    expect(libChar(lib.ch.id).defaultHair).toBeNull()
  })

  const ids = (raw: string | null) =>
    (JSON.parse(raw ?? '[]') as Array<{ id: number }>).map((e) => e.id)

  it('outfit lists keep the hair unless they name one; "hair" sets / removes it', async () => {
    const p = project()
    const lib = await library()
    const bob = await hairItem()
    const tails = await hairItem(uniq('Twintails'))
    await h.apply('update_character', {
      characterId: p.characterId,
      outfit: [bob.id, lib.item.id],
    })
    // "change the outfit to a skirt" keeps the hair
    await h.apply('update_character', {
      characterId: p.characterId,
      outfit: [lib.skirt.id],
    })
    expect(ids(slot(p.characterId).outfitItemIds)).toEqual([
      bob.id,
      lib.skirt.id,
    ])
    // a list naming a hair replaces it
    await h.apply('update_character', {
      characterId: p.characterId,
      outfit: [tails.name, lib.skirt.id],
    })
    expect(ids(slot(p.characterId).outfitItemIds)).toEqual([
      tails.id,
      lib.skirt.id,
    ])
    // hair arg: set (after outfit), refuse an outfit item, remove
    const set = await h.apply('update_character', {
      characterId: p.characterId,
      outfit: [lib.item.id],
      hair: { item: bob.name },
    })
    expect(ids(slot(p.characterId).outfitItemIds)).toEqual([
      bob.id,
      lib.item.id,
    ])
    await expect(
      h.apply('update_character', {
        characterId: p.characterId,
        hair: lib.item.id,
      }),
    ).rejects.toThrow(/not a hair item/)
    const clear = await h.apply('update_character', {
      characterId: p.characterId,
      hair: null,
    })
    expect(ids(slot(p.characterId).outfitItemIds)).toEqual([lib.item.id])
    expect(results(await h.undoAll([...set.rows, ...clear.rows]))).toEqual([
      'undone',
      'undone',
    ])
    expect(ids(slot(p.characterId).outfitItemIds)).toEqual([
      tails.id,
      lib.skirt.id,
    ])
    // create_character takes hair too
    const made = await h.apply('create_character', {
      projectId: p.projectId,
      name: uniq('Mina'),
      outfit: [lib.skirt.id],
      hair: bob.id,
    })
    expect(
      ids(slot(made.llm.characterId as number).outfitItemIds),
    ).toEqual([bob.id, lib.skirt.id])
    // scene outfit: a hair-less list keeps a hair already in that scene outfit
    await h.apply('set_character_scene_parts', {
      sceneIds: [p.s1],
      characterId: p.characterId,
      outfit: [bob.id, lib.item.id],
    })
    await h.apply('set_character_scene_parts', {
      sceneIds: [p.s1],
      characterId: p.characterId,
      outfit: [lib.skirt.id],
    })
    expect(ids(override(p.s1, p.characterId)!.outfitItemIds)).toEqual([
      bob.id,
      lib.skirt.id,
    ])
    // ...but a scene outfit does not copy the slot's hair
    await h.apply('set_character_scene_parts', {
      sceneIds: [p.s2],
      characterId: p.characterId,
      outfit: [lib.item.id],
    })
    expect(ids(override(p.s2, p.characterId)!.outfitItemIds)).toEqual([
      lib.item.id,
    ])
  })

  it('Quick: outfit keeps the hair; hair sets / removes it', async () => {
    const lib = await library()
    const bob = await hairItem()
    const tab = h.fakeTab({
      characters: [
        {
          id: 'c0',
          name: 'Rina',
          prompt: '',
          negative: '',
          outfit: [{ id: bob.id }, { id: lib.item.id }],
        },
      ],
    })
    await h.apply('quick_update_character', {
      index: 0,
      outfit: [lib.skirt.name],
    })
    expect(tab.quick.characters[0].outfit).toEqual([
      { id: bob.id },
      { id: lib.skirt.id },
    ])
    await h.apply('quick_update_character', { index: 0, hair: null })
    expect(tab.quick.characters[0].outfit).toEqual([{ id: lib.skirt.id }])
    await h.apply('quick_add_character', {
      name: 'Mina',
      outfit: [lib.skirt.id],
      hair: bob.name,
    })
    expect(tab.quick.characters[1].outfit).toEqual([
      { id: bob.id },
      { id: lib.skirt.id },
    ])
  })

  it('local axes of the default hair only when the outfit has no hair', async () => {
    const p = project()
    const lib = await library()
    const bob = await hairItem()
    const tails = await hairItem(uniq('Twintails'))
    await libraryWrites.createAxis({
      name: 'Tie',
      ownerItemId: bob.id,
      values: ['Loose', 'Tight'],
    })
    await libraryWrites.updateLibraryCharacter({
      id: lib.ch.id,
      defaultHair: { id: bob.id },
    })
    await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: lib.ch.id,
    })
    // default hair applies → its axis is offered
    await h.apply('update_character', {
      characterId: p.characterId,
      axes: { Tie: 'Tight' },
    })
    // the outfit's own hair replaces the default hair → its axis is not
    await h.apply('update_character', {
      characterId: p.characterId,
      outfit: [tails.id],
    })
    await expect(
      h.apply('update_character', {
        characterId: p.characterId,
        axes: { Tie: 'Loose' },
      }),
    ).rejects.toThrow()
  })

  it('Off / Replace characters report no hair', async () => {
    const p = project()
    const lib = await library()
    const bob = await hairItem()
    await libraryWrites.updateLibraryCharacter({
      id: lib.ch.id,
      defaultHair: { id: bob.id },
    })
    await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: lib.ch.id,
    })
    const ctx = h.ctxFor()
    const sceneRead = async () =>
      JSON.parse(
        (await readTool('get_scene').run({ sceneId: p.s1 }, ctx)).llmText,
      ).characters[0] as { resolvedHair: unknown }
    const screen = () =>
      enrichScreen({
        route: '/workspace',
        title: '',
        projectId: p.projectId,
        sceneId: p.s1,
      }).hair
    expect((await sceneRead()).resolvedHair).toEqual({
      name: bob.name,
      source: 'character',
    })
    for (const presence of ['off', 'replace'] as const) {
      await h.apply('set_character_presence', {
        sceneIds: [p.s1],
        characterId: p.characterId,
        presence,
      })
      expect((await sceneRead()).resolvedHair).toBeNull()
      expect(screen() ?? []).toEqual([])
    }
  })

  it('unlinking with an empty outfit clears scene hair too (undo restores it)', async () => {
    const p = project()
    const lib = await library()
    const bob = await hairItem()
    await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: lib.ch.id,
    })
    await h.apply('set_character_scene_parts', {
      sceneIds: [p.s1],
      characterId: p.characterId,
      hair: bob.id,
    })
    const un = await h.apply('update_character', {
      characterId: p.characterId,
      libraryCharacter: null,
    })
    expect(override(p.s1, p.characterId)!.hair).toBeNull()
    expect(results(await h.undoAll(un.rows))).toEqual(
      un.rows.map(() => 'undone'),
    )
    expect(slot(p.characterId).libraryCharacterId).toBe(lib.ch.id)
    expect(JSON.parse(override(p.s1, p.characterId)!.hair!)).toEqual({
      id: bob.id,
    })
  })

  it('scene parts save with a deleted hair stores follow instead of failing', async () => {
    const p = project()
    const bob = await hairItem()
    const sceneWrites = await import('../../writes/project-scenes')
    await sceneWrites.updateCharacterOverrideParts({
      sceneId: p.s1,
      characterId: p.characterId,
      hair: { id: bob.id },
    })
    await libraryWrites.deleteOutfitItem(bob.id)
    // the editor re-sends its (now stale) hair with the next change
    await sceneWrites.updateCharacterOverrideParts({
      sceneId: p.s1,
      characterId: p.characterId,
      axisValues: { 1: 2 },
      hair: { id: bob.id },
    })
    expect(override(p.s1, p.characterId)!.hair).toBeNull()
    expect(JSON.parse(override(p.s1, p.characterId)!.axisValues!)).toEqual({
      1: 2,
    })
  })
})
