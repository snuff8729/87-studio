/**
 * Which error notice may still offer Retry (pure). Only the latest notice of
 * a session that ended in error / was interrupted, and only while no newer
 * user message exists — an old Retry would re-run the model on a history that
 * already moved on.
 */
import type { AgentItem, AgentSessionStatus } from './types'

/** True when a user message newer than `userSeq` exists. */
export function hasLaterUser(
  items: Array<AgentItem>,
  userSeq: number,
): boolean {
  return items.some((i) => i.kind === 'user' && i.seq > userSeq)
}

/** Id of the notice item whose Retry is live, or null. */
export function retryableNoticeId(
  items: Array<AgentItem>,
  status: AgentSessionStatus | null | undefined,
): number | null {
  if (status !== 'error' && status !== 'interrupted') return null
  let last: (AgentItem & { kind: 'notice' }) | null = null
  for (const i of items) {
    if (
      i.kind === 'notice' &&
      i.payload.retryUserSeq != null &&
      (!last || i.seq > last.seq)
    ) {
      last = i
    }
  }
  if (!last) return null
  const at = last.seq
  const seq = last.payload.retryUserSeq as number
  // Anything but notices/dividers after it means the session moved on
  if (
    items.some((i) => i.seq > at && i.kind !== 'notice' && i.kind !== 'divider')
  ) {
    return null
  }
  return hasLaterUser(items, seq) ? null : last.id
}
