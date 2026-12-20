/** Studio Agent persistence: `agent_sessions` / `agent_items` (sync, drizzle). */
import { existsSync, rmSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  sql,
} from 'drizzle-orm'
import { db } from '../../db'
import { agentItems, agentSessions } from '../../db/schema'
import { dataPath } from '../../data-dir'
import type {
  AgentItem,
  AgentItemKind,
  AgentItemPayload,
  AgentItemStatus,
  AgentSessionRow,
  AgentSessionStatus,
  QueuedMessage,
} from '@/lib/agent/types'
import type { AgentEffort } from '@/lib/agent/options'
import type { AgentMode } from '@/lib/agent/modes'
import { parseEffort } from '@/lib/agent/options'
import { parseMode } from '@/lib/agent/modes'

export const AGENT_ATTACHMENT_DIR = 'data/agent-attachments'

type SessionDbRow = typeof agentSessions.$inferSelect
type ItemDbRow = typeof agentItems.$inferSelect

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

/** UTC `YYYY-MM-DD HH:MM:SS.sss` — sorts with SQLite `datetime('now')` text. */
export function nowText(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 23)
}

/** Session columns + the number of items waiting for the user's decision. */
const sessionSelect = {
  ...getTableColumns(agentSessions),
  pendingApprovals: sql<number>`(SELECT COUNT(*) FROM agent_items ai WHERE ai.session_id = "agent_sessions"."id" AND ai.status = 'awaiting')`,
}

export function toSessionRow(
  r: SessionDbRow & { pendingApprovals?: number | null },
): AgentSessionRow {
  return {
    id: r.id,
    title: r.title,
    status: r.status as AgentSessionStatus,
    queued: parseJson<Array<QueuedMessage>>(r.queued, []),
    summary: r.summary,
    compactedThroughSeq: r.compactedThroughSeq,
    contextTokens: r.contextTokens,
    model: r.model?.trim() || null,
    effort: parseEffort(r.effort),
    mode: parseMode(r.mode),
    pendingApprovals: Number(r.pendingApprovals ?? 0),
    lastSeenAt: r.lastSeenAt,
    lastActivityAt: r.lastActivityAt,
    archivedAt: r.archivedAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }
}

export function toItem(r: ItemDbRow): AgentItem {
  return {
    id: r.id,
    sessionId: r.sessionId,
    seq: r.seq,
    kind: r.kind as AgentItemKind,
    payload: parseJson<AgentItemPayload>(r.payload, {} as AgentItemPayload),
    status: r.status as AgentItemStatus,
    createdAt: r.createdAt,
  } as AgentItem
}

export function createSession(): AgentSessionRow {
  const now = nowText()
  const row = db
    .insert(agentSessions)
    .values({ lastActivityAt: now, createdAt: now, updatedAt: now })
    .returning()
    .get()
  return toSessionRow(row)
}

export function listSessions(opts: {
  archived: boolean
}): Array<AgentSessionRow> {
  return db
    .select(sessionSelect)
    .from(agentSessions)
    .where(
      opts.archived
        ? isNotNull(agentSessions.archivedAt)
        : isNull(agentSessions.archivedAt),
    )
    .orderBy(desc(agentSessions.lastActivityAt), desc(agentSessions.id))
    .all()
    .map(toSessionRow)
}

export function getSession(id: number): AgentSessionRow | null {
  const r = db
    .select(sessionSelect)
    .from(agentSessions)
    .where(eq(agentSessions.id, id))
    .get()
  return r ? toSessionRow(r) : null
}

export interface SessionPatch {
  title?: string
  status?: AgentSessionStatus
  queued?: Array<QueuedMessage>
  summary?: string | null
  compactedThroughSeq?: number
  contextTokens?: number
  model?: string | null
  effort?: AgentEffort | null
  mode?: AgentMode | null
  lastSeenAt?: string | null
  lastActivityAt?: string | null
  archivedAt?: string | null
}

export function updateSession(
  id: number,
  patch: SessionPatch,
): AgentSessionRow | null {
  const { queued, ...rest } = patch
  const set: Partial<typeof agentSessions.$inferInsert> = {
    ...rest,
    updatedAt: nowText(),
  }
  if (queued !== undefined) set.queued = JSON.stringify(queued)
  db.update(agentSessions).set(set).where(eq(agentSessions.id, id)).run()
  return getSession(id)
}

/** Absolute attachment folder of a session; throws unless it stays inside the attachments root. */
export function sessionAttachmentDir(id: number): string {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error(`Invalid agent session id: ${String(id)}`)
  }
  const root = resolve(dataPath(AGENT_ATTACHMENT_DIR))
  const dir = resolve(root, String(id))
  if (!dir.startsWith(root + sep)) {
    throw new Error('Attachment folder outside the attachments root')
  }
  return dir
}

export function deleteSession(id: number): void {
  const dir = sessionAttachmentDir(id)
  db.delete(agentSessions).where(eq(agentSessions.id, id)).run()
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
}

export function appendItem(
  sessionId: number,
  kind: AgentItemKind,
  payload: AgentItemPayload,
  status: AgentItemStatus = 'done',
): AgentItem {
  const row = db.transaction((tx) => {
    const max = tx
      .select({ m: sql<number | null>`MAX(${agentItems.seq})` })
      .from(agentItems)
      .where(eq(agentItems.sessionId, sessionId))
      .get()
    const seq = (max?.m ?? 0) + 1
    const now = nowText()
    const inserted = tx
      .insert(agentItems)
      .values({
        sessionId,
        seq,
        kind,
        payload: JSON.stringify(payload),
        status,
        createdAt: now,
      })
      .returning()
      .get()
    tx.update(agentSessions)
      .set({ lastActivityAt: now, updatedAt: now })
      .where(eq(agentSessions.id, sessionId))
      .run()
    return inserted
  })
  return toItem(row)
}

export function updateItem(
  id: number,
  patch: { payload?: AgentItemPayload; status?: AgentItemStatus },
): AgentItem {
  const set: Partial<typeof agentItems.$inferInsert> = {}
  if (patch.payload !== undefined) set.payload = JSON.stringify(patch.payload)
  if (patch.status !== undefined) set.status = patch.status
  if (Object.keys(set).length) {
    db.update(agentItems).set(set).where(eq(agentItems.id, id)).run()
  }
  const r = db.select().from(agentItems).where(eq(agentItems.id, id)).get()
  if (!r) throw new Error(`agent item ${id} not found`)
  return toItem(r)
}

export function getItem(id: number): AgentItem | null {
  const r = db.select().from(agentItems).where(eq(agentItems.id, id)).get()
  return r ? toItem(r) : null
}

export function listItems(sessionId: number, afterSeq = 0): Array<AgentItem> {
  return db
    .select()
    .from(agentItems)
    .where(
      and(eq(agentItems.sessionId, sessionId), gt(agentItems.seq, afterSeq)),
    )
    .orderBy(asc(agentItems.seq))
    .all()
    .map(toItem)
}

/** Items with one of these statuses, in seq order. */
export function listItemsByStatus(
  sessionId: number,
  statuses: Array<AgentItemStatus>,
): Array<AgentItem> {
  return db
    .select()
    .from(agentItems)
    .where(
      and(
        eq(agentItems.sessionId, sessionId),
        inArray(agentItems.status, statuses),
      ),
    )
    .orderBy(asc(agentItems.seq))
    .all()
    .map(toItem)
}

/** Items still marked running (for recovery). */
export function listRunningItems(sessionId: number): Array<AgentItem> {
  return db
    .select()
    .from(agentItems)
    .where(
      and(
        eq(agentItems.sessionId, sessionId),
        eq(agentItems.status, 'running'),
      ),
    )
    .all()
    .map(toItem)
}
