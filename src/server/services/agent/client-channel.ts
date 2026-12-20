/**
 * Server side of the per-tab client channel (spec §6.5, §6.6). Filled in by
 * Task 4: `broadcastChanged` tells every open tab which data changed.
 */
import type { ChangedTarget } from '@/lib/agent/types'

export type { ChangedTarget }

export function broadcastChanged(_targets: Array<ChangedTarget>): void {
  // Task 4
}
