/** Latest screen context reported by the app tab (in memory, spec §6.5). */
import type { ScreenContext } from '@/lib/agent/types'

let latest: ScreenContext | null = null

export function setLatestScreen(ctx: ScreenContext): void {
  latest = ctx
}

export function getLatestScreen(): ScreenContext | null {
  return latest
}
