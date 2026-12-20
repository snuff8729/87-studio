/**
 * Undo engine (spec §6.4): one change (`undoChange`) or a whole session
 * (`undoSession`, newest first). Each undo checks the target's current
 * snapshot against the recorded `after` (`undoDecision`), sets `undone_at`,
 * appends ONE `undo` notice (also sent to the model as a note) and
 * broadcasts `changed` to the open tabs. Undos run one at a time.
 */
import { createLogger } from '../../logger'
import {
  getChange,
  listOpenChanges,
  markUndone,
  repointTarget,
} from '../changes'
import { broadcastChanged } from '../client-channel'
import { publish, publishGlobal } from '../events'
import { appendItem, getSession } from '../store'
import { getUndoAdapter } from './registry'
// Write-tool modules register their undo adapters when loaded
import '../tools/write-tools'
import type { ChangeRow } from '../changes'
import type { ChangedTarget, UndoOutcome } from '@/lib/agent/types'
import {
  orderForSessionUndo,
  undoDecision,
  undoNoticeText,
} from '@/lib/agent/undo'

const log = createLogger('agent.undo')

const g = globalThis as { __studioAgentUndoLock?: Promise<unknown> }

/** Serialize undos (a session undo and a row undo must not interleave). */
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const prev = g.__studioAgentUndoLock ?? Promise.resolve()
  const next = prev.then(fn, fn)
  g.__studioAgentUndoLock = next.catch(() => undefined)
  return next
}

async function undoRow(row: ChangeRow): Promise<{
  outcome: UndoOutcome
  target?: ChangedTarget
}> {
  const base = { changeId: row.id, label: row.targetLabel }
  if (row.undoneAt) return { outcome: { ...base, result: 'already' } }
  if (!row.undoable) {
    return { outcome: { ...base, result: 'skip-not-undoable' } }
  }
  const adapter = getUndoAdapter(row.targetType)
  if (!adapter) {
    return {
      outcome: {
        ...base,
        result: 'error',
        reason: `no undo for ${row.targetType}`,
      },
    }
  }
  try {
    const current = await adapter.snapshot(row.targetId)
    const inUse =
      row.op === 'create' && current !== null && adapter.inUse
        ? await adapter.inUse(row.targetId, row.after)
        : null
    const d = undoDecision(row.op, current, row.after, inUse, row.undoable)
    let targetId = row.targetId
    switch (d) {
      case 'restore':
        await adapter.restore(row.targetId, row.before)
        break
      case 'remove':
        if (!adapter.remove) throw new Error('remove not supported')
        await adapter.remove(row.targetId)
        break
      case 'recreate': {
        if (!adapter.recreate) throw new Error('recreate not supported')
        targetId = await adapter.recreate(row.before)
        if (targetId !== row.targetId) {
          repointTarget(row.targetType, row.targetId, targetId)
        }
        break
      }
      case 'skip-in-use':
        return { outcome: { ...base, result: d, reason: inUse ?? undefined } }
      default:
        return { outcome: { ...base, result: d } }
    }
    markUndone(row.id)
    return {
      outcome: { ...base, result: 'undone' },
      target: { type: row.targetType, id: targetId },
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    log.warn('undo', 'Undo failed', { changeId: row.id, error: message })
    return { outcome: { ...base, result: 'error', reason: message } }
  }
}

function finish(
  sessionId: number,
  results: Array<{ outcome: UndoOutcome; target?: ChangedTarget }>,
): void {
  const outcomes = results
    .map((r) => r.outcome)
    .filter((o) => o.result !== 'already')
  if (outcomes.length > 0 && getSession(sessionId)) {
    const item = appendItem(sessionId, 'notice', {
      level: 'info',
      code: 'undo',
      text: undoNoticeText(outcomes),
      undo: outcomes,
    })
    publish(sessionId, { type: 'item', item })
    const session = getSession(sessionId)
    if (session) publish(sessionId, { type: 'session', session })
    publishGlobal({ type: 'session', sessionId })
  }
  const targets = results.flatMap((r) => (r.target ? [r.target] : []))
  if (targets.length > 0) broadcastChanged(targets)
}

/** Undo one change. Already undone → `already` (no notice). */
export function undoChange(changeId: number): Promise<UndoOutcome> {
  return locked(async () => {
    const row = getChange(changeId)
    if (!row) throw new Error(`change ${changeId} not found`)
    const r = await undoRow(row)
    finish(row.sessionId, [r])
    return r.outcome
  })
}

/** Undo every open change of a session, newest first. */
export function undoSession(sessionId: number): Promise<Array<UndoOutcome>> {
  return locked(async () => {
    const results: Array<{ outcome: UndoOutcome; target?: ChangedTarget }> = []
    for (const r of orderForSessionUndo(listOpenChanges(sessionId))) {
      // Re-read: an earlier recreate may have re-pointed this row
      const row = getChange(r.id)
      if (row) results.push(await undoRow(row))
    }
    finish(sessionId, results)
    return results.map((x) => x.outcome)
  })
}
