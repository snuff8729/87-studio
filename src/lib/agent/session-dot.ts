/** Session status dots for the session list and the sidebar entry (spec §4.2). */
import type { AgentSessionStatus } from './types'

export type SessionDot = 'needs-input' | 'failed' | 'running' | 'unseen'

/** needs-input (an approval or plan waits) > failed > running > unseen. */
export function sessionDot(s: {
  status: AgentSessionStatus | string
  lastActivityAt: string | null
  lastSeenAt: string | null
  pendingApprovals?: number
}): SessionDot | null {
  if (s.status === 'needs-input' || (s.pendingApprovals ?? 0) > 0)
    return 'needs-input'
  if (s.status === 'error' || s.status === 'interrupted') return 'failed'
  if (s.status === 'running') return 'running'
  if (s.status === 'idle' && (s.lastActivityAt ?? '') > (s.lastSeenAt ?? ''))
    return 'unseen'
  return null
}

const PRIORITY: Array<SessionDot> = [
  'needs-input',
  'failed',
  'running',
  'unseen',
]

/** One dot for many sessions: needs-input > failed > running > unseen. */
export function aggregateDot(
  dots: Array<SessionDot | null>,
): SessionDot | null {
  for (const p of PRIORITY) if (dots.includes(p)) return p
  return null
}
