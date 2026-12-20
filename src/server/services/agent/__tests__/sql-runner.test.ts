import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkSqlShape, runReadOnlyQuery } from '../tools/sql-runner'

let dir: string
let dbPath: string

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-sql-'))
  dbPath = join(dir, 'studio.db')
  const d = new Database(dbPath)
  d.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO settings VALUES ('agent_api_key', 'sk-secret');
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT);
    CREATE VIEW v_s AS SELECT * FROM settings;
    CREATE TABLE generated_images (id INTEGER PRIMARY KEY, metadata TEXT);
  `)
  const img = d.prepare('INSERT INTO generated_images (metadata) VALUES (?)')
  for (const p of [
    '1girl, blue_hair',
    'long blue hair',
    '1.1::blue hair::, solo',
  ]) {
    img.run(JSON.stringify({ prompts: { generalPrompt: p } }))
  }
  const ins = d.prepare('INSERT INTO projects (name) VALUES (?)')
  d.transaction(() => {
    for (let i = 0; i < 500; i++) ins.run(i === 0 ? 'x'.repeat(5000) : `p${i}`)
  })()
  d.close()
})

afterAll(() => {
  // A terminated (timed-out) worker may release the file a moment later on Windows
  try {
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    })
  } catch {
    // leave the temp dir
  }
})

const run = (sql: string, timeoutMs?: number) =>
  runReadOnlyQuery(sql, { dbPath, timeoutMs })

async function reason(sql: string, timeoutMs?: number) {
  try {
    await run(sql, timeoutMs)
    return 'ok'
  } catch (e) {
    return (e as { reason?: string }).reason ?? String(e)
  }
}

describe('checkSqlShape', () => {
  it('accepts one select/with statement', () => {
    expect(checkSqlShape('select 1')).toEqual({ ok: true })
    expect(checkSqlShape('  WITH x AS (select 1) select * from x;  ')).toEqual({
      ok: true,
    })
    expect(checkSqlShape('-- note\nselect 1 /* ; */')).toEqual({ ok: true })
    expect(checkSqlShape("select ';' as s")).toEqual({ ok: true })
  })

  it('rejects the rest', () => {
    expect(checkSqlShape('')).toEqual({ ok: false, reason: 'empty' })
    expect(checkSqlShape('-- x')).toEqual({ ok: false, reason: 'empty' })
    expect(checkSqlShape('select 1; select 2')).toEqual({
      ok: false,
      reason: 'multi',
    })
    expect(checkSqlShape('delete from projects')).toEqual({
      ok: false,
      reason: 'not-select',
    })
    expect(checkSqlShape('pragma table_info(projects)')).toEqual({
      ok: false,
      reason: 'not-select',
    })
  })
})

describe('runReadOnlyQuery', () => {
  it('returns rows', async () => {
    const r = await run(
      'select id, name from projects where id between 2 and 4',
    )
    expect(r.columns).toEqual(['id', 'name'])
    expect(r.rows).toEqual([
      [2, 'p1'],
      [3, 'p2'],
      [4, 'p3'],
    ])
    expect(r.truncated).toBe(false)
  })

  it('caps rows at 200 and truncates long cells', async () => {
    const r = await run('select * from projects')
    expect(r.rows).toHaveLength(200)
    expect(r.truncated).toBe(true)
    expect(String(r.rows[0][1]).length).toBeLessThanOrEqual(2001)
  })

  it('blocks the settings table in every form', async () => {
    expect(await reason('select * from settings')).toBe('forbidden')
    expect(await reason('select * from v_s')).toBe('forbidden')
    expect(
      await reason('with x as (select value from settings) select * from x'),
    ).toBe('forbidden')
    expect(await reason('select (select value from settings limit 1)')).toBe(
      'forbidden',
    )
    expect(
      await reason(
        "select p.name from projects p join settings s on s.key = 'agent_api_key'",
      ),
    ).toBe('forbidden')
    expect(
      await reason("select count(*) from settings where key like 'a%'"),
    ).toBe('forbidden')
  })

  it('rejects non-select shapes', async () => {
    expect(await reason('delete from projects')).toBe('shape')
    expect(await reason('select 1; select 2')).toBe('shape')
    expect(await reason('pragma table_info(projects)')).toBe('shape')
  })

  it('has prompt_has_tag like the app connection', async () => {
    const r = await runReadOnlyQuery(
      "SELECT id FROM generated_images WHERE prompt_has_tag(metadata, 'blue hair') = 1 ORDER BY id",
      { dbPath },
    )
    expect(r.rows).toEqual([[1], [3]])
  })

  it('reports SQL errors', async () => {
    expect(await reason('select nope from projects')).toBe('sql')
  })

  it('times out without blocking the main thread', async () => {
    const t0 = Date.now()
    const p = reason(
      'with recursive c(x) as (select 1 union all select x+1 from c) select count(*) from c',
      300,
    )
    await Promise.resolve()
    expect(Date.now() - t0).toBeLessThan(100)
    expect(await p).toBe('timeout')
  })
})
