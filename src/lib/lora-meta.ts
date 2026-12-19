/**
 * LoRA file metadata (safetensors header `__metadata__`) — pure helpers:
 * header parsing, trigger keyword extraction, summary fields.
 */

export type LoraTriggerSource = 'meta' | 'tags' | 'user'
export interface LoraTrigger {
  text: string
  defaultOn: boolean
  source: LoraTriggerSource
}

/** Header JSON size limit (larger = treated as no metadata). */
export const SAFETENSORS_HEADER_MAX = 64 * 1024 * 1024

/**
 * Length of the header JSON from the first 8 bytes (LE u64), or null when
 * invalid / above the limit.
 */
export function safetensorsHeaderLength(first8: Uint8Array): number | null {
  if (first8.length < 8) return null
  const view = new DataView(first8.buffer, first8.byteOffset, 8)
  const lo = view.getUint32(0, true)
  const hi = view.getUint32(4, true)
  if (hi !== 0) return null
  if (lo === 0 || lo > SAFETENSORS_HEADER_MAX) return null
  return lo
}

/**
 * `__metadata__` (string values only) of a safetensors file given at least
 * its first 8 + header-length bytes; null when not parseable.
 */
export function parseSafetensorsHeader(
  buf: Uint8Array,
): Record<string, string> | null {
  const len = safetensorsHeaderLength(buf)
  if (len === null || buf.length < 8 + len) return null
  try {
    const json = JSON.parse(
      new TextDecoder('utf-8').decode(buf.subarray(8, 8 + len)),
    ) as unknown
    if (!json || typeof json !== 'object' || Array.isArray(json)) return null
    const meta = (json as Record<string, unknown>).__metadata__
    const out: Record<string, string> = {}
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      for (const [k, v] of Object.entries(meta as Record<string, unknown>)) {
        if (typeof v === 'string') out[k] = v
      }
    }
    return out
  } catch {
    return null
  }
}

const TAG_LIMIT = 20

/**
 * Trigger keywords from file metadata: `modelspec.trigger_phrase` (comma
 * separated, on by default), else the most frequent `ss_tag_frequency` tags
 * (top 20, off by default), else none.
 */
export function triggersFromSafetensorsMeta(
  meta: Record<string, string>,
): Array<{ text: string; defaultOn: boolean; source: 'meta' | 'tags' }> {
  const phrase = meta['modelspec.trigger_phrase']
  if (typeof phrase === 'string') {
    const seen = new Set<string>()
    const out: Array<{ text: string; defaultOn: boolean; source: 'meta' }> = []
    for (const p of phrase.split(',')) {
      const t = p.trim()
      if (!t || seen.has(t)) continue
      seen.add(t)
      out.push({ text: t, defaultOn: true, source: 'meta' })
    }
    if (out.length > 0) return out
  }
  const freq = meta.ss_tag_frequency
  if (typeof freq === 'string' && freq) {
    try {
      const data = JSON.parse(freq) as unknown
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        const counts = new Map<string, number>()
        for (const set of Object.values(data as Record<string, unknown>)) {
          if (!set || typeof set !== 'object' || Array.isArray(set)) continue
          for (const [tag, n] of Object.entries(set as Record<string, unknown>)) {
            const t = tag.trim()
            if (!t || typeof n !== 'number' || !Number.isFinite(n)) continue
            counts.set(t, (counts.get(t) ?? 0) + n)
          }
        }
        return [...counts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, TAG_LIMIT)
          .map(([text]) => ({ text, defaultOn: false, source: 'tags' as const }))
      }
    } catch {
      /* not JSON */
    }
  }
  return []
}

/** Display hints: base model and embedded thumbnail (data URI). */
export function loraMetaSummary(meta: Record<string, string>): {
  baseModel?: string
  thumbnail?: string
} {
  const out: { baseModel?: string; thumbnail?: string } = {}
  const base = meta.ss_base_model_version || meta['modelspec.architecture']
  if (base) out.baseModel = base
  const thumb = meta['modelspec.thumbnail']
  if (thumb && thumb.startsWith('data:image/')) out.thumbnail = thumb
  return out
}
