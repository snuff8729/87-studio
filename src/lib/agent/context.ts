/** Context-size estimates and ring thresholds (spec §4.6, §6.7). */

/** Rough token estimate when the server reports no usage. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3)
}

/** Estimated tokens for one 768px image. */
export const IMAGE_TOKENS = 1000

export const RING_WARN = 0.7
export const RING_DANGER = 0.9
export const AUTO_COMPACT_AT = 0.8

export function ringLevel(
  used: number,
  max: number,
): 'muted' | 'warn' | 'danger' {
  if (!(max > 0)) return 'muted'
  const r = used / max
  if (r > RING_DANGER) return 'danger'
  if (r >= RING_WARN) return 'warn'
  return 'muted'
}

export function shouldAutoCompact(used: number, max: number): boolean {
  if (!(max > 0)) return false
  return used / max >= AUTO_COMPACT_AT
}
