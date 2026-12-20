import { beforeEach, describe, expect, it, vi } from 'vitest'

await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  process.env.STUDIO_DATA_DIR = mkdtempSync(join(tmpdir(), 'agent-wbsg-'))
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
const { eq } = await import('drizzle-orm')
const h = await import('./write-harness')
const { __resetClientChannelForTests } = await import('../client-channel')
const projectWrites = await import('../../writes/projects')
const galleryWrites = await import('../../writes/gallery')

let n = 0
const uniq = (s: string) => `${s}${++n}`

const bundle = (id: number) =>
  db
    .select()
    .from(schema.promptBundles)
    .where(eq(schema.promptBundles.id, id))
    .get()
const style = (id: number) =>
  db.select().from(schema.styles).where(eq(schema.styles.id, id)).get()

function makeProject(parameters: object = {}) {
  return db
    .insert(schema.projects)
    .values({ name: uniq('P'), parameters: JSON.stringify(parameters) })
    .returning()
    .get()
}

function makeImage() {
  const p = makeProject()
  const pack = db
    .insert(schema.projectScenePacks)
    .values({ projectId: p.id, name: 'Pack' })
    .returning()
    .get()
  const scene = db
    .insert(schema.projectScenes)
    .values({ projectScenePackId: pack.id, name: 'S' })
    .returning()
    .get()
  const job = db
    .insert(schema.generationJobs)
    .values({
      projectId: p.id,
      projectSceneId: scene.id,
      resolvedPrompts: '{}',
      resolvedParameters: '{}',
    })
    .returning()
    .get()
  return db
    .insert(schema.generatedImages)
    .values({
      jobId: job.id,
      projectId: p.id,
      projectSceneId: scene.id,
      filePath: `data/images/x_${uniq('i')}.png`,
    })
    .returning()
    .get()
}

beforeEach(() => __resetClientChannelForTests())

describe('thumbnails', () => {
  it('bundle / style / library thumbnails accept only images linked to them', async () => {
    const img = makeImage()
    const other = makeImage()
    const b = await h.apply('create_bundle', { name: uniq('tb'), content: 'x' })
    const bid = b.llm.bundleId as number
    db.insert(schema.imageBundles)
      .values({ imageId: img.id, bundleId: bid })
      .run()
    await expect(
      h.preview('update_bundle', { id: bid, thumbnailImageId: other.id }),
    ).rejects.toThrow(/image id/)
    await h.apply('update_bundle', { id: bid, thumbnailImageId: img.id })
    expect(bundle(bid)?.thumbnailImageId).toBe(img.id)

    const s = await h.apply('create_style', { name: uniq('ts'), engine: 'nai' })
    const sid = s.llm.styleId as number
    db.insert(schema.imageStyles)
      .values({ imageId: img.id, styleId: sid })
      .run()
    await expect(
      h.preview('update_style', { id: sid, thumbnailImageId: other.id }),
    ).rejects.toThrow(/image id/)
    await h.apply('update_style', { id: sid, thumbnailImageId: img.id })
    expect(style(sid)?.thumbnailImageId).toBe(img.id)

    const c = await h.apply('create_library_character', { name: uniq('tc') })
    const cid = c.llm.libraryCharacterId as number
    db.insert(schema.imageLibraryLinks)
      .values({ imageId: img.id, kind: 'character', refId: cid })
      .run()
    await expect(
      h.preview('update_library_character', {
        id: cid,
        thumbnailImageId: other.id,
      }),
    ).rejects.toThrow(/image id/)
    const u = await h.apply('update_library_character', {
      id: cid,
      thumbnailImageId: img.id,
    })
    expect(u.llm.ok).toBe(true)
  })
})

describe('bundles', () => {
  it('create → undo; duplicate name → ToolError; in use blocks undo', async () => {
    const name = uniq('hair')
    const { rows, llm } = await h.apply('create_bundle', {
      name,
      content: 'red hair',
    })
    const id = llm.bundleId as number
    expect(bundle(id)).toMatchObject({
      name,
      content: 'red hair',
      kind: 'text',
    })
    await expect(
      h.preview('create_bundle', { name: name.toUpperCase() }),
    ).rejects.toThrow(/already exists/)
    await h.undoAll(rows)
    expect(bundle(id)).toBeUndefined()

    const again = await h.apply('create_bundle', {
      name,
      kind: 'wildcard',
      content: 'a\nb',
    })
    const p = makeProject()
    await projectWrites.updateProject({
      id: p.id,
      generalPrompt: `1girl, @{bundle:${name}}`,
    })
    expect(await h.undoAll(again.rows)).toMatchObject([
      { result: 'skip-in-use', reason: 'a prompt references it now' },
    ])
  })

  it('update by name + undo; delete → undo recreates with tags', async () => {
    const name = uniq('eyes')
    const { llm } = await h.apply('create_bundle', {
      name,
      content: 'blue eyes',
    })
    const id = llm.bundleId as number
    const up = await h.apply('update_bundle', { name, content: 'green eyes' })
    expect(bundle(id)?.content).toBe('green eyes')
    await h.undoAll(up.rows)
    expect(bundle(id)?.content).toBe('blue eyes')

    const bundleWrites = await import('../../writes/bundles')
    await bundleWrites.setBundleTags({ bundleId: id, tagNames: ['face'] })
    const pv = await h.preview('delete_bundle', { id })
    expect(pv.irreversible).toBe(false)
    const del = await h.apply('delete_bundle', { id })
    expect(bundle(id)).toBeUndefined()
    expect(await h.undoAll(del.rows)).toMatchObject([{ result: 'undone' }])
    const back = db
      .select()
      .from(schema.promptBundles)
      .all()
      .find((b) => b.name === name)
    expect(back?.content).toBe('blue eyes')
    const { bundleTagNames } = await import('../undo/library-text-adapters')
    expect(bundleTagNames(back?.id ?? -1)).toEqual(['face'])
  })

  it('delete with linked images is irreversible', async () => {
    const name = uniq('bg')
    const { llm } = await h.apply('create_bundle', { name })
    const img = makeImage()
    db.insert(schema.imageBundles)
      .values({ imageId: img.id, bundleId: llm.bundleId as number })
      .run()
    const pv = await h.preview('delete_bundle', { name })
    expect(pv.irreversible).toBe(true)
  })
})

describe('styles', () => {
  it('create / update (params merge) / undo; duplicate → ToolError', async () => {
    const name = uniq('Water')
    const { rows, llm } = await h.apply('create_style', {
      name,
      engine: 'nai',
      prompt: 'watercolor',
      negative: 'photo',
      params: { steps: 30, scale: 6 },
    })
    const id = llm.styleId as number
    expect(style(id)).toMatchObject({ prompt: 'watercolor', negative: 'photo' })
    await expect(
      h.preview('create_style', { name, engine: 'nai' }),
    ).rejects.toThrow(/already exists/)
    const up = await h.apply('update_style', {
      name,
      params: { set: { steps: 40 }, unset: ['scale'] },
    })
    expect(JSON.parse(style(id)?.params ?? '{}')).toEqual({ steps: 40 })
    await h.undoAll(up.rows)
    expect(JSON.parse(style(id)?.params ?? '{}')).toEqual({
      steps: 30,
      scale: 6,
    })
    await h.undoAll(rows)
    expect(style(id)).toBeUndefined()
  })

  it("delete_style → undo recreates and restores the project's parameters.style", async () => {
    const { llm } = await h.apply('create_style', {
      name: uniq('Ink'),
      engine: 'nai',
      prompt: 'ink',
    })
    const sid = llm.styleId as number
    const p = makeProject({
      steps: 28,
      style: { mode: 'single', ids: [sid], pick: 'random' },
    })
    // a created style chosen by a project is in use → create-undo refuses
    const del = await h.apply('delete_style', { id: sid })
    const params = () =>
      JSON.parse(
        db
          .select()
          .from(schema.projects)
          .where(eq(schema.projects.id, p.id))
          .get()?.parameters ?? '{}',
      )
    expect(params().style).toMatchObject({ mode: 'none' })
    expect(await h.undoAll(del.rows)).toMatchObject([{ result: 'undone' }])
    const newId = Number(
      (await import('../changes')).getChange(del.rows[0].id)?.targetId,
    )
    expect(newId).not.toBe(sid)
    expect(style(newId)?.prompt).toBe('ink')
    expect(params()).toEqual({
      steps: 28,
      style: { mode: 'single', ids: [newId], pick: 'random' },
    })
  })

  it('create-undo is blocked while a project uses the style', async () => {
    const { rows, llm } = await h.apply('create_style', {
      name: uniq('Oil'),
      engine: 'nai',
    })
    makeProject({
      style: { mode: 'single', ids: [llm.styleId], pick: 'random' },
    })
    expect(await h.undoAll(rows)).toMatchObject([{ result: 'skip-in-use' }])
  })

  it('one engine per style: engine is required and keys are checked', async () => {
    const name = uniq('Eng')
    await expect(h.preview('create_style', { name })).rejects.toThrow(/engine/)
    await expect(
      h.preview('create_style', {
        name,
        engine: 'nai',
        params: { comfySampler: 'euler' },
      }),
    ).rejects.toThrow(/ComfyUI setting/)
    await expect(
      h.preview('create_style', {
        name,
        engine: 'comfyui',
        params: { sampler: 'k_euler' },
      }),
    ).rejects.toThrow(/NovelAI setting/)
    await expect(
      h.preview('create_style', {
        name,
        engine: 'nai',
        loras: [{ name: 'a.safetensors', strength: 1 }],
      }),
    ).rejects.toThrow(/LoRA/)
    const { llm } = await h.apply('create_style', {
      name,
      engine: 'comfyui',
      params: { steps: 20, comfySampler: 'euler', comfyScheduler: 'simple' },
      loras: [{ name: 'a.safetensors', strength: 0.8 }],
    })
    const id = llm.styleId as number
    expect(style(id)?.engine).toBe('comfyui')
    // switching to NovelAI clears the ComfyUI sampler and the LoRAs; undo restores
    const sw = await h.apply('update_style', { name, engine: 'nai' })
    expect(style(id)?.engine).toBe('nai')
    expect(JSON.parse(style(id)?.params ?? '{}')).toEqual({ steps: 20 })
    expect(JSON.parse(style(id)?.loras ?? '[]')).toEqual([])
    await h.undoAll(sw.rows)
    expect(style(id)?.engine).toBe('comfyui')
    expect(JSON.parse(style(id)?.params ?? '{}')).toEqual({
      steps: 20,
      comfySampler: 'euler',
      comfyScheduler: 'simple',
    })
    expect(JSON.parse(style(id)?.loras ?? '[]')).toHaveLength(1)
  })
})

describe('gallery', () => {
  it('set_images + undo', async () => {
    const img = makeImage()
    const { rows } = await h.apply('set_images', {
      imageIds: [img.id],
      favorite: true,
      rating: 4,
      memo: 'nice',
    })
    const row = () =>
      db
        .select()
        .from(schema.generatedImages)
        .where(eq(schema.generatedImages.id, img.id))
        .get()
    expect(row()).toMatchObject({ isFavorite: 1, rating: 4, memo: 'nice' })
    await h.undoAll(rows)
    expect(row()).toMatchObject({ isFavorite: 0, rating: null, memo: null })
  })

  it('tag_images undo restores the exact tag set', async () => {
    const img = makeImage()
    await galleryWrites.bulkUpdateImageTags({
      imageIds: [img.id],
      addTagNames: ['keep', 'old'],
    })
    const { rows } = await h.apply('tag_images', {
      imageIds: [img.id],
      add: ['New', 'best'],
      remove: ['old'],
    })
    const { imageTagNames } = await import('../undo/library-text-adapters')
    expect(imageTagNames(img.id)).toEqual(['best', 'keep', 'new'])
    await h.undoAll(rows)
    expect(imageTagNames(img.id)).toEqual(['keep', 'old'])
  })
})

describe('quick', () => {
  it('no tab → no-tab', async () => {
    await expect(
      h.preview('quick_update', { generalPrompt: 'x' }),
    ).rejects.toMatchObject({
      code: 'no-tab',
    })
  })

  it('quick_update sends the right action and undo restores the touched fields', async () => {
    const st = db
      .insert(schema.styles)
      .values({ name: uniq('Q') })
      .returning()
      .get()
    const tab = h.fakeTab({ generalPrompt: 'old', parameters: { steps: 28 } })
    const { rows } = await h.apply('quick_update', {
      generalPrompt: 'new prompt',
      parameters: { set: { steps: 40 } },
      style: { mode: 'single', styles: [st.name] },
      globalAxes: { View: 'Back' },
    })
    const update = tab.actions.find((a) => a.type === 'quick.update')
    expect(update).toMatchObject({
      type: 'quick.update',
      set: { generalPrompt: 'new prompt' },
      parameters: { set: { steps: 40 }, unset: [] },
      style: { mode: 'single', ids: [st.id], pick: 'random' },
    })
    expect(tab.quick.generalPrompt).toBe('new prompt')
    expect(tab.quick.globalAxisValues).toBeDefined()
    // user edits the negative meanwhile: unrelated → undo still works
    tab.quick = { ...tab.quick, negativePrompt: 'user' }
    expect(await h.undoAll(rows)).toMatchObject([{ result: 'undone' }])
    expect(tab.quick).toMatchObject({
      generalPrompt: 'old',
      negativePrompt: 'user',
      parameters: { steps: 28 },
    })
    expect(tab.quick.parameters.style).toBeUndefined()
    expect(tab.quick.globalAxisValues).toBeUndefined()
  })

  it('character add / update by name / remove + undo', async () => {
    const tab = h.fakeTab()
    const a = await h.apply('quick_add_character', {
      name: 'Rina',
      prompt: 'rina',
    })
    expect(tab.actions.at(-1)).toEqual({
      type: 'quick.character.add',
      character: { name: 'Rina', prompt: 'rina' },
    })
    const b = await h.apply('quick_update_character', {
      name: 'rina',
      prompt: 'rina, smile',
    })
    expect(tab.actions.at(-1)).toMatchObject({
      type: 'quick.character.update',
      index: 0,
      patch: { prompt: 'rina, smile' },
    })
    expect(tab.quick.characters[0].prompt).toBe('rina, smile')
    const c = await h.apply('quick_remove_character', { index: 0 })
    expect(tab.quick.characters).toHaveLength(0)
    await h.undoAll([...a.rows, ...b.rows, ...c.rows])
    expect(tab.quick.characters).toHaveLength(0)
    await expect(
      h.preview('quick_update_character', { name: 'Nobody', prompt: 'x' }),
    ).rejects.toThrow(/Unknown Quick Generate character/)
  })
})
