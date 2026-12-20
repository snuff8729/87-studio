import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import * as schema from '../../db/schema'
import {
  isStyleMigrationDone,
  readStyleMigrationRecord,
  readStyleMigrationSummary,
  runStyleMigration,
} from '../style-migration-runner'

function setup() {
  const sqlite = new Database(':memory:')
  sqlite.pragma('foreign_keys = ON')
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: 'src/server/db/migrations' })
  return { sqlite, db }
}

const noFiles = { copy: () => {}, remove: () => {} }

describe('runStyleMigration', () => {
  it('moves style bundles into styles once', () => {
    const { sqlite, db } = setup()
    const run = (q: string, ...a: Array<unknown>) => sqlite.prepare(q).run(...a)
    run(
      `INSERT INTO prompt_bundles (id, name, kind, content, negative, style_params, loras)
       VALUES (1, '수채화', 'style', 'watercolor', 'blurry', '{"steps":20}', '[]'),
              (2, '유화', 'style', 'oil painting', '', NULL, '[]'),
              (3, 'txt', 'text', 'best', '', NULL, '[]')`,
    )
    run(
      `INSERT INTO projects (id, name, general_prompt, parameters)
       VALUES (1, 'P', '1girl, @{slot:look}', '{"steps":28}')`,
    )
    run(
      `INSERT INTO project_scene_packs (id, project_id, name) VALUES (1, 1, 'pack')`,
    )
    run(
      `INSERT INTO project_scenes (id, project_scene_pack_id, name, placeholders, sort_order)
       VALUES (1, 1, 'a', '{"look":"@{bundle:수채화}"}', 0),
              (2, 1, 'b', '{"look":"@{bundle:유화}, smile"}', 1)`,
    )
    run(
      `INSERT INTO generation_jobs (id, project_id, resolved_prompts, resolved_parameters) VALUES (1, 1, '{}', '{}')`,
    )
    run(
      `INSERT INTO generated_images (id, job_id, project_id, file_path) VALUES (1, 1, 1, 'x.png')`,
    )
    run(`INSERT INTO image_bundles (image_id, bundle_id) VALUES (1, 1), (1, 3)`)

    const summary = runStyleMigration(db, noFiles)
    expect(summary).toMatchObject({
      styles: 2,
      projects: 1,
      scenes: 1,
      seen: false,
    })

    const styleRows = sqlite
      .prepare(
        'SELECT id, name, prompt, negative, params FROM styles ORDER BY id',
      )
      .all() as Array<{ id: number; name: string }>
    expect(styleRows.map((s) => s.name)).toEqual(['수채화', '유화'])
    const id = (name: string) => styleRows.find((s) => s.name === name)!.id

    const project = sqlite
      .prepare('SELECT general_prompt, parameters FROM projects WHERE id = 1')
      .get() as { general_prompt: string; parameters: string }
    expect(project.general_prompt).toBe('1girl, @{slot:look}')
    // two scenes, one each: tie → first scene's style
    expect(JSON.parse(project.parameters)).toEqual({
      steps: 28,
      style: { mode: 'single', ids: [id('수채화')], pick: 'random' },
    })
    const sceneRows = sqlite
      .prepare('SELECT id, placeholders, style FROM project_scenes ORDER BY id')
      .all() as Array<{ placeholders: string; style: string | null }>
    expect(sceneRows[0].style).toBeNull()
    expect(JSON.parse(sceneRows[0].placeholders)).toEqual({ look: '' })
    expect(JSON.parse(sceneRows[1].style!)).toEqual({
      mode: 'single',
      ids: [id('유화')],
      pick: 'random',
    })
    expect(JSON.parse(sceneRows[1].placeholders)).toEqual({ look: 'smile' })

    const bundles = sqlite.prepare('SELECT name FROM prompt_bundles').all()
    expect(bundles).toEqual([{ name: 'txt' }])
    expect(sqlite.prepare('SELECT * FROM image_styles').all()).toEqual([
      { image_id: 1, style_id: id('수채화') },
    ])
    expect(readStyleMigrationRecord(db)?.styles['유화']).toEqual({
      styleId: id('유화'),
      prompt: 'oil painting',
    })

    // Second run: nothing happens
    expect(runStyleMigration(db, noFiles)).toBeNull()
    expect(sqlite.prepare('SELECT count(*) AS n FROM styles').get()).toEqual({
      n: 2,
    })
    expect(readStyleMigrationSummary(db)?.styles).toBe(2)
  })

  it('no style bundles → marked done and seen', () => {
    const { db } = setup()
    expect(runStyleMigration(db, noFiles)).toMatchObject({
      styles: 0,
      seen: true,
    })
    expect(runStyleMigration(db, noFiles)).toBeNull()
  })

  it('name taken by an existing style → " (2)"; references follow the bundle', () => {
    const { sqlite, db } = setup()
    const run = (q: string, ...a: Array<unknown>) => sqlite.prepare(q).run(...a)
    run(`INSERT INTO styles (id, name, prompt) VALUES (50, '수채화', 'mine')`)
    run(
      `INSERT INTO prompt_bundles (id, name, kind, content, negative, loras, preview_path)
       VALUES (1, '수채화', 'style', 'watercolor', '', '[]', 'data/bundle-previews/1.webp'),
              (2, '유화', 'style', 'oil', '', '[]', 'data/bundle-previews/2.webp')`,
    )
    run(
      `INSERT INTO projects (id, name, general_prompt) VALUES (1, 'P', '@{bundle:수채화}, 1girl')`,
    )
    run(`INSERT INTO library_characters (id, name) VALUES (1, 'L')`)
    run(
      `INSERT INTO fragments (id, character_id, text) VALUES (1, 1, 'hat, @{bundle:유화}')`,
    )
    expect(isStyleMigrationDone(db)).toBe(false)

    const copied: Array<string> = []
    const removed: Array<string> = []
    const files = {
      copy: (from: string, to: string) => {
        if (from.endsWith('2.webp')) throw new Error('missing')
        copied.push(`${from}>${to}`)
      },
      remove: (path: string) => void removed.push(path),
    }
    expect(runStyleMigration(db, files)).toMatchObject({ styles: 2 })
    expect(isStyleMigrationDone(db)).toBe(true)

    const rows = sqlite
      .prepare('SELECT id, name, prompt, preview_path FROM styles ORDER BY id')
      .all() as Array<{
      id: number
      name: string
      prompt: string
      preview_path: string | null
    }>
    expect(rows.map((r) => r.name)).toEqual(['수채화', '수채화 (2)', '유화'])
    const migrated = rows[1]
    expect(migrated.prompt).toBe('watercolor')
    expect(migrated.preview_path).toBe(
      `data/style-previews/${migrated.id}.webp`,
    )
    // a failed copy leaves no preview path
    expect(rows[2].preview_path).toBeNull()
    expect(copied).toEqual([
      `data/bundle-previews/1.webp>data/style-previews/${migrated.id}.webp`,
    ])
    expect(removed).toEqual(['data/bundle-previews/1.webp'])

    const params = JSON.parse(
      (
        sqlite
          .prepare('SELECT parameters FROM projects WHERE id = 1')
          .get() as {
          parameters: string
        }
      ).parameters,
    )
    expect(params.style).toEqual({
      mode: 'single',
      ids: [migrated.id],
      pick: 'random',
    })
    expect(readStyleMigrationRecord(db)?.styles['수채화'].styleId).toBe(
      migrated.id,
    )
    expect(
      sqlite.prepare('SELECT text FROM fragments WHERE id = 1').get(),
    ).toEqual({ text: 'hat, oil' })
  })

  it('writes character overrides for slot styles used by characters', () => {
    const { sqlite, db } = setup()
    const run = (q: string, ...a: Array<unknown>) => sqlite.prepare(q).run(...a)
    run(
      `INSERT INTO prompt_bundles (id, name, kind, content, negative, loras)
       VALUES (1, '수채화', 'style', 'watercolor', '', '[]')`,
    )
    run(
      `INSERT INTO projects (id, name, general_prompt) VALUES (1, 'P', '1girl, @{slot:look}')`,
    )
    run(
      `INSERT INTO characters (id, project_id, slot_index, name, char_prompt)
       VALUES (1, 1, 0, 'A', 'boy, @{slot:look}')`,
    )
    run(
      `INSERT INTO project_scene_packs (id, project_id, name) VALUES (1, 1, 'pack')`,
    )
    run(
      `INSERT INTO project_scenes (id, project_scene_pack_id, name, placeholders)
       VALUES (1, 1, 'a', '{"look":"@{bundle:수채화}, smile"}')`,
    )
    runStyleMigration(db, noFiles)
    expect(
      sqlite
        .prepare(
          'SELECT project_scene_id, character_id, placeholders FROM character_scene_overrides',
        )
        .all(),
    ).toEqual([
      {
        project_scene_id: 1,
        character_id: 1,
        placeholders: JSON.stringify({ look: 'watercolor, smile' }),
      },
    ])
    expect(
      sqlite.prepare('SELECT placeholders FROM project_scenes').get(),
    ).toEqual({ placeholders: JSON.stringify({ look: 'smile' }) })
  })
})

describe('migration 0030 (one engine per style)', () => {
  it('backfills engine and keeps only that engine sampler keys', () => {
    const { sqlite } = setup()
    // rows as they were before 0030 (engine column gets its default)
    sqlite
      .prepare(
        `INSERT INTO styles (id, name, params, loras) VALUES
         (1, 'lora', '{"steps":20,"sampler":"k_euler","comfySampler":"res_multistep","comfyScheduler":"simple"}', '[{"name":"a.safetensors","strength":0.8,"triggers":[]}]'),
         (2, 'comfy-names', '{"comfyScheduler":"karras"}', '[]'),
         (3, 'nai', '{"sampler":"k_euler","scheduler":"native","comfySampler":""}', '[]'),
         (4, 'empty', NULL, '[]')`,
      )
      .run()
    sqlite.prepare(`UPDATE styles SET engine = 'nai'`).run()
    // re-run the data part of 0030 (everything after the ALTER)
    const sql = readFileSync(
      'src/server/db/migrations/0030_style_engine.sql',
      'utf8',
    )
    for (const stmt of sql.split('--> statement-breakpoint').slice(1))
      sqlite.exec(stmt)
    const rows = sqlite
      .prepare(`SELECT id, engine, params, loras FROM styles ORDER BY id`)
      .all() as Array<{ id: number; engine: string; params: string | null }>
    const view = rows.map((r) => ({
      id: r.id,
      engine: r.engine,
      params: r.params == null ? null : JSON.parse(r.params),
    }))
    expect(view).toEqual([
      {
        id: 1,
        engine: 'comfyui',
        params: {
          steps: 20,
          comfySampler: 'res_multistep',
          comfyScheduler: 'simple',
        },
      },
      { id: 2, engine: 'comfyui', params: { comfyScheduler: 'karras' } },
      // an empty ComfyUI name does not count
      {
        id: 3,
        engine: 'nai',
        params: { sampler: 'k_euler', scheduler: 'native' },
      },
      { id: 4, engine: 'nai', params: null },
    ])
  })
})
