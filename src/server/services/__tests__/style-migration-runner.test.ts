import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import * as schema from '../../db/schema'
import {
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
})
