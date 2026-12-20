/**
 * Which gallery images the model still receives as pictures (pure, spec §5.2):
 * only the newest 8 image refs after the compaction point are sent, each one
 * only at its most recent occurrence; older ones become placeholder text.
 * Used by the "sent to model" badge.
 */
import { MAX_HISTORY_IMAGES, imageKey, itemRefs } from './history'
import type { AgentItem } from './types'

/** imageId → id of the item whose occurrence is sent as a picture. */
export function liveImageIds(
  items: Array<AgentItem>,
  compactedThroughSeq: number,
  max = MAX_HISTORY_IMAGES,
): Map<number, number> {
  const out = new Map<number, number>()
  const seen = new Set<string>()
  const live = items
    .filter((i) => i.seq > compactedThroughSeq)
    .sort((a, b) => b.seq - a.seq)
  for (const item of live) {
    const refs = itemRefs(item)
    for (let k = refs.length - 1; k >= 0; k--) {
      const key = imageKey(refs[k])
      if (seen.has(key)) continue
      if (seen.size >= max) return out
      seen.add(key)
      const ref = refs[k]
      if ('imageId' in ref) out.set(ref.imageId, item.id)
    }
  }
  return out
}

/** Badge state of one image in a view_images row (`itemId` = that tool item). */
export function imageSentState(
  sentAsImage: boolean,
  imageId: number,
  live: Map<number, number>,
  itemId: number,
): 'sent' | 'not-sent' {
  return sentAsImage && live.get(imageId) === itemId ? 'sent' : 'not-sent'
}
