/**
 * Change records of agent write tools (`agent_changes`, spec §6.4). Each row
 * holds a normalized before/after snapshot of only the recorded fields; undo
 * (`undo/engine.ts`) compares the target's current snapshot with `after`.
 */
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { db } from '../../db'
import { agentChanges } from '../../db/schema'
import { nowText } from './store'
import type { ChangeRecordInput } from './tools/write-types'
import type {
  AgentChange,
  JsonValue,
  TargetType,
  WriteVerb,
} from '@/lib/agent/types'
import { DEPENDENT_TARGETS, repointRow } from '@/lib/agent/undo'

export type ChangeRow = AgentChange

type DbRow = typeof agentChanges.$inferSelect

function parse(raw: string | null): JsonValue | null {
  if (raw == null) return null
  try {
    return JSON.parse(raw) as JsonValue
  } catch {
    return null
  }
}

export function toChange(r: DbRow): ChangeRow {
  return {
    id: r.id,
    sessionId: r.sessionId,
    itemId: r.itemId,
    seq: r.seq,
    targetType: r.targetType as TargetType,
    targetId: r.targetId,
    targetLabel: r.targetLabel,
    op: r.op as WriteVerb,
    before: parse(r.before),
    after: parse(r.after),
    undoable: r.undoable === 1,
    undoneAt: r.undoneAt,
    createdAt: r.createdAt,
  }
}

const json = (v: JsonValue | null | undefined) =>
  v === null || v === undefined ? null : JSON.stringify(v)

/** Persist a write call's changes (session order continues across calls). */
export function recordChanges(
  sessionId: number,
  itemId: number,
  changes: Array<ChangeRecordInput>,
): Array<ChangeRow> {
  if (changes.length === 0) return []
  return db.transaction((tx) => {
    const max = tx
      .select({ m: sql<number | null>`MAX(${agentChanges.seq})` })
      .from(agentChanges)
      .where(eq(agentChanges.sessionId, sessionId))
      .get()
    let seq = max?.m ?? 0
    const now = nowText()
    return changes.map((c) =>
      toChange(
        tx
          .insert(agentChanges)
          .values({
            sessionId,
            itemId,
            seq: ++seq,
            targetType: c.targetType,
            targetId: String(c.targetId),
            targetLabel: c.targetLabel,
            op: c.op,
            before: json(c.before),
            after: json(c.after),
            undoable: c.undoable ? 1 : 0,
            createdAt: now,
          })
          .returning()
          .get(),
      ),
    )
  })
}

export function getChange(id: number): ChangeRow | null {
  const r = db.select().from(agentChanges).where(eq(agentChanges.id, id)).get()
  return r ? toChange(r) : null
}

export function listChanges(sessionId: number): Array<ChangeRow> {
  return db
    .select()
    .from(agentChanges)
    .where(eq(agentChanges.sessionId, sessionId))
    .orderBy(asc(agentChanges.seq))
    .all()
    .map(toChange)
}

/** Not-yet-undone rows of a session. */
export function listOpenChanges(sessionId: number): Array<ChangeRow> {
  return db
    .select()
    .from(agentChanges)
    .where(
      and(eq(agentChanges.sessionId, sessionId), isNull(agentChanges.undoneAt)),
    )
    .orderBy(asc(agentChanges.seq))
    .all()
    .map(toChange)
}

export function markUndone(id: number): void {
  db.update(agentChanges)
    .set({ undoneAt: nowText() })
    .where(eq(agentChanges.id, id))
    .run()
}

/**
 * A deleted target was recreated with a new id: re-point every row of that
 * target (any session) so later undos still find it — and the rows that
 * refer to it (overrides `<scene>:<character>`, reserve targets / counts
 * keyed by scene id, style ids inside project / scene / Quick snapshots), so
 * earlier edits are not skipped as "changed since".
 */
export function repointTarget(
  type: TargetType,
  oldId: string,
  newId: string,
): void {
  const deps = DEPENDENT_TARGETS[type] ?? []
  db.transaction((tx) => {
    const rows = tx
      .select()
      .from(agentChanges)
      .where(
        or(
          and(
            eq(agentChanges.targetType, type),
            eq(agentChanges.targetId, oldId),
          ),
          deps.length > 0 ? inArray(agentChanges.targetType, deps) : sql`0`,
        ),
      )
      .all()
    for (const r of rows) {
      const c = toChange(r)
      const next = repointRow(c, type, oldId, newId)
      if (!next) continue
      tx.update(agentChanges)
        .set({
          targetId: next.targetId,
          before: json(next.before),
          after: json(next.after),
        })
        .where(eq(agentChanges.id, r.id))
        .run()
    }
  })
}
