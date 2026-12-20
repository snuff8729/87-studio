/**
 * Read-only SQL for the agent's `query` tool (spec §6.3).
 * One SELECT/WITH statement, run in a throwaway worker thread on a read-only
 * connection (`query_only`), 2 s timeout (terminate), 200 rows, 2000-char cells.
 * The `settings` table (API keys) is blocked by comparing EXPLAIN's OpenRead
 * root pages with the settings table/index root pages — string checks alone
 * could be bypassed through views, CTEs or subqueries.
 */
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { dataPath } from '../../../data-dir'
import { PROMPT_HAS_TAG_SRC } from '@/lib/agent/prompt-tag-src'

export const SQL_MAX_ROWS = 200
export const SQL_MAX_CELL = 2000
export const SQL_TIMEOUT_MS = 2000

export type SqlShape =
  | { ok: true }
  | { ok: false; reason: 'multi' | 'not-select' | 'empty' }

export type SqlErrorReason = 'shape' | 'forbidden' | 'timeout' | 'sql'

export class SqlToolError extends Error {
  reason: SqlErrorReason
  constructor(reason: SqlErrorReason, message: string) {
    super(message)
    this.name = 'SqlToolError'
    this.reason = reason
  }
}

export interface SqlResult {
  columns: Array<string>
  rows: Array<Array<string | number | null>>
  truncated: boolean
}

/** Comments removed (string/identifier literals kept intact). */
function stripComments(sql: string): string {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const c = sql[i]
    if (c === "'" || c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c
      let j = i + 1
      while (j < sql.length) {
        if (sql[j] === close) {
          if (close !== ']' && sql[j + 1] === close) {
            j += 2
            continue
          }
          break
        }
        j++
      }
      out += sql.slice(i, j + 1)
      i = j + 1
    } else if (c === '-' && sql[i + 1] === '-') {
      const nl = sql.indexOf('\n', i)
      i = nl < 0 ? sql.length : nl
      out += ' '
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2)
      i = end < 0 ? sql.length : end + 2
      out += ' '
    } else {
      out += c
      i++
    }
  }
  return out
}

/** Index of each `;` outside literals. */
function semicolons(sql: string): Array<number> {
  const at: Array<number> = []
  let i = 0
  while (i < sql.length) {
    const c = sql[i]
    if (c === "'" || c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c
      let j = i + 1
      while (j < sql.length) {
        if (sql[j] === close) {
          if (close !== ']' && sql[j + 1] === close) {
            j += 2
            continue
          }
          break
        }
        j++
      }
      i = j + 1
    } else {
      if (c === ';') at.push(i)
      i++
    }
  }
  return at
}

export function checkSqlShape(sql: string): SqlShape {
  let s = stripComments(sql).trim()
  if (!s) return { ok: false, reason: 'empty' }
  const semis = semicolons(s)
  if (semis.length > 0) {
    if (semis.length > 1 || semis[0] !== s.length - 1) {
      return { ok: false, reason: 'multi' }
    }
    s = s.slice(0, -1).trim()
    if (!s) return { ok: false, reason: 'empty' }
  }
  if (!/^(select|with)\b/i.test(s)) return { ok: false, reason: 'not-select' }
  return { ok: true }
}

// Runs inside the worker (CJS or ESM eval scope → use getBuiltinModule).
const WORKER_CODE = `
${PROMPT_HAS_TAG_SRC}
const { parentPort, workerData } = process.getBuiltinModule('node:worker_threads')
const { createRequire } = process.getBuiltinModule('node:module')
const { sqlitePath, dbPath, sql, maxRows, maxCell } = workerData
const reply = (m) => parentPort.postMessage(m)
let db
try {
  const Database = createRequire(sqlitePath)(sqlitePath)
  db = new Database(dbPath, { readonly: true, fileMustExist: true })
  db.pragma('query_only = 1')
  // Same exact whole-token match the gallery uses (spec §6.3)
  db.function('prompt_has_tag', { deterministic: true }, (m, t) =>
    __metadataHasPromptTag(typeof m === 'string' ? m : null, String(t)) ? 1 : 0)
  const roots = new Set(
    db.prepare("SELECT rootpage FROM sqlite_master WHERE tbl_name = 'settings'")
      .all().map((r) => r.rootpage).filter((n) => n > 0),
  )
  const stmt = db.prepare(sql)
  if (!stmt.reader || !stmt.readonly) {
    reply({ error: 'shape', message: 'Only a single read-only SELECT is allowed' })
  } else {
    const plan = db.prepare('EXPLAIN ' + sql).all()
    const hit = plan.some(
      (op) => (op.opcode === 'OpenRead' || op.opcode === 'ReopenIdx') && roots.has(op.p2),
    )
    if (hit) {
      reply({ error: 'forbidden', message: 'The settings table cannot be read' })
    } else {
      const columns = stmt.columns().map((c) => c.name)
      const rows = []
      let truncated = false
      for (const row of stmt.raw(true).iterate()) {
        if (rows.length >= maxRows) { truncated = true; break }
        rows.push(row.map((v) => {
          if (v === null || v === undefined) return null
          if (typeof v === 'bigint') return v.toString()
          if (typeof v === 'number') return v
          if (typeof v === 'string') return v.length > maxCell ? v.slice(0, maxCell) + '…' : v
          if (v && typeof v.length === 'number') return '<blob ' + v.length + ' bytes>'
          return String(v)
        }))
      }
      reply({ columns, rows, truncated })
    }
  }
} catch (e) {
  reply({ error: 'sql', message: e && e.message ? e.message : String(e) })
} finally {
  try { db && db.close() } catch {}
}
`

let sqlitePathCache: string | null = null

/** Absolute path of better-sqlite3's entry (bundle-local first, then cwd). */
function betterSqlitePath(): string {
  if (sqlitePathCache) return sqlitePathCache
  const tries = [
    () => createRequire(import.meta.url).resolve('better-sqlite3'),
    () =>
      createRequire(join(process.cwd(), 'package.json')).resolve(
        'better-sqlite3',
      ),
  ]
  let lastErr: unknown
  for (const t of tries) {
    try {
      sqlitePathCache = t()
      return sqlitePathCache
    } catch (e) {
      lastErr = e
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
}

export function runReadOnlyQuery(
  sql: string,
  opts?: { dbPath?: string; timeoutMs?: number },
): Promise<SqlResult> {
  const shape = checkSqlShape(sql)
  if (!shape.ok) {
    const msg =
      shape.reason === 'multi'
        ? 'Only one statement is allowed'
        : shape.reason === 'empty'
          ? 'Empty query'
          : 'Only SELECT / WITH queries are allowed'
    return Promise.reject(new SqlToolError('shape', msg))
  }
  const timeoutMs = opts?.timeoutMs ?? SQL_TIMEOUT_MS
  const dbPath = opts?.dbPath ?? dataPath('./data/studio.db')
  return new Promise((resolve, reject) => {
    let settled = false
    const worker = new Worker(WORKER_CODE, {
      eval: true,
      workerData: {
        sqlitePath: betterSqlitePath(),
        dbPath,
        sql,
        maxRows: SQL_MAX_ROWS,
        maxCell: SQL_MAX_CELL,
      },
    })
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate()
      fn()
    }
    const timer = setTimeout(() => {
      finish(() =>
        reject(
          new SqlToolError(
            'timeout',
            `Query took longer than ${timeoutMs} ms and was stopped`,
          ),
        ),
      )
    }, timeoutMs)
    worker.on(
      'message',
      (m: SqlResult & { error?: SqlErrorReason; message?: string }) => {
        finish(() => {
          if (m.error) reject(new SqlToolError(m.error, m.message ?? m.error))
          else
            resolve({
              columns: m.columns,
              rows: m.rows,
              truncated: m.truncated,
            })
        })
      },
    )
    worker.on('error', (e) => {
      finish(() => reject(new SqlToolError('sql', e.message)))
    })
    worker.on('exit', (code) => {
      finish(() =>
        reject(new SqlToolError('sql', `query worker exited (${code})`)),
      )
    })
  })
}
