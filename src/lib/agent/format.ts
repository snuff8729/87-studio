/** Time formatting for the agent UI (pure; words come from i18n). */

/** DB timestamp (`YYYY-MM-DD HH:MM:SS[.mmm]`, UTC) → epoch ms (NaN when invalid). */
export function parseDbTime(s: string | null | undefined): number {
  if (!s) return NaN
  const iso = s.includes('T') ? s : s.replace(' ', 'T')
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + 'Z')
}

/** Elapsed ms → `m:ss` (running turn footer). */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

/** Elapsed ms → minutes + seconds (≥ 1 s) for "Worked for …". */
export function durationParts(ms: number): { m: number; s: number } {
  const total = Math.max(1, Math.round(ms / 1000))
  return { m: Math.floor(total / 60), s: total % 60 }
}

export type RelativeUnit = 'now' | 'minutes' | 'hours' | 'days'

/** Short relative time of a past moment. */
export function relativeParts(
  thenMs: number,
  nowMs: number,
): { unit: RelativeUnit; n: number } {
  const d = Math.max(0, nowMs - thenMs)
  const min = Math.floor(d / 60_000)
  if (!Number.isFinite(min) || min < 1) return { unit: 'now', n: 0 }
  if (min < 60) return { unit: 'minutes', n: min }
  const h = Math.floor(min / 60)
  if (h < 24) return { unit: 'hours', n: h }
  return { unit: 'days', n: Math.floor(h / 24) }
}
