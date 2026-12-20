import { beforeEach, describe, expect, it, vi } from 'vitest'

await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  process.env.STUDIO_DATA_DIR = mkdtempSync(join(tmpdir(), 'agent-misc-'))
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
const { mkdirSync, writeFileSync } = await import('node:fs')
const { dirname } = await import('node:path')
const sharp = (await import('sharp')).default
const { dataPath } = await import('../../../data-dir')
const h = await import('./write-harness')
const { __resetClientChannelForTests } = await import('../client-channel')
const packWrites = await import('../../writes/project-scene-packs')
const referenceWrites = await import('../../writes/references')
const bookmarkWrites = await import('../../writes/tag-bookmarks')
const { packsOfProject, packSceneIds } = await import('../undo/misc-adapters')

let n = 0
const uniq = (s: string) => `${s} ${++n}`

let projectId = 0
let packA = 0
let packB = 0
let smile = 0
let sad = 0
let img1 = 0
let img2 = 0
let img3 = 0

const PNG = await sharp({
  create: { width: 8, height: 8, channels: 3, background: '#f08' },
})
  .png()
  .toBuffer()

function addImage(sceneId: number): number {
  const job = db
    .insert(schema.generationJobs)
    .values({
      projectId,
      projectSceneId: sceneId,
      resolvedPrompts: '{}',
      resolvedParameters: '{}',
    })
    .returning()
    .get()
  const filePath = `data/images/${projectId}/x_${job.id}.png`
  const abs = dataPath(filePath)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, PNG)
  return db
    .insert(schema.generatedImages)
    .values({ jobId: job.id, projectId, projectSceneId: sceneId, filePath })
    .returning()
    .get().id
}

function seed() {
  projectId = db
    .insert(schema.projects)
    .values({ name: uniq('Proj') })
    .returning()
    .get().id
  packA = db
    .insert(schema.projectScenePacks)
    .values({ projectId, name: 'Emotions', sortOrder: 0 })
    .returning()
    .get().id
  packB = db
    .insert(schema.projectScenePacks)
    .values({ projectId, name: 'Poses', sortOrder: 1 })
    .returning()
    .get().id
  smile = db
    .insert(schema.projectScenes)
    .values({
      projectScenePackId: packA,
      name: 'Smile',
      placeholders: JSON.stringify({ expression: 'smile' }),
      sortOrder: 0,
    })
    .returning()
    .get().id
  sad = db
    .insert(schema.projectScenes)
    .values({ projectScenePackId: packA, name: 'Sad', sortOrder: 1 })
    .returning()
    .get().id
  img1 = addImage(smile)
  img2 = addImage(smile)
  img3 = addImage(sad)
}

const packs = () => packsOfProject(projectId)
const scene = (id: number) =>
  db
    .select()
    .from(schema.projectScenes)
    .where(eq(schema.projectScenes.id, id))
    .get()
const image = (id: number) =>
  db
    .select()
    .from(schema.generatedImages)
    .where(eq(schema.generatedImages.id, id))
    .get()

beforeEach(() => {
  __resetClientChannelForTests()
  seed()
})

describe('pack tools', () => {
  it('create_pack → undo removes it; blocked once it has scenes', async () => {
    const a = await h.apply('create_pack', { projectId, name: 'Extra' })
    expect(packs().map((p) => p.name)).toEqual(['Emotions', 'Poses', 'Extra'])
    expect(await h.undoAll(a.rows)).toMatchObject([{ result: 'undone' }])
    expect(packs().map((p) => p.name)).toEqual(['Emotions', 'Poses'])

    const b = await h.apply('create_pack', { projectId, name: 'Extra' })
    db.insert(schema.projectScenes)
      .values({ projectScenePackId: b.llm.packId as number, name: 'New' })
      .run()
    expect(await h.undoAll(b.rows)).toMatchObject([{ result: 'skip-in-use' }])
    await expect(
      h.preview('create_pack', { projectId, name: 'poses' }),
    ).rejects.toThrow(/already exists/)
  })

  it('create_pack undo still removes it after the user reorders packs', async () => {
    const a = await h.apply('create_pack', { projectId, name: 'Extra' })
    await packWrites.reorderProjectScenePack({
      projectId,
      id: a.llm.packId as number,
      direction: 'up',
    })
    expect(await h.undoAll(a.rows)).toMatchObject([{ result: 'undone' }])
    expect(packs().map((p) => p.name)).toEqual(['Emotions', 'Poses'])
  })

  it('update_pack renames + moves; undo restores; a later user rename blocks', async () => {
    const a = await h.apply('update_pack', {
      packId: packB,
      newName: 'Actions',
      position: 0,
    })
    expect(packs().map((p) => p.name)).toEqual(['Actions', 'Emotions'])
    expect(a.rows[0]).toMatchObject({
      targetType: 'pack',
      before: { name: 'Poses', index: 1 },
      after: { name: 'Actions', index: 0 },
    })
    expect(await h.undoAll(a.rows)).toMatchObject([{ result: 'undone' }])
    expect(packs().map((p) => p.name)).toEqual(['Emotions', 'Poses'])

    const b = await h.apply('update_pack', { packId: packB, newName: 'X' })
    await packWrites.renameProjectScenePack({
      projectId,
      id: packB,
      name: 'User',
    })
    expect(await h.undoAll(b.rows)).toMatchObject([{ result: 'skip-changed' }])
  })

  it('delete_pack: image-less pack comes back with its scenes; with images it is irreversible', async () => {
    const poses = db
      .insert(schema.projectScenes)
      .values({
        projectScenePackId: packB,
        name: 'Wave',
        placeholders: JSON.stringify({ pose: 'waving' }),
      })
      .returning()
      .get()
    const pv = await h.preview('delete_pack', { packId: packB })
    expect(pv.irreversible).toBe(false)
    const a = await h.apply('delete_pack', { packId: packB })
    expect(packs().map((p) => p.name)).toEqual(['Emotions'])
    expect(scene(poses.id)).toBeUndefined()
    expect(await h.undoAll(a.rows)).toMatchObject([{ result: 'undone' }])
    const back = packs()
    expect(back.map((p) => p.name)).toEqual(['Emotions', 'Poses'])
    const scenes = db
      .select()
      .from(schema.projectScenes)
      .where(eq(schema.projectScenes.projectScenePackId, back[1].id))
      .all()
    expect(scenes.map((s) => [s.name, s.placeholders])).toEqual([
      ['Wave', JSON.stringify({ pose: 'waving' })],
    ])

    const pv2 = await h.preview('delete_pack', { packId: packA })
    expect(pv2.irreversible).toBe(true)
    const file0 = image(img1)!.filePath
    const b = await h.apply('delete_pack', { packId: packA })
    expect(b.rows[0]).toMatchObject({ undoable: false })
    // the images leave the gallery, their files stay
    expect(image(img1)).toBeUndefined()
    const { existsSync } = await import('node:fs')
    expect(existsSync(dataPath(file0))).toBe(true)
  })
})

describe('scene order / thumbnail', () => {
  it('reorder_scene moves inside the pack; undo moves back', async () => {
    const a = await h.apply('reorder_scene', { sceneId: sad, position: 0 })
    expect(packSceneIds(packA)).toEqual([sad, smile])
    expect(a.rows[0]).toMatchObject({
      before: { index: 1 },
      after: { index: 0 },
    })
    await h.undoAll(a.rows)
    expect(packSceneIds(packA)).toEqual([smile, sad])
  })

  it('set_scene_thumbnail only takes the scene own images; undo clears', async () => {
    await expect(
      h.preview('set_scene_thumbnail', { sceneId: smile, imageId: img3 }),
    ).rejects.toThrow(/Unknown image id/)
    const a = await h.apply('set_scene_thumbnail', {
      sceneId: smile,
      imageId: img2,
    })
    expect(scene(smile)?.thumbnailImageId).toBe(img2)
    await h.undoAll(a.rows)
    expect(scene(smile)?.thumbnailImageId).toBeNull()
  })

  it('update_project thumbnail + description', async () => {
    const a = await h.apply('update_project', {
      projectId,
      description: 'my set',
      thumbnailImageId: img1,
    })
    const p = () =>
      db
        .select()
        .from(schema.projects)
        .where(eq(schema.projects.id, projectId))
        .get()
    expect(p()).toMatchObject({ description: 'my set', thumbnailImageId: img1 })
    await h.undoAll(a.rows)
    expect(p()).toMatchObject({ description: null, thumbnailImageId: null })
  })
})

describe('style duplicate', () => {
  it('duplicate_style copies as "(Copy)"; undo removes the copy', async () => {
    const name = uniq('Water')
    db.insert(schema.styles)
      .values({ name, prompt: 'watercolor', negative: 'photo' })
      .run()
    const a = await h.apply('duplicate_style', { name })
    const copy = db
      .select()
      .from(schema.styles)
      .where(eq(schema.styles.id, a.llm.styleId as number))
      .get()
    expect(copy).toMatchObject({
      name: `${name} (Copy)`,
      prompt: 'watercolor',
      negative: 'photo',
    })
    expect(await h.undoAll(a.rows)).toMatchObject([{ result: 'undone' }])
    expect(
      db
        .select()
        .from(schema.styles)
        .where(eq(schema.styles.id, copy!.id))
        .get(),
    ).toBeUndefined()
  })
})

describe('reference tools', () => {
  it('update_reference: a vibe re-encode (informationExtracted) is graded as a cost', async () => {
    const a = await h.apply('add_reference', {
      projectId,
      type: 'vibe',
      imageId: img1,
    })
    const id = a.llm.referenceId as number
    const re = await h.preview('update_reference', {
      referenceId: id,
      informationExtracted: 0.5,
    })
    expect(re.grade).toBe('cost')
    const plain = await h.preview('update_reference', {
      referenceId: id,
      strength: 0.2,
    })
    expect(plain.grade).toBeUndefined()
    await h.undoAll(a.rows)
  })

  it('add / update / reorder / delete references with undo', async () => {
    const pv = await h.preview('add_reference', {
      projectId,
      type: 'precise',
      imageId: img1,
    })
    expect(pv.display.verb).toBe('create')
    const a = await h.apply('add_reference', {
      projectId,
      type: 'precise',
      imageId: img1,
    })
    const b = await h.apply('add_reference', {
      projectId,
      type: 'precise',
      imageId: img2,
    })
    const r1 = a.llm.referenceId as number
    const r2 = b.llm.referenceId as number
    expect(referenceWrites.referencesOf(projectId, 'precise').length).toBe(2)

    const u = await h.apply('update_reference', {
      referenceId: r1,
      strength: 0.3,
      enabled: false,
    })
    expect(referenceWrites.referenceRow(r1)).toMatchObject({
      strength: 0.3,
      enabled: 0,
    })
    expect(await h.undoAll(u.rows)).toMatchObject([{ result: 'undone' }])
    expect(referenceWrites.referenceRow(r1)).toMatchObject({
      strength: 0.6,
      enabled: 1,
    })
    await expect(
      h.preview('update_reference', { referenceId: r1, strength: 2 }),
    ).rejects.toThrow(/0–1/)

    const o = await h.apply('reorder_references', { referenceIds: [r2, r1] })
    expect(
      referenceWrites.referencesOf(projectId, 'precise').map((r) => r.id),
    ).toEqual([r2, r1])
    await h.undoAll(o.rows)
    expect(
      referenceWrites.referencesOf(projectId, 'precise').map((r) => r.id),
    ).toEqual([r1, r2])
    await expect(
      h.preview('reorder_references', { referenceIds: [r1] }),
    ).rejects.toThrow(/exactly once/)

    // a user change after the agent's edit blocks its undo
    const u2 = await h.apply('update_reference', {
      referenceId: r2,
      fidelity: 0.5,
    })
    await referenceWrites.updateReference({ id: r2, fidelity: 0.9 })
    expect(await h.undoAll(u2.rows)).toMatchObject([{ result: 'skip-changed' }])

    const dv = await h.preview('delete_reference', { referenceId: r2 })
    expect(dv.irreversible).toBe(true)
    const d = await h.apply('delete_reference', { referenceId: r2 })
    expect(d.rows[0]).toMatchObject({ undoable: false })
    expect(referenceWrites.referenceRow(r2)).toBeUndefined()

    // undo of the create removes the reference
    expect(await h.undoAll(a.rows)).toMatchObject([{ result: 'undone' }])
    expect(referenceWrites.referenceRow(r1)).toBeUndefined()
  })

  it('Quick Generate references (no projectId)', async () => {
    const a = await h.apply('add_reference', { type: 'vibe', imageId: img3 })
    const row = referenceWrites.referenceRow(a.llm.referenceId as number)
    expect(row).toMatchObject({ projectId: null, type: 'vibe' })
    await h.undoAll(a.rows)
  })
})

describe('bookmark tools', () => {
  it('create / update / undo; user edit blocks undo', async () => {
    const name = uniq('school uniform')
    const c = await h.apply('create_bookmark', {
      name,
      memo: 'nice',
      tags: ['Clothes', 'clothes', 'school'],
    })
    const id = c.llm.bookmarkId as number
    expect(bookmarkWrites.bookmarkTagNames(id)).toEqual(['clothes', 'school'])
    const u = await h.apply('update_bookmark', {
      id,
      memo: 'better',
      tags: ['outfit'],
    })
    expect(bookmarkWrites.bookmarkRow(id)?.memo).toBe('better')
    expect(await h.undoAll(u.rows)).toMatchObject([{ result: 'undone' }])
    expect(bookmarkWrites.bookmarkRow(id)?.memo).toBe('nice')
    expect(bookmarkWrites.bookmarkTagNames(id)).toEqual(['clothes', 'school'])

    const u2 = await h.apply('update_bookmark', { name, memo: 'agent' })
    await bookmarkWrites.updateTagBookmark({ id, memo: 'user' })
    expect(await h.undoAll(u2.rows)).toMatchObject([{ result: 'skip-changed' }])
  })

  it('images: add (skips held), remove + undo, delete + undo recreates', async () => {
    const name = uniq('smile')
    const c = await h.apply('create_bookmark', { name, tags: ['face'] })
    const id = c.llm.bookmarkId as number
    const a = await h.apply('add_bookmark_images', {
      id,
      imageIds: [img1, img2],
    })
    expect(a.rows.map((r) => r.targetType)).toEqual([
      'bookmark-image',
      'bookmark-image',
    ])
    const again = await h.apply('add_bookmark_images', {
      name,
      imageIds: [img1, img3],
    })
    expect(again.llm).toMatchObject({ added: 1, skipped: 1 })
    expect(bookmarkWrites.bookmarkImagesOf(id).length).toBe(3)

    // the bookmark now holds images: undoing its creation is blocked
    expect(await h.undoAll(c.rows)).toMatchObject([{ result: 'skip-in-use' }])

    const first = bookmarkWrites.bookmarkImagesOf(id)[0]
    await h.apply('update_bookmark', {
      id,
      thumbnailBookmarkImageId: first.id,
    })
    const r = await h.apply('remove_bookmark_image', {
      bookmarkImageId: first.id,
    })
    expect(r.rows[0]).toMatchObject({ undoable: true })
    expect(bookmarkWrites.bookmarkImagesOf(id).length).toBe(2)
    expect(await h.undoAll(r.rows)).toMatchObject([{ result: 'undone' }])
    const imgs = bookmarkWrites.bookmarkImagesOf(id)
    expect(imgs.map((i) => i.galleryImageId).sort()).toEqual(
      [img1, img2, img3].sort(),
    )
    // the restored row is the thumbnail again
    const restored = imgs.find((i) => i.galleryImageId === img1)!
    expect(bookmarkWrites.bookmarkRow(id)?.thumbnailImageId).toBe(restored.id)

    const d = await h.apply('delete_bookmark', { id })
    expect(bookmarkWrites.bookmarkRow(id)).toBeUndefined()
    expect(await h.undoAll(d.rows)).toMatchObject([{ result: 'undone' }])
    const nb = db
      .select()
      .from(schema.tagBookmarks)
      .where(eq(schema.tagBookmarks.name, name))
      .get()!
    expect(bookmarkWrites.bookmarkImagesOf(nb.id).length).toBe(3)
    expect(bookmarkWrites.bookmarkTagNames(nb.id)).toEqual(['face'])
    expect(nb.thumbnailImageId).not.toBeNull()
  })

  it('Undo all after create → add images → delete leaves nothing behind', async () => {
    const name = uniq('wink')
    const c = await h.apply('create_bookmark', { name })
    const id = c.llm.bookmarkId as number
    const a = await h.apply('add_bookmark_images', { id, imageIds: [img1] })
    const d = await h.apply('delete_bookmark', { id })
    const out = await h.undoAll([...c.rows, ...a.rows, ...d.rows])
    expect(out.map((o) => o.result)).toEqual(['undone', 'undone', 'undone'])
    expect(
      db
        .select()
        .from(schema.tagBookmarks)
        .where(eq(schema.tagBookmarks.name, name))
        .get(),
    ).toBeUndefined()
  })
})

describe('tournament', () => {
  it('record_match counts wins / losses; undo takes them back', async () => {
    await expect(
      h.preview('record_match', {
        sceneId: smile,
        leftImageId: img1,
        rightImageId: img3,
        result: 'left',
      }),
    ).rejects.toThrow(/Unknown image id/)
    const a = await h.apply('record_match', {
      sceneId: smile,
      leftImageId: img1,
      rightImageId: img2,
      result: 'left',
    })
    expect(image(img1)).toMatchObject({
      tournamentWins: 1,
      tournamentLosses: 0,
    })
    expect(image(img2)).toMatchObject({
      tournamentWins: 0,
      tournamentLosses: 1,
    })
    const b = await h.apply('record_match', {
      sceneId: smile,
      leftImageId: img1,
      rightImageId: img2,
      result: 'both_win',
    })
    expect(image(img2)).toMatchObject({ tournamentWins: 1 })
    await h.undoAll([...a.rows, ...b.rows])
    expect(image(img1)).toMatchObject({
      tournamentWins: 0,
      tournamentLosses: 0,
    })
    expect(image(img2)).toMatchObject({
      tournamentWins: 0,
      tournamentLosses: 0,
    })
    expect(
      db
        .select()
        .from(schema.tournamentMatches)
        .where(eq(schema.tournamentMatches.projectSceneId, smile))
        .all(),
    ).toEqual([])
  })
})

describe('Quick count', () => {
  it('quick_update count sends the field and undo restores it', async () => {
    const tab = h.fakeTab({ count: 4 })
    const { rows } = await h.apply('quick_update', { count: 10 })
    expect(tab.quick.count).toBe(10)
    expect(rows[0]).toMatchObject({
      before: expect.objectContaining({ count: 4 }),
      after: expect.objectContaining({ count: 10 }),
    })
    await h.undoAll(rows)
    expect(tab.quick.count).toBe(4)
    await expect(h.preview('quick_update', { count: 0 })).rejects.toThrow(
      /count/,
    )
  })
})
