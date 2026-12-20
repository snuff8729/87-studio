/**
 * Latest screen context reported by the app tab (in memory, spec §6.5).
 * On globalThis so Vite dev re-imports keep it.
 */
import type { ScreenContext } from '@/lib/agent/types'

const g = globalThis as { __studioAgentScreen?: ScreenContext | null }

export function setLatestScreen(ctx: ScreenContext): void {
  g.__studioAgentScreen = ctx
}

export function getLatestScreen(): ScreenContext | null {
  return g.__studioAgentScreen ?? null
}
