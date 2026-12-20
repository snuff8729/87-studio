import { beforeEach, describe, expect, it, vi } from 'vitest'

await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  process.env.STUDIO_DATA_DIR = mkdtempSync(join(tmpdir(), 'agent-wps-'))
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
const { eq, sql } = await import('drizzle-orm')
const h = await import('./write-harness')
const { __resetClientChannelForTests } = await import('../client-channel')
const sceneWrites = await import('../../writes/project-scenes')
const projectWrites = await import('../../writes/projects')

let projectId = 0
let packA = 0
let packB = 0
let smile = 0
let sad = 0
let rina = 0
let mio = 0

function seed() {
  const p = db
    .insert(schema.projects)
    .values({
      name: 'Proj',
      generalPrompt: '1girl, @{slot:expression}',
      negativePrompt: 'bad',
      parameters: JSON.stringify({ steps: 28, scale: 5 }),
    })
    .returning()
    .get()
  projectId = p.id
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
      placeholders: JSON.stringify({ expression: 'smile', bg: 'park' }),
      sortOrder: 0,
    })
    .returning()
    .get().id
  sad = db
    .insert(schema.projectScenes)
    .values({
      projectScenePackId: packA,
      name: 'Sad',
      placeholders: JSON.stringify({ expression: 'sad' }),
      sortOrder: 1,
    })
    .returning()
    .get().id
  rina = db
    .insert(schema.characters)
    .values({ projectId, slotIndex: 0, name: 'Rina', charPrompt: 'rina' })
    .returning()
    .get().id
  mio = db
    .insert(schema.characters)
    .values({ projectId, slotIndex: 1, name: 'Mio', charPrompt: 'mio' })
    .returning()
    .get().id
  db.insert(schema.characterSceneOverrides)
    .values({
      projectSceneId: sad,
      characterId: rina,
      placeholders: JSON.stringify({ pose: 'crying' }),
      presence: 'on',
    })
    .run()
}

function addImage(sceneId: number) {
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
  db.insert(schema.generatedImages)
    .values({
      jobId: job.id,
      projectId,
      projectSceneId: sceneId,
      filePath: `data/images/${projectId}/x_${sceneId}.png`,
    })
    .run()
}

const scene = (id: number) =>
  db
    .select()
    .from(schema.projectScenes)
    .where(eq(schema.projectScenes.id, id))
    .get()
const project = () =>
  db
    .select()
    .from(schema.projects)
    .where(eq(schema.projects.id, projectId))
    .get()
const character = (id: number) =>
  db.select().from(schema.characters).where(eq(schema.characters.id, id)).get()

beforeEach(() => {
  __resetClientChannelForTests()
  seed()
})

describe('project tools', () => {
  it('update_project changes the prompt; undo restores; a later manual edit blocks undo', async () => {
    const pv = await h.preview('update_project', {
      projectId,
      generalPrompt: '1girl, smile',
    })
    expect(pv.display).toMatchObject({
      verb: 'update',
      href: `/workspace/${projectId}`,
    })
    expect(pv.ui).toMatchObject({
      type: 'diff',
      entries: [
        {
          label: 'Prompt',
          before: '1girl, @{slot:expression}',
          after: '1girl, smile',
        },
      ],
    })
    const { rows } = await h.apply('update_project', {
      projectId,
      generalPrompt: '1girl, smile',
    })
    expect(project()?.generalPrompt).toBe('1girl, smile')
    expect(project()?.negativePrompt).toBe('bad')
    expect(rows[0]).toMatchObject({
      targetType: 'project',
      before: { generalPrompt: '1girl, @{slot:expression}' },
      after: { generalPrompt: '1girl, smile' },
    })
    // A user edit of ANOTHER field does not block undo
    await projectWrites.updateProject({
      id: projectId,
      negativePrompt: 'worse',
    })
    expect(await h.undoAll(rows)).toMatchObject([{ result: 'undone' }])
    expect(project()?.generalPrompt).toBe('1girl, @{slot:expression}')
    expect(project()?.negativePrompt).toBe('worse')

    const second = await h.apply('update_project', {
      projectId,
      generalPrompt: 'agent',
    })
    await projectWrites.updateProject({ id: projectId, generalPrompt: 'user' })
    expect(await h.undoAll(second.rows)).toMatchObject([
      { result: 'skip-changed' },
    ])
    expect(project()?.generalPrompt).toBe('user')
  })

  it('update_project_parameters merges keys and undo removes an added key', async () => {
    const { rows } = await h.apply('update_project_parameters', {
      projectId,
      set: { steps: 40, sampler: 'k_euler' },
      unset: ['scale'],
    })
    expect(JSON.parse(project()?.parameters ?? '{}')).toEqual({
      steps: 40,
      sampler: 'k_euler',
    })
    expect(rows[0].before).toEqual({
      'parameters.steps': 28,
      'parameters.sampler': null,
      'parameters.scale': 5,
    })
    await h.undoAll(rows)
    expect(JSON.parse(project()?.parameters ?? '{}')).toEqual({
      steps: 28,
      scale: 5,
    })
    await expect(
      h.preview('update_project_parameters', { projectId, set: { bogus: 1 } }),
    ).rejects.toThrow(/Unknown parameter "bogus"/)
  })

  it('set_project_style by name; unknown style lists choices', async () => {
    const st = db
      .insert(schema.styles)
      .values({ name: 'Watercolor' })
      .returning()
      .get()
    await h.apply('set_project_style', {
      projectId,
      mode: 'single',
      styles: ['watercolor'],
    })
    expect(JSON.parse(project()?.parameters ?? '{}').style).toEqual({
      mode: 'single',
      ids: [st.id],
      pick: 'random',
    })
    await expect(
      h.preview('set_project_style', {
        projectId,
        mode: 'single',
        styles: ['Oil'],
      }),
    ).rejects.toThrow(/Unknown style "Oil".*Watercolor/)
  })

  it('unknown project id lists valid projects', async () => {
    await expect(
      h.preview('update_project', { projectId: 999, name: 'x' }),
    ).rejects.toThrow(/Unknown project id 999\. Valid project ids: \d+: Proj/)
  })
})

describe('character tools', () => {
  it('create_character → undo removes it; blocked once a scene has values', async () => {
    const { rows, llm } = await h.apply('create_character', {
      projectId,
      name: 'Aki',
      charPrompt: 'aki',
    })
    const id = llm.characterId as number
    expect(character(id)).toMatchObject({ name: 'Aki', slotIndex: 2 })
    expect(await h.undoAll(rows)).toMatchObject([{ result: 'undone' }])
    expect(character(id)).toBeUndefined()

    const again = await h.apply('create_character', { projectId, name: 'Aki' })
    const id2 = again.llm.characterId as number
    await sceneWrites.upsertCharacterOverride({
      projectSceneId: smile,
      characterId: id2,
      placeholders: JSON.stringify({ pose: 'wave' }),
    })
    expect(await h.undoAll(again.rows)).toMatchObject([
      { result: 'skip-in-use' },
    ])
    expect(character(id2)).toBeDefined()
  })

  it('update_character + undo', async () => {
    const { rows } = await h.apply('update_character', {
      characterId: rina,
      charPrompt: 'rina, red hair',
      appearance: 'selected',
      position: { mode: 'fixed', x: 0.3, y: 0.5 },
    })
    expect(character(rina)).toMatchObject({
      charPrompt: 'rina, red hair',
      appearance: 'selected',
    })
    expect(JSON.parse(character(rina)?.position ?? 'null')).toEqual({
      mode: 'fixed',
      x: 0.3,
      y: 0.5,
    })
    await h.undoAll(rows)
    expect(character(rina)).toMatchObject({
      charPrompt: 'rina',
      appearance: 'all',
      position: null,
    })
  })

  it('delete_character → undo recreates it with its overrides in the old slot', async () => {
    const pv = await h.preview('delete_character', { characterId: rina })
    expect(pv.irreversible).toBe(false)
    const { rows } = await h.apply('delete_character', { characterId: rina })
    expect(character(rina)).toBeUndefined()
    const [out] = await h.undoAll(rows)
    expect(out.result).toBe('undone')
    const list = db
      .select()
      .from(schema.characters)
      .where(eq(schema.characters.projectId, projectId))
      .orderBy(schema.characters.slotIndex)
      .all()
    expect(list.map((c) => c.name)).toEqual(['Rina', 'Mio'])
    const newId = list[0].id
    const ov = db
      .select()
      .from(schema.characterSceneOverrides)
      .where(eq(schema.characterSceneOverrides.characterId, newId))
      .all()
    expect(ov).toHaveLength(1)
    expect(ov[0]).toMatchObject({ projectSceneId: sad, presence: 'on' })
    expect(JSON.parse(ov[0].placeholders ?? '{}')).toEqual({ pose: 'crying' })
    void mio
  })
})

describe('scene tools', () => {
  it('add_scene → undo removes; duplicate → ToolError; images block undo', async () => {
    const { rows, llm } = await h.apply('add_scene', {
      projectId,
      name: 'Angry',
      copyFromSceneId: smile,
    })
    const id = llm.sceneId as number
    expect(JSON.parse(scene(id)?.placeholders ?? '{}')).toEqual({
      expression: 'smile',
      bg: 'park',
    })
    await h.undoAll(rows)
    expect(scene(id)).toBeUndefined()

    await expect(
      h.apply('add_scene', { projectId, name: 'Smile' }),
    ).rejects.toThrow(/already exists/)

    const again = await h.apply('add_scene', { projectId, name: 'Angry' })
    addImage(again.llm.sceneId as number)
    expect(await h.undoAll(again.rows)).toMatchObject([
      { result: 'skip-in-use', reason: 'images were generated since' },
    ])
  })

  it('rename_scene + duplicate check', async () => {
    await expect(
      h.preview('rename_scene', { sceneId: smile, name: 'Sad' }),
    ).rejects.toThrow(/already exists/)
    const { rows } = await h.apply('rename_scene', {
      sceneId: smile,
      name: 'Grin',
    })
    expect(scene(smile)?.name).toBe('Grin')
    await h.undoAll(rows)
    expect(scene(smile)?.name).toBe('Smile')
  })

  it('update_scene_placeholders merges keys; unrelated user edit does not block undo', async () => {
    const pv = await h.preview('update_scene_placeholders', {
      updates: [{ sceneId: smile, set: { expression: 'grin' } }],
    })
    expect(pv.ui).toMatchObject({
      entries: [
        { label: 'Scene "Smile" · expression', before: 'smile', after: 'grin' },
      ],
    })
    const { rows } = await h.apply('update_scene_placeholders', {
      updates: [
        { sceneId: smile, set: { expression: 'grin', mood: 'happy' } },
        { sceneId: sad, unset: ['expression'] },
      ],
    })
    expect(JSON.parse(scene(smile)?.placeholders ?? '{}')).toEqual({
      expression: 'grin',
      bg: 'park',
      mood: 'happy',
    })
    expect(JSON.parse(scene(sad)?.placeholders ?? '{}')).toEqual({})
    expect(rows.map((r) => r.after)).toEqual([
      { 'placeholders.expression': 'grin', 'placeholders.mood': 'happy' },
      { 'placeholders.expression': null },
    ])
    // the user edits another key of Smile
    await sceneWrites.bulkUpdatePlaceholders({
      updates: [
        {
          sceneId: smile,
          placeholders: JSON.stringify({
            expression: 'grin',
            bg: 'beach',
            mood: 'happy',
          }),
        },
      ],
    })
    expect((await h.undoAll(rows)).map((o) => o.result)).toEqual([
      'undone',
      'undone',
    ])
    expect(JSON.parse(scene(smile)?.placeholders ?? '{}')).toEqual({
      expression: 'smile',
      bg: 'beach',
    })
    expect(JSON.parse(scene(sad)?.placeholders ?? '{}')).toEqual({
      expression: 'sad',
    })
  })

  it('update_character_override / presence / position + undo', async () => {
    const a = await h.apply('update_character_override', {
      sceneId: sad,
      characterId: rina,
      set: { tears: 'tears' },
    })
    const b = await h.apply('set_character_presence', {
      sceneId: sad,
      characterId: rina,
      presence: 'replace',
      replacePrompt: 'ghost',
    })
    const c = await h.apply('set_character_position', {
      sceneIds: [sad, smile],
      characterId: rina,
      position: { mode: 'fixed', x: 0.7, y: 0.5 },
    })
    const ov = (sid: number) =>
      db
        .select()
        .from(schema.characterSceneOverrides)
        .all()
        .find((o) => o.projectSceneId === sid && o.characterId === rina)
    expect(JSON.parse(ov(sad)?.placeholders ?? '{}')).toEqual({
      pose: 'crying',
      tears: 'tears',
    })
    expect(ov(sad)).toMatchObject({
      presence: 'replace',
      replacePrompt: 'ghost',
    })
    expect(JSON.parse(ov(smile)?.position ?? 'null')).toMatchObject({
      mode: 'fixed',
    })
    expect(c.rows).toHaveLength(2)
    await h.undoAll([...a.rows, ...b.rows, ...c.rows])
    expect(JSON.parse(ov(sad)?.placeholders ?? '{}')).toEqual({
      pose: 'crying',
    })
    expect(ov(sad)).toMatchObject({
      presence: 'on',
      replacePrompt: null,
      position: null,
    })
    expect(ov(smile)?.position ?? null).toBeNull()
    await expect(
      h.preview('set_character_presence', {
        sceneId: sad,
        characterId: 999,
        presence: 'on',
      }),
    ).rejects.toThrow(/Rina.*Mio|Mio.*Rina/)
  })

  it('set_scene_axes by name, set_scene_style, undo', async () => {
    // seeded by migration 0016: View = Front, Side, Back
    const axis = db
      .select()
      .from(schema.libraryAxes)
      .all()
      .find((a) => a.name === 'View')!
    const back = db
      .select()
      .from(schema.libraryAxisValues)
      .all()
      .find((v) => v.axisId === axis.id && v.name === 'Back')!
    const a = await h.apply('set_scene_axes', {
      sceneIds: [smile],
      axes: { view: 'back' },
    })
    expect(JSON.parse(scene(smile)?.axisValues ?? '{}')).toEqual({
      [axis.id]: back.id,
    })
    await expect(
      h.preview('set_scene_axes', { sceneIds: [smile], axes: { View: 'Top' } }),
    ).rejects.toThrow(/Front.*Side.*Back/)
    const st = db
      .insert(schema.styles)
      .values({ name: 'Ink' })
      .returning()
      .get()
    const b = await h.apply('set_scene_style', {
      sceneIds: [smile, sad],
      mode: 'single',
      styles: [st.id],
    })
    expect(JSON.parse(scene(sad)?.style ?? 'null')).toMatchObject({
      ids: [st.id],
    })
    await h.undoAll([...a.rows, ...b.rows])
    expect(JSON.parse(scene(smile)?.axisValues ?? '{}')).toEqual({})
    expect(scene(sad)?.style).toBeNull()
  })

  it('move_scenes and undo moves back to the same position', async () => {
    const { rows } = await h.apply('move_scenes', {
      sceneIds: [smile],
      targetPackName: 'poses',
    })
    expect(scene(smile)?.projectScenePackId).toBe(packB)
    await h.undoAll(rows)
    expect(scene(smile)?.projectScenePackId).toBe(packA)
    const order = db
      .select()
      .from(schema.projectScenes)
      .where(eq(schema.projectScenes.projectScenePackId, packA))
      .orderBy(schema.projectScenes.sortOrder, schema.projectScenes.id)
      .all()
      .map((s) => s.name)
    expect(order).toEqual(['Smile', 'Sad'])
  })

  it('delete_scene with images → irreversible, files kept, no undo', async () => {
    addImage(smile)
    const pv = await h.preview('delete_scene', { sceneIds: [smile] })
    expect(pv.irreversible).toBe(true)
    expect(pv.irreversibleReason).toMatch(/1 images disappear from the gallery/)
    const { rows } = await h.apply('delete_scene', { sceneIds: [smile] })
    expect(scene(smile)).toBeUndefined()
    expect(rows[0].undoable).toBe(false)
    expect(await h.undoAll(rows)).toMatchObject([
      { result: 'skip-not-undoable' },
    ])
  })

  it('delete_scene without images → undo recreates it with overrides', async () => {
    const pv = await h.preview('delete_scene', { sceneIds: [sad] })
    expect(pv.irreversible).toBe(false)
    const { rows } = await h.apply('delete_scene', { sceneIds: [sad] })
    expect(scene(sad)).toBeUndefined()
    expect(await h.undoAll(rows)).toMatchObject([{ result: 'undone' }])
    const back = db
      .select()
      .from(schema.projectScenes)
      .all()
      .find((s) => s.name === 'Sad' && s.projectScenePackId === packA)
    expect(back).toBeDefined()
    expect(JSON.parse(back?.placeholders ?? '{}')).toEqual({
      expression: 'sad',
    })
    const ov = db
      .select()
      .from(schema.characterSceneOverrides)
      .where(eq(schema.characterSceneOverrides.projectSceneId, back?.id ?? -1))
      .all()
    expect(ov).toHaveLength(1)
    expect(ov[0]).toMatchObject({ characterId: rina, presence: 'on' })
  })
})

describe('undo after deletes (review fixes)', () => {
  const projectChars = () =>
    db
      .select()
      .from(schema.characters)
      .where(eq(schema.characters.projectId, projectId))
      .all()

  it('delete_character undo drops a library link / outfit that no longer exist', async () => {
    const lib = db
      .insert(schema.libraryCharacters)
      .values({ name: 'LibRina' })
      .returning()
      .get().id
    const item = db
      .insert(schema.outfitItems)
      .values({ name: 'Coat' })
      .returning()
      .get().id
    db.update(schema.characters)
      .set({
        libraryCharacterId: lib,
        outfitItemIds: JSON.stringify([{ id: item }, { id: 99999 }]),
      })
      .where(eq(schema.characters.id, rina))
      .run()
    const { rows } = await h.apply('delete_character', { characterId: rina })
    db.delete(schema.libraryCharacters)
      .where(eq(schema.libraryCharacters.id, lib))
      .run()
    expect(await h.undoAll(rows)).toMatchObject([{ result: 'undone' }])
    const back = projectChars().find((c) => c.name === 'Rina')
    expect(back?.libraryCharacterId).toBeNull()
    expect(JSON.parse(back?.outfitItemIds ?? '[]')).toEqual([{ id: item }])
  })

  it('a failed recreate leaves no row; a retry makes exactly one', async () => {
    const { rows } = await h.apply('delete_character', { characterId: rina })
    db.run(
      sql`CREATE TRIGGER t_fail BEFORE INSERT ON character_scene_overrides BEGIN SELECT RAISE(ABORT, 'boom'); END`,
    )
    try {
      expect(await h.undoAll(rows)).toMatchObject([{ result: 'error' }])
      expect(projectChars().map((c) => c.name)).toEqual(['Mio'])
    } finally {
      db.run(sql`DROP TRIGGER t_fail`)
    }
    expect(await h.undoAll(rows)).toMatchObject([{ result: 'undone' }])
    expect(projectChars().filter((c) => c.name === 'Rina')).toHaveLength(1)
  })

  it('a failed scene recreate leaves no scene behind', async () => {
    const { rows } = await h.apply('delete_scene', { sceneIds: [sad] })
    db.run(
      sql`CREATE TRIGGER t_fail BEFORE INSERT ON character_scene_overrides BEGIN SELECT RAISE(ABORT, 'boom'); END`,
    )
    const named = () =>
      db
        .select()
        .from(schema.projectScenes)
        .all()
        .filter((x) => x.name === 'Sad' && x.projectScenePackId === packA)
    try {
      expect(await h.undoAll(rows)).toMatchObject([{ result: 'error' }])
      expect(named()).toHaveLength(0)
    } finally {
      db.run(sql`DROP TRIGGER t_fail`)
    }
    expect(await h.undoAll(rows)).toMatchObject([{ result: 'undone' }])
    expect(named()).toHaveLength(1)
  })

  it('session undo: an override edit before a scene delete is restored on the recreated scene', async () => {
    const a = await h.apply('update_character_override', {
      sceneId: sad,
      characterId: rina,
      set: { tears: 'tears' },
    })
    const b = await h.apply('delete_scene', { sceneIds: [sad] })
    const out = await h.undoAll([...a.rows, ...b.rows])
    expect(out.map((o) => o.result)).toEqual(['undone', 'undone'])
    const back = db
      .select()
      .from(schema.projectScenes)
      .all()
      .find((x) => x.name === 'Sad' && x.projectScenePackId === packA)
    const ov = db
      .select()
      .from(schema.characterSceneOverrides)
      .all()
      .find((o) => o.projectSceneId === back?.id && o.characterId === rina)
    expect(JSON.parse(ov?.placeholders ?? '{}')).toEqual({ pose: 'crying' })
  })

  it('session undo: a character edit before its delete is restored on the recreated character', async () => {
    const a = await h.apply('update_character', {
      characterId: rina,
      charPrompt: 'rina v2',
    })
    const b = await h.apply('delete_character', { characterId: rina })
    const out = await h.undoAll([...a.rows, ...b.rows])
    expect(out.map((o) => o.result)).toEqual(['undone', 'undone'])
    expect(projectChars().find((c) => c.name === 'Rina')?.charPrompt).toBe(
      'rina',
    )
  })

  it('undoing an agent-created scene keeps values the user entered since', async () => {
    const one = await h.apply('add_scene', { projectId, name: 'New1' })
    const id1 = one.llm.sceneId as number
    // a placeholder key the scene did not have at creation
    db.update(schema.projectScenes)
      .set({ placeholders: JSON.stringify({ expression: 'mine' }) })
      .where(eq(schema.projectScenes.id, id1))
      .run()
    expect(await h.undoAll(one.rows)).toMatchObject([{ result: 'skip-in-use' }])
    expect(scene(id1)).toBeDefined()

    const two = await h.apply('add_scene', { projectId, name: 'New2' })
    const id2 = two.llm.sceneId as number
    db.insert(schema.characterSceneOverrides)
      .values({
        projectSceneId: id2,
        characterId: rina,
        placeholders: JSON.stringify({ pose: 'mine' }),
      })
      .run()
    expect(await h.undoAll(two.rows)).toMatchObject([{ result: 'skip-in-use' }])

    // values it came with (copied) do not block
    const three = await h.apply('add_scene', {
      projectId,
      name: 'New3',
      copyFromSceneId: sad,
    })
    expect(await h.undoAll(three.rows)).toMatchObject([{ result: 'undone' }])
  })
})

describe('reserve counts', () => {
  it('no tab → ToolError no-tab', async () => {
    await expect(
      h.preview('set_reserve_counts', { projectId, counts: { [smile]: 4 } }),
    ).rejects.toMatchObject({ code: 'no-tab' })
  })

  it('sets through the tab and undo restores', async () => {
    const tab = h.fakeTab()
    const { rows } = await h.apply('set_reserve_counts', {
      projectId,
      counts: { [smile]: 4 },
      defaultCount: 2,
    })
    expect(tab.reserve.get(projectId)).toEqual({
      counts: { [smile]: 4 },
      defaultCount: 2,
    })
    expect(tab.actions.map((a) => a.type)).toEqual([
      'reserve.read',
      'reserve.set',
    ])
    expect(await h.undoAll(rows)).toMatchObject([{ result: 'undone' }])
    expect(tab.reserve.get(projectId)).toEqual({ counts: {}, defaultCount: 1 })
  })
})
